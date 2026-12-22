// Collaborative mapping (see src/core/collab/* for the editing side). The
// frontend hosts or joins one session at a time. Messages from the session
// reach it in order through the Channel it passes in; it sends its own
// messages with collab_send. The network endpoint only exists while a
// session is active.
//
// Map files: the host shares the files its chart uses (collab_host,
// collab_share_assets); a guest downloads them into a session folder under
// `<app data>/collab/sessions` (collab_download_assets) and may offer a
// background or hitsound to the host (collab_offer_asset). Session folders
// are kept after leaving, for "Save a copy", until the next join or start.

mod assets;
mod identity;
mod net;
mod sequencer;
mod transfer;
mod wire;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime};

use crate::path_guard::{PathGate, app_data_root};
use assets::{AssetKind, AssetSpec, SavedCopy};

const ALREADY_ACTIVE: &str = "A collab session is already active";
const NOT_HOSTING: &str = "You are not hosting a collab session";
const NOT_GUEST: &str = "You have not joined a collab session";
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

// The session and the token the frontend started it with. A late
// collab_leave of an earlier session carries another token, so it never
// closes the one that came after.
static ACTIVE: Mutex<Option<(String, Active)>> = Mutex::new(None);

fn active() -> MutexGuard<'static, Option<(String, Active)>> {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
}

// Joins in progress by token: sending gives one up (collab_leave while it
// connects or waits for the host)
type JoinCancels = Vec<(String, tokio::sync::oneshot::Sender<()>)>;
static JOIN_CANCEL: Mutex<JoinCancels> = Mutex::new(Vec::new());

fn join_cancel() -> MutexGuard<'static, JoinCancels> {
    JOIN_CANCEL.lock().unwrap_or_else(|e| e.into_inner())
}

// The session of `token`, out of its slot; None when another one is there
fn take_session<T>(slot: &mut Option<(String, T)>, token: &str) -> Option<T> {
    match slot {
        Some((owner, _)) if owner == token => slot.take().map(|(_, session)| session),
        _ => None,
    }
}

fn take_join<T>(joins: &mut Vec<(String, T)>, token: &str) -> Option<T> {
    let index = joins.iter().position(|(owner, _)| owner == token)?;
    Some(joins.swap_remove(index).1)
}

// Stores a session that just started; gives it back if another one won
fn install(token: String, session: Active) -> Result<(), Active> {
    let mut slot = active();
    if slot.is_some() {
        return Err(session);
    }
    *slot = Some((token, session));
    Ok(())
}

fn hosted() -> Result<net::HostSession, String> {
    match &*active() {
        Some((_, Active::Host(session))) => Ok(session.clone()),
        _ => Err(NOT_HOSTING.to_string()),
    }
}

fn joined() -> Result<net::GuestSession, String> {
    match &*active() {
        Some((_, Active::Guest(session))) => Ok(session.clone()),
        _ => Err(NOT_GUEST.to_string()),
    }
}

fn dirs<R: Runtime>(app: &AppHandle<R>) -> Result<assets::CollabDirs, String> {
    Ok(assets::collab_dirs(&app_data_root(app)?))
}

