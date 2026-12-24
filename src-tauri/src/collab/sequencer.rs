// Collab sequencer: numbers every submitted batch, stamps who sent it,
// forwards it to every client (the sender too) and hands out note id
// blocks. Same contract as src/core/collab/loopback.ts.
//
// It never interprets the ops: they stay raw JSON and are forwarded byte for
// byte, so every client parses exactly the numbers the sender wrote. It only
// checks the envelope clients check (decodeServerMessage), so it never
// sequences a batch the clients would drop (that would leave a gap that
// blocks every client).

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;

use super::assets::{AssetEntry, AssetKind};
use super::wire::{Profile, clean_profile};

// Mirrors of src/core/collab/protocol.ts: keep both sides equal
pub const PROTOCOL_VERSION: u32 = 11; // COLLAB_PROTOCOL_VERSION
pub const MAX_PEERS: usize = 10; // MAX_COLLAB_PEERS
pub const MAX_OPS_PER_BATCH: usize = 200_000; // MAX_OPS_PER_BATCH
pub const ID_BLOCK_SIZE: u64 = 1 << 20; // ID_BLOCK_SIZE
pub const INITIAL_ID_BLOCKS: usize = 2; // INITIAL_ID_BLOCKS
pub const MAX_MESSAGE_BYTES: usize = 32 * 1024 * 1024; // MAX_MESSAGE_BYTES
pub const MAX_PRESENCE_SELECTION: usize = 2000; // MAX_PRESENCE_SELECTION
const MAX_CURSOR_TIME_MS: f64 = 24.0 * 60.0 * 60.0 * 1000.0; // MAX_TIME_MS
const MAX_CURSOR_X: f64 = 64.0; // MAX_CURSOR_X
// Chat: longest message, messages kept for the welcome, and how many
// messages / pings one client may send per window
pub const MAX_CHAT_CHARS: usize = 500; // MAX_CHAT_CHARS
pub const MAX_CHAT_LINES: usize = 10; // MAX_CHAT_LINES
pub const MAX_CHAT_HISTORY: usize = 200; // MAX_CHAT_HISTORY
pub const CHAT_RATE_MAX: usize = 5; // CHAT_RATE.max
pub const PING_RATE_MAX: usize = 3; // PING_RATE.max
pub const RATE_WINDOW_MS: u64 = 5000; // CHAT_RATE.windowMs
// Largest integer a JS number holds exactly (Number.isSafeInteger)
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

// What a mapper may do in the session: viewers see everything live but
// their edits and uploads are refused
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    #[default]
    Editor,
    Viewer,
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// At most MAX_CHAT_LINES lines (the rest go on the last one) and
// MAX_CHAT_CHARS characters (cleanChatText in protocol.ts); None when
// nothing is left
pub fn clean_chat_text(raw: &str) -> Option<String> {
    let flat: String = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .map(|c| if c.is_control() && c != '\n' { ' ' } else { c })
        .collect();
    let mut lines = 1;
    let text: String = flat
        .trim()
        .chars()
        .map(|c| {
            if c != '\n' {
                return c;
            }
            lines += 1;
            if lines > MAX_CHAT_LINES { ' ' } else { '\n' }
        })
        .take(MAX_CHAT_CHARS)
        .collect();
    let text = text.trim_end().to_string();
    (!text.is_empty()).then_some(text)
}

// A chat message as everyone receives it (and as the welcome lists it)
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatEntry {
    id: u64,
    client_id: ClientId,
    uid: Arc<str>,
    // The sender's name and color when they wrote it
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    text: String,
    at: u64,
}

#[derive(Serialize)]
struct ChatMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    entry: &'a ChatEntry,
}

#[derive(Deserialize)]
struct ChatIn {
    text: String,
}

#[derive(Deserialize)]
struct PingIn {
    time: f64,
    #[serde(default)]
    x: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PingOut {
    #[serde(rename = "type")]
    kind: &'static str,
    client_id: ClientId,
    time: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetRoleIn {
    client_id: ClientId,
    role: Role,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchRejected {
    #[serde(rename = "type")]
    kind: &'static str,
    batch_id: u64,
}

// Times of a client's recent chat messages and pings (rate limits)
#[derive(Default)]
struct Recent {
    chat: VecDeque<u64>,
    pings: VecDeque<u64>,
}

// True (and `times` records `now`) when another one fits the window
fn take_slot(times: &mut VecDeque<u64>, now: u64, max: usize) -> bool {
    while times.front().is_some_and(|&t| now.saturating_sub(t) >= RATE_WINDOW_MS) {
        times.pop_front();
    }
    if times.len() >= max {
        return false;
    }
    times.push_back(now);
    true
}

pub type ClientId = u32;

// Someone in the session: `uid` is their endpoint id (proven by the
// connection), the profile is what they chose to show
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub uid: Arc<str>,
    pub profile: Profile,
    // Their run of Hiro (identity::instance_id): the same uid with another
    // instance is a copy of that identity, not a reconnect
    pub instance: Arc<str>,
    // Their Hiro version (semver; empty from older Hiros)
    pub app_version: Arc<str>,
    pub role: Role,
}

// Whether the host's map has unsaved changes, and when the host last saved
// it (ms since the epoch)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSave {
    pub dirty: bool,
    pub saved_at: Option<u64>,
}

#[derive(Serialize)]
struct HostSaveMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    state: HostSave,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct IdBlock {
    pub start: u64,
    pub size: u64,
}

struct LoggedBatch {
    seq: u64,
    client_id: ClientId,
    // The sender's uid: clients check section locks and assignments with it,
    // also for batches of mappers who already left
    uid: Arc<str>,
    batch_id: u64,
    ops: Box<RawValue>,
    // When it was sequenced (ms since the epoch): checkpoints wait until a
    // dropped connection would have been noticed (net.rs)
    at_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchOut<'a> {
    seq: u64,
    client_id: ClientId,
    uid: &'a str,
    batch_id: u64,
    ops: &'a RawValue,
}

impl LoggedBatch {
    fn out(&self) -> BatchOut<'_> {
        BatchOut {
            seq: self.seq,
            client_id: self.client_id,
            uid: &self.uid,
            batch_id: self.batch_id,
            ops: &self.ops,
        }
    }
}

