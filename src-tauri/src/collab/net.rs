// Network side of a collab session, over iroh (QUIC, direct when possible,
// through n0's public relays otherwise).
//
// Host: one task owns the sequencer. Every guest connection and the host's
// own frontend talk to it through messages, so batches are numbered in one
// place, in arrival order. A guest that falls too far behind is dropped
// instead of holding everyone back. The host also serves the map files of
// its manifest (assets.rs) on extra streams of each guest connection.
//
// Guest: connects with the invite, sends `hello`, and then relays frames
// between the connection and its frontend. It downloads the map files the
// frontend asks for into its session folder, and serves the files it offered
// to the host.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use iroh::endpoint::{
    Connection, ConnectionError, Incoming, RecvStream, SendStream, presets,
};
use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio::time::timeout;

use super::assets::{
    self, AssetEntry, AssetKind, AssetSpec, HostManifest, MAX_PREVIEW_BYTES,
};
use super::identity;
use super::sequencer::{
    self, ClientId, IdBlock, MAX_MESSAGE_BYTES, Member, Outcome, PROTOCOL_VERSION, Role,
    Sequencer, SessionInfo,
};
use super::transfer::{self, FileRequest};
use super::wire::{self, ALPN, MAX_HELLO_BYTES, MAX_WELCOME_BYTES, Profile};

// Waiting for the home relay before writing the invite (without it the
// invite still works for direct addresses only)
const ONLINE_TIMEOUT: Duration = Duration::from_secs(10);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
// The welcome holds the whole chart: give a slow relay time to carry it
const WELCOME_TIMEOUT: Duration = Duration::from_secs(120);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
// Messages queued for one guest before it counts as too slow
const GUEST_QUEUE: usize = 4096;
// Replaced invites kept so mappers already in the session can rejoin with
// them ("New invite" adds one each time)
const MAX_OLD_SECRETS: usize = 32;
// A mapper who lost the connection may come back this long after (the
// guest's reconnect delays plus its connect attempts)
const AWAY_GRACE: Duration = Duration::from_secs(180);
// A dropped connection is noticed after QUIC's idle timeout (30 s): a
// checkpoint only covers batches older than this, so a guest who dropped
// unnoticed still had them all
const MIN_CHECKPOINT_AGE_MS: u64 = 45_000;
// Past this many logged bytes a held checkpoint applies anyway, so welcomes
// stay below MAX_WELCOME_BYTES
const MAX_HELD_LOG_BYTES: usize = MAX_WELCOME_BYTES / 4;
const HELD_CHECKPOINT_TICK: Duration = Duration::from_secs(5);
// File transfers running at once per connection (each direction)
const FILE_STREAMS_PER_PEER: usize = 2;
// Edits go before file bytes when both wait to be sent
const MESSAGE_STREAM_PRIORITY: i32 = 10;
// Offers a guest may have waiting for the host's answer
const MAX_OPEN_OFFERS_PER_GUEST: usize = 8;
// Cursor updates are skipped for a guest with fewer free queue slots than
// this, so they never make the host drop it as too slow
const PRESENCE_MIN_FREE_SLOTS: usize = GUEST_QUEUE / 2;

const HOST_ENDED: &str = "The host ended the session";
// Close reason for a guest dropped because its queue filled up
const TOO_SLOW: &[u8] = b"the connection was too slow to keep up";
const REMOVED: &str = "The host removed you from the session";
const REMOVED_AND_BLOCKED: &str =
    "The host removed you and blocked you from rejoining this session";
const BLOCKED: &str = "The host blocked you from this session";
const LOCKED: &str = "The host is not letting new mappers in right now";
const NOT_WHITELISTED: &str = "Only mappers on the host's whitelist can join this session";
const DECLINED: &str = "The host declined your request to join";
const NO_ANSWER: &str = "The host did not answer your request to join";
const TOO_MANY_WAITING: &str = "Too many mappers are waiting for the host — try again soon";
const BAD_INVITE: &str = "This invite is not valid for the session (ask the host for a new one)";
// Join requests waiting for the host at once, and how long each may wait
const MAX_PENDING_JOINS: usize = 5;
const JOIN_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
// Mappers on the host's whitelist (collabWhitelist in settings.ts)
const MAX_WHITELIST: usize = 200;

// Who may join a session (collab_set_admission). Mappers already let in
// during the session always get back in (a rejoin), whatever the policy,
// even with an invite that was replaced since.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JoinPolicy {
    Open,
    #[default]
    Ask,
    WhitelistOnly,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Admission {
    #[serde(default)]
    pub policy: JoinPolicy,
    // Uids that join without asking (and the only ones with WhitelistOnly)
    #[serde(default)]
    pub whitelist: Vec<String>,
    // No new mappers at all (those already let in still rejoin)
    #[serde(default)]
    pub locked: bool,
    // The role of mappers joining for the first time in the session
    #[serde(default)]
    pub default_role: Role,
}

// What HostState::admit decides for a guest saying hello
#[derive(Debug, PartialEq, Eq)]
enum Admit {
    Now,
    Ask,
    Refuse(String),
}

// Someone waiting for the host to let them in
struct PendingJoin {
    member: Member,
    reply: oneshot::Sender<Result<Joined, String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JoinRequestMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    request_id: u64,
    uid: &'a str,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    avatar: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JoinRequestClosedMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    request_id: u64,
}
// A guest whose identity is a copy of the host's (a copied data folder)
const SAME_ID_AS_HOST: &str = "Your collab ID is the same as the host's (was a Hiro data folder copied?). Reset it in Options → Collab → Collab Profile, then join again.";
// Another Hiro with this guest's identity is in the session
const SAME_ID_IN_SESSION: &str = "Someone with your collab ID is already in this session. If you just restarted Hiro, try again in a few seconds; otherwise reset your collab ID in Options → Collab → Collab Profile.";

// The code sent with a refusal (wire::Refusal), for the ones a guest can
// act on by itself
fn refusal_code(reason: &str) -> Option<&'static str> {
    (reason == SAME_ID_IN_SESSION).then_some(wire::CODE_SAME_ID_IN_SESSION)
}

// Why a guest on another collab protocol cannot join, saying who has to
// update when both versions are known
fn version_mismatch(protocol: u32, guest_version: &str) -> String {
    let host = wire::display_version(wire::APP_VERSION);
    let guest_triple = wire::semver_triple(guest_version);
    let host_triple = wire::semver_triple(wire::APP_VERSION);
    match (guest_triple, host_triple) {
        // Hiros before 1.1 do not send their version: always older
        (None, _) => format!("The host uses Hiro {host}: update Hiro to join this session."),
        (Some(g), Some(h)) if g < h => format!(
            "The host uses Hiro {host} and you use Hiro {}: update Hiro to join this session.",
            wire::display_version(guest_version)
        ),
        (Some(g), Some(h)) if g > h => format!(
            "The host uses an older Hiro ({host}; you use {}): the host has to update Hiro for you to join.",
            wire::display_version(guest_version)
        ),
        _ => format!(
            "This session needs another Hiro version (collab protocol {PROTOCOL_VERSION}, yours is {protocol})"
        ),
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Deserialize)]
struct TypeOnly {
    #[serde(rename = "type")]
    kind: String,
}

fn message_type(text: &str) -> Option<String> {
    serde_json::from_str::<TypeOnly>(text).ok().map(|t| t.kind)
}

// A guest's offer of a file for the map, as sent on its message stream
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfferIn {
    #[serde(rename = "type")]
    kind: String,
    offer_id: u64,
    asset_kind: AssetKind,
    file_name: String,
    size: u64,
    hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
}

fn is_valid_preview(preview: &str) -> bool {
    preview.len() <= MAX_PREVIEW_BYTES && preview.starts_with("data:image/jpeg;base64,")
}

fn is_valid_offer(offer: &OfferIn) -> bool {
    offer.asset_kind.is_uploadable()
        && assets::clean_file_name(&offer.file_name).as_deref() == Some(offer.file_name.as_str())
        && offer
            .asset_kind
            .allows_extension(offer.file_name.rsplit('.').next().unwrap_or(""))
        && offer.size <= offer.asset_kind.max_bytes()
        && assets::is_valid_hash(&offer.hash)
        && offer.preview.as_deref().is_none_or(is_valid_preview)
}

// --- Host ---

enum HostEvent {
    Join {
        protocol: u32,
        secret: String,
        member: Member,
        // Numbers the request if the host is asked
        request_id: u64,
        // Fired when the guest has to wait for the host's answer
        asked: oneshot::Sender<()>,
        reply: oneshot::Sender<Result<Joined, String>>,
    },
    // The host's answer to a join request (`always`: also whitelist them)
    AnswerJoin {
        request_id: u64,
        accept: bool,
        always: bool,
    },
    // A waiting guest left or waited too long: it is told `reason`
    JoinGone {
        request_id: u64,
        reason: &'static str,
    },
    SetAdmission {
        admission: Admission,
    },
    // A new invite replaces the current one
    NewSecret {
        secret: String,
    },
    Kick {
        client_id: ClientId,
        block: bool,
    },
    Unblock {
        uid: String,
    },
    FromGuest {
        client_id: ClientId,
        text: String,
        // Bytes of this guest's budget (serve_guest), given back once the
        // host loop is done with the message
        _budget: Option<OwnedSemaphorePermit>,
    },
    FromHost {
        text: String,
    },
    // The host's chart after batch `seq` (Sequencer::checkpoint)
    Checkpoint {
        seq: u64,
        snapshot: Box<RawValue>,
    },
    // New or replaced map files every guest has to learn about
    AssetsChanged {
        entries: Vec<AssetEntry>,
    },
    ToGuest {
        client_id: ClientId,
        text: String,
    },
    Left {
        client_id: ClientId,
        // The guest left (Leave, or a clean end of its stream), rather than
        // losing its connection: it is not expected back
        on_purpose: bool,
    },
    Shutdown {
        ack: oneshot::Sender<()>,
    },
}

struct Joined {
    client_id: ClientId,
    welcome: String,
    outbound: mpsc::Receiver<Arc<str>>,
}

struct HostOffer {
    file_name: String,
    size: u64,
    hash: String,
}

