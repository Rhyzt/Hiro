// Collaborative mapping (see src/core/collab/* for the editing side). The
// frontend hosts or joins one session at a time. Messages from the session
// reach it in order through the Channel it passes in; it sends its own
// messages with collab_send. The network endpoint only exists while a
// session is active.

mod net;
mod sequencer;
mod wire;

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use serde_json::value::RawValue;
use tauri::ipc::Channel;

const ALREADY_ACTIVE: &str = "A collab session is already active";
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);

enum Active {
    Host(net::HostSession),
    Guest(net::GuestSession),
}

impl Active {
    async fn close(self) {
        match self {
            Active::Host(session) => session.close().await,
            Active::Guest(session) => session.close().await,
        }
    }
}

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

fn active() -> MutexGuard<'static, Option<Active>> {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
}

// Stores a session that just started; gives it back if another one won
fn install(session: Active) -> Result<(), Active> {
    let mut slot = active();
    if slot.is_some() {
        return Err(session);
    }
    *slot = Some(session);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStarted {
    invite: String,
    client_id: u32,
    host_id: u32,
    id_blocks: Vec<sequencer::IdBlock>,
}

// Starts a session from `snapshot` (the chart JSON) and returns the invite.
// `id_floor` is the first id above every note and section id of the chart.
#[tauri::command]
pub async fn collab_host(
    snapshot: String,
    id_floor: u64,
    on_message: Channel<String>,
) -> Result<HostStarted, String> {
    if active().is_some() {
        return Err(ALREADY_ACTIVE.to_string());
    }
    let snapshot = RawValue::from_string(snapshot)
        .map_err(|_| "The chart could not be shared (invalid JSON)".to_string())?;
    let started = net::start_host(snapshot, id_floor, on_message).await?;
    let reply = HostStarted {
        invite: started.invite,
        client_id: started.host_id,
        host_id: started.host_id,
        id_blocks: started.id_blocks,
    };
    if let Err(session) = install(Active::Host(started.session)) {
        session.close().await;
        return Err(ALREADY_ACTIVE.to_string());
    }
    Ok(reply)
}

// Joins the session of `invite`. Resolves once the welcome was sent to
// `on_message` (always its first message).
#[tauri::command]
pub async fn collab_join(invite: String, on_message: Channel<String>) -> Result<(), String> {
    if active().is_some() {
        return Err(ALREADY_ACTIVE.to_string());
    }
    let session = net::join(&invite, on_message).await?;
    if let Err(session) = install(Active::Guest(session)) {
        session.close().await;
        return Err(ALREADY_ACTIVE.to_string());
    }
    Ok(())
}

// One encoded client message (submit / requestIdBlock)
#[tauri::command]
pub fn collab_send(message: String) -> Result<(), String> {
    match &*active() {
        Some(Active::Host(session)) => session.send(message),
        Some(Active::Guest(session)) => session.send(message),
        None => Err("No collab session is active".to_string()),
    }
}

#[tauri::command]
pub async fn collab_leave() {
    let session = active().take();
    if let Some(session) = session {
        session.close().await;
    }
}

// Leaves the session before the process exits, so guests learn right away
// that the host is gone
pub fn shutdown() {
    let session = active().take();
    if let Some(session) = session {
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, session.close()).await;
        });
    }
}