#[derive(Serialize)]
struct BatchMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    batch: BatchOut<'a>,
}

#[derive(Serialize)]
struct IdBlockMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    block: IdBlock,
}

// A member as the welcome and peerJoined list it
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PeerOut<'a> {
    client_id: ClientId,
    uid: &'a str,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    avatar: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<&'a str>,
    role: Role,
}

fn peer_out(client_id: ClientId, member: &Member) -> PeerOut<'_> {
    PeerOut {
        client_id,
        uid: &member.uid,
        name: &member.profile.name,
        avatar: member.profile.avatar.as_deref(),
        color: member.profile.color.as_deref(),
        role: member.role,
    }
}

#[derive(Serialize)]
struct PeerJoinedMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    peer: PeerOut<'a>,
}

#[derive(Serialize)]
struct PeerLeftMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(rename = "clientId")]
    client_id: ClientId,
    // The same mapper reconnected: a newer connection took this one's place
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    replaced: bool,
}

// Where a mapper's mouse is on the playfield: `x` in lane widths from the
// left edge of the lanes (CollabCursor in protocol.ts)
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Cursor {
    pub time: f64,
    pub x: f64,
}

// Absent and null differ for the cursor (unchanged / left the playfield)
fn present<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct PresenceIn {
    #[serde(default, deserialize_with = "present")]
    cursor: Option<Option<Cursor>>,
    #[serde(default)]
    selection: Option<Vec<u64>>,
    #[serde(default)]
    afk: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PresenceOut<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    client_id: ClientId,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<Option<Cursor>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<&'a [u64]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    afk: Option<bool>,
}

fn is_valid_presence(p: &PresenceIn) -> bool {
    let cursor_ok = match p.cursor {
        Some(Some(c)) => {
            c.time.is_finite()
                && c.time.abs() <= MAX_CURSOR_TIME_MS
                && c.x.is_finite()
                && c.x.abs() <= MAX_CURSOR_X
        }
        _ => true,
    };
    let selection_ok = p.selection.as_ref().is_none_or(|ids| {
        ids.len() <= MAX_PRESENCE_SELECTION && ids.iter().all(|&id| id > 0 && id <= MAX_SAFE_INTEGER)
    });
    cursor_ok
        && selection_ok
        && (p.cursor.is_some() || p.selection.is_some() || p.afk.is_some())
}

#[derive(Serialize)]
struct ClosedMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    reason: &'a str,
    // The connection was lost (not ended on purpose): the client may rejoin
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    retry: bool,
}

#[derive(Serialize)]
struct AssetsChangedMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    entries: &'a [AssetEntry],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssetOfferMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    client_id: ClientId,
    offer_id: u64,
    asset_kind: AssetKind,
    file_name: &'a str,
    size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OfferAnsweredMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    offer_id: u64,
    accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
}

// What every client learns about the shared map when it joins
#[derive(Debug, Clone, Default)]
pub struct SessionInfo {
    // File name of the chart on the host's disk (guests use it for their
    // session folder and for "Save a copy")
    pub map_file_name: String,
    // The host's audio offset for this map, when guests should use it
    pub audio_offset_ms: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WelcomeOut<'a> {
    protocol: u32,
    client_id: ClientId,
    host_id: ClientId,
    // The snapshot is the chart after this sequence number (a checkpoint)
    base_seq: u64,
    snapshot: &'a RawValue,
    backlog: Vec<BatchOut<'a>>,
    id_blocks: Vec<IdBlock>,
    map_file_name: &'a str,
    audio_offset_ms: Option<f64>,
    assets: &'a [AssetEntry],
    // Everyone in the session now, the new client included
    peers: Vec<PeerOut<'a>>,
    // The host's save state (null until the host reports it)
    host_save_state: Option<HostSave>,
    // The latest chat messages, oldest first
    chat: &'a VecDeque<ChatEntry>,
}

#[derive(Serialize)]
struct WelcomeMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    welcome: WelcomeOut<'a>,
}

// Client message as received; `ops` is kept raw
#[derive(Deserialize)]
struct ClientEnvelope {
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "batchId")]
    batch_id: Option<u64>,
    ops: Option<Box<RawValue>>,
}

fn encode<T: Serialize>(value: &T) -> String {
    // Plain structs of strings, numbers and raw JSON always serialize
    serde_json::to_string(value).unwrap_or_default()
}

pub fn peer_joined_message(client_id: ClientId, member: &Member) -> String {
    encode(&PeerJoinedMessage {
        kind: "peerJoined",
        peer: peer_out(client_id, member),
    })
}

pub fn peer_left_message(client_id: ClientId, replaced: bool) -> String {
    encode(&PeerLeftMessage {
        kind: "peerLeft",
        client_id,
        replaced,
    })
}

pub fn session_closed_message(reason: &str) -> String {
    encode(&ClosedMessage {
        kind: "sessionClosed",
        reason,
        retry: false,
    })
}

// The connection dropped: the guest may try to rejoin with its invite
pub fn session_lost_message(reason: &str) -> String {
    encode(&ClosedMessage {
        kind: "sessionClosed",
        reason,
        retry: true,
    })
}

pub fn assets_changed_message(entries: &[AssetEntry]) -> String {
    encode(&AssetsChangedMessage {
        kind: "assetsChanged",
        entries,
    })
}