// What the host's tasks and commands share besides the sequencer
struct HostShared {
    manifest: Mutex<HostManifest>,
    conns: Mutex<HashMap<ClientId, Connection>>,
    offers: Mutex<HashMap<(ClientId, u64), HostOffer>>,
    incoming_dir: PathBuf,
    next_request_id: AtomicU64,
}

#[derive(Clone)]
pub struct HostSession {
    events: mpsc::UnboundedSender<HostEvent>,
    endpoint: Endpoint,
    shared: Arc<HostShared>,
}

pub struct HostConfig {
    pub snapshot: Box<RawValue>,
    pub id_floor: u64,
    pub info: SessionInfo,
    // This Hiro's identity (identity.rs) and the profile it shows
    pub key: SecretKey,
    pub profile: Profile,
    pub map_dir: PathBuf,
    pub assets: Vec<AssetSpec>,
    // Where files offered by guests are downloaded before the host takes them
    pub incoming_dir: PathBuf,
    pub admission: Admission,
}

pub struct HostStart {
    pub session: HostSession,
    pub invite: String,
    pub host_id: ClientId,
    // The host's uid (its endpoint id)
    pub uid: String,
    pub id_blocks: Vec<IdBlock>,
    // Files that could not be shared, with the reason
    pub skipped: Vec<String>,
}

async fn scan_and_merge(shared: &HostShared, specs: Vec<AssetSpec>) -> (Vec<AssetEntry>, Vec<String>) {
    let (map_dir, known) = {
        let manifest = lock(&shared.manifest);
        (manifest.map_dir().to_path_buf(), manifest.known_hashes())
    };
    let scan = tauri::async_runtime::spawn_blocking(move || {
        assets::scan_assets(&map_dir, &specs, &known)
    })
    .await
    .unwrap_or_default();
    lock(&shared.manifest).merge(scan)
}

pub async fn start_host(config: HostConfig, frontend: Channel<String>) -> Result<HostStart, String> {
    let secret = wire::new_secret()?;
    let shared = Arc::new(HostShared {
        manifest: Mutex::new(HostManifest::new(&config.map_dir)?),
        conns: Mutex::new(HashMap::new()),
        offers: Mutex::new(HashMap::new()),
        incoming_dir: config.incoming_dir,
        next_request_id: AtomicU64::new(1),
    });
    let (_, skipped) = scan_and_merge(&shared, config.assets).await;

    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(config.key)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .map_err(|e| format!("Could not open the network endpoint: {e}"))?;
    let _ = timeout(ONLINE_TIMEOUT, endpoint.online()).await;
    let invite = wire::encode_invite(&secret, endpoint.id());
    let uid = endpoint.id().to_string();

    let mut sequencer = Sequencer::new(
        config.snapshot,
        config.id_floor,
        config.info,
        Member {
            uid: Arc::from(uid.as_str()),
            profile: wire::clean_profile(config.profile),
            instance: Arc::from(identity::instance_id()),
            app_version: Arc::from(wire::APP_VERSION),
            role: Role::Editor,
        },
    );
    let host_id = sequencer.host_id();
    let id_blocks = sequencer.take_initial_blocks();

    let (events, rx) = mpsc::unbounded_channel();
    let mut state = HostState {
        sequencer,
        secret,
        old_secrets: Vec::new(),
        guests: HashMap::new(),
        frontend,
        shared: shared.clone(),
        admission: Admission::default(),
        whitelist: HashSet::new(),
        admitted: HashMap::new(),
        kicked: HashSet::new(),
        blocked: HashSet::new(),
        pending: HashMap::new(),
        away: HashMap::new(),
        held: None,
    };
    state.set_admission(config.admission);
    tauri::async_runtime::spawn(run_host(state, rx));
    tauri::async_runtime::spawn(accept_guests(
        endpoint.clone(),
        events.clone(),
        shared.clone(),
    ));
    Ok(HostStart {
        session: HostSession {
            events,
            endpoint,
            shared,
        },
        invite,
        host_id,
        uid,
        id_blocks,
        skipped,
    })
}

impl HostSession {
    // A message from the host's own frontend (it is a client like any other)
    pub fn send(&self, text: String) -> Result<(), String> {
        self.events
            .send(HostEvent::FromHost { text })
            .map_err(|_| "The collab session has ended".to_string())
    }

    fn event(&self, event: HostEvent) -> Result<(), String> {
        self.events
            .send(event)
            .map_err(|_| "The collab session has ended".to_string())
    }

    pub fn set_admission(&self, admission: Admission) -> Result<(), String> {
        self.event(HostEvent::SetAdmission { admission })
    }

    pub fn answer_join(&self, request_id: u64, accept: bool, always: bool) -> Result<(), String> {
        self.event(HostEvent::AnswerJoin {
            request_id,
            accept,
            always,
        })
    }

    // Removes a guest (`block`: they cannot come back this session)
    pub fn kick(&self, client_id: ClientId, block: bool) -> Result<(), String> {
        self.event(HostEvent::Kick { client_id, block })
    }

    pub fn unblock(&self, uid: String) -> Result<(), String> {
        self.event(HostEvent::Unblock { uid })
    }

    // A new invite: the old one stops letting new mappers in (those already
    // let in may still rejoin with it)
    pub fn new_invite(&self) -> Result<String, String> {
        let secret = wire::new_secret()?;
        let invite = wire::encode_invite(&secret, self.endpoint.id());
        self.event(HostEvent::NewSecret { secret })?;
        Ok(invite)
    }

    // The host frontend's chart after batch `seq` (JSON): later welcomes
    // start from it
    pub fn checkpoint(&self, seq: u64, snapshot: String) -> Result<(), String> {
        let snapshot = RawValue::from_string(snapshot)
            .map_err(|_| "The checkpoint is not valid JSON".to_string())?;
        self.events
            .send(HostEvent::Checkpoint { seq, snapshot })
            .map_err(|_| "The collab session has ended".to_string())
    }

    // Shares `specs` (added or changed files go to every guest); returns the
    // files that could not be shared
    pub async fn share_assets(&self, specs: Vec<AssetSpec>) -> Vec<String> {
        let (changed, skipped) = scan_and_merge(&self.shared, specs).await;
        if !changed.is_empty() {
            let _ = self.events.send(HostEvent::AssetsChanged { entries: changed });
        }
        skipped
    }

    // Downloads a file a guest offered; returns where it was written
    pub async fn fetch_offer(&self, client_id: ClientId, offer_id: u64) -> Result<PathBuf, String> {
        let (file_name, size, hash) = {
            let offers = lock(&self.shared.offers);
            let offer = offers
                .get(&(client_id, offer_id))
                .ok_or_else(|| "That upload is no longer available".to_string())?;
            (offer.file_name.clone(), offer.size, offer.hash.clone())
        };
        let conn = lock(&self.shared.conns)
            .get(&client_id)
            .cloned()
            .ok_or_else(|| "That mapper left the session".to_string())?;
        let folder = self
            .shared
            .incoming_dir
            .join(format!("{client_id}-{offer_id}"));
        let dest = folder.join(&file_name);
        let part = folder.join(format!("{file_name}.part"));
        let (mut send, mut recv) = conn
            .open_bi()
            .await
            .map_err(|e| format!("Could not reach that mapper: {e}"))?;
        transfer::receive_file(
            &mut send,
            &mut recv,
            FileRequest::FetchOffer { offer_id },
            size,
            &hash,
            &part,
            |_| {},
        )
        .await
        .map_err(|e| format!("The upload failed: {e}"))?;
        let _ = send.finish();
        tokio::fs::rename(&part, &dest)
            .await
            .map_err(|e| format!("Could not keep the upload: {e}"))?;
        Ok(dest)
    }

    pub fn answer_offer(
        &self,
        client_id: ClientId,
        offer_id: u64,
        accepted: bool,
        file_name: Option<&str>,
        reason: Option<&str>,
    ) -> Result<(), String> {
        lock(&self.shared.offers).remove(&(client_id, offer_id));
        let text = sequencer::offer_answered_message(offer_id, accepted, file_name, reason);
        self.events
            .send(HostEvent::ToGuest { client_id, text })
            .map_err(|_| "The collab session has ended".to_string())
    }

    pub async fn close(self) {
        let (ack, done) = oneshot::channel();
        if self.events.send(HostEvent::Shutdown { ack }).is_ok() {
            let _ = timeout(CLOSE_TIMEOUT, done).await;
        }
        let _ = timeout(CLOSE_TIMEOUT, self.endpoint.close()).await;
        let incoming = self.shared.incoming_dir.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || assets::purge_dir_contents(&incoming))
            .await;
    }
}

struct HostState {
    sequencer: Sequencer,
    secret: String,
    // Invites replaced since (still valid for mappers already let in)
    old_secrets: Vec<String>,
    guests: HashMap<ClientId, mpsc::Sender<Arc<str>>>,
    frontend: Channel<String>,
    shared: Arc<HostShared>,
    admission: Admission,
    whitelist: HashSet<String>,
    // Mappers let in during this session, with their role
    admitted: HashMap<String, Role>,
    // Mappers the host removed: they must ask to get back in, whatever the
    // policy or the whitelist says (rest of the session)
    kicked: HashSet<String>,
    // Mappers the host removed for the rest of the session
    blocked: HashSet<String>,
    pending: HashMap<u64, PendingJoin>,
    // Admitted mappers whose connection was lost, since when: they may come
    // back with edits the host never got (rejoinCollabClient), which a newer
    // checkpoint would make impossible to tell apart
    away: HashMap<Arc<str>, Instant>,
    // The newest checkpoint the host sent, waiting until it is safe to apply
    held: Option<(u64, Box<RawValue>)>,
}

impl HostState {
    fn set_admission(&mut self, admission: Admission) {
        self.whitelist = admission
            .whitelist
            .iter()
            .take(MAX_WHITELIST)
            .cloned()
            .collect();
        self.admission = admission;
    }

