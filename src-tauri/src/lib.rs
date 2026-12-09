// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

mod library;
mod ext_db;
mod lazer_realm;
mod osu_db;
mod skins;
mod workspace;
mod plugins;
mod audio_decode;
mod audio_rate;
mod path_guard;
mod discord;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            library::scan_osu_library,
            library::read_osu_bt_thumbnail,
            library::resolve_map_background,
            library::resolve_map_audio_preview,
            library::scan_library,
            library::check_library_fingerprint,
            lazer_realm::resolve_lazer_map_media,
            lazer_realm::clone_lazer_beatmapset,
            workspace::create_new_osu_map,
            workspace::import_map_hitsounds,
            workspace::scan_backup_cleanup,
            workspace::purge_old_backups,
            workspace::copy_audio_into_map_dir,
            workspace::copy_background_into_map_dir,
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
            workspace::export_chart_package,
            workspace::write_export_file,
            workspace::read_text_template,
            workspace::import_chart_source,
            plugins::list_user_plugins,
            plugins::import_user_plugin,
            plugins::delete_user_plugin,
            plugins::create_sample_plugin,
            plugins::open_plugins_dir,
            skins::import_osu_skin,
            skins::import_skin_asset,
            skins::list_native_skins,
            skins::save_native_skin,
            skins::delete_native_skin,
            skins::read_skin_asset,
            audio_rate::create_rate_audio_mp3,
            audio_rate::create_rate_audios_mp3,
            path_guard::authorize_library_roots,
            discord::set_discord_presence,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                discord::shutdown();
            }
        });
}


