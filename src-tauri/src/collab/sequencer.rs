// Collab sequencer: numbers every submitted batch, stamps who sent it,
// forwards it to every client (the sender too) and hands out note id
// blocks. Same contract as src/core/collab/loopback.ts.
//
// It never interprets the ops: they stay raw JSON and are forwarded byte for
// byte, so every client parses exactly the numbers the sender wrote. It only
// checks the envelope clients check (decodeServerMessage), so it never
// sequences a batch the clients would drop (that would leave a gap that
// blocks every client).

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

// Mirrors of src/core/collab/protocol.ts: keep both sides equal
pub const PROTOCOL_VERSION: u32 = 1; // COLLAB_PROTOCOL_VERSION
pub const MAX_PEERS: usize = 10; // MAX_COLLAB_PEERS
pub const MAX_OPS_PER_BATCH: usize = 200_000; // MAX_OPS_PER_BATCH
pub const ID_BLOCK_SIZE: u64 = 1 << 20; // ID_BLOCK_SIZE
pub const INITIAL_ID_BLOCKS: usize = 2; // INITIAL_ID_BLOCKS
pub const MAX_MESSAGE_BYTES: usize = 32 * 1024 * 1024; // MAX_MESSAGE_BYTES
// Largest integer a JS number holds exactly (Number.isSafeInteger)
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub type ClientId = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct IdBlock {
    pub start: u64,
    pub size: u64,
}

struct LoggedBatch {
    seq: u64,
    client_id: ClientId,
    batch_id: u64,
    ops: Box<RawValue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchOut<'a> {
    seq: u64,
    client_id: ClientId,
    batch_id: u64,
    ops: &'a RawValue,
}

impl LoggedBatch {
    fn out(&self) -> BatchOut<'_> {
        BatchOut {
            seq: self.seq,
            client_id: self.client_id,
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

#[derive(Serialize)]
struct PeerMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(rename = "clientId")]
    client_id: ClientId,
}

#[derive(Serialize)]
struct ClosedMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    reason: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WelcomeOut<'a> {
    protocol: u32,
    client_id: ClientId,
    host_id: ClientId,
    snapshot: &'a RawValue,
    backlog: Vec<BatchOut<'a>>,
    id_blocks: Vec<IdBlock>,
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

pub fn peer_joined_message(client_id: ClientId) -> String {
    encode(&PeerMessage {
        kind: "peerJoined",
        client_id,
    })
}

pub fn peer_left_message(client_id: ClientId) -> String {
    encode(&PeerMessage {
        kind: "peerLeft",
        client_id,
    })
}

pub fn session_closed_message(reason: &str) -> String {
    encode(&ClosedMessage {
        kind: "sessionClosed",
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
    // The chart at sequence 0, as the host sent it
    snapshot: Box<RawValue>,
    log: Vec<LoggedBatch>,
    seq: u64,
    clients: Vec<ClientId>,
    next_client_id: ClientId,
    next_block_start: u64,
    host_id: ClientId,
}

impl Sequencer {
    // The host is the first client. `id_floor` is the first id above every
    // note and section id of the snapshot (idFloorFor in noteIds.ts).
    pub fn new(snapshot: Box<RawValue>, id_floor: u64) -> Self {
        Sequencer {
            snapshot,
            log: Vec::new(),
            seq: 0,
            clients: vec![1],
            next_client_id: 2,
            next_block_start: id_floor.max(1),
            host_id: 1,
        }
    }

    pub fn host_id(&self) -> ClientId {
        self.host_id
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
    // every batch so far + its id blocks)
    pub fn join(&mut self) -> Result<(ClientId, String), SequencerError> {
        if self.clients.len() >= MAX_PEERS {
            return Err(SequencerError::RoomFull);
        }
        let client_id = self.next_client_id;
        self.next_client_id += 1;
        self.clients.push(client_id);
        let id_blocks = self.take_initial_blocks();
        let welcome = encode(&WelcomeMessage {
            kind: "welcome",
            welcome: WelcomeOut {
                protocol: PROTOCOL_VERSION,
                client_id,
                host_id: self.host_id,
                snapshot: &self.snapshot,
                backlog: self.log.iter().map(LoggedBatch::out).collect(),
                id_blocks,
            },
        });
        Ok((client_id, welcome))
    }

    pub fn leave(&mut self, client_id: ClientId) -> bool {
        let before = self.clients.len();
        self.clients.retain(|&c| c != client_id);
        self.clients.len() != before
    }

    pub fn is_client(&self, client_id: ClientId) -> bool {
        self.clients.contains(&client_id)
    }

    // Handles one message from a client (submit or id block request)
    pub fn handle(&mut self, from: ClientId, text: &str) -> Result<Outcome, SequencerError> {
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
                let batch = LoggedBatch {
                    seq: self.seq + 1,
                    client_id: from,
                    batch_id,
                    ops,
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

    #[test]
    fn numbers_batches_and_keeps_ops_byte_for_byte() {
        let mut seq = Sequencer::new(snapshot(), 10);
        let ops = r#"[{"kind":"noteUpdate","id":1,"set":{"time":1234.50000001}}]"#;
        let out = seq.handle(1, &submit(7, ops)).unwrap();
        let Outcome::Broadcast(text) = out else {
            panic!("expected a broadcast");
        };
        assert!(text.contains(ops));
        assert!(text.contains(r#""seq":1"#));
        assert!(text.contains(r#""clientId":1"#));
        assert!(text.contains(r#""batchId":7"#));
        assert_eq!(seq.last_seq(), 1);
    }

    #[test]
    fn welcome_has_snapshot_backlog_and_blocks_above_the_floor() {
        let mut seq = Sequencer::new(snapshot(), 500);
        let host_blocks = seq.take_initial_blocks();
        assert_eq!(host_blocks[0].start, 500);
        seq.handle(1, &submit(1, r#"[{"kind":"noteRemove","id":3}]"#))
            .unwrap();
        let (id, welcome) = seq.join().unwrap();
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
        let mut seq = Sequencer::new(snapshot(), 1);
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
        let mut seq = Sequencer::new(snapshot(), 1);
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
        let mut seq = Sequencer::new(snapshot(), 1);
        assert_eq!(
            seq.handle(5, &submit(1, "[]")),
            Err(SequencerError::UnknownClient)
        );
        for _ in 1..MAX_PEERS {
            seq.join().unwrap();
        }
        assert_eq!(seq.join().unwrap_err(), SequencerError::RoomFull);
        assert!(seq.leave(2));
        assert!(!seq.leave(2));
        assert!(seq.join().is_ok());
    }

    #[test]
    fn builds_peer_and_closed_messages() {
        assert_eq!(
            peer_joined_message(3),
            r#"{"type":"peerJoined","clientId":3}"#
        );
        assert_eq!(peer_left_message(3), r#"{"type":"peerLeft","clientId":3}"#);
        assert_eq!(
            session_closed_message("bye"),
            r#"{"type":"sessionClosed","reason":"bye"}"#
        );
    }
}