    // Who gets in, in order: the host's own identity and blocked mappers
    // never; the invite must be the current one (or a replaced one, for
    // mappers already let in, who always get back in); then the room must
    // be open and the policy decides. Kicked mappers always ask (the
    // whitelist-only policy still refuses those not listed).
    fn admit(&self, protocol: u32, secret: &str, member: &Member) -> Admit {
        if protocol != PROTOCOL_VERSION {
            return Admit::Refuse(version_mismatch(protocol, &member.app_version));
        }
        let host_uid = self
            .sequencer
            .member(self.sequencer.host_id())
            .map(|m| m.uid.clone());
        if host_uid.as_deref() == Some(&*member.uid) {
            return Admit::Refuse(SAME_ID_AS_HOST.to_string());
        }
        if self.blocked.contains(&*member.uid) {
            return Admit::Refuse(BLOCKED.to_string());
        }
        let known = self.admitted.contains_key(&*member.uid);
        let valid = wire::same_secret(secret, &self.secret)
            || (known && self.old_secrets.iter().any(|s| wire::same_secret(secret, s)));
        if !valid {
            return Admit::Refuse(BAD_INVITE.to_string());
        }
        if known {
            return Admit::Now;
        }
        if self.admission.locked {
            return Admit::Refuse(LOCKED.to_string());
        }
        let listed = self.whitelist.contains(&*member.uid);
        let kicked = self.kicked.contains(&*member.uid);
        match self.admission.policy {
            JoinPolicy::WhitelistOnly if !listed => Admit::Refuse(NOT_WHITELISTED.to_string()),
            _ if kicked => Admit::Ask,
            JoinPolicy::Open => Admit::Now,
            JoinPolicy::Ask if !listed => Admit::Ask,
            _ => Admit::Now,
        }
    }

    // Seats an admitted guest and answers it with the welcome
    fn complete_join(&mut self, mut member: Member, reply: oneshot::Sender<Result<Joined, String>>) {
        member.role = self
            .admitted
            .get(&*member.uid)
            .copied()
            .unwrap_or(self.admission.default_role);
        let uid = member.uid.to_string();
        let role = member.role;
        match self.seat(member) {
            Ok((client_id, welcome)) => {
                let (tx, outbound) = mpsc::channel(GUEST_QUEUE);
                let joined = Joined {
                    client_id,
                    welcome,
                    outbound,
                };
                if reply.send(Ok(joined)).is_ok() {
                    self.guests.insert(client_id, tx);
                    self.admitted.insert(uid, role);
                    let message = self
                        .sequencer
                        .member(client_id)
                        .map(|m| sequencer::peer_joined_message(client_id, m));
                    if let Some(message) = message {
                        self.broadcast(&message, Some(client_id));
                    }
                } else {
                    self.sequencer.leave(client_id);
                }
            }
            Err(reason) => {
                let _ = reply.send(Err(reason));
            }
        }
    }

    fn handle_join(
        &mut self,
        protocol: u32,
        secret: &str,
        member: Member,
        request_id: u64,
        asked: oneshot::Sender<()>,
        reply: oneshot::Sender<Result<Joined, String>>,
    ) {
        match self.admit(protocol, secret, &member) {
            Admit::Refuse(reason) => {
                let _ = reply.send(Err(reason));
            }
            Admit::Now => self.complete_join(member, reply),
            Admit::Ask if self.pending.len() >= MAX_PENDING_JOINS => {
                let _ = reply.send(Err(TOO_MANY_WAITING.to_string()));
            }
            Admit::Ask => {
                let _ = asked.send(());
                let text = serde_json::to_string(&JoinRequestMessage {
                    kind: "joinRequest",
                    request_id,
                    uid: &member.uid,
                    name: &member.profile.name,
                    avatar: member.profile.avatar.as_deref(),
                    color: member.profile.color.as_deref(),
                })
                .unwrap_or_default();
                let _ = self.frontend.send(text);
                self.pending.insert(request_id, PendingJoin { member, reply });
            }
        }
    }

    fn answer_join(&mut self, request_id: u64, accept: bool, always: bool) {
        let Some(pending) = self.pending.remove(&request_id) else {
            return;
        };
        if !accept {
            let _ = pending.reply.send(Err(DECLINED.to_string()));
            return;
        }
        if always && self.whitelist.len() < MAX_WHITELIST {
            self.whitelist.insert(pending.member.uid.to_string());
        }
        self.complete_join(pending.member, pending.reply);
    }

    // A waiting guest left or timed out: tells it why and the host frontend
    // drops the request
    fn join_gone(&mut self, request_id: u64, reason: &str) {
        if let Some(pending) = self.pending.remove(&request_id) {
            let _ = pending.reply.send(Err(reason.to_string()));
            let text = serde_json::to_string(&JoinRequestClosedMessage {
                kind: "joinRequestClosed",
                request_id,
            })
            .unwrap_or_default();
            let _ = self.frontend.send(text);
        }
    }

    fn kick(&mut self, client_id: ClientId, block: bool) {
        if !self.guests.contains_key(&client_id) {
            return;
        }
        let Some(uid) = self.sequencer.member(client_id).map(|m| m.uid.to_string()) else {
            return;
        };
        // Queued before the guest's writer is dropped, so it is read first
        let reason = if block { REMOVED_AND_BLOCKED } else { REMOVED };
        if let Some(tx) = self.guests.get(&client_id) {
            let _ = tx.try_send(Arc::from(sequencer::session_closed_message(reason)));
        }
        self.admitted.remove(&uid);
        self.kicked.insert(uid.clone());
        if block {
            self.blocked.insert(uid);
        }
        self.drop_guest(client_id);
    }

    // After the host changed someone's role: rejoins keep it
    fn remember_role(&mut self, text: &str) {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Target {
            client_id: ClientId,
        }
        let Ok(target) = serde_json::from_str::<Target>(text) else {
            return;
        };
        let member = self.sequencer.member(target.client_id);
        if let Some((uid, role)) = member.map(|m| (m.uid.to_string(), m.role)) {
            self.admitted.insert(uid, role);
        }
    }
    // Every guest (but `skip`) and the host frontend
    fn broadcast(&mut self, text: &str, skip: Option<ClientId>) {
        let shared: Arc<str> = Arc::from(text);
        let mut slow = Vec::new();
        for (&id, tx) in &self.guests {
            if Some(id) != skip && tx.try_send(shared.clone()).is_err() {
                slow.push(id);
            }
        }
        let _ = self.frontend.send(text.to_string());
        for id in slow {
            self.drop_slow_guest(id);
        }
    }

    // Everyone but `from`; a guest with a busy queue just misses the update
    fn broadcast_presence(&mut self, text: &str, from: ClientId) {
        let shared: Arc<str> = Arc::from(text);
        for (&id, tx) in &self.guests {
            if id != from && tx.capacity() >= PRESENCE_MIN_FREE_SLOTS {
                let _ = tx.try_send(shared.clone());
            }
        }
        if from != self.sequencer.host_id() {
            let _ = self.frontend.send(text.to_string());
        }
    }

    // Every guest, not the host frontend
    fn broadcast_guests(&mut self, text: &str) {
        let shared: Arc<str> = Arc::from(text);
        let slow: Vec<ClientId> = self
            .guests
            .iter()
            .filter(|(_, tx)| tx.try_send(shared.clone()).is_err())
            .map(|(&id, _)| id)
            .collect();
        for id in slow {
            self.drop_slow_guest(id);
        }
    }

    fn send_to(&mut self, client_id: ClientId, text: String) {
        if client_id == self.sequencer.host_id() {
            let _ = self.frontend.send(text);
            return;
        }
        let full = self
            .guests
            .get(&client_id)
            .is_some_and(|tx| tx.try_send(Arc::from(text)).is_err());
        if full {
            self.drop_slow_guest(client_id);
        }
    }

    fn drop_guest(&mut self, client_id: ClientId) {
        self.drop_guest_as(client_id, false);
    }

    // A guest whose queue is full has no room left for a closing message:
    // the connection is closed with an error instead of finishing the
    // stream, so the guest reads a lost connection (not "host ended") and
    // rejoins on its own. What was queued is dropped; the rejoin welcome
    // brings it again.
    fn drop_slow_guest(&mut self, client_id: ClientId) {
        if !self.guests.contains_key(&client_id) {
            return;
        }
        if let Some(conn) = lock(&self.shared.conns).remove(&client_id) {
            conn.close(0u32.into(), TOO_SLOW);
        }
        // It rejoins on its own
        self.mark_away(client_id);
        self.drop_guest(client_id);
    }

    // A guest's connection ended. One that lost it may come back.
    fn guest_left(&mut self, client_id: ClientId, on_purpose: bool) {
        if !on_purpose && self.guests.contains_key(&client_id) {
            self.mark_away(client_id);
        }
        self.drop_guest(client_id);
    }

    fn mark_away(&mut self, client_id: ClientId) {
        if let Some(uid) = self.sequencer.member(client_id).map(|m| m.uid.clone()) {
            self.away.insert(uid, Instant::now());
        }
    }

    // The host's chart after batch `seq`: kept until it is safe to trim the
    // log with it (the last one sent replaces a held one; the host sends
    // them in sequence order)
    fn checkpoint(&mut self, seq: u64, snapshot: Box<RawValue>) {
        self.held = Some((seq, snapshot));
        self.apply_held_checkpoint();
    }

    // Applies the held checkpoint once no admitted mapper who lost the
    // connection may still come back (or AWAY_GRACE passed), and its batch is
    // older than a dropped connection takes to be noticed. A log grown too
    // large applies it anyway, so the session stays joinable.
    fn apply_held_checkpoint(&mut self) {
        let Some(seq) = self.held.as_ref().map(|(seq, _)| *seq) else {
            return;
        };
        let now = Instant::now();
        self.away
            .retain(|_, since| now.duration_since(*since) < AWAY_GRACE);
        let log_too_large = self.sequencer.log_bytes() > MAX_HELD_LOG_BYTES;
        if !log_too_large {
            if !self.away.is_empty() {
                return;
            }
            let young = self
                .sequencer
                .batch_time_ms(seq)
                .is_some_and(|at| sequencer::now_ms().saturating_sub(at) < MIN_CHECKPOINT_AGE_MS);
            if young {
                return;
            }
        }
        if let Some((seq, snapshot)) = self.held.take() {
            if let Err(e) = self.sequencer.checkpoint(seq, snapshot) {
                eprintln!("[collab] checkpoint at {seq} dropped: {e}");
            }
        }
    }

