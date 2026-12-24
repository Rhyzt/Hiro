// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

mod library;
mod ext_db;
mod lazer_realm;
mod osu_db;
mod skins;
mod set_assets;
mod showcase;
mod workspace;
mod plugins;
mod audio_decode;
mod audio_rate;
mod path_guard;
mod discord;
mod fs_util;
mod minacalc;
mod collab;
#[cfg(windows)]
mod launch_keys;

use std::io::Write;
use tauri::Manager;

// Appends every panic (message + location) to `<app log dir>/panic.log`,
// keeping the default hook so dev builds still print to stderr. Panics are
// recoverable now (unwind), so this is the only trace a release build leaves.
fn install_panic_logger(log_dir: Option<std::path::PathBuf>) {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(dir) = log_dir.as_ref() {
            let _ = std::fs::create_dir_all(dir);
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("panic.log"))
            {
                let secs = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let thread = std::thread::current();
                let _ = writeln!(
                    file,
                    "[{secs}] thread '{}': {info}",
                    thread.name().unwrap_or("<unnamed>")
                );
            }
        }
        default_hook(info);
    }));
}

// Brings the existing window to the front (used when Hiro is launched again)
fn focus_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must stay the first plugin: a second launch exits right away and
        // only focuses this window, so two instances never share the same
        // settings, library cache and map files
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app);
        }))
        // Reopens the window with the size, position and maximized state it
        // had when Hiro was closed (saved in the app config folder). While
        // maximized, the last windowed size is kept for when it is restored.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .setup(|app| {
            install_panic_logger(app.path().app_log_dir().ok());
            collab::cleanup_on_startup(app.handle());
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                launch_keys::pass_to_windows(&window);
            }
            Ok(())
        })
        .on_page_load(|_webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                collab::on_page_start();
            }
        })
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            library::scan_osu_library,
            library::read_osu_bt_thumbnail,
            library::resolve_map_background,
            library::resolve_map_audio_preview,
            library::scan_library,
            library::find_sm_twins,
            library::check_library_fingerprint,
            lazer_realm::resolve_lazer_map_media,
            lazer_realm::clone_lazer_beatmapset,
            workspace::create_new_osu_map,
            workspace::import_map_hitsounds,
            workspace::scan_backup_cleanup,
            workspace::purge_old_backups,
            workspace::copy_audio_into_map_dir,
            workspace::copy_background_into_map_dir,
            workspace::copy_video_into_map_dir,
            workspace::read_audio_metadata,
            workspace::create_sibling_osu_difficulty,
            workspace::extract_chart_package,
            workspace::read_external_chart_text,
            audio_decode::detect_audio_priming_ms,
            audio_decode::decode_audio_pcm_stream,
            audio_decode::cancel_audio_decode,
            workspace::open_in_file_manager,
            workspace::delete_beatmapset_folder,
            workspace::delete_osu_file,
            workspace::copy_to_library,
            workspace::create_converted_set,
            workspace::list_song_packs,
            workspace::resolve_song_destination,
            set_assets::scan_unused_assets,
            set_assets::trash_unused_assets,
            workspace::export_chart_package,
            workspace::write_export_file,
            workspace::write_text_file_synced,
            workspace::read_text_template,
            workspace::import_chart_source,
            plugins::list_user_plugins,
            plugins::import_user_plugin,
            plugins::delete_user_plugin,
            plugins::create_sample_plugin,
            plugins::open_plugins_dir,
            skins::import_osu_skin,
            skins::read_skin_ini_layout,
            skins::import_skin_asset,
            skins::list_native_skins,
            skins::save_native_skin,
            skins::delete_native_skin,
            skins::read_skin_asset,
            showcase::import_showcase_sticker,
            showcase::list_showcase_stickers,
            showcase::delete_showcase_sticker,
            audio_rate::create_rate_audio_mp3,
            audio_rate::create_rate_audios_mp3,
            path_guard::authorize_library_roots,
            discord::set_discord_presence,
            minacalc::compute_minacalc,
            minacalc::compute_minacalc_blocks,
            minacalc::cancel_minacalc,
            collab::collab_identity,
            collab::collab_host,
            collab::collab_join,
            collab::collab_send,
            collab::collab_leave,
            collab::collab_share_assets,
            collab::collab_fetch_offer,
            collab::collab_answer_offer,
            collab::collab_download_assets,
            collab::collab_offer_asset,
            collab::collab_save_session_copy,
            collab::collab_checkpoint,
            collab::collab_reset_identity,
            collab::collab_set_admission,
            collab::collab_answer_join,
            collab::collab_kick,
            collab::collab_unblock,
            collab::collab_new_invite,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                discord::shutdown();
                collab::shutdown();
            }
        });
}