pub fn asset_offer_message(
    client_id: ClientId,
    offer_id: u64,
    asset_kind: AssetKind,
    file_name: &str,
    size: u64,
    preview: Option<&str>,
) -> String {
    encode(&AssetOfferMessage {
        kind: "assetOffer",
        client_id,
        offer_id,
        asset_kind,
        file_name,
        size,
        preview,
    })
}

pub fn offer_answered_message(
    offer_id: u64,
    accepted: bool,
    file_name: Option<&str>,
    reason: Option<&str>,
) -> String {
    encode(&OfferAnsweredMessage {
        kind: "offerAnswered",
        offer_id,
        accepted,
        file_name,
        reason,
    })
}

// The same op list check as isOpList in protocol.ts
fn is_valid_op_list(ops: &RawValue) -> bool {
    let Ok(list) = serde_json::from_str::<Vec<serde_json::Value>>(ops.get()) else {
        return false;
    };
    list.len() <= MAX_OPS_PER_BATCH
        && list.iter().all(|op| {
            op.as_object()
                .is_some_and(|o| o.get("kind").is_some_and(|k| k.is_string()))
        })
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    // Send to every client, the sender included
    Broadcast(String),
    // Send only to the sender
    Reply(String),
    // Send to everyone but the sender; may be dropped for a busy client
    // (cursor and selection updates)
    Presence(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum SequencerError {
    RoomFull,
    UnknownClient,
    // Dropped without being sequenced
    Malformed(&'static str),
}

impl std::fmt::Display for SequencerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SequencerError::RoomFull => {
                write!(f, "The session is full ({MAX_PEERS} people at most)")
            }
            SequencerError::UnknownClient => write!(f, "Unknown collab client"),
            SequencerError::Malformed(why) => write!(f, "Malformed collab message: {why}"),
        }
    }
}

pub struct Sequencer {
    // The chart after sequence `base_seq`: as the host sent it at the start
    // (0), then the host's latest checkpoint
    snapshot: Box<RawValue>,
    base_seq: u64,
    info: SessionInfo,
    // Every batch after `base_seq`
    log: Vec<LoggedBatch>,
    seq: u64,
    // Clients in the session now, in join order
    clients: Vec<ClientId>,
    members: HashMap<ClientId, Member>,
    next_client_id: ClientId,
    next_block_start: u64,
    host_id: ClientId,
    host_save: Option<HostSave>,
    // Kept in memory for the welcome only, never written anywhere
    chat: VecDeque<ChatEntry>,
    next_chat_id: u64,
    recent: HashMap<ClientId, Recent>,
}

impl Sequencer {
    // The host is the first client. `id_floor` is the first id above every
    // note and section id of the snapshot (idFloorFor in noteIds.ts).
    pub fn new(snapshot: Box<RawValue>, id_floor: u64, info: SessionInfo, host: Member) -> Self {
        Sequencer {
            snapshot,
            base_seq: 0,
            info,
            log: Vec::new(),
            seq: 0,
            clients: vec![1],
            members: HashMap::from([(1, host)]),
            next_client_id: 2,
            next_block_start: id_floor.max(1),
            host_id: 1,
            host_save: None,
            chat: VecDeque::new(),
            next_chat_id: 1,
            recent: HashMap::new(),
        }
    }

    // A guest's role changed (setRole, or the host's admission list)
    pub fn role_of(&self, client_id: ClientId) -> Option<Role> {
        self.members.get(&client_id).map(|m| m.role)
    }

    // The host's chart after batch `seq` replaces the snapshot, and the
    // batches up to it leave the log: welcomes stay small in long sessions.
    // Every client computes the same chart for a sequence number, so a
    // client starting from the checkpoint ends up like the others.
    pub fn checkpoint(&mut self, seq: u64, snapshot: Box<RawValue>) -> Result<(), SequencerError> {
        if seq <= self.base_seq || seq > self.seq {
            return Err(SequencerError::Malformed("checkpoint out of range"));
        }
        self.snapshot = snapshot;
        self.base_seq = seq;
        self.log.retain(|b| b.seq > seq);
        Ok(())
    }

    #[cfg(test)]
    pub fn log_len(&self) -> usize {
        self.log.len()
    }

    // When batch `seq` was sequenced (ms since the epoch), while it is in
    // the log
    pub fn batch_time_ms(&self, seq: u64) -> Option<u64> {
        self.log
            .binary_search_by_key(&seq, |b| b.seq)
            .ok()
            .map(|i| self.log[i].at_ms)
    }

    // Bytes of the ops logged since the last checkpoint (every welcome
    // carries them)
    pub fn log_bytes(&self) -> usize {
        self.log.iter().map(|b| b.ops.get().len()).sum()
    }

    pub fn host_id(&self) -> ClientId {
        self.host_id
    }

    pub fn member(&self, client_id: ClientId) -> Option<&Member> {
        self.members.get(&client_id)
    }

    // The client in the session now with this uid
    pub fn client_with_uid(&self, uid: &str) -> Option<ClientId> {
        self.clients
            .iter()
            .copied()
            .find(|c| self.members.get(c).is_some_and(|m| &*m.uid == uid))
    }

    #[cfg(test)]
    pub fn last_seq(&self) -> u64 {
        self.seq
    }

    fn take_block(&mut self) -> IdBlock {
        let block = IdBlock {
            start: self.next_block_start,
            size: ID_BLOCK_SIZE,
        };
        self.next_block_start += ID_BLOCK_SIZE;
        block
    }

    pub fn take_initial_blocks(&mut self) -> Vec<IdBlock> {
        (0..INITIAL_ID_BLOCKS).map(|_| self.take_block()).collect()
    }