    // Dropping the sender ends that guest's writer, which closes the stream.
    // `replaced`: the same mapper is back on a new connection.
    fn drop_guest_as(&mut self, client_id: ClientId, replaced: bool) {
        if self.guests.remove(&client_id).is_some() {
            self.sequencer.leave(client_id);
            lock(&self.shared.offers).retain(|(c, _), _| *c != client_id);
            if replaced {
                // The old connection may still look alive: close it now
                if let Some(conn) = lock(&self.shared.conns).remove(&client_id) {
                    conn.close(0u32.into(), b"replaced");
                }
            }
            self.broadcast(&sequencer::peer_left_message(client_id, replaced), None);
        }
    }

    // The sequencer side of a join (the guest was admitted)
    fn seat(&mut self, member: Member) -> Result<(ClientId, String), String> {
        if let Some(old) = self.sequencer.client_with_uid(&member.uid) {
            // The same Hiro reconnecting: its old connection is usually dead
            // but not timed out yet, and the new one takes its place. Another
            // Hiro with a copy of the identity is refused while the first
            // one is still connected (replacing it would make both drop
            // each other in turn).
            let same_hiro = self
                .sequencer
                .member(old)
                .is_some_and(|m| m.instance == member.instance);
            let old_closed = lock(&self.shared.conns)
                .get(&old)
                .is_none_or(|conn| conn.close_reason().is_some());
            if !same_hiro && !old_closed {
                return Err(SAME_ID_IN_SESSION.to_string());
            }
            self.drop_guest_as(old, true);
        }
        let assets = lock(&self.shared.manifest).entries().to_vec();
        let uid = member.uid.clone();
        let (client_id, welcome) = self
            .sequencer
            .join(&assets, member)
            .map_err(|e| e.to_string())?;
        if welcome.len() > MAX_WELCOME_BYTES {
            self.sequencer.leave(client_id);
            return Err("The session is too large to join".to_string());
        }
        // Back: a held checkpoint may apply now
        if self.away.remove(&uid).is_some() {
            self.apply_held_checkpoint();
        }
        Ok((client_id, welcome))
    }

    fn handle(&mut self, from: ClientId, text: &str) {
        let kind = message_type(text);
        if from != self.sequencer.host_id() && kind.as_deref() == Some("offerAsset") {
            self.handle_offer(from, text);
            return;
        }
        match self.sequencer.handle(from, text) {
            Ok(Outcome::Broadcast(message)) => {
                self.broadcast(&message, None);
                if kind.as_deref() == Some("setRole") {
                    self.remember_role(text);
                }
            }
            Ok(Outcome::Reply(message)) => self.send_to(from, message),
            Ok(Outcome::Presence(message)) => self.broadcast_presence(&message, from),
            Err(e) => eprintln!("[collab] dropped a message from client {from}: {e}"),
        }
    }

    // A guest offers a background or a hitsound: the host frontend decides
    fn handle_offer(&mut self, from: ClientId, text: &str) {
        let Ok(offer) = serde_json::from_str::<OfferIn>(text) else {
            eprintln!("[collab] dropped an unreadable offer from client {from}");
            return;
        };
        let reject = |state: &mut HostState, reason: &str| {
            let text = sequencer::offer_answered_message(offer.offer_id, false, None, Some(reason));
            state.send_to(from, text);
        };
        if self.sequencer.role_of(from) == Some(Role::Viewer) {
            reject(self, "Viewers can't send files to the host");
            return;
        }
        if !is_valid_offer(&offer) {
            reject(self, "The host cannot take that file (type or size)");
            return;
        }
        {
            let mut offers = lock(&self.shared.offers);
            let open = offers.keys().filter(|(c, _)| *c == from).count();
            if open >= MAX_OPEN_OFFERS_PER_GUEST {
                drop(offers);
                reject(self, "Too many uploads are waiting for the host");
                return;
            }
            offers.insert(
                (from, offer.offer_id),
                HostOffer {
                    file_name: offer.file_name.clone(),
                    size: offer.size,
                    hash: offer.hash.clone(),
                },
            );
        }
        let message = sequencer::asset_offer_message(
            from,
            offer.offer_id,
            offer.asset_kind,
            &offer.file_name,
            offer.size,
            offer.preview.as_deref(),
        );
        let _ = self.frontend.send(message);
    }
}

async fn run_host(mut state: HostState, mut rx: mpsc::UnboundedReceiver<HostEvent>) {
    // A held checkpoint also applies when nothing happens in the session
    let mut tick = tokio::time::interval(HELD_CHECKPOINT_TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let event = tokio::select! {
            event = rx.recv() => match event {
                Some(event) => event,
                None => return,
            },
            _ = tick.tick() => {
                state.apply_held_checkpoint();
                continue;
            }
        };
        match event {
            HostEvent::Join {
                protocol,
                secret,
                member,
                request_id,
                asked,
                reply,
            } => state.handle_join(protocol, &secret, member, request_id, asked, reply),
            HostEvent::AnswerJoin {
                request_id,
                accept,
                always,
            } => state.answer_join(request_id, accept, always),
            HostEvent::JoinGone { request_id, reason } => state.join_gone(request_id, reason),
            HostEvent::SetAdmission { admission } => state.set_admission(admission),
            HostEvent::NewSecret { secret } => {
                let old = std::mem::replace(&mut state.secret, secret);
                state.old_secrets.push(old);
                // Only the newest replaced invites still let mappers back in
                if state.old_secrets.len() > MAX_OLD_SECRETS {
                    let extra = state.old_secrets.len() - MAX_OLD_SECRETS;
                    state.old_secrets.drain(..extra);
                }
            }
            HostEvent::Kick { client_id, block } => state.kick(client_id, block),
            HostEvent::Unblock { uid } => {
                state.blocked.remove(&uid);
            }
            HostEvent::FromGuest { client_id, text, .. } => {
                if state.guests.contains_key(&client_id) {
                    state.handle(client_id, &text);
                }
            }
            HostEvent::FromHost { text } => {
                let host_id = state.sequencer.host_id();
                state.handle(host_id, &text);
            }
            HostEvent::Checkpoint { seq, snapshot } => state.checkpoint(seq, snapshot),
            HostEvent::AssetsChanged { entries } => {
                state.broadcast_guests(&sequencer::assets_changed_message(&entries));
            }
            HostEvent::ToGuest { client_id, text } => {
                if state.guests.contains_key(&client_id) {
                    state.send_to(client_id, text);
                }
            }
            HostEvent::Left {
                client_id,
                on_purpose,
            } => state.guest_left(client_id, on_purpose),
            HostEvent::Shutdown { ack } => {
                let closed: Arc<str> = Arc::from(sequencer::session_closed_message(HOST_ENDED));
                for tx in state.guests.values() {
                    let _ = tx.try_send(closed.clone());
                }
                state.guests.clear();
                let _ = ack.send(());
                return;
            }
        }
    }
}

async fn accept_guests(
    endpoint: Endpoint,
    events: mpsc::UnboundedSender<HostEvent>,
    shared: Arc<HostShared>,
) {
    // Ends when the endpoint is closed
    while let Some(incoming) = endpoint.accept().await {
        let events = events.clone();
        let shared = shared.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = serve_guest(incoming, events, shared).await {
                eprintln!("[collab] guest connection ended: {e}");
            }
        });
    }
}

async fn serve_guest(
    incoming: Incoming,
    events: mpsc::UnboundedSender<HostEvent>,
    shared: Arc<HostShared>,
) -> Result<(), String> {
    let conn = incoming.await.map_err(|e| e.to_string())?;
    let (mut send, mut recv) = timeout(HANDSHAKE_TIMEOUT, conn.accept_bi())
        .await
        .map_err(|_| "handshake timed out".to_string())?
        .map_err(|e| e.to_string())?;
    let hello_text = timeout(
        HANDSHAKE_TIMEOUT,
        wire::read_frame(&mut recv, MAX_HELLO_BYTES),
    )
    .await
    .map_err(|_| "handshake timed out".to_string())?
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "closed before saying hello".to_string())?;
    let hello = wire::parse_hello(&hello_text).ok_or_else(|| "invalid hello".to_string())?;
    // The uid comes from the connection (the handshake proved it), never
    // from what the guest says
    let instance: String = hello.instance.chars().take(wire::MAX_INSTANCE_CHARS).collect();
    let app_version: String = hello
        .app_version
        .chars()
        .filter(|c| !c.is_control())
        .take(wire::MAX_APP_VERSION_CHARS)
        .collect();
    let member = Member {
        uid: Arc::from(conn.remote_id().to_string().as_str()),
        profile: wire::clean_profile(hello.profile),
        instance: Arc::from(instance.as_str()),
        app_version: Arc::from(app_version.as_str()),
        role: Role::Editor,
    };

    let request_id = shared.next_request_id.fetch_add(1, Ordering::Relaxed);
    let (reply, mut answer) = oneshot::channel();
    let (asked_tx, mut asked) = oneshot::channel();
    events
        .send(HostEvent::Join {
            protocol: hello.protocol,
            secret: hello.secret,
            member,
            request_id,
            asked: asked_tx,
            reply,
        })
        .map_err(|_| HOST_ENDED.to_string())?;
    // When the host is asked, the guest learns it has to wait. It may then
    // leave or wait too long: the host drops the request and answers.
    let mut waiting = false;
    let mut gone = false;
    let answered = loop {
        tokio::select! {
            result = &mut answer => break result,
            Ok(()) = &mut asked, if !waiting => {
                waiting = true;
                let _ = wire::write_frame(&mut send, &wire::pending_message()).await;
            }
            _ = conn.closed(), if waiting && !gone => {
                gone = true;
                let _ = events.send(HostEvent::JoinGone {
                    request_id,
                    reason: "The guest left",
                });
            }
            _ = tokio::time::sleep(JOIN_REQUEST_TIMEOUT), if waiting && !gone => {
                gone = true;
                let _ = events.send(HostEvent::JoinGone {
                    request_id,
                    reason: NO_ANSWER,
                });
            }
        }
    };
    let joined = match answered {
        Ok(Ok(joined)) => joined,
        Ok(Err(reason)) => {
            let rejected = wire::rejected_message(&reason, refusal_code(&reason));
            let _ = wire::write_frame(&mut send, &rejected).await;
            let _ = send.finish();
            // Let the guest read the reason before the connection goes
            let _ = timeout(CLOSE_TIMEOUT, conn.closed()).await;
            return Err(reason);
        }
        Err(_) => return Err(HOST_ENDED.to_string()),
    };

    let client_id = joined.client_id;
    let _ = send.set_priority(MESSAGE_STREAM_PRIORITY);
    lock(&shared.conns).insert(client_id, conn.clone());
    // The writer sends the welcome first and keeps taking what is broadcast
    // meanwhile, so a slow welcome never fills the guest's queue. A welcome
    // that fails closes the connection: the read loop below then ends.
    tauri::async_runtime::spawn(write_guest(
        send,
        joined.welcome,
        joined.outbound,
        conn.clone(),
    ));
    tauri::async_runtime::spawn(serve_asset_requests(conn.clone(), shared.clone()));

    // At most about one message's worth of this guest's frames waits for the
    // host loop: past that, reading stops and QUIC slows the guest down
    let budget = Arc::new(Semaphore::new(MAX_MESSAGE_BYTES));
    let result = loop {
        match wire::read_frame(&mut recv, MAX_MESSAGE_BYTES).await {
            Ok(Some(text)) => {
                let bytes = text.len().clamp(1, MAX_MESSAGE_BYTES) as u32;
                let permit = budget.clone().acquire_many_owned(bytes).await.ok();
                if events
                    .send(HostEvent::FromGuest {
                        client_id,
                        text,
                        _budget: permit,
                    })
                    .is_err()
                {
                    break Ok(());
                }
            }
            Ok(None) => break Ok(()),
            Err(e) => break Err(e.to_string()),
        }
    };
    lock(&shared.conns).remove(&client_id);
    // Leave finishes the guest's stream and closes with "left"; anything
    // else is a lost connection the guest may come back from
    let on_purpose = matches!(result, Ok(()))
        || matches!(
            conn.close_reason(),
            Some(ConnectionError::ApplicationClosed(ref close)) if &close.reason[..] == b"left"
        );
    let _ = events.send(HostEvent::Left {
        client_id,
        on_purpose,
    });
    conn.close(0u32.into(), b"left");
    result
}

