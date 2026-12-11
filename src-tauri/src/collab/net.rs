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

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use iroh::endpoint::{Connection, Incoming, RecvStream, SendStream, presets};
use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio::time::timeout;

use super::assets::{
    self, AssetEntry, AssetKind, AssetSpec, HostManifest, MAX_PREVIEW_BYTES,
};
use super::identity;
use super::sequencer::{
    self, ClientId, IdBlock, MAX_MESSAGE_BYTES, Member, Outcome, PROTOCOL_VERSION, Sequencer,
    SessionInfo,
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
// A guest whose identity is a copy of the host's (a copied data folder)
const SAME_ID_AS_HOST: &str = "Your collab ID is the same as the host's (was a Hiro data folder copied?). Reset it in Options → General → Collab Profile, then join again.";
// Another Hiro with this guest's identity is in the session
const SAME_ID_IN_SESSION: &str = "Someone with your collab ID is already in this session. If you just restarted Hiro, try again in a few seconds; otherwise reset your collab ID in Options → General → Collab Profile.";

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
        reply: oneshot::Sender<Result<Joined, String>>,
    },
    FromGuest {
        client_id: ClientId,
        text: String,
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
        },
    );
    let host_id = sequencer.host_id();
    let id_blocks = sequencer.take_initial_blocks();

    let (events, rx) = mpsc::unbounded_channel();
    let state = HostState {
        sequencer,
        secret,
        guests: HashMap::new(),
        frontend,
        shared: shared.clone(),
    };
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
    guests: HashMap<ClientId, mpsc::Sender<Arc<str>>>,
    frontend: Channel<String>,
    shared: Arc<HostShared>,
}