    // Adds a guest; returns its id and the welcome message (snapshot +
    // every batch so far + its id blocks + the map files shared so far +
    // who is in the session)
    pub fn join(
        &mut self,
        assets: &[AssetEntry],
        member: Member,
    ) -> Result<(ClientId, String), SequencerError> {
        if self.clients.len() >= MAX_PEERS {
            return Err(SequencerError::RoomFull);
        }
        let client_id = self.next_client_id;
        self.next_client_id += 1;
        self.clients.push(client_id);
        self.members.insert(client_id, member);
        let id_blocks = self.take_initial_blocks();
        let peers = self
            .clients
            .iter()
            .filter_map(|c| self.members.get(c).map(|m| peer_out(*c, m)))
            .collect();
        let welcome = encode(&WelcomeMessage {
            kind: "welcome",
            welcome: WelcomeOut {
                protocol: PROTOCOL_VERSION,
                client_id,
                host_id: self.host_id,
                base_seq: self.base_seq,
                snapshot: &self.snapshot,
                backlog: self.log.iter().map(LoggedBatch::out).collect(),
                id_blocks,
                map_file_name: &self.info.map_file_name,
                audio_offset_ms: self.info.audio_offset_ms,
                assets,
                peers,
                host_save_state: self.host_save,
                chat: &self.chat,
            },
        });
        Ok((client_id, welcome))
    }

    // A client that left is forgotten: logged batches keep their own uid, and
    // a mapper who comes back joins as a new client
    pub fn leave(&mut self, client_id: ClientId) -> bool {
        let before = self.clients.len();
        self.clients.retain(|&c| c != client_id);
        let left = self.clients.len() != before;
        if left && client_id != self.host_id {
            self.members.remove(&client_id);
            self.recent.remove(&client_id);
        }
        left
    }

    fn uid_of(&self, client_id: ClientId) -> Arc<str> {
        self.members
            .get(&client_id)
            .map(|m| m.uid.clone())
            .unwrap_or_else(|| Arc::from(""))
    }

    pub fn is_client(&self, client_id: ClientId) -> bool {
        self.clients.contains(&client_id)
    }

    // Handles one message from a client (submit, id block request, ...)
    pub fn handle(&mut self, from: ClientId, text: &str) -> Result<Outcome, SequencerError> {
        self.handle_at(from, text, now_ms())
    }