// A guest downloading map files: one stream per file
async fn serve_asset_requests(conn: Connection, shared: Arc<HostShared>) {
    let limit = Arc::new(Semaphore::new(FILE_STREAMS_PER_PEER));
    while let Ok((mut send, mut recv)) = conn.accept_bi().await {
        let Ok(permit) = limit.clone().acquire_owned().await else {
            return;
        };
        let shared = shared.clone();
        tauri::async_runtime::spawn(async move {
            let _permit = permit;
            match transfer::read_request(&mut recv).await {
                Ok(FileRequest::Fetch { asset_id }) => {
                    let file = lock(&shared.manifest).file_for(asset_id);
                    match file {
                        Some((path, entry)) => {
                            if let Err(e) = transfer::send_file(&mut send, &path, entry.size).await
                            {
                                eprintln!("[collab] could not send {}: {e}", entry.path);
                            }
                        }
                        None => transfer::send_rejection(&mut send, "Unknown file").await,
                    }
                }
                Ok(_) => transfer::send_rejection(&mut send, "Not available").await,
                Err(_) => return,
            }
            let _ = send.finish();
        });
    }
}

// Messages kept aside while the welcome is written; a guest with more than
// this waiting counts as too slow
const WELCOME_BACKLOG_MAX: usize = 4 * GUEST_QUEUE;