impl HostState {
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
            self.drop_guest(id);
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
            self.drop_guest(id);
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
            self.drop_guest(client_id);
        }
    }

    fn drop_guest(&mut self, client_id: ClientId) {
        self.drop_guest_as(client_id, false);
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

    fn join(
        &mut self,
        protocol: u32,
        secret: &str,
        member: Member,
    ) -> Result<(ClientId, String), String> {
        if protocol != PROTOCOL_VERSION {
            return Err(format!(
                "This session needs another Hiro version (collab protocol {PROTOCOL_VERSION}, yours is {protocol})"
            ));
        }
        if !wire::same_secret(secret, &self.secret) {
            return Err("This invite is not valid for the session".to_string());
        }
        let host_uid = self
            .sequencer
            .member(self.sequencer.host_id())
            .map(|m| m.uid.clone());
        if host_uid.as_deref() == Some(&*member.uid) {
            return Err(SAME_ID_AS_HOST.to_string());
        }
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
        let (client_id, welcome) = self
            .sequencer
            .join(&assets, member)
            .map_err(|e| e.to_string())?;
        if welcome.len() > MAX_WELCOME_BYTES {
            self.sequencer.leave(client_id);
            return Err("The session is too large to join".to_string());
        }
        Ok((client_id, welcome))
    }

    fn handle(&mut self, from: ClientId, text: &str) {
        if from != self.sequencer.host_id()
            && message_type(text).as_deref() == Some("offerAsset")
        {
            self.handle_offer(from, text);
            return;
        }
        match self.sequencer.handle(from, text) {
            Ok(Outcome::Broadcast(message)) => self.broadcast(&message, None),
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
    while let Some(event) = rx.recv().await {
        match event {
            HostEvent::Join {
                protocol,
                secret,
                member,
                reply,
            } => match state.join(protocol, &secret, member) {
                Ok((client_id, welcome)) => {
                    let (tx, outbound) = mpsc::channel(GUEST_QUEUE);
                    let joined = Joined {
                        client_id,
                        welcome,
                        outbound,
                    };
                    if reply.send(Ok(joined)).is_ok() {
                        state.guests.insert(client_id, tx);
                        let message = state
                            .sequencer
                            .member(client_id)
                            .map(|m| sequencer::peer_joined_message(client_id, m));
                        if let Some(message) = message {
                            state.broadcast(&message, Some(client_id));
                        }
                    } else {
                        state.sequencer.leave(client_id);
                    }
                }
                Err(reason) => {
                    let _ = reply.send(Err(reason));
                }
            },
            HostEvent::FromGuest { client_id, text } => {
                if state.guests.contains_key(&client_id) {
                    state.handle(client_id, &text);
                }
            }
            HostEvent::FromHost { text } => {
                let host_id = state.sequencer.host_id();
                state.handle(host_id, &text);
            }
            HostEvent::Checkpoint { seq, snapshot } => {
                if let Err(e) = state.sequencer.checkpoint(seq, snapshot) {
                    eprintln!("[collab] checkpoint at {seq} dropped: {e}");
                }
            }
            HostEvent::AssetsChanged { entries } => {
                state.broadcast_guests(&sequencer::assets_changed_message(&entries));
            }
            HostEvent::ToGuest { client_id, text } => {
                if state.guests.contains_key(&client_id) {
                    state.send_to(client_id, text);
                }
            }
            HostEvent::Left { client_id } => state.drop_guest(client_id),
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
    let member = Member {
        uid: Arc::from(conn.remote_id().to_string().as_str()),
        profile: wire::clean_profile(hello.profile),
        instance: Arc::from(instance.as_str()),
    };

    let (reply, answer) = oneshot::channel();
    events
        .send(HostEvent::Join {
            protocol: hello.protocol,
            secret: hello.secret,
            member,
            reply,
        })
        .map_err(|_| HOST_ENDED.to_string())?;
    let joined = match answer.await {
        Ok(Ok(joined)) => joined,
        Ok(Err(reason)) => {
            let _ = wire::write_frame(&mut send, &wire::rejected_message(&reason)).await;
            let _ = send.finish();
            // Let the guest read the reason before the connection goes
            let _ = timeout(CLOSE_TIMEOUT, conn.closed()).await;
            return Err(reason);
        }
        Err(_) => return Err(HOST_ENDED.to_string()),
    };

    let client_id = joined.client_id;
    let _ = send.set_priority(MESSAGE_STREAM_PRIORITY);
    if let Err(e) = wire::write_frame(&mut send, &joined.welcome).await {
        let _ = events.send(HostEvent::Left { client_id });
        return Err(e.to_string());
    }
    drop(joined.welcome);
    lock(&shared.conns).insert(client_id, conn.clone());
    tauri::async_runtime::spawn(write_guest(send, joined.outbound, conn.clone()));
    tauri::async_runtime::spawn(serve_asset_requests(conn.clone(), shared.clone()));

    let result = loop {
        match wire::read_frame(&mut recv, MAX_MESSAGE_BYTES).await {
            Ok(Some(text)) => {
                if events
                    .send(HostEvent::FromGuest { client_id, text })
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
    let _ = events.send(HostEvent::Left { client_id });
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

async fn write_guest(
    mut send: SendStream,
    mut outbound: mpsc::Receiver<Arc<str>>,
    conn: Connection,
) {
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

pub async fn join(
    invite: &str,
    frontend: Channel<String>,
    config: GuestConfig,
) -> Result<GuestSession, String> {
    let (secret, host) = wire::parse_invite(invite)?;
    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(config.key.clone())
        .bind()
        .await
        .map_err(|e| format!("Could not open the network endpoint: {e}"))?;
    match connect_and_greet(&endpoint, host, &secret, &frontend, config).await {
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

async fn connect_and_greet(
    endpoint: &Endpoint,
    host: EndpointId,
    secret: &str,
    frontend: &Channel<String>,
    config: GuestConfig,
) -> Result<GuestSession, String> {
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
        &wire::hello_message(PROTOCOL_VERSION, secret, identity::instance_id(), &profile),
    )
    .await
    .map_err(|e| e.to_string())?;
    let first = timeout(
        WELCOME_TIMEOUT,
        wire::read_frame(&mut recv, MAX_WELCOME_BYTES),
    )
    .await
    .map_err(|_| "The host did not answer in time".to_string())?
    .map_err(|e| format!("Connection to the host failed: {e}"))?
    .ok_or_else(|| "The host closed the connection".to_string())?;
    wire::check_host_reply(&first)?;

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
        let err = join(&invite, guest_channel, guest_config(&root, asset_channel))
            .await
            .err()
            .unwrap();
        assert!(err.contains("not valid"), "unexpected error: {err}");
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