    // `handle` at `now` (ms since the epoch: chat stamps and rate limits)
    pub fn handle_at(
        &mut self,
        from: ClientId,
        text: &str,
        now: u64,
    ) -> Result<Outcome, SequencerError> {
        if !self.is_client(from) {
            return Err(SequencerError::UnknownClient);
        }
        if text.len() > MAX_MESSAGE_BYTES {
            return Err(SequencerError::Malformed("too large"));
        }
        let envelope: ClientEnvelope = serde_json::from_str(text)
            .map_err(|_| SequencerError::Malformed("not a client message"))?;
        match envelope.kind.as_str() {
            "requestIdBlock" => {
                let block = self.take_block();
                Ok(Outcome::Reply(encode(&IdBlockMessage {
                    kind: "idBlock",
                    block,
                })))
            }
            "submit" => {
                let batch_id = envelope
                    .batch_id
                    .filter(|&b| b <= MAX_SAFE_INTEGER)
                    .ok_or(SequencerError::Malformed("bad batchId"))?;
                let ops = envelope
                    .ops
                    .ok_or(SequencerError::Malformed("missing ops"))?;
                if !is_valid_op_list(&ops) {
                    return Err(SequencerError::Malformed("bad ops"));
                }
                // A viewer's edit is never sequenced: the sender drops it
                // (it may have become a viewer while the edit was on its way)
                if self.role_of(from) == Some(Role::Viewer) {
                    return Ok(Outcome::Reply(encode(&BatchRejected {
                        kind: "batchRejected",
                        batch_id,
                    })));
                }
                let batch = LoggedBatch {
                    seq: self.seq + 1,
                    client_id: from,
                    uid: self.uid_of(from),
                    batch_id,
                    ops,
                    at_ms: now,
                };
                let message = encode(&BatchMessage {
                    kind: "batch",
                    batch: batch.out(),
                });
                // Clients drop a message above the limit: never sequence it
                if message.len() > MAX_MESSAGE_BYTES {
                    return Err(SequencerError::Malformed("too large"));
                }
                self.seq += 1;
                self.log.push(batch);
                Ok(Outcome::Broadcast(message))
            }
            "presence" => {
                let presence: PresenceIn = serde_json::from_str(text)
                    .map_err(|_| SequencerError::Malformed("bad presence"))?;
                if !is_valid_presence(&presence) {
                    return Err(SequencerError::Malformed("bad presence"));
                }
                Ok(Outcome::Presence(encode(&PresenceOut {
                    kind: "presence",
                    client_id: from,
                    cursor: presence.cursor,
                    selection: presence.selection.as_deref(),
                    afk: presence.afk,
                })))
            }
            // The host saved, or has unsaved changes again (host only)
            "hostSaveState" => {
                if from != self.host_id {
                    return Err(SequencerError::Malformed("host only"));
                }
                let state: HostSave = serde_json::from_str(text)
                    .map_err(|_| SequencerError::Malformed("bad save state"))?;
                if state.saved_at.is_some_and(|t| t > MAX_SAFE_INTEGER) {
                    return Err(SequencerError::Malformed("bad save state"));
                }
                self.host_save = Some(state);
                Ok(Outcome::Broadcast(encode(&HostSaveMessage {
                    kind: "hostSaveState",
                    state,
                })))
            }
            // A new name, picture or color: later welcomes and peerJoined
            // messages carry it too
            "updateProfile" => {
                let profile: Profile = serde_json::from_str(text)
                    .map_err(|_| SequencerError::Malformed("bad profile"))?;
                let member = self
                    .members
                    .get_mut(&from)
                    .ok_or(SequencerError::UnknownClient)?;
                member.profile = clean_profile(profile);
                Ok(Outcome::Broadcast(encode(&PeerJoinedMessage {
                    kind: "peerUpdated",
                    peer: peer_out(from, member),
                })))
            }
            // The host makes a guest an editor or a viewer
            "setRole" => {
                if from != self.host_id {
                    return Err(SequencerError::Malformed("host only"));
                }
                let set: SetRoleIn = serde_json::from_str(text)
                    .map_err(|_| SequencerError::Malformed("bad role"))?;
                if set.client_id == self.host_id || !self.is_client(set.client_id) {
                    return Err(SequencerError::Malformed("bad role target"));
                }
                let member = self
                    .members
                    .get_mut(&set.client_id)
                    .ok_or(SequencerError::UnknownClient)?;
                member.role = set.role;
                Ok(Outcome::Broadcast(encode(&PeerJoinedMessage {
                    kind: "peerUpdated",
                    peer: peer_out(set.client_id, member),
                })))
            }
            // Anyone may chat, viewers included, at a limited rate
            "chat" => {
                let chat: ChatIn = serde_json::from_str(text)
                    .map_err(|_| SequencerError::Malformed("bad chat"))?;
                let text = clean_chat_text(&chat.text)
                    .ok_or(SequencerError::Malformed("empty chat"))?;
                let recent = self.recent.entry(from).or_default();
                if !take_slot(&mut recent.chat, now, CHAT_RATE_MAX) {
                    return Err(SequencerError::Malformed("chat too fast"));
                }
                let member = self.members.get(&from).ok_or(SequencerError::UnknownClient)?;
                let entry = ChatEntry {
                    id: self.next_chat_id,
                    client_id: from,
                    uid: member.uid.clone(),
                    name: member.profile.name.clone(),
                    color: member.profile.color.clone(),
                    text,
                    at: now,
                };
                self.next_chat_id += 1;
                let message = encode(&ChatMessage {
                    kind: "chat",
                    entry: &entry,
                });
                self.chat.push_back(entry);
                while self.chat.len() > MAX_CHAT_HISTORY {
                    self.chat.pop_front();
                }
                Ok(Outcome::Broadcast(message))
            }
            // A mark at a time of the map everyone sees for a moment (not
            // kept for later joins)
            "ping" => {
                let ping: PingIn = serde_json::from_str(text)
                    .map_err(|_| SequencerError::Malformed("bad ping"))?;
                let x_ok = ping
                    .x
                    .is_none_or(|x| x.is_finite() && x.abs() <= MAX_CURSOR_X);
                if !ping.time.is_finite() || ping.time.abs() > MAX_CURSOR_TIME_MS || !x_ok {
                    return Err(SequencerError::Malformed("bad ping"));
                }
                let recent = self.recent.entry(from).or_default();
                if !take_slot(&mut recent.pings, now, PING_RATE_MAX) {
                    return Err(SequencerError::Malformed("pings too fast"));
                }
                Ok(Outcome::Broadcast(encode(&PingOut {
                    kind: "ping",
                    client_id: from,
                    time: ping.time,
                    x: ping.x,
                    at: now,
                })))
            }
            _ => Err(SequencerError::Malformed("unknown type")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot() -> Box<RawValue> {
        RawValue::from_string(r#"{"keyCount":4,"notes":[]}"#.to_string()).unwrap()
    }

    fn submit(batch_id: u64, ops: &str) -> String {
        format!(r#"{{"type":"submit","batchId":{batch_id},"ops":{ops}}}"#)
    }

    fn member(uid: &str) -> Member {
        Member {
            uid: Arc::from(uid),
            profile: Profile {
                name: format!("{uid} name"),
                avatar: None,
                color: None,
            },
            instance: Arc::from("run"),
            app_version: Arc::from(""),
            role: Role::Editor,
        }
    }

    #[test]
    fn viewers_edits_are_rejected_and_only_the_host_sets_roles() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        seq.join(&[], member("a")).unwrap();
        // A guest cannot change roles, nor can anyone change the host's
        assert!(seq.handle(2, r#"{"type":"setRole","clientId":2,"role":"viewer"}"#).is_err());
        assert!(seq.handle(1, r#"{"type":"setRole","clientId":1,"role":"viewer"}"#).is_err());
        assert!(seq.handle(1, r#"{"type":"setRole","clientId":9,"role":"viewer"}"#).is_err());
        let Outcome::Broadcast(updated) = seq
            .handle(1, r#"{"type":"setRole","clientId":2,"role":"viewer"}"#)
            .unwrap()
        else {
            panic!("expected a broadcast");
        };
        assert!(updated.contains(r#""type":"peerUpdated""#));
        assert!(updated.contains(r#""role":"viewer""#));
        assert_eq!(seq.role_of(2), Some(Role::Viewer));
        assert_eq!(
            seq.handle(2, &submit(7, "[]")).unwrap(),
            Outcome::Reply(r#"{"type":"batchRejected","batchId":7}"#.to_string())
        );
        assert_eq!(seq.last_seq(), 0);
        // Back to editor: edits go through again
        seq.handle(1, r#"{"type":"setRole","clientId":2,"role":"editor"}"#)
            .unwrap();
        assert!(matches!(seq.handle(2, &submit(8, "[]")), Ok(Outcome::Broadcast(_))));
        let (_, welcome) = seq.join(&[], member("b")).unwrap();
        assert!(welcome.contains(r#""uid":"a","name":"a name","role":"editor""#));
    }

    #[test]
    fn chat_is_stamped_kept_for_welcomes_and_rate_limited() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        seq.join(&[], member("a")).unwrap();
        let Outcome::Broadcast(text) = seq
            .handle_at(2, r#"{"type":"chat","text":"  hi\nthere  "}"#, 1000)
            .unwrap()
        else {
            panic!("expected a broadcast");
        };
        assert_eq!(
            text,
            r#"{"type":"chat","entry":{"id":1,"clientId":2,"uid":"a","name":"a name","text":"hi\nthere","at":1000}}"#
        );
        for bad in [
            r#"{"type":"chat","text":"   "}"#,
            r#"{"type":"chat"}"#,
            r#"{"type":"chat","text":5}"#,
        ] {
            assert!(seq.handle_at(2, bad, 1000).is_err(), "accepted {bad}");
        }
        // Five per window: the sixth waits for the window to move on
        for i in 0..4 {
            seq.handle_at(2, r#"{"type":"chat","text":"x"}"#, 1100 + i).unwrap();
        }
        assert!(seq.handle_at(2, r#"{"type":"chat","text":"x"}"#, 1200).is_err());
        assert!(seq.handle_at(2, r#"{"type":"chat","text":"x"}"#, 6000).is_ok());
        // Long messages are cut
        let long = format!(r#"{{"type":"chat","text":"{}"}}"#, "a".repeat(600));
        let Outcome::Broadcast(cut) = seq.handle_at(1, &long, 7000).unwrap() else {
            panic!("expected a broadcast");
        };
        assert!(cut.contains(&format!(r#""text":"{}""#, "a".repeat(MAX_CHAT_CHARS))));
        let (_, welcome) = seq.join(&[], member("b")).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&welcome).unwrap();
        assert_eq!(parsed["welcome"]["chat"].as_array().unwrap().len(), 7);
        // Only the latest MAX_CHAT_HISTORY are kept
        for i in 0..(MAX_CHAT_HISTORY as u64) {
            seq.handle_at(1, r#"{"type":"chat","text":"y"}"#, 100_000 + i * RATE_WINDOW_MS)
                .unwrap();
        }
        let (_, later) = seq.join(&[], member("c")).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&later).unwrap();
        assert_eq!(parsed["welcome"]["chat"].as_array().unwrap().len(), MAX_CHAT_HISTORY);
        assert_eq!(seq.last_seq(), 0);
    }

    #[test]
    fn pings_reach_everyone_at_a_limited_rate() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        let Outcome::Broadcast(text) = seq
            .handle_at(1, r#"{"type":"ping","time":1234.5,"x":1.5}"#, 50)
            .unwrap()
        else {
            panic!("expected a broadcast");
        };
        assert_eq!(
            text,
            r#"{"type":"ping","clientId":1,"time":1234.5,"x":1.5,"at":50}"#
        );
        assert!(seq.handle_at(1, r#"{"type":"ping","time":10}"#, 60).is_ok());
        assert!(seq.handle_at(1, r#"{"type":"ping","time":10}"#, 70).is_ok());
        assert!(seq.handle_at(1, r#"{"type":"ping","time":10}"#, 80).is_err());
        for bad in [
            r#"{"type":"ping","time":1,"x":65}"#,
            r#"{"type":"ping","x":1}"#,
            r#"{"type":"ping","time":1e12}"#,
        ] {
            assert!(seq.handle_at(1, bad, 99_999).is_err(), "accepted {bad}");
        }
    }

    #[test]
    fn chat_text_is_one_trimmed_line() {
        assert_eq!(clean_chat_text(" a\tb \n").as_deref(), Some("a b"));
        assert_eq!(clean_chat_text("\n\n"), None);
        assert_eq!(
            clean_chat_text(" a\tb\r\nc\n\nd \n").as_deref(),
            Some("a b\nc\n\nd")
        );
        assert_eq!(
            clean_chat_text("1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12").as_deref(),
            Some("1\n2\n3\n4\n5\n6\n7\n8\n9\n10 11 12")
        );
    }

    #[test]
    fn numbers_batches_and_keeps_ops_byte_for_byte() {
        let mut seq = Sequencer::new(snapshot(), 10, SessionInfo::default(), member("host"));
        let ops = r#"[{"kind":"noteUpdate","id":1,"set":{"time":1234.50000001}}]"#;
        let out = seq.handle(1, &submit(7, ops)).unwrap();
        let Outcome::Broadcast(text) = out else {
            panic!("expected a broadcast");
        };
        assert!(text.contains(ops));
        assert!(text.contains(r#""seq":1"#));
        assert!(text.contains(r#""clientId":1"#));
        assert!(text.contains(r#""uid":"host""#));
        assert!(text.contains(r#""batchId":7"#));
        assert_eq!(seq.last_seq(), 1);
    }

    #[test]
    fn welcome_lists_the_people_in_the_session() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        seq.join(&[], member("a")).unwrap();
        let (b, welcome) = seq.join(&[], member("b")).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&welcome).unwrap();
        let peers = parsed["welcome"]["peers"].as_array().unwrap();
        let uids: Vec<&str> = peers.iter().map(|p| p["uid"].as_str().unwrap()).collect();
        assert_eq!(uids, ["host", "a", "b"]);
        assert_eq!(peers[2]["clientId"], b);
        assert_eq!(peers[0]["name"], "host name");
        assert_eq!(seq.client_with_uid("a"), Some(2));
        seq.leave(2);
        assert_eq!(seq.client_with_uid("a"), None);
        // A batch of someone who left keeps their uid in the backlog
        seq.handle(3, &submit(1, "[]")).unwrap();
        seq.leave(3);
        let (_, late) = seq.join(&[], member("c")).unwrap();
        assert!(late.contains(r#""uid":"b","batchId":1"#));
    }

    #[test]
    fn relays_valid_presence_to_the_others() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        let Outcome::Presence(text) = seq
            .handle(1, r#"{"type":"presence","cursor":{"time":1500.5,"x":2.25}}"#)
            .unwrap()
        else {
            panic!("expected presence");
        };
        assert_eq!(
            text,
            r#"{"type":"presence","clientId":1,"cursor":{"time":1500.5,"x":2.25}}"#
        );
        let Outcome::Presence(left) = seq
            .handle(1, r#"{"type":"presence","cursor":null,"selection":[3,4]}"#)
            .unwrap()
        else {
            panic!("expected presence");
        };
        assert_eq!(
            left,
            r#"{"type":"presence","clientId":1,"cursor":null,"selection":[3,4]}"#
        );
        let Outcome::Presence(afk) = seq
            .handle(1, r#"{"type":"presence","afk":true}"#)
            .unwrap()
        else {
            panic!("expected presence");
        };
        assert_eq!(afk, r#"{"type":"presence","clientId":1,"afk":true}"#);
        let too_many = format!(
            r#"{{"type":"presence","selection":[{}]}}"#,
            vec!["1"; MAX_PRESENCE_SELECTION + 1].join(",")
        );
        for bad in [
            r#"{"type":"presence"}"#,
            r#"{"type":"presence","cursor":{"time":1,"x":64.5}}"#,
            r#"{"type":"presence","cursor":{"time":1,"x":-65}}"#,
            r#"{"type":"presence","cursor":{"time":1}}"#,
            r#"{"type":"presence","cursor":{"time":1,"lane":2}}"#,
            r#"{"type":"presence","selection":[0]}"#,
            r#"{"type":"presence","afk":1}"#,
            too_many.as_str(),
        ] {
            assert!(seq.handle(1, bad).is_err(), "accepted {bad}");
        }
        assert_eq!(seq.last_seq(), 0);
    }

    #[test]
    fn checkpoints_shrink_the_backlog_of_later_welcomes() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        for i in 1..=3 {
            seq.handle(1, &submit(i, "[]")).unwrap();
        }
        // Out of range: nothing sequenced that far, or not past the base
        let chart = || RawValue::from_string(r#"{"keyCount":7,"notes":[]}"#.to_string()).unwrap();
        assert!(seq.checkpoint(4, chart()).is_err());
        assert!(seq.checkpoint(0, chart()).is_err());
        seq.checkpoint(2, chart()).unwrap();
        assert_eq!(seq.log_len(), 1);
        assert!(seq.checkpoint(2, chart()).is_err());
        let (_, welcome) = seq.join(&[], member("guest")).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&welcome).unwrap();
        let w = &parsed["welcome"];
        assert_eq!(w["baseSeq"], 2);
        assert_eq!(w["snapshot"]["keyCount"], 7);
        let backlog = w["backlog"].as_array().unwrap();
        assert_eq!(backlog.len(), 1);
        assert_eq!(backlog[0]["seq"], 3);
        // Numbering goes on after the checkpoint
        let Outcome::Broadcast(next) = seq.handle(1, &submit(9, "[]")).unwrap() else {
            panic!("expected a broadcast");
        };
        assert!(next.contains(r#""seq":4"#));
    }

    #[test]
    fn only_the_host_reports_its_save_state() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        seq.join(&[], member("a")).unwrap();
        let (_, before) = seq.join(&[], member("b")).unwrap();
        assert!(before.contains(r#""hostSaveState":null"#));
        assert!(
            seq.handle(2, r#"{"type":"hostSaveState","dirty":false,"savedAt":5}"#)
                .is_err()
        );
        let Outcome::Broadcast(text) = seq
            .handle(1, r#"{"type":"hostSaveState","dirty":true,"savedAt":1700000000000}"#)
            .unwrap()
        else {
            panic!("expected a broadcast");
        };
        assert_eq!(
            text,
            r#"{"type":"hostSaveState","dirty":true,"savedAt":1700000000000}"#
        );
        let (_, after) = seq.join(&[], member("c")).unwrap();
        assert!(after.contains(r#""hostSaveState":{"dirty":true,"savedAt":1700000000000}"#));
        for bad in [
            r#"{"type":"hostSaveState","savedAt":1}"#,
            r#"{"type":"hostSaveState","dirty":true,"savedAt":-1}"#,
            r#"{"type":"hostSaveState","dirty":true,"savedAt":9007199254740993}"#,
        ] {
            assert!(seq.handle(1, bad).is_err(), "accepted {bad}");
        }
        assert_eq!(seq.last_seq(), 0);
    }

    #[test]
    fn profile_updates_reach_everyone_and_later_welcomes() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        seq.join(&[], member("a")).unwrap();
        let Outcome::Broadcast(text) = seq
            .handle(
                2,
                r##"{"type":"updateProfile","name":" Ana ","color":"#AABBCC"}"##,
            )
            .unwrap()
        else {
            panic!("expected a broadcast");
        };
        assert_eq!(
            text,
            r##"{"type":"peerUpdated","clientId":2,"uid":"a","name":"Ana","color":"#aabbcc","role":"editor"}"##
        );
        // A bad color is dropped, not the whole profile
        let Outcome::Broadcast(plain) = seq
            .handle(2, r#"{"type":"updateProfile","name":"Ana","color":"red"}"#)
            .unwrap()
        else {
            panic!("expected a broadcast");
        };
        assert!(!plain.contains("color"));
        seq.handle(2, r##"{"type":"updateProfile","name":"Ana","color":"#00ff00"}"##)
            .unwrap();
        let (_, welcome) = seq.join(&[], member("b")).unwrap();
        assert!(welcome.contains(r##""uid":"a","name":"Ana","color":"#00ff00""##));
        assert!(
            seq.handle(2, r#"{"type":"updateProfile","color":5}"#)
                .is_err()
        );
        assert_eq!(seq.last_seq(), 0);
    }

    #[test]
    fn welcome_has_snapshot_backlog_and_blocks_above_the_floor() {
        let mut seq = Sequencer::new(snapshot(), 500, SessionInfo::default(), member("host"));
        let host_blocks = seq.take_initial_blocks();
        assert_eq!(host_blocks[0].start, 500);
        seq.handle(1, &submit(1, r#"[{"kind":"noteRemove","id":3}]"#))
            .unwrap();
        let (id, welcome) = seq.join(&[], member("guest")).unwrap();
        assert_eq!(id, 2);
        let parsed: serde_json::Value = serde_json::from_str(&welcome).unwrap();
        let w = &parsed["welcome"];
        assert_eq!(parsed["type"], "welcome");
        assert_eq!(w["clientId"], 2);
        assert_eq!(w["hostId"], 1);
        assert_eq!(w["snapshot"]["keyCount"], 4);
        assert_eq!(w["backlog"][0]["seq"], 1);
        assert_eq!(w["idBlocks"].as_array().unwrap().len(), INITIAL_ID_BLOCKS);
        assert_eq!(
            w["idBlocks"][0]["start"].as_u64().unwrap(),
            500 + ID_BLOCK_SIZE * INITIAL_ID_BLOCKS as u64
        );
    }

    #[test]
    fn hands_out_id_blocks_that_never_overlap() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        let a = seq.take_initial_blocks();
        let Outcome::Reply(text) = seq.handle(1, r#"{"type":"requestIdBlock"}"#).unwrap() else {
            panic!("expected a reply");
        };
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["type"], "idBlock");
        let start = parsed["block"]["start"].as_u64().unwrap();
        assert!(start >= a[1].start + a[1].size);
    }

    #[test]
    fn rejects_what_clients_would_drop() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        let bad = [
            submit(1, r#"{"kind":"x"}"#),
            submit(1, r#"[["noteAdd"]]"#),
            submit(1, r#"[{"id":1}]"#),
            submit(1, r#"[{"kind":5}]"#),
            submit(9_007_199_254_740_993, "[]"),
            r#"{"type":"submit","ops":[]}"#.to_string(),
            r#"{"type":"other"}"#.to_string(),
            "not json".to_string(),
        ];
        for text in bad {
            assert!(seq.handle(1, &text).is_err(), "accepted {text}");
        }
        assert_eq!(seq.last_seq(), 0);
    }

    #[test]
    fn ignores_unknown_clients_and_caps_the_room() {
        let mut seq = Sequencer::new(snapshot(), 1, SessionInfo::default(), member("host"));
        assert_eq!(
            seq.handle(5, &submit(1, "[]")),
            Err(SequencerError::UnknownClient)
        );
        for _ in 1..MAX_PEERS {
            seq.join(&[], member("guest")).unwrap();
        }
        assert_eq!(seq.join(&[], member("guest")).unwrap_err(), SequencerError::RoomFull);
        assert!(seq.member(2).is_some());
        assert!(seq.leave(2));
        assert!(!seq.leave(2));
        // A client that left is forgotten (no memory kept per rejoin)
        assert!(seq.member(2).is_none());
        assert!(seq.join(&[], member("guest")).is_ok());
        // The host is never forgotten
        assert!(seq.leave(1));
        assert!(seq.member(1).is_some());
    }

    #[test]
    fn builds_peer_and_closed_messages() {
        assert_eq!(
            peer_joined_message(3, &member("a")),
            r#"{"type":"peerJoined","clientId":3,"uid":"a","name":"a name","role":"editor"}"#
        );
        assert_eq!(
            peer_left_message(3, false),
            r#"{"type":"peerLeft","clientId":3}"#
        );
        assert_eq!(
            peer_left_message(3, true),
            r#"{"type":"peerLeft","clientId":3,"replaced":true}"#
        );
        assert_eq!(
            session_closed_message("bye"),
            r#"{"type":"sessionClosed","reason":"bye"}"#
        );
        assert_eq!(
            session_lost_message("lost"),
            r#"{"type":"sessionClosed","reason":"lost","retry":true}"#
        );
    }

    #[test]
    fn welcome_carries_the_session_info_and_files() {
        let info = SessionInfo {
            map_file_name: "map.osu".to_string(),
            audio_offset_ms: Some(-12.5),
        };
        let mut seq = Sequencer::new(snapshot(), 1, info, member("host"));
        let assets = [AssetEntry {
            id: 4,
            path: "audio.mp3".to_string(),
            size: 10,
            hash: "a".repeat(64),
            kind: AssetKind::Audio,
        }];
        let (_, welcome) = seq.join(&assets, member("guest")).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&welcome).unwrap();
        let w = &parsed["welcome"];
        assert_eq!(w["protocol"], PROTOCOL_VERSION);
        assert_eq!(w["mapFileName"], "map.osu");
        assert_eq!(w["audioOffsetMs"], -12.5);
        assert_eq!(w["assets"][0]["kind"], "audio");
        assert_eq!(w["assets"][0]["id"], 4);
    }

    #[test]
    fn builds_asset_messages() {
        let entries = [AssetEntry {
            id: 2,
            path: "bg.png".to_string(),
            size: 3,
            hash: "b".repeat(64),
            kind: AssetKind::Background,
        }];
        let changed: serde_json::Value =
            serde_json::from_str(&assets_changed_message(&entries)).unwrap();
        assert_eq!(changed["type"], "assetsChanged");
        assert_eq!(changed["entries"][0]["path"], "bg.png");
        assert_eq!(
            asset_offer_message(3, 1, AssetKind::Sample, "clap.wav", 9, None),
            r#"{"type":"assetOffer","clientId":3,"offerId":1,"assetKind":"sample","fileName":"clap.wav","size":9}"#
        );
        assert_eq!(
            offer_answered_message(1, true, Some("clap (2).wav"), None),
            r#"{"type":"offerAnswered","offerId":1,"accepted":true,"fileName":"clap (2).wav"}"#
        );
    }
}