fn is_presence_message(text: &str) -> bool {
    text.starts_with(r#"{"type":"presence""#)
}

async fn write_guest(
    mut send: SendStream,
    welcome: String,
    mut outbound: mpsc::Receiver<Arc<str>>,
    conn: Connection,
) {
    // The welcome goes first. What is broadcast meanwhile is taken off the
    // queue (cursor updates are dropped) and sent right after it, in order.
    let mut held: VecDeque<Arc<str>> = VecDeque::new();
    let mut dropped_meanwhile = false;
    {
        let write = timeout(WELCOME_TIMEOUT, wire::write_frame(&mut send, &welcome));
        tokio::pin!(write);
        loop {
            tokio::select! {
                result = &mut write => {
                    if !matches!(result, Ok(Ok(()))) {
                        conn.close(0u32.into(), TOO_SLOW);
                        return;
                    }
                    break;
                }
                message = outbound.recv(), if !dropped_meanwhile => match message {
                    Some(text) => {
                        if is_presence_message(&text) {
                            continue;
                        }
                        held.push_back(text);
                        if held.len() > WELCOME_BACKLOG_MAX {
                            conn.close(0u32.into(), TOO_SLOW);
                            return;
                        }
                    }
                    // The host dropped this guest meanwhile: finish below
                    None => dropped_meanwhile = true,
                },
            }
        }
    }
    drop(welcome);
    for text in held {
        if wire::write_frame(&mut send, &text).await.is_err() {
            return;
        }
    }
    while let Some(text) = outbound.recv().await {
        if wire::write_frame(&mut send, &text).await.is_err() {
            return;
        }
    }
    // The host dropped this guest (session ended, or too slow): finish the
    // stream so the guest reads what was queued, then close
    let _ = send.finish();
    let _ = timeout(CLOSE_TIMEOUT, conn.closed()).await;
    conn.close(0u32.into(), b"closed");
}

// --- Guest ---

// Progress of the map files the frontend asked for (sent on its asset Channel)
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum AssetEvent<'a> {
    #[serde(rename_all = "camelCase")]
    Progress {
        asset_id: u64,
        received: u64,
        total: u64,
    },
    #[serde(rename_all = "camelCase")]
    Done { asset_id: u64, path: &'a str },
    #[serde(rename_all = "camelCase")]
    Failed { asset_id: u64, reason: &'a str },
}

#[derive(Clone, PartialEq, Eq)]
enum DownloadState {
    InFlight,
    // The hash of the file now in the session folder
    Done(String),
}

struct GuestShared {
    manifest: Mutex<HashMap<u64, AssetEntry>>,
    downloads: Mutex<HashMap<u64, DownloadState>>,
    session_dir: PathBuf,
    cache_dir: PathBuf,
    events: Channel<String>,
    limit: Arc<Semaphore>,
    // Files this guest offered to the host: offer id -> (path, size)
    offers: Mutex<HashMap<u64, (PathBuf, u64)>>,
    next_offer_id: AtomicU64,
}

impl GuestShared {
    fn emit(&self, event: &AssetEvent) {
        if let Ok(text) = serde_json::to_string(event) {
            let _ = self.events.send(text);
        }
    }

    fn learn(&self, entries: Vec<AssetEntry>) {
        let mut manifest = lock(&self.manifest);
        for entry in entries {
            if assets::is_valid_entry(&entry) {
                manifest.insert(entry.id, entry);
            } else {
                eprintln!("[collab] ignored an invalid file entry from the host");
            }
        }
    }
}

#[derive(Clone)]
pub struct GuestSession {
    outbound: mpsc::UnboundedSender<String>,
    endpoint: Endpoint,
    conn: Connection,
    shared: Arc<GuestShared>,
}

pub struct GuestConfig {
    pub session_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub asset_events: Channel<String>,
    // This Hiro's identity (identity.rs) and the profile it shows
    pub key: SecretKey,
    pub profile: Profile,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferSent {
    pub offer_id: u64,
    pub file_name: String,
    pub size: u64,
    pub hash: String,
}

// Why a join failed, as the frontend gets it: the text to show and, when
// the host refused, its code (wire::Refusal)
#[derive(Debug, Serialize)]
pub struct JoinFailure {
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl From<String> for JoinFailure {
    fn from(message: String) -> Self {
        JoinFailure {
            message,
            code: None,
        }
    }
}

impl From<wire::Refusal> for JoinFailure {
    fn from(refusal: wire::Refusal) -> Self {
        JoinFailure {
            message: refusal.reason,
            code: refusal.code,
        }
    }
}

pub const JOIN_CANCELLED: &str = "Joining was cancelled";

// `cancel` fires when the guest gives up (collab_leave), e.g. while it
// waits for the host to let it in
pub async fn join(
    invite: &str,
    frontend: Channel<String>,
    config: GuestConfig,
    cancel: oneshot::Receiver<()>,
) -> Result<GuestSession, JoinFailure> {
    let (secret, host) = wire::parse_invite(invite)?;
    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(config.key.clone())
        .bind()
        .await
        .map_err(|e| format!("Could not open the network endpoint: {e}"))?;
    let result = tokio::select! {
        result = connect_and_greet(&endpoint, host, &secret, &frontend, config) => result,
        // A dropped sender is not a cancel (the pattern does not match)
        Ok(()) = cancel => Err(JOIN_CANCELLED.to_string().into()),
    };
    match result {
        Ok(session) => Ok(session),
        Err(e) => {
            let _ = timeout(CLOSE_TIMEOUT, endpoint.close()).await;
            Err(e)
        }
    }
}

#[derive(Deserialize)]
struct WelcomeAssets {
    welcome: WelcomeAssetList,
}

#[derive(Deserialize)]
struct WelcomeAssetList {
    #[serde(default)]
    assets: Vec<AssetEntry>,
}

#[derive(Deserialize)]
struct AssetsChanged {
    entries: Vec<AssetEntry>,
}

// The host's next handshake frame (a welcome, a wait or a rejection)
async fn read_host_reply(recv: &mut RecvStream) -> Result<String, String> {
    timeout(WELCOME_TIMEOUT, wire::read_frame(recv, MAX_WELCOME_BYTES))
        .await
        .map_err(|_| "The host did not answer in time".to_string())?
        .map_err(|e| format!("Connection to the host failed: {e}"))?
        .ok_or_else(|| "The host closed the connection".to_string())
}

async fn connect_and_greet(
    endpoint: &Endpoint,
    host: EndpointId,
    secret: &str,
    frontend: &Channel<String>,
    config: GuestConfig,
) -> Result<GuestSession, JoinFailure> {
    // Only the id: n0's address lookup finds where the host is
    let addr = EndpointAddr::new(host);
    let conn = timeout(CONNECT_TIMEOUT, endpoint.connect(addr, ALPN))
        .await
        .map_err(|_| "Could not reach the host (timed out)".to_string())?
        .map_err(|e| format!("Could not reach the host: {e}"))?;
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
    let _ = send.set_priority(MESSAGE_STREAM_PRIORITY);
    let profile = wire::clean_profile(config.profile);
    wire::write_frame(
        &mut send,
        &wire::hello_message(
            PROTOCOL_VERSION,
            wire::APP_VERSION,
            secret,
            identity::instance_id(),
            &profile,
        ),
    )
    .await
    .map_err(|e| e.to_string())?;
    let mut first = read_host_reply(&mut recv).await?;
    if wire::check_host_reply(&first)? == wire::HostReply::Pending {
        // The frontend shows "waiting for the host" until the answer
        frontend
            .send(r#"{"type":"joinPending"}"#.to_string())
            .map_err(|e| e.to_string())?;
        first = read_host_reply(&mut recv).await?;
        if wire::check_host_reply(&first)? != wire::HostReply::Welcome {
            return Err("The host sent an unexpected reply".to_string().into());
        }
    }

    let shared = Arc::new(GuestShared {
        manifest: Mutex::new(HashMap::new()),
        downloads: Mutex::new(HashMap::new()),
        session_dir: config.session_dir,
        cache_dir: config.cache_dir,
        events: config.asset_events,
        limit: Arc::new(Semaphore::new(FILE_STREAMS_PER_PEER)),
        offers: Mutex::new(HashMap::new()),
        next_offer_id: AtomicU64::new(1),
    });
    if let Ok(parsed) = serde_json::from_str::<WelcomeAssets>(&first) {
        shared.learn(parsed.welcome.assets);
    }
    // The welcome goes first, the reader only starts after it
    frontend.send(first).map_err(|e| e.to_string())?;

    let (outbound, rx) = mpsc::unbounded_channel();
    tauri::async_runtime::spawn(read_host(recv, frontend.clone(), shared.clone()));
    tauri::async_runtime::spawn(write_host(send, rx));
    tauri::async_runtime::spawn(serve_offer_requests(conn.clone(), shared.clone()));
    Ok(GuestSession {
        outbound,
        endpoint: endpoint.clone(),
        conn,
        shared,
    })
}

async fn read_host(mut recv: RecvStream, frontend: Channel<String>, shared: Arc<GuestShared>) {
    let closed = loop {
        match wire::read_frame(&mut recv, MAX_MESSAGE_BYTES).await {
            Ok(Some(text)) => {
                if text.starts_with(r#"{"type":"assetsChanged""#) {
                    if let Ok(changed) = serde_json::from_str::<AssetsChanged>(&text) {
                        shared.learn(changed.entries);
                    }
                }
                if frontend.send(text).is_err() {
                    return;
                }
            }
            Ok(None) => break sequencer::session_closed_message(HOST_ENDED),
            Err(e) => {
                break sequencer::session_lost_message(&format!(
                    "Connection to the host was lost ({e})"
                ));
            }
        }
    };
    let _ = frontend.send(closed);
}

async fn write_host(mut send: SendStream, mut rx: mpsc::UnboundedReceiver<String>) {
    while let Some(text) = rx.recv().await {
        if wire::write_frame(&mut send, &text).await.is_err() {
            return;
        }
    }
    let _ = send.finish();
}

// The host downloading a file this guest offered
async fn serve_offer_requests(conn: Connection, shared: Arc<GuestShared>) {
    while let Ok((mut send, mut recv)) = conn.accept_bi().await {
        let shared = shared.clone();
        tauri::async_runtime::spawn(async move {
            match transfer::read_request(&mut recv).await {
                Ok(FileRequest::FetchOffer { offer_id }) => {
                    let offered = lock(&shared.offers).get(&offer_id).cloned();
                    match offered {
                        Some((path, size)) => {
                            if let Err(e) = transfer::send_file(&mut send, &path, size).await {
                                eprintln!("[collab] could not upload {}: {e}", path.display());
                            }
                        }
                        None => transfer::send_rejection(&mut send, "Unknown upload").await,
                    }
                }
                Ok(_) => transfer::send_rejection(&mut send, "Not available").await,
                Err(_) => return,
            }
            let _ = send.finish();
        });
    }
}

// The cached copy of `entry`, downloading it when needed
async fn fetch_into_cache(
    conn: &Connection,
    shared: &GuestShared,
    entry: &AssetEntry,
) -> Result<PathBuf, String> {
    if let Some(path) = assets::cached_file(&shared.cache_dir, &entry.hash, entry.size) {
        return Ok(path);
    }
    tokio::fs::create_dir_all(&shared.cache_dir)
        .await
        .map_err(|e| e.to_string())?;
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| format!("Could not reach the host: {e}"))?;
    let part = shared
        .cache_dir
        .join(format!("{}-{}.part", entry.hash, entry.id));
    let id = entry.id;
    let total = entry.size;
    transfer::receive_file(
        &mut send,
        &mut recv,
        FileRequest::Fetch { asset_id: id },
        entry.size,
        &entry.hash,
        &part,
        |received| {
            shared.emit(&AssetEvent::Progress {
                asset_id: id,
                received,
                total,
            })
        },
    )
    .await?;
    let _ = send.finish();
    let dest = assets::cache_path(&shared.cache_dir, &entry.hash);
    if tokio::fs::rename(&part, &dest).await.is_err() {
        // Another download of the same content got there first
        let _ = tokio::fs::remove_file(&part).await;
    }
    Ok(dest)
}

async fn download_one(conn: Connection, shared: Arc<GuestShared>, entry: AssetEntry) {
    let Ok(_permit) = shared.limit.clone().acquire_owned().await else {
        return;
    };
    let target = assets::join_rel(&shared.session_dir, &entry.path);
    let mut reason = String::new();
    // One retry: a relay hiccup should not need the mapper to ask again
    for _ in 0..2 {
        let cached = match fetch_into_cache(&conn, &shared, &entry).await {
            Ok(path) => path,
            Err(e) => {
                reason = e;
                continue;
            }
        };
        let place_target = target.clone();
        let placed = tauri::async_runtime::spawn_blocking(move || {
            assets::place_file(&cached, &place_target)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r.map_err(|e| e.to_string()));
        match placed {
            Ok(()) => {
                lock(&shared.downloads).insert(entry.id, DownloadState::Done(entry.hash.clone()));
                let path = target.to_string_lossy().to_string();
                shared.emit(&AssetEvent::Done {
                    asset_id: entry.id,
                    path: &path,
                });
                return;
            }
            Err(e) => {
                reason = format!("Could not write the file: {e}");
                break;
            }
        }
    }
    lock(&shared.downloads).remove(&entry.id);
    shared.emit(&AssetEvent::Failed {
        asset_id: entry.id,
        reason: &reason,
    });
}

impl GuestSession {
    pub fn send(&self, text: String) -> Result<(), String> {
        if text.len() > MAX_MESSAGE_BYTES {
            return Err("Collab message is too large".to_string());
        }
        self.outbound
            .send(text)
            .map_err(|_| "The collab session has ended".to_string())
    }

    // Starts downloading map files by manifest id (progress goes to the
    // asset Channel; files already downloaded are reported done again)
    pub fn download(&self, ids: Vec<u64>) {
        for id in ids {
            let entry = lock(&self.shared.manifest).get(&id).cloned();
            let Some(entry) = entry else {
                self.shared.emit(&AssetEvent::Failed {
                    asset_id: id,
                    reason: "The host does not share that file",
                });
                continue;
            };
            {
                let mut downloads = lock(&self.shared.downloads);
                match downloads.get(&id) {
                    Some(DownloadState::InFlight) => continue,
                    Some(DownloadState::Done(hash)) if *hash == entry.hash => {
                        let target = assets::join_rel(&self.shared.session_dir, &entry.path);
                        if target.is_file() {
                            let path = target.to_string_lossy().to_string();
                            self.shared.emit(&AssetEvent::Done {
                                asset_id: id,
                                path: &path,
                            });
                            continue;
                        }
                    }
                    _ => {}
                }
                downloads.insert(id, DownloadState::InFlight);
            }
            tauri::async_runtime::spawn(download_one(
                self.conn.clone(),
                self.shared.clone(),
                entry,
            ));
        }
    }

    // Offers a background or hitsound to the host. The file also goes into
    // the cache, so it is not downloaded back once the host takes it.
    pub async fn offer_asset(
        &self,
        path: PathBuf,
        kind: AssetKind,
        preview: Option<String>,
    ) -> Result<OfferSent, String> {
        if !kind.is_uploadable() {
            return Err("Only backgrounds and hitsounds can be uploaded".to_string());
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(assets::clean_file_name)
            .ok_or_else(|| "That file name cannot be shared".to_string())?;
        let ext = file_name.rsplit('.').next().unwrap_or("");
        if !kind.allows_extension(ext) {
            return Err("That file type cannot be shared".to_string());
        }
        let preview = preview.filter(|p| is_valid_preview(p));
        let cache_dir = self.shared.cache_dir.clone();
        let hash_path = path.clone();
        let (size, hash) = tauri::async_runtime::spawn_blocking(move || {
            let meta = std::fs::metadata(&hash_path).map_err(|e| e.to_string())?;
            if meta.len() > kind.max_bytes() {
                return Err(format!(
                    "The file is too large (limit {} MB)",
                    kind.max_bytes() / (1024 * 1024)
                ));
            }
            let (size, hash) = assets::hash_file(&hash_path).map_err(|e| e.to_string())?;
            let _ = assets::store_in_cache(&cache_dir, &hash_path, &hash, size);
            Ok((size, hash))
        })
        .await
        .map_err(|e| e.to_string())??;
        if size > kind.max_bytes() {
            return Err("The file is too large".to_string());
        }
        let offer_id = self.shared.next_offer_id.fetch_add(1, Ordering::Relaxed);
        lock(&self.shared.offers).insert(offer_id, (path, size));
        let message = OfferIn {
            kind: "offerAsset".to_string(),
            offer_id,
            asset_kind: kind,
            file_name: file_name.clone(),
            size,
            hash: hash.clone(),
            preview,
        };
        let text = serde_json::to_string(&message).map_err(|e| e.to_string())?;
        if let Err(e) = self.send(text) {
            lock(&self.shared.offers).remove(&offer_id);
            return Err(e);
        }
        Ok(OfferSent {
            offer_id,
            file_name,
            size,
            hash,
        })
    }

    pub fn session_dir(&self) -> &Path {
        &self.shared.session_dir
    }

    pub async fn close(self) {
        drop(self.outbound);
        self.conn.close(0u32.into(), b"left");
        let _ = timeout(CLOSE_TIMEOUT, self.endpoint.close()).await;
    }
}

#[cfg(test)]
mod offer_tests {
    use super::*;

    fn offer(kind: AssetKind, name: &str, size: u64, preview: Option<&str>) -> OfferIn {
        OfferIn {
            kind: "offerAsset".to_string(),
            offer_id: 1,
            asset_kind: kind,
            file_name: name.to_string(),
            size,
            hash: "c".repeat(64),
            preview: preview.map(str::to_string),
        }
    }

    #[test]
    fn accepts_only_small_backgrounds_and_samples() {
        assert!(is_valid_offer(&offer(AssetKind::Background, "bg.png", 10, None)));
        assert!(is_valid_offer(&offer(
            AssetKind::Background,
            "bg.jpg",
            10,
            Some("data:image/jpeg;base64,AAAA")
        )));
        assert!(is_valid_offer(&offer(AssetKind::Sample, "clap.wav", 10, None)));
        assert!(!is_valid_offer(&offer(AssetKind::Audio, "song.mp3", 10, None)));
        assert!(!is_valid_offer(&offer(AssetKind::Video, "v.mp4", 10, None)));
        assert!(!is_valid_offer(&offer(AssetKind::Sample, "clap.exe", 10, None)));
        assert!(!is_valid_offer(&offer(AssetKind::Sample, "a/clap.wav", 10, None)));
        assert!(!is_valid_offer(&offer(
            AssetKind::Sample,
            "clap.wav",
            assets::MAX_SAMPLE_BYTES + 1,
            None
        )));
        assert!(!is_valid_offer(&offer(
            AssetKind::Background,
            "bg.png",
            10,
            Some("javascript:alert(1)")
        )));
    }

    #[test]
    fn offers_serialize_like_the_host_reads_them() {
        let text = serde_json::to_string(&offer(AssetKind::Sample, "clap.wav", 3, None)).unwrap();
        assert_eq!(message_type(&text).as_deref(), Some("offerAsset"));
        let back: OfferIn = serde_json::from_str(&text).unwrap();
        assert_eq!(back.file_name, "clap.wav");
        assert_eq!(back.asset_kind, AssetKind::Sample);
    }
}

// These open real sockets and contact n0's relays, so they do not run with
// the normal suite: `cargo test collab::net -- --ignored`
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tauri::ipc::InvokeResponseBody;

    type Inbox = Arc<Mutex<Vec<String>>>;

    fn collector() -> (Channel<String>, Inbox) {
        let inbox: Inbox = Arc::new(Mutex::new(Vec::new()));
        let sink = inbox.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                if let Ok(text) = serde_json::from_str::<String>(&json) {
                    sink.lock().unwrap().push(text);
                }
            }
            Ok(())
        });
        (channel, inbox)
    }

    async fn wait_for(inbox: &Inbox, needle: &str) -> bool {
        for _ in 0..200 {
            if inbox.lock().unwrap().iter().any(|m| m.contains(needle)) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        false
    }

    fn snapshot() -> Box<RawValue> {
        RawValue::from_string(r#"{"keyCount":4,"metadata":{},"notes":[]}"#.to_string()).unwrap()
    }

    fn mapper(uid: &str) -> Member {
        Member {
            uid: Arc::from(uid),
            profile: profile(uid),
            instance: Arc::from("run"),
            app_version: Arc::from(wire::APP_VERSION),
            role: Role::Editor,
        }
    }

    // A host without a network endpoint, to check its admission rules
    fn admission_state(admission: Admission) -> HostState {
        // One folder per state: tests run in parallel
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = temp_dir(&format!("admission_{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        let (frontend, _) = collector();
        let mut state = HostState {
            sequencer: Sequencer::new(snapshot(), 1, SessionInfo::default(), mapper("host")),
            secret: "current".to_string(),
            old_secrets: vec!["old".to_string()],
            guests: HashMap::new(),
            frontend,
            shared: Arc::new(HostShared {
                manifest: Mutex::new(HostManifest::new(&root).unwrap()),
                conns: Mutex::new(HashMap::new()),
                offers: Mutex::new(HashMap::new()),
                incoming_dir: root.join("incoming"),
                next_request_id: AtomicU64::new(1),
            }),
            admission: Admission::default(),
            whitelist: HashSet::new(),
            admitted: HashMap::new(),
            kicked: HashSet::new(),
            blocked: HashSet::new(),
            pending: HashMap::new(),
            away: HashMap::new(),
            held: None,
        };
        state.set_admission(admission);
        state
    }

    // Submits one batch from the host, sequenced `age_ms` ago
    fn host_batch(state: &mut HostState, batch_id: u64, age_ms: u64) {
        let host = state.sequencer.host_id();
        let text = format!(r#"{{"type":"submit","batchId":{batch_id},"ops":[]}}"#);
        let now = sequencer::now_ms().saturating_sub(age_ms);
        state.sequencer.handle_at(host, &text, now).unwrap();
    }

    #[test]
    fn checkpoints_wait_for_mappers_who_lost_the_connection() {
        let mut state = admission_state(Admission::default());
        host_batch(&mut state, 1, 60_000);
        host_batch(&mut state, 2, 60_000);

        // Someone admitted lost the connection: the checkpoint waits
        state.away.insert(Arc::from("bo"), Instant::now());
        state.checkpoint(2, snapshot());
        assert!(state.held.is_some());
        assert_eq!(state.sequencer.log_len(), 2);

        // Back (or the grace time passed): it applies
        state.away.clear();
        state.apply_held_checkpoint();
        assert!(state.held.is_none());
        assert_eq!(state.sequencer.log_len(), 0);

        // A grace time that ran out frees it too
        host_batch(&mut state, 3, 60_000);
        let long_ago = Instant::now()
            .checked_sub(AWAY_GRACE + Duration::from_secs(1))
            .unwrap();
        state.away.insert(Arc::from("bo"), long_ago);
        state.checkpoint(3, snapshot());
        assert!(state.held.is_none());
        assert!(state.away.is_empty());
    }

    #[test]
    fn checkpoints_wait_until_a_dropped_connection_would_be_noticed() {
        let mut state = admission_state(Admission::default());
        host_batch(&mut state, 1, 60_000);
        host_batch(&mut state, 2, 1_000);
        // Batch 2 is too recent: someone may have dropped unnoticed before it
        state.checkpoint(2, snapshot());
        assert!(state.held.is_some());
        assert_eq!(state.sequencer.log_len(), 2);
        // A newer one replaces it, an older one applies at once
        state.checkpoint(1, snapshot());
        assert!(state.held.is_none());
        assert_eq!(state.sequencer.log_len(), 1);
    }

    #[test]
    fn a_protocol_mismatch_says_who_has_to_update() {
        let host = wire::display_version(wire::APP_VERSION);
        assert!(version_mismatch(1, "").contains(&format!("Hiro {host}: update Hiro")));
        assert!(version_mismatch(1, "0.9.0").contains("you use Hiro 0.9: update Hiro"));
        assert!(version_mismatch(99, "99.0.0").contains("the host has to update"));
        assert!(version_mismatch(99, wire::APP_VERSION).contains("collab protocol"));
        assert_eq!(refusal_code(SAME_ID_IN_SESSION), Some(wire::CODE_SAME_ID_IN_SESSION));
        assert_eq!(refusal_code(BLOCKED), None);
    }

    #[test]
    fn admission_follows_the_policy_in_order() {
        let ask = Admission {
            policy: JoinPolicy::Ask,
            whitelist: vec!["friend".to_string()],
            ..Admission::default()
        };
        let mut state = admission_state(ask.clone());
        let p = PROTOCOL_VERSION;
        assert_eq!(state.admit(p, "current", &mapper("new")), Admit::Ask);
        assert_eq!(state.admit(p, "current", &mapper("friend")), Admit::Now);
        assert!(matches!(state.admit(p, "wrong", &mapper("new")), Admit::Refuse(_)));
        assert!(matches!(state.admit(p - 1, "current", &mapper("new")), Admit::Refuse(_)));
        // The host's own identity, copied
        assert!(matches!(state.admit(p, "current", &mapper("host")), Admit::Refuse(_)));
        // A replaced invite only lets back in those already let in
        assert!(matches!(state.admit(p, "old", &mapper("new")), Admit::Refuse(_)));
        state.admitted.insert("back".to_string(), Role::Viewer);
        assert_eq!(state.admit(p, "old", &mapper("back")), Admit::Now);
        // Locked: nobody new, but those already let in still rejoin
        state.set_admission(Admission {
            locked: true,
            ..ask.clone()
        });
        assert_eq!(state.admit(p, "current", &mapper("back")), Admit::Now);
        assert!(matches!(state.admit(p, "current", &mapper("friend")), Admit::Refuse(_)));
        // Whitelist only
        state.set_admission(Admission {
            policy: JoinPolicy::WhitelistOnly,
            ..ask.clone()
        });
        assert_eq!(state.admit(p, "current", &mapper("friend")), Admit::Now);
        assert!(matches!(state.admit(p, "current", &mapper("new")), Admit::Refuse(_)));
        // Open, but blocked mappers stay out
        state.set_admission(Admission {
            policy: JoinPolicy::Open,
            ..ask
        });
        assert_eq!(state.admit(p, "current", &mapper("new")), Admit::Now);
        state.blocked.insert("new".to_string());
        assert!(matches!(state.admit(p, "current", &mapper("new")), Admit::Refuse(_)));
    }

    #[test]
    fn join_requests_wait_for_the_host() {
        let mut state = admission_state(Admission::default());
        let (asked_tx, mut asked) = oneshot::channel();
        let (reply, mut answer) = oneshot::channel();
        state.handle_join(PROTOCOL_VERSION, "current", mapper("new"), 7, asked_tx, reply);
        assert!(asked.try_recv().is_ok());
        assert!(answer.try_recv().is_err());
        assert!(state.pending.contains_key(&7));
        // Accepted with "always allow": seated, remembered and whitelisted
        state.answer_join(7, true, true);
        let joined = answer.try_recv().unwrap().unwrap();
        assert_eq!(joined.client_id, 2);
        assert!(state.whitelist.contains("new"));
        assert_eq!(state.admitted.get("new"), Some(&Role::Editor));
        // Declined, and gone while waiting
        for (id, accept) in [(8, false), (9, true)] {
            let (asked_tx, _asked) = oneshot::channel();
            let (reply, mut answer) = oneshot::channel();
            state.handle_join(PROTOCOL_VERSION, "current", mapper(&format!("m{id}")), id, asked_tx, reply);
            if accept {
                state.join_gone(id, NO_ANSWER);
                assert_eq!(answer.try_recv().unwrap().err().as_deref(), Some(NO_ANSWER));
            } else {
                state.answer_join(id, false, false);
                assert_eq!(answer.try_recv().unwrap().err().as_deref(), Some(DECLINED));
            }
        }
        assert!(state.pending.is_empty());
    }

    #[test]
    fn newcomers_get_the_default_role_and_kicks_can_block() {
        let mut state = admission_state(Admission {
            policy: JoinPolicy::Open,
            default_role: Role::Viewer,
            ..Admission::default()
        });
        let (asked_tx, _asked) = oneshot::channel();
        let (reply, mut answer) = oneshot::channel();
        state.handle_join(PROTOCOL_VERSION, "current", mapper("v"), 1, asked_tx, reply);
        let joined = answer.try_recv().unwrap().unwrap();
        assert_eq!(state.sequencer.role_of(joined.client_id), Some(Role::Viewer));
        state.kick(joined.client_id, true);
        assert!(!state.guests.contains_key(&joined.client_id));
        assert!(state.blocked.contains("v"));
        assert!(!state.admitted.contains_key("v"));
        assert_eq!(
            state.admit(PROTOCOL_VERSION, "current", &mapper("v")),
            Admit::Refuse(BLOCKED.to_string())
        );
    }

    #[test]
    fn kicked_mappers_must_ask_to_get_back_in() {
        let mut state = admission_state(Admission {
            policy: JoinPolicy::Open,
            whitelist: vec!["k".to_string()],
            ..Admission::default()
        });
        let p = PROTOCOL_VERSION;
        let (asked_tx, _asked) = oneshot::channel();
        let (reply, mut answer) = oneshot::channel();
        state.handle_join(p, "current", mapper("k"), 1, asked_tx, reply);
        let joined = answer.try_recv().unwrap().unwrap();
        state.kick(joined.client_id, false);
        assert!(!state.blocked.contains("k"));
        // Open and whitelisted, but kicked: the host is asked
        assert_eq!(state.admit(p, "current", &mapper("k")), Admit::Ask);
        // Whitelist only still lets a listed mapper ask
        state.set_admission(Admission {
            policy: JoinPolicy::WhitelistOnly,
            whitelist: vec!["k".to_string()],
            ..Admission::default()
        });
        assert_eq!(state.admit(p, "current", &mapper("k")), Admit::Ask);
        // Let back in: rejoins go straight in again
        let (asked_tx, _asked) = oneshot::channel();
        let (reply, mut answer) = oneshot::channel();
        state.handle_join(p, "current", mapper("k"), 2, asked_tx, reply);
        state.answer_join(2, true, false);
        assert!(answer.try_recv().unwrap().is_ok());
        assert_eq!(state.admit(p, "current", &mapper("k")), Admit::Now);
        // Unblocking a kicked & blocked mapper still makes them ask
        state.kicked.clear();
        state.blocked.insert("b".to_string());
        state.kicked.insert("b".to_string());
        state.blocked.remove("b");
        state.set_admission(Admission {
            policy: JoinPolicy::Open,
            ..Admission::default()
        });
        assert_eq!(state.admit(p, "current", &mapper("b")), Admit::Ask);
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hiro_collab_net_{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn profile(name: &str) -> Profile {
        Profile {
            name: name.to_string(),
            avatar: None,
            color: None,
        }
    }

    fn host_config(root: &Path, assets: Vec<AssetSpec>) -> HostConfig {
        HostConfig {
            snapshot: snapshot(),
            id_floor: 1,
            info: SessionInfo::default(),
            key: SecretKey::generate(),
            profile: profile("Host"),
            map_dir: root.join("map"),
            assets,
            incoming_dir: root.join("incoming"),
            admission: Admission {
                policy: JoinPolicy::Open,
                ..Admission::default()
            },
        }
    }

    fn guest_config(root: &Path, events: Channel<String>) -> GuestConfig {
        guest_config_with(root, events, SecretKey::generate())
    }

    fn guest_config_with(root: &Path, events: Channel<String>, key: SecretKey) -> GuestConfig {
        GuestConfig {
            session_dir: root.join("session"),
            cache_dir: root.join("cache"),
            asset_events: events,
            key,
            profile: profile("Guest"),
        }
    }

    #[tokio::test]
    #[ignore]
    async fn host_and_guest_exchange_batches_and_files() {
        let root = temp_dir("exchange");
        std::fs::create_dir_all(root.join("map")).unwrap();
        std::fs::write(root.join("map/audio.mp3"), b"song bytes").unwrap();
        let (host_channel, host_inbox) = collector();
        let started = start_host(
            host_config(
                &root,
                vec![AssetSpec {
                    path: "audio.mp3".to_string(),
                    kind: AssetKind::Audio,
                }],
            ),
            host_channel,
        )
        .await
        .unwrap();
        let (guest_channel, guest_inbox) = collector();
        let (asset_channel, asset_inbox) = collector();
        let guest = join(
            &started.invite,
            guest_channel,
            guest_config(&root, asset_channel),
            oneshot::channel().1,
        )
        .await
        .unwrap();

        assert!(started.invite.len() <= 70, "invite: {}", started.invite);
        assert!(guest_inbox.lock().unwrap()[0].starts_with(r#"{"type":"welcome""#));
        assert!(guest_inbox.lock().unwrap()[0].contains(r#""path":"audio.mp3""#));
        assert!(guest_inbox.lock().unwrap()[0].contains(r#""name":"Host""#));
        assert!(wait_for(&host_inbox, r#""type":"peerJoined""#).await);
        assert!(wait_for(&host_inbox, r#""name":"Guest""#).await);

        // Presence goes to the others, not back to the sender
        guest
            .send(r#"{"type":"presence","cursor":{"time":10,"x":1.5}}"#.to_string())
            .unwrap();
        assert!(wait_for(&host_inbox, r#""type":"presence""#).await);

        let ops = r#"[{"kind":"noteRemove","id":3}]"#;
        guest
            .send(format!(r#"{{"type":"submit","batchId":1,"ops":{ops}}}"#))
            .unwrap();
        assert!(wait_for(&host_inbox, ops).await);
        assert!(wait_for(&guest_inbox, r#""seq":1"#).await);

        guest.download(vec![1]);
        assert!(wait_for(&asset_inbox, r#""type":"done""#).await);
        assert_eq!(
            std::fs::read(root.join("session/audio.mp3")).unwrap(),
            b"song bytes"
        );

        // A file shared later reaches the guest as assetsChanged
        std::fs::write(root.join("map/bg.png"), b"png").unwrap();
        started
            .session
            .share_assets(vec![AssetSpec {
                path: "bg.png".to_string(),
                kind: AssetKind::Background,
            }])
            .await;
        assert!(wait_for(&guest_inbox, r#""type":"assetsChanged""#).await);

        // The guest offers a sample and the host downloads it
        std::fs::write(root.join("clap.wav"), b"clap").unwrap();
        let sent = guest
            .offer_asset(root.join("clap.wav"), AssetKind::Sample, None)
            .await
            .unwrap();
        assert!(wait_for(&host_inbox, r#""type":"assetOffer""#).await);
        let fetched = started.session.fetch_offer(2, sent.offer_id).await.unwrap();
        assert_eq!(std::fs::read(fetched).unwrap(), b"clap");
        started
            .session
            .answer_offer(2, sent.offer_id, true, Some("clap.wav"), None)
            .unwrap();
        assert!(wait_for(&guest_inbox, r#""type":"offerAnswered""#).await);

        started.session.close().await;
        assert!(wait_for(&guest_inbox, r#""type":"sessionClosed""#).await);
        guest.close().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    #[ignore]
    async fn wrong_secret_is_rejected() {
        let root = temp_dir("secret");
        std::fs::create_dir_all(root.join("map")).unwrap();
        let (host_channel, _host_inbox) = collector();
        let started = start_host(host_config(&root, Vec::new()), host_channel)
            .await
            .unwrap();
        // Same host, another secret
        let (_, host) = wire::parse_invite(&started.invite).unwrap();
        let invite = wire::encode_invite(&"0".repeat(24), host);
        let (guest_channel, _guest_inbox) = collector();
        let (asset_channel, _asset_inbox) = collector();
        let err = join(&invite, guest_channel, guest_config(&root, asset_channel), oneshot::channel().1)
            .await
            .err()
            .unwrap();
        assert!(err.message.contains("not valid"), "unexpected error: {}", err.message);
        assert_eq!(err.code, None);
        started.session.close().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    #[ignore]
    async fn a_rejoining_mapper_replaces_its_old_connection() {
        let root = temp_dir("rejoin");
        std::fs::create_dir_all(root.join("map")).unwrap();
        let (host_channel, host_inbox) = collector();
        let started = start_host(host_config(&root, Vec::new()), host_channel)
            .await
            .unwrap();
        let key = SecretKey::generate();
        let (first_channel, _first_inbox) = collector();
        let (first_assets, _) = collector();
        let first = join(
            &started.invite,
            first_channel,
            guest_config_with(&root, first_assets, key.clone()),
            oneshot::channel().1,
        )
        .await
        .unwrap();
        assert!(wait_for(&host_inbox, r#""type":"peerJoined""#).await);
        // Same identity again while the first connection is still open
        let (second_channel, second_inbox) = collector();
        let (second_assets, _) = collector();
        let second = join(
            &started.invite,
            second_channel,
            guest_config_with(&root, second_assets, key),
            oneshot::channel().1,
        )
        .await
        .unwrap();
        assert!(wait_for(&host_inbox, r#""replaced":true"#).await);
        // Only the host and the new connection are listed
        let welcome = second_inbox.lock().unwrap()[0].clone();
        assert_eq!(welcome.matches(r#""uid""#).count(), 2, "{welcome}");
        first.close().await;
        second.close().await;
        started.session.close().await;
        let _ = std::fs::remove_dir_all(&root);
    }
}
