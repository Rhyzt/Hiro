// Network side of a collab session, over iroh (QUIC, direct when possible,
// through n0's public relays otherwise).
//
// Host: one task owns the sequencer. Every guest connection and the host's
// own frontend talk to it through messages, so batches are numbered in one
// place, in arrival order. A guest that falls too far behind is dropped
// instead of holding everyone back.
//
// Guest: connects with the invite, sends `hello`, and then relays frames
// between the connection and its frontend.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use iroh::endpoint::{Connection, Incoming, RecvStream, SendStream, presets};
use iroh::{Endpoint, EndpointAddr};
use iroh_tickets::endpoint::EndpointTicket;
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;

use super::sequencer::{
    self, ClientId, IdBlock, MAX_MESSAGE_BYTES, Outcome, PROTOCOL_VERSION, Sequencer,
};
use super::wire::{self, ALPN, MAX_HELLO_BYTES, MAX_WELCOME_BYTES};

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

const HOST_ENDED: &str = "The host ended the session";

// --- Host ---

enum HostEvent {
    Join {
        protocol: u32,
        secret: String,
        reply: oneshot::Sender<Result<Joined, String>>,
    },
    FromGuest {
        client_id: ClientId,
        text: String,
    },
    FromHost {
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

pub struct HostSession {
    events: mpsc::UnboundedSender<HostEvent>,
    endpoint: Endpoint,
}

pub struct HostStart {
    pub session: HostSession,
    pub invite: String,
    pub host_id: ClientId,
    pub id_blocks: Vec<IdBlock>,
}

pub async fn start_host(
    snapshot: Box<RawValue>,
    id_floor: u64,
    frontend: Channel<String>,
) -> Result<HostStart, String> {
    let secret = wire::new_secret()?;
    let endpoint = Endpoint::builder(presets::N0)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .map_err(|e| format!("Could not open the network endpoint: {e}"))?;
    let _ = timeout(ONLINE_TIMEOUT, endpoint.online()).await;
    let invite = wire::encode_invite(&secret, &EndpointTicket::new(endpoint.addr()));

    let mut sequencer = Sequencer::new(snapshot, id_floor);
    let host_id = sequencer.host_id();
    let id_blocks = sequencer.take_initial_blocks();

    let (events, rx) = mpsc::unbounded_channel();
    let state = HostState {
        sequencer,
        secret,
        guests: HashMap::new(),
        frontend,
    };
    tauri::async_runtime::spawn(run_host(state, rx));
    tauri::async_runtime::spawn(accept_guests(endpoint.clone(), events.clone()));
    Ok(HostStart {
        session: HostSession { events, endpoint },
        invite,
        host_id,
        id_blocks,
    })
}

impl HostSession {
    // A message from the host's own frontend (it is a client like any other)
    pub fn send(&self, text: String) -> Result<(), String> {
        self.events
            .send(HostEvent::FromHost { text })
            .map_err(|_| "The collab session has ended".to_string())
    }

    pub async fn close(self) {
        let (ack, done) = oneshot::channel();
        if self.events.send(HostEvent::Shutdown { ack }).is_ok() {
            let _ = timeout(CLOSE_TIMEOUT, done).await;
        }
        let _ = timeout(CLOSE_TIMEOUT, self.endpoint.close()).await;
    }
}

struct HostState {
    sequencer: Sequencer,
    secret: String,
    guests: HashMap<ClientId, mpsc::Sender<Arc<str>>>,
    frontend: Channel<String>,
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

    // Dropping the sender ends that guest's writer, which closes the stream
    fn drop_guest(&mut self, client_id: ClientId) {
        if self.guests.remove(&client_id).is_some() {
            self.sequencer.leave(client_id);
            self.broadcast(&sequencer::peer_left_message(client_id), None);
        }
    }

    fn join(&mut self, protocol: u32, secret: &str) -> Result<(ClientId, String), String> {
        if protocol != PROTOCOL_VERSION {
            return Err(format!(
                "This session needs another Hiro version (collab protocol {PROTOCOL_VERSION}, yours is {protocol})"
            ));
        }
        if !wire::same_secret(secret, &self.secret) {
            return Err("This invite is not valid for the session".to_string());
        }
        let (client_id, welcome) = self.sequencer.join().map_err(|e| e.to_string())?;
        if welcome.len() > MAX_WELCOME_BYTES {
            self.sequencer.leave(client_id);
            return Err("The session is too large to join".to_string());
        }
        Ok((client_id, welcome))
    }

    fn handle(&mut self, from: ClientId, text: &str) {
        match self.sequencer.handle(from, text) {
            Ok(Outcome::Broadcast(message)) => self.broadcast(&message, None),
            Ok(Outcome::Reply(message)) => self.send_to(from, message),
            Err(e) => eprintln!("[collab] dropped a message from client {from}: {e}"),
        }
    }
}

async fn run_host(mut state: HostState, mut rx: mpsc::UnboundedReceiver<HostEvent>) {
    while let Some(event) = rx.recv().await {
        match event {
            HostEvent::Join {
                protocol,
                secret,
                reply,
            } => match state.join(protocol, &secret) {
                Ok((client_id, welcome)) => {
                    let (tx, outbound) = mpsc::channel(GUEST_QUEUE);
                    let joined = Joined {
                        client_id,
                        welcome,
                        outbound,
                    };
                    if reply.send(Ok(joined)).is_ok() {
                        state.guests.insert(client_id, tx);
                        state
                            .broadcast(&sequencer::peer_joined_message(client_id), Some(client_id));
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

async fn accept_guests(endpoint: Endpoint, events: mpsc::UnboundedSender<HostEvent>) {
    // Ends when the endpoint is closed
    while let Some(incoming) = endpoint.accept().await {
        let events = events.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = serve_guest(incoming, events).await {
                eprintln!("[collab] guest connection ended: {e}");
            }
        });
    }
}

async fn serve_guest(
    incoming: Incoming,
    events: mpsc::UnboundedSender<HostEvent>,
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

    let (reply, answer) = oneshot::channel();
    events
        .send(HostEvent::Join {
            protocol: hello.protocol,
            secret: hello.secret,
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
    if let Err(e) = wire::write_frame(&mut send, &joined.welcome).await {
        let _ = events.send(HostEvent::Left { client_id });
        return Err(e.to_string());
    }
    drop(joined.welcome);
    tauri::async_runtime::spawn(write_guest(send, joined.outbound, conn.clone()));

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
    let _ = events.send(HostEvent::Left { client_id });
    conn.close(0u32.into(), b"left");
    result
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

pub struct GuestSession {
    outbound: mpsc::UnboundedSender<String>,
    endpoint: Endpoint,
    conn: Connection,
}

pub async fn join(invite: &str, frontend: Channel<String>) -> Result<GuestSession, String> {
    let (secret, ticket) = wire::parse_invite(invite)?;
    let endpoint = Endpoint::bind(presets::N0)
        .await
        .map_err(|e| format!("Could not open the network endpoint: {e}"))?;
    match connect_and_greet(&endpoint, ticket, &secret, &frontend).await {
        Ok(session) => Ok(session),
        Err(e) => {
            let _ = timeout(CLOSE_TIMEOUT, endpoint.close()).await;
            Err(e)
        }
    }
}

async fn connect_and_greet(
    endpoint: &Endpoint,
    ticket: EndpointTicket,
    secret: &str,
    frontend: &Channel<String>,
) -> Result<GuestSession, String> {
    let addr: EndpointAddr = ticket.into();
    let conn = timeout(CONNECT_TIMEOUT, endpoint.connect(addr, ALPN))
        .await
        .map_err(|_| "Could not reach the host (timed out)".to_string())?
        .map_err(|e| format!("Could not reach the host: {e}"))?;
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
    wire::write_frame(&mut send, &wire::hello_message(PROTOCOL_VERSION, secret))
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
    // The welcome goes first, the reader only starts after it
    frontend.send(first).map_err(|e| e.to_string())?;

    let (outbound, rx) = mpsc::unbounded_channel();
    tauri::async_runtime::spawn(read_host(recv, frontend.clone()));
    tauri::async_runtime::spawn(write_host(send, rx));
    Ok(GuestSession {
        outbound,
        endpoint: endpoint.clone(),
        conn,
    })
}

async fn read_host(mut recv: RecvStream, frontend: Channel<String>) {
    let reason = loop {
        match wire::read_frame(&mut recv, MAX_MESSAGE_BYTES).await {
            Ok(Some(text)) => {
                if frontend.send(text).is_err() {
                    return;
                }
            }
            Ok(None) => break HOST_ENDED.to_string(),
            Err(e) => break format!("Connection to the host was lost ({e})"),
        }
    };
    let _ = frontend.send(sequencer::session_closed_message(&reason));
}

async fn write_host(mut send: SendStream, mut rx: mpsc::UnboundedReceiver<String>) {
    while let Some(text) = rx.recv().await {
        if wire::write_frame(&mut send, &text).await.is_err() {
            return;
        }
    }
    let _ = send.finish();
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

    pub async fn close(self) {
        drop(self.outbound);
        self.conn.close(0u32.into(), b"left");
        let _ = timeout(CLOSE_TIMEOUT, self.endpoint.close()).await;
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

    #[tokio::test]
    #[ignore]
    async fn host_and_guest_exchange_batches() {
        let (host_channel, host_inbox) = collector();
        let started = start_host(snapshot(), 1, host_channel).await.unwrap();
        let (guest_channel, guest_inbox) = collector();
        let guest = join(&started.invite, guest_channel).await.unwrap();

        assert!(guest_inbox.lock().unwrap()[0].starts_with(r#"{"type":"welcome""#));
        assert!(wait_for(&host_inbox, r#""type":"peerJoined""#).await);

        let ops = r#"[{"kind":"noteRemove","id":3}]"#;
        guest
            .send(format!(r#"{{"type":"submit","batchId":1,"ops":{ops}}}"#))
            .unwrap();
        assert!(wait_for(&host_inbox, ops).await);
        assert!(wait_for(&guest_inbox, r#""seq":1"#).await);

        started
            .session
            .send(r#"{"type":"submit","batchId":1,"ops":[]}"#.to_string())
            .unwrap();
        assert!(wait_for(&guest_inbox, r#""seq":2"#).await);

        started.session.close().await;
        assert!(wait_for(&guest_inbox, r#""type":"sessionClosed""#).await);
        guest.close().await;
    }

    #[tokio::test]
    #[ignore]
    async fn wrong_secret_is_rejected() {
        let (host_channel, _host_inbox) = collector();
        let started = start_host(snapshot(), 1, host_channel).await.unwrap();
        // HIRO1.<32 hex>.<ticket>: swap the secret
        let mut invite = started.invite.clone();
        invite.replace_range(6..38, &"0".repeat(32));
        let (guest_channel, _guest_inbox) = collector();
        let err = join(&invite, guest_channel).await.err().unwrap();
        assert!(err.contains("not valid"), "unexpected error: {err}");
        started.session.close().await;
    }
}
