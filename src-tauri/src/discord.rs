// Discord Rich Presence over Discord's local IPC pipe. A dedicated thread owns
// the connection, so a slow or missing Discord client never blocks a command.
// The frontend only sends the latest desired presence; this module throttles,
// reconnects and clears it on exit.

use std::sync::OnceLock;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

use discord_rich_presence::activity::{Activity, Assets, Party, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use serde::Deserialize;

// Public client id of the "Hiro" application in the Discord Developer Portal
const DISCORD_APP_ID: &str = "1580128924602466368";
// Art asset uploaded to the Discord application (the Hiro icon)
const LARGE_IMAGE_KEY: &str = "hiro_icon";
// Discord accepts about 5 activity updates per 20 seconds
const MIN_UPDATE_INTERVAL: Duration = Duration::from_secs(4);
const RECONNECT_INTERVAL: Duration = Duration::from_secs(15);
// Re-sends the current activity so a restarted Discord client gets it back
const REFRESH_INTERVAL: Duration = Duration::from_secs(30);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordPresencePayload {
    details: String,
    state: Option<String>,
    large_text: String,
    // Unix time in milliseconds
    start_timestamp_ms: Option<i64>,
    // A collab session: a random id per session (never the invite) and
    // [mappers in it, room size]
    #[serde(default)]
    party_id: Option<String>,
    #[serde(default)]
    party_size: Option<[i32; 2]>,
}

impl DiscordPresencePayload {
    fn to_activity(&self) -> Activity<'_> {
        let mut activity = Activity::new().details(self.details.as_str()).assets(
            Assets::new()
                .large_image(LARGE_IMAGE_KEY)
                .large_text(self.large_text.as_str()),
        );
        if let Some(state) = &self.state {
            activity = activity.state(state.as_str());
        }
        if let (Some(id), Some(size)) = (&self.party_id, self.party_size) {
            activity = activity.party(Party::new().id(id.as_str()).size(size));
        }
        if let Some(start) = self.start_timestamp_ms {
            activity = activity.timestamps(Timestamps::new().start(start));
        }
        activity
    }
}

enum Message {
    Set(Option<DiscordPresencePayload>),
    Shutdown(Sender<()>),
}

static SENDER: OnceLock<Option<Sender<Message>>> = OnceLock::new();

fn sender() -> Option<&'static Sender<Message>> {
    SENDER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel();
            match thread::Builder::new()
                .name("discord-rpc".into())
                .spawn(move || Worker::new().run(rx))
            {
                Ok(_) => Some(tx),
                Err(e) => {
                    eprintln!("[discord] could not start the presence thread: {e}");
                    None
                }
            }
        })
        .as_ref()
}

// Sets (Some) or clears and disconnects (None) Hiro's Discord activity
#[tauri::command]
pub fn set_discord_presence(presence: Option<DiscordPresencePayload>) {
    // Nothing to clear if the presence thread never started
    if presence.is_none() && SENDER.get().is_none() {
        return;
    }
    if let Some(tx) = sender() {
        let _ = tx.send(Message::Set(presence));
    }
}

// Clears the activity before the process exits; some Discord clients keep a
// stale presence around when the pipe just drops
pub fn shutdown() {
    let Some(Some(tx)) = SENDER.get() else {
        return;
    };
    let (ack_tx, ack_rx) = mpsc::channel();
    if tx.send(Message::Shutdown(ack_tx)).is_ok() {
        let _ = ack_rx.recv_timeout(SHUTDOWN_TIMEOUT);
    }
}

struct Worker {
    client: Option<DiscordIpcClient>,
    desired: Option<DiscordPresencePayload>,
    // What Discord currently shows (None while disconnected)
    shown: Option<DiscordPresencePayload>,
    last_send: Option<Instant>,
    last_connect_attempt: Option<Instant>,
}

fn remaining(since: Option<Instant>, interval: Duration) -> Duration {
    since.map_or(Duration::ZERO, |t| interval.saturating_sub(t.elapsed()))
}

impl Worker {
    fn new() -> Self {
        Worker {
            client: None,
            desired: None,
            shown: None,
            last_send: None,
            last_connect_attempt: None,
        }
    }