fn load_identity<R: Runtime>(app: &AppHandle<R>) -> Result<identity::Identity, String> {
    identity::identity(&dirs(app)?.identity)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityInfo {
    // The mapper's uid (endpoint id, hex)
    uid: String,
    // False: another Hiro holds the identity file; this one is temporary
    persistent: bool,
}

// This Hiro's collab uid (created on first use)
#[tauri::command]
pub async fn collab_identity(app: AppHandle) -> Result<IdentityInfo, String> {
    let identity = tauri::async_runtime::spawn_blocking(move || load_identity(&app))
        .await
        .map_err(|e| e.to_string())??;
    Ok(IdentityInfo {
        uid: identity.key.public().to_string(),
        persistent: identity.persistent,
    })
}

// Replaces this Hiro's collab uid with a new one (for a Hiro whose data
// folder was copied from another computer). Not during a session.
#[tauri::command]
pub async fn collab_reset_identity(app: AppHandle) -> Result<IdentityInfo, String> {
    if active().is_some() {
        return Err("Leave the collab session first".to_string());
    }
    let path = dirs(&app)?.identity;
    let identity = tauri::async_runtime::spawn_blocking(move || identity::reset(&path))
        .await
        .map_err(|e| e.to_string())??;
    Ok(IdentityInfo {
        uid: identity.key.public().to_string(),
        persistent: identity.persistent,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostOptions {
    // Folder of the chart; only files inside it are shared
    map_dir: String,
    map_file_name: String,
    // Offset guests apply to this map (None: they keep their own)
    audio_offset_ms: Option<f64>,
    assets: Vec<AssetSpec>,
    // What other mappers see of the host
    profile: wire::Profile,
    // Who may join (changed later with collab_set_admission)
    #[serde(default)]
    admission: net::Admission,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStarted {
    invite: String,
    client_id: u32,
    host_id: u32,
    uid: String,
    // The host's profile as guests see it (cleaned)
    profile: wire::Profile,
    id_blocks: Vec<sequencer::IdBlock>,
    skipped: Vec<String>,
}

// Starts a session from `snapshot` (the chart JSON) and returns the invite.
// `id_floor` is the first id above every note and section id of the chart.
// `token` names the session for collab_leave.
#[tauri::command]
pub async fn collab_host(
    app: AppHandle,
    token: String,
    snapshot: String,
    id_floor: u64,
    options: HostOptions,
    on_message: Channel<String>,
) -> Result<HostStarted, String> {
    if active().is_some() {
        return Err(ALREADY_ACTIVE.to_string());
    }
    let map_dir = PathBuf::from(&options.map_dir);
    PathGate::from_app(&app).check(&map_dir)?;
    let snapshot = RawValue::from_string(snapshot)
        .map_err(|_| "The chart could not be shared (invalid JSON)".to_string())?;
    let dirs = dirs(&app)?;
    let identity_app = app.clone();
    let identity = tauri::async_runtime::spawn_blocking(move || load_identity(&identity_app))
        .await
        .map_err(|e| e.to_string())??;
    let profile = wire::clean_profile(options.profile);
    let config = net::HostConfig {
        snapshot,
        id_floor,
        info: sequencer::SessionInfo {
            map_file_name: assets::clean_file_name(&options.map_file_name).unwrap_or_default(),
            audio_offset_ms: options.audio_offset_ms.filter(|v| v.is_finite()),
        },
        key: identity.key,
        profile: profile.clone(),
        map_dir,
        assets: options.assets,
        incoming_dir: dirs.incoming,
        admission: options.admission,
    };
    let started = net::start_host(config, on_message).await?;
    let reply = HostStarted {
        invite: started.invite,
        client_id: started.host_id,
        host_id: started.host_id,
        uid: started.uid,
        profile,
        id_blocks: started.id_blocks,
        skipped: started.skipped,
    };
    if let Err(session) = install(token, Active::Host(started.session)) {
        session.close().await;
        return Err(ALREADY_ACTIVE.to_string());
    }
    Ok(reply)
}

// Shares the map files the host's chart uses now; new or changed ones reach
// every guest. Returns the files that could not be shared.
#[tauri::command]
pub async fn collab_share_assets(assets: Vec<AssetSpec>) -> Result<Vec<String>, String> {
    Ok(hosted()?.share_assets(assets).await)
}

// Host: its chart after batch `seq` (JSON); later welcomes start from it
// instead of replaying every batch since the start
#[tauri::command]
pub fn collab_checkpoint(seq: u64, snapshot: String) -> Result<(), String> {
    hosted()?.checkpoint(seq, snapshot)
}

// Downloads a file a guest offered (the host accepted it); returns its path
#[tauri::command]
pub async fn collab_fetch_offer(client_id: u32, offer_id: u64) -> Result<String, String> {
    let path = hosted()?.fetch_offer(client_id, offer_id).await?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn collab_answer_offer(
    client_id: u32,
    offer_id: u64,
    accepted: bool,
    file_name: Option<String>,
    reason: Option<String>,
) -> Result<(), String> {
    hosted()?.answer_offer(
        client_id,
        offer_id,
        accepted,
        file_name.as_deref(),
        reason.as_deref(),
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinStarted {
    session_dir: String,
}

// A session folder to download into: the one given (a rejoin keeps its
// files) or a new one, after removing the folders of earlier sessions
fn prepare_session_dir(sessions_root: &Path, reuse: Option<&str>) -> Result<PathBuf, String> {
    std::fs::create_dir_all(sessions_root)
        .map_err(|e| format!("Could not create the session folder: {e}"))?;
    if let Some(reuse) = reuse {
        let root = std::fs::canonicalize(sessions_root).map_err(|e| e.to_string())?;
        if let Ok(dir) = std::fs::canonicalize(reuse) {
            if dir.starts_with(&root) && dir != root && dir.is_dir() {
                return Ok(dir);
            }
        }
    }
    assets::purge_dir_contents(sessions_root);
    let dir = sessions_root.join(assets::new_folder_id()?);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the session folder: {e}"))?;
    Ok(dir)
}

// Joins the session of `invite`. Resolves once the welcome was sent to
// `on_message` (always its first message). Download progress of map files
// goes to `on_asset`. Fails with { message, code? } (net::JoinFailure).
// `token` names the join, then its session, for collab_leave.
#[tauri::command]
pub async fn collab_join(
    app: AppHandle,
    token: String,
    invite: String,
    profile: wire::Profile,
    reuse_session_dir: Option<String>,
    on_message: Channel<String>,
    on_asset: Channel<String>,
) -> Result<JoinStarted, net::JoinFailure> {
    if active().is_some() {
        return Err(ALREADY_ACTIVE.to_string().into());
    }
    let (cancel_tx, cancel) = tokio::sync::oneshot::channel();
    join_cancel().push((token.clone(), cancel_tx));
    let joined = start_join(
        app,
        &invite,
        profile,
        reuse_session_dir,
        on_message,
        on_asset,
        cancel,
    )
    .await;
    // Left at the last moment: collab_leave already took the token
    let left = take_join(&mut join_cancel(), &token).is_none();
    let session = joined?;
    if left {
        session.close().await;
        return Err(net::JOIN_CANCELLED.to_string().into());
    }
    let reply = JoinStarted {
        session_dir: session.session_dir().to_string_lossy().to_string(),
    };
    if let Err(session) = install(token, Active::Guest(session)) {
        session.close().await;
        return Err(ALREADY_ACTIVE.to_string().into());
    }
    Ok(reply)
}

async fn start_join(
    app: AppHandle,
    invite: &str,
    profile: wire::Profile,
    reuse_session_dir: Option<String>,
    on_message: Channel<String>,
    on_asset: Channel<String>,
    cancel: tokio::sync::oneshot::Receiver<()>,
) -> Result<net::GuestSession, net::JoinFailure> {
    let dirs = dirs(&app)?;
    let sessions = dirs.sessions.clone();
    let identity_app = app.clone();
    let (session_dir, identity) = tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, String>((
            prepare_session_dir(&sessions, reuse_session_dir.as_deref())?,
            load_identity(&identity_app)?,
        ))
    })
    .await
    .map_err(|e| e.to_string())??;
    let config = net::GuestConfig {
        session_dir,
        cache_dir: dirs.cache,
        asset_events: on_asset,
        key: identity.key,
        profile,
    };
    net::join(invite, on_message, config, cancel).await
}

#[tauri::command]
pub fn collab_download_assets(ids: Vec<u64>) -> Result<(), String> {
    joined()?.download(ids);
    Ok(())
}

// Offers a background or hitsound file to the host
#[tauri::command]
pub async fn collab_offer_asset(
    app: AppHandle,
    path: String,
    kind: AssetKind,
    preview: Option<String>,
) -> Result<net::OfferSent, String> {
    let path = PathBuf::from(path);
    PathGate::from_app(&app).check(&path)?;
    joined()?.offer_asset(path, kind, preview).await
}

// One encoded client message (submit / requestIdBlock / presence)
#[tauri::command]
pub fn collab_send(message: String) -> Result<(), String> {
    match &*active() {
        Some((_, Active::Host(session))) => session.send(message),
        Some((_, Active::Guest(session))) => session.send(message),
        None => Err("No collab session is active".to_string()),
    }
}

// Host: who may join (policy, whitelist, room locked, default role)
#[tauri::command]
pub fn collab_set_admission(admission: net::Admission) -> Result<(), String> {
    hosted()?.set_admission(admission)
}

// Host: lets a waiting mapper in or not (`always`: also whitelist them)
#[tauri::command]
pub fn collab_answer_join(request_id: u64, accept: bool, always: bool) -> Result<(), String> {
    hosted()?.answer_join(request_id, accept, always)
}

// Host: removes a mapper (`block`: they cannot come back this session)
#[tauri::command]
pub fn collab_kick(client_id: u32, block: bool) -> Result<(), String> {
    hosted()?.kick(client_id, block)
}

#[tauri::command]
pub fn collab_unblock(uid: String) -> Result<(), String> {
    hosted()?.unblock(uid)
}

// Host: a new invite (the old one stops letting new mappers in)
#[tauri::command]
pub fn collab_new_invite() -> Result<String, String> {
    hosted()?.new_invite()
}

// Leaves the session started with `token`, or gives up that join while it is
// in progress. Any other session stays.
#[tauri::command]
pub async fn collab_leave(token: String) {
    if let Some(cancel) = take_join(&mut join_cancel(), &token) {
        let _ = cancel.send(());
    }
    let session = take_session(&mut active(), &token);
    if let Some(session) = session {
        session.close().await;
    }
}

// Copies the files of a guest session plus `chart_text` into a new folder
// of `target_root` (the Hiro Workspace)
#[tauri::command]
pub async fn collab_save_session_copy(
    app: AppHandle,
    session_dir: String,
    target_root: String,
    folder_name: String,
    map_file_name: String,
    chart_text: String,
) -> Result<SavedCopy, String> {
    let sessions_root = dirs(&app)?.sessions;
    let target = PathBuf::from(target_root);
    PathGate::from_app(&app).check(&target)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = std::fs::canonicalize(&sessions_root).map_err(|e| e.to_string())?;
        let dir = std::fs::canonicalize(&session_dir)
            .map_err(|_| "The files of that session are gone".to_string())?;
        if !dir.starts_with(&root) || dir == root {
            return Err("That is not a collab session folder".to_string());
        }
        assets::save_session_copy(&dir, &target, &folder_name, &map_file_name, &chart_text)
    })
    .await
    .map_err(|e| e.to_string())?
}

// Removes what earlier runs left behind (session folders, unfinished
// uploads) and trims the download cache
pub fn cleanup_on_startup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dirs) = dirs(app) else {
        return;
    };
    std::thread::spawn(move || {
        assets::purge_dir_contents(&dirs.sessions);
        assets::purge_dir_contents(&dirs.incoming);
        assets::prune_cache(&dirs.cache);
    });
}

// The page starts over (e.g. reloaded from the crash screen): it no longer
// knows the token of what the page before it started, so that ends here
pub fn on_page_start() {
    for (_, cancel) in join_cancel().drain(..) {
        let _ = cancel.send(());
    }
    let session = active().take();
    if let Some((_, session)) = session {
        tauri::async_runtime::spawn(session.close());
    }
}

// Leaves the session before the process exits, so guests learn right away
// that the host is gone
pub fn shutdown() {
    let session = active().take();
    if let Some((_, session)) = session {
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, session.close()).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_leave_only_ends_its_own_session() {
        let mut slot = Some(("new".to_string(), 7));
        assert_eq!(take_session(&mut slot, "old"), None);
        assert!(slot.is_some());
        assert_eq!(take_session(&mut slot, "new"), Some(7));
        assert_eq!(take_session(&mut slot, "new"), None);

        // Two joins at once: each token finds its own
        let mut joins = vec![("a".to_string(), 1), ("b".to_string(), 2)];
        assert_eq!(take_join(&mut joins, "a"), Some(1));
        assert_eq!(take_join(&mut joins, "a"), None);
        assert_eq!(take_join(&mut joins, "b"), Some(2));
    }

    #[test]
    fn session_folders_are_replaced_unless_reused() {
        let root = std::env::temp_dir().join("hiro_collab_session_dirs");
        let _ = std::fs::remove_dir_all(&root);
        let first = prepare_session_dir(&root, None).unwrap();
        std::fs::write(first.join("audio.mp3"), b"x").unwrap();
        let reused = prepare_session_dir(&root, Some(&first.to_string_lossy())).unwrap();
        assert_eq!(reused, std::fs::canonicalize(&first).unwrap());
        assert!(reused.join("audio.mp3").exists());
        // Outside the sessions folder: a new folder, the old one is gone
        let outside = std::env::temp_dir();
        let second = prepare_session_dir(&root, Some(&outside.to_string_lossy())).unwrap();
        assert_ne!(second, first);
        assert!(!first.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