    fn run(mut self, rx: Receiver<Message>) {
        loop {
            let msg = match self.next_wake() {
                Some(wait) => rx.recv_timeout(wait),
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match msg {
                Ok(Message::Set(presence)) => self.desired = presence,
                Ok(Message::Shutdown(ack)) => {
                    self.disconnect(true);
                    let _ = ack.send(());
                    return;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    self.disconnect(true);
                    return;
                }
            }
            self.pump();
        }
    }

    // How long to sleep before the next pump (None: until a message arrives)
    fn next_wake(&self) -> Option<Duration> {
        match &self.desired {
            None if self.client.is_some() => Some(Duration::ZERO),
            None => None,
            Some(_) if self.desired == self.shown => {
                Some(remaining(self.last_send, REFRESH_INTERVAL))
            }
            Some(_) => {
                let throttle = remaining(self.last_send, MIN_UPDATE_INTERVAL);
                if self.client.is_some() {
                    Some(throttle)
                } else {
                    let reconnect =
                        remaining(self.last_connect_attempt, RECONNECT_INTERVAL);
                    Some(throttle.max(reconnect))
                }
            }
        }
    }

    fn pump(&mut self) {
        let Some(desired) = self.desired.clone() else {
            self.disconnect(true);
            return;
        };
        let changed = self.shown.as_ref() != Some(&desired);
        if !changed && remaining(self.last_send, REFRESH_INTERVAL) > Duration::ZERO {
            return;
        }
        if remaining(self.last_send, MIN_UPDATE_INTERVAL) > Duration::ZERO {
            return;
        }
        if self.client.is_none() {
            if remaining(self.last_connect_attempt, RECONNECT_INTERVAL) > Duration::ZERO {
                return;
            }
            if !self.connect() {
                return;
            }
        }
        if self.send(&desired) {
            return;
        }
        // The pipe broke (Discord closed or restarted): retry once right away
        self.disconnect(false);
        if self.connect() && !self.send(&desired) {
            self.disconnect(false);
        }
    }

    fn connect(&mut self) -> bool {
        self.last_connect_attempt = Some(Instant::now());
        let mut client = DiscordIpcClient::new(DISCORD_APP_ID);
        match client.connect() {
            Ok(()) => {
                self.client = Some(client);
                true
            }
            Err(_) => false,
        }
    }

    fn send(&mut self, presence: &DiscordPresencePayload) -> bool {
        let Some(client) = self.client.as_mut() else {
            return false;
        };
        self.last_send = Some(Instant::now());
        if client.set_activity(presence.to_activity()).is_err() {
            return false;
        }
        // Read Discord's reply so the pipe never backs up
        match client.recv() {
            Ok((_, reply)) => {
                if reply.get("evt").and_then(|v| v.as_str()) == Some("ERROR") {
                    eprintln!("[discord] activity rejected: {reply}");
                }
                self.shown = Some(presence.clone());
                true
            }
            Err(_) => false,
        }
    }

    fn disconnect(&mut self, clear: bool) {
        if let Some(mut client) = self.client.take() {
            if clear {
                let _ = client.clear_activity();
            }
            let _ = client.close();
        }
        self.shown = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_camel_case_payload() {
        let payload: DiscordPresencePayload = serde_json::from_value(serde_json::json!({
            "details": "Editing: Artist - Title",
            "state": "[Insane] · 7K",
            "largeText": "Hiro 0.1.0",
            "startTimestampMs": 1_765_000_000_000_i64,
        }))
        .unwrap();
        assert_eq!(payload.state.as_deref(), Some("[Insane] · 7K"));
        assert_eq!(payload.start_timestamp_ms, Some(1_765_000_000_000));
    }

    #[test]
    fn builds_activity_with_icon_and_optional_fields() {
        let payload = DiscordPresencePayload {
            details: "In Home Screen".into(),
            state: None,
            large_text: "Hiro".into(),
            start_timestamp_ms: None,
            party_id: None,
            party_size: None,
        };
        let json = serde_json::to_value(payload.to_activity()).unwrap();
        assert_eq!(json["details"], "In Home Screen");
        assert_eq!(json["assets"]["large_image"], LARGE_IMAGE_KEY);
        assert!(json.get("state").is_none());
        assert!(json.get("timestamps").is_none());
        assert!(json.get("party").is_none());
    }

    #[test]
    fn shows_a_collab_party() {
        let payload: DiscordPresencePayload = serde_json::from_value(serde_json::json!({
            "details": "Editing a map",
            "largeText": "Hiro",
            "partyId": "abc123",
            "partySize": [3, 10],
        }))
        .unwrap();
        let json = serde_json::to_value(payload.to_activity()).unwrap();
        assert_eq!(json["party"]["id"], "abc123");
        assert_eq!(json["party"]["size"], serde_json::json!([3, 10]));
    }

    #[test]
    fn idle_worker_sleeps_until_a_message_arrives() {
        let worker = Worker::new();
        assert_eq!(worker.next_wake(), None);
    }
}
