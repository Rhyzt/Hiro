use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::io::{self, Read, Seek, SeekFrom, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use crate::{ext_db, fs_util, lazer_realm, osu_db, set_assets};
use crate::path_guard::PathGate;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedOsuMap {
    pub map_path: String,
    pub folder_name: String,
}

pub(crate) fn sanitize_folder_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c| c == ' ' || c == '.');
    let shortened: String = trimmed.chars().take(80).collect();
    let final_name = shortened.trim_matches(|c| c == ' ' || c == '.');
    if final_name.is_empty() {
        "Imported Map".to_string()
    } else if crate::path_guard::is_windows_reserved_name(final_name) {
        // "CON" would open a device, not a folder or file
        format!("_{final_name}")
    } else {
        final_name.to_string()
    }
}

pub(crate) fn unique_dest_folder(
    target_root: &Path,
    base_name: &str,
) -> Result<(String, PathBuf), String> {
    let first = target_root.join(base_name);
    if !first.exists() {
        return Ok((base_name.to_string(), first));
    }
    for i in 2..=1000 {
        let candidate_name = format!("{base_name} ({i})");
        let candidate_path = target_root.join(&candidate_name);
        if !candidate_path.exists() {
            return Ok((candidate_name, candidate_path));
        }
    }
    Err("Could not allocate a unique destination folder.".to_string())
}

pub(crate) fn sanitize_chart_file_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches(|c| c == ' ' || c == '.');
    let lower = trimmed.to_ascii_lowercase();
    let (stem, ext) = if lower.ends_with(".qua") {
        (&trimmed[..trimmed.len() - 4], "qua")
    } else if lower.ends_with(".ssc") {
        (&trimmed[..trimmed.len() - 4], "ssc")
    } else if lower.ends_with(".sm") {
        (&trimmed[..trimmed.len() - 3], "sm")
    } else if lower.ends_with(".osu") {
        (&trimmed[..trimmed.len() - 4], "osu")
    } else {
        (trimmed, "osu")
    };
    let clean = sanitize_folder_name(stem);
    format!("{clean}.{ext}")
}

fn do_create_new_osu(
    target_library_root: &Path,
    folder_base_name: &str,
    osu_file_name: &str,
    osu_content: &str,
    source_audio_path: &Path,
    source_bg_path: Option<&Path>,
) -> Result<ImportedOsuMap, String> {
    if !source_audio_path.is_file() {
        return Err("The selected audio file does not exist.".to_string());
    }
    let audio_name = source_audio_path
        .file_name()
        .ok_or_else(|| "Invalid audio file name.".to_string())?;

    let bg_checked = match source_bg_path {
        Some(p) => {
            if !p.is_file() {
                return Err("The selected background image does not exist.".to_string());
            }
            let name = p
                .file_name()
                .ok_or_else(|| "Invalid background file name.".to_string())?;
            Some((p, name))
        }
        None => None,
    };

    let base_folder = sanitize_folder_name(folder_base_name);
   let safe_osu_name = sanitize_chart_file_name(osu_file_name);

    fs::create_dir_all(target_library_root)
        .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
    let (folder_name, dest_dir) = unique_dest_folder(target_library_root, &base_folder)?;
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create map folder: {e}"))?;

    let dest_osu_path = dest_dir.join(&safe_osu_name);
    let write_result = (|| -> Result<(), String> {
        fs::copy(source_audio_path, dest_dir.join(audio_name))
            .map_err(|e| format!("Could not copy audio file: {e}"))?;
        if let Some((bg_src, bg_name)) = bg_checked {
            fs::copy(bg_src, dest_dir.join(bg_name))
                .map_err(|e| format!("Could not copy background image: {e}"))?;
        }
        fs::write(&dest_osu_path, osu_content.as_bytes())
            .map_err(|e| format!("Could not write .osu file: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_dir_all(&dest_dir);
        return Err(err);
    }

    Ok(ImportedOsuMap {
        map_path: dest_osu_path.to_string_lossy().to_string(),
        folder_name,
    })
}

#[tauri::command]
pub async fn create_new_osu_map(
    app: AppHandle,
    target_library_root: String,
    folder_base_name: String,
    osu_file_name: String,
    osu_content: String,
    source_audio_path: String,
    source_bg_path: Option<String>,
) -> Result<ImportedOsuMap, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&target_library_root))?;
        gate.check(Path::new(&source_audio_path))?;
        if let Some(bg) = source_bg_path.as_deref() {
            gate.check(Path::new(bg))?;
        }
        do_create_new_osu(
            Path::new(&target_library_root),
            &folder_base_name,
            &osu_file_name,
            &osu_content,
            Path::new(&source_audio_path),
            source_bg_path.as_deref().map(Path::new),
        )
    })
    .await
    .map_err(|e| format!("Create map task failed: {e}"))?
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioFileMetadata {
    pub title: Option<String>,
    pub artist: Option<String>,
}

pub(crate) fn read_synchsafe_u32(b: &[u8]) -> u32 {
    ((u32::from(b[0] & 0x7F)) << 21)
        | ((u32::from(b[1] & 0x7F)) << 14)
        | ((u32::from(b[2] & 0x7F)) << 7)
        | u32::from(b[3] & 0x7F)
}

fn remove_unsync(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        out.push(bytes[i]);
        if bytes[i] == 0xFF && i + 1 < bytes.len() && bytes[i + 1] == 0x00 {
            i += 2;
        } else {
            i += 1;
        }
    }
    out
}

fn decode_id3_text(payload: &[u8]) -> Option<String> {
    if payload.is_empty() {
        return None;
    }
    let encoding = payload[0];
    let data = &payload[1..];
    let raw = match encoding {
        0 => {
            // ISO-8859-1 (Latin-1)
            let end = data.iter().position(|&b| b == 0).unwrap_or(data.len());
            data[..end].iter().map(|&b| b as char).collect::<String>()
        }
        1 => {
            // UTF-16 with BOM
            if data.len() < 2 {
                return None;
            }
            let (le, body) = match (data[0], data[1]) {
                (0xFF, 0xFE) => (true, &data[2..]),
                (0xFE, 0xFF) => (false, &data[2..]),
                _ => (true, data),
            };
            let mut units = Vec::with_capacity(body.len() / 2);
            for chunk in body.chunks_exact(2) {
                let u = if le {
                    u16::from_le_bytes([chunk[0], chunk[1]])
                } else {
                    u16::from_be_bytes([chunk[0], chunk[1]])
                };
                if u == 0 {
                    break;
                }
                units.push(u);
            }
            String::from_utf16_lossy(&units)
        }
        2 => {
            // UTF-16BE without BOM
            let mut units = Vec::with_capacity(data.len() / 2);
            for chunk in data.chunks_exact(2) {
                let u = u16::from_be_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    break;
                }
                units.push(u);
            }
            String::from_utf16_lossy(&units)
        }
        3 => {
            // UTF-8
            let end = data.iter().position(|&b| b == 0).unwrap_or(data.len());
            String::from_utf8_lossy(&data[..end]).into_owned()
        }
        _ => return None,
    };
    let trimmed = raw.trim().trim_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn decode_id3v1_field(bytes: &[u8]) -> Option<String> {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    let slice = &bytes[..end];
    let text = match std::str::from_utf8(slice) {
        Ok(s) => s.to_string(),
        Err(_) => slice.iter().map(|&b| b as char).collect(),
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn parse_mp3_tags(path: &Path) -> AudioFileMetadata {
    let mut meta = AudioFileMetadata::default();
    let Ok(mut file) = File::open(path) else {
        return meta;
    };
    let Ok(file_len) = file.metadata().map(|m| m.len()) else {
        return meta;
    };

    // 1. Try ID3v2 header at the start of the file
    let mut header = [0u8; 10];
    if file_len >= 10 && file.read_exact(&mut header).is_ok() && &header[0..3] == b"ID3" {
        let major = header[3];
        let flags = header[5];
        let global_unsync = (flags & 0x80) != 0;
        let tag_size = u64::from(read_synchsafe_u32(&header[6..10]));
        let tag_end = (10 + tag_size).min(file_len);

        // Skip optional extended header
        if (flags & 0x40) != 0 {
            let mut ext_buf = [0u8; 4];
            if file.read_exact(&mut ext_buf).is_ok() {
                if major == 3 {
                    let ext_size = u32::from_be_bytes(ext_buf);
                    let _ = file.seek(SeekFrom::Current(i64::from(ext_size)));
                } else if major == 4 {
                    let ext_size = read_synchsafe_u32(&ext_buf);
                    if ext_size >= 4 {
                        let _ = file.seek(SeekFrom::Current(i64::from(ext_size - 4)));
                    }
                }
            }
        }

        while meta.title.is_none() || meta.artist.is_none() {
            let Ok(pos) = file.stream_position() else {
                break;
            };
            if major == 2 {
                if pos + 6 > tag_end {
                    break;
                }
                let mut fhdr = [0u8; 6];
                if file.read_exact(&mut fhdr).is_err() || fhdr[0] == 0 {
                    break;
                }
                let frame_size =
                    ((fhdr[3] as u32) << 16) | ((fhdr[4] as u32) << 8) | (fhdr[5] as u32);
                if frame_size == 0 {
                    break;
                }
                let next_pos = pos + 6 + u64::from(frame_size);
                if next_pos > tag_end {
                    break;
                }
                let id = &fhdr[0..3];
                if (id == b"TT2" || id == b"TP1") && frame_size <= 4096 {
                    let mut buf = vec![0u8; frame_size as usize];
                    if file.read_exact(&mut buf).is_ok() {
                        let data = if global_unsync {
                            remove_unsync(&buf)
                        } else {
                            buf
                        };
                        if let Some(text) = decode_id3_text(&data) {
                            if id == b"TT2" && meta.title.is_none() {
                                meta.title = Some(text);
                            } else if id == b"TP1" && meta.artist.is_none() {
                                meta.artist = Some(text);
                            }
                        }
                    }
                } else if file.seek(SeekFrom::Start(next_pos)).is_err() {
                    break;
                }
            } else if major == 3 || major == 4 {
                if pos + 10 > tag_end {
                    break;
                }
                let mut fhdr = [0u8; 10];
                if file.read_exact(&mut fhdr).is_err() || fhdr[0] == 0 {
                    break;
                }
                let frame_size = if major == 4 {
                    read_synchsafe_u32(&fhdr[4..8])
                } else {
                    u32::from_be_bytes([fhdr[4], fhdr[5], fhdr[6], fhdr[7]])
                };
                if frame_size == 0 {
                    break;
                }
                let next_pos = pos + 10 + u64::from(frame_size);
                if next_pos > tag_end {
                    break;
                }
                let id = &fhdr[0..4];
                if (id == b"TIT2" || id == b"TPE1") && frame_size <= 4096 {
                    let mut buf = vec![0u8; frame_size as usize];
                    if file.read_exact(&mut buf).is_ok() {
                        let frame_unsync = major == 4 && (fhdr[9] & 0x02) != 0;
                        let has_dli = major == 4 && (fhdr[9] & 0x01) != 0;
                        let cleaned = if global_unsync || frame_unsync {
                            remove_unsync(&buf)
                        } else {
                            buf
                        };
                        let payload = if has_dli && cleaned.len() >= 4 {
                            &cleaned[4..]
                        } else {
                            &cleaned[..]
                        };
                        if let Some(text) = decode_id3_text(payload) {
                            if id == b"TIT2" && meta.title.is_none() {
                                meta.title = Some(text);
                            } else if id == b"TPE1" && meta.artist.is_none() {
                                meta.artist = Some(text);
                            }
                        }
                    }
                } else if file.seek(SeekFrom::Start(next_pos)).is_err() {
                    break;
                }
            } else {
                break;
            }
        }
    }

    // 2. Fallback to ID3v1 trailer (last 128 bytes) for any missing field
    if (meta.title.is_none() || meta.artist.is_none()) && file_len >= 128 {
        if file.seek(SeekFrom::End(-128)).is_ok() {
            let mut tail = [0u8; 128];
            if file.read_exact(&mut tail).is_ok() && &tail[0..3] == b"TAG" {
                if meta.title.is_none() {
                    meta.title = decode_id3v1_field(&tail[3..33]);
                }
                if meta.artist.is_none() {
                    meta.artist = decode_id3v1_field(&tail[33..63]);
                }
            }
        }
    }

    meta
}

#[tauri::command]
pub async fn read_audio_metadata(audio_path: String) -> AudioFileMetadata {
    tauri::async_runtime::spawn_blocking(move || parse_mp3_tags(Path::new(&audio_path)))
        .await
        .unwrap_or_default()
}

fn unique_chart_file_path(dir: &Path, safe_file_name: &str) -> Result<PathBuf, String> {
    let first = dir.join(safe_file_name);
    if !first.exists() {
        return Ok(first);
    }
    let path = Path::new(safe_file_name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("chart");
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("osu");
    for i in 2..=1000 {
        let candidate = dir.join(format!("{stem} ({i}).{ext}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "Could not allocate a unique .{ext} file name in the beatmapset folder."
    ))
}

fn do_create_sibling_osu_difficulty(
    current_map_path: &Path,
    osu_file_name: &str,
    osu_content: &str,
) -> Result<ImportedOsuMap, String> {
    let set_dir = current_map_path
        .parent()
        .ok_or_else(|| "Could not determine the active beatmapset folder.".to_string())?;
    if !set_dir.is_dir() {
        return Err("The beatmapset folder no longer exists on disk.".to_string());
    }

    let safe_name = sanitize_chart_file_name(osu_file_name);
    let dest_path = unique_chart_file_path(set_dir, &safe_name)?;
    let tmp_path = temp_sibling_path(&dest_path);

    let write_res = (|| -> Result<(), String> {
        crate::fs_util::write_synced(&tmp_path, osu_content.as_bytes())
            .map_err(|e| format!("Could not write new difficulty file: {e}"))?;
        fs::rename(&tmp_path, &dest_path)
            .map_err(|e| format!("Could not save new difficulty file: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    let folder_name = set_dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Beatmap")
        .to_string();

    Ok(ImportedOsuMap {
        map_path: dest_path.to_string_lossy().to_string(),
        folder_name,
    })
}

#[tauri::command]
pub async fn create_sibling_osu_difficulty(
    app: AppHandle,
    current_map_path: String,
    osu_file_name: String,
    osu_content: String,
) -> Result<ImportedOsuMap, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let map_path = Path::new(&current_map_path);
        gate.check(map_path)?;
        // lazer's files/ store is content-addressed: never write into it
        if lazer_realm::lazer_root_and_hash_from_map_path(map_path).is_some() {
            return Err(
                "osu!lazer maps are read-only. Copy the set to a library first.".to_string(),
            );
        }
        do_create_sibling_osu_difficulty(
            Path::new(&current_map_path),
            &osu_file_name,
            &osu_content,
        )
    })
    .await
    .map_err(|e| format!("Create difficulty task failed: {e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedMapAudio {
    pub file_name: String,
    pub copied: bool,
}

fn unique_dest_file(dir: &Path, raw_name: &str) -> Result<(String, PathBuf), String> {
    let first = dir.join(raw_name);
    if !first.exists() {
        return Ok((raw_name.to_string(), first));
    }
    let path = Path::new(raw_name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("audio");
    let ext = path.extension().and_then(|e| e.to_str());
    for i in 2..=1000 {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({i}).{e}"),
            _ => format!("{stem} ({i})"),
        };
        let candidate_path = dir.join(&candidate_name);
        if !candidate_path.exists() {
            return Ok((candidate_name, candidate_path));
        }
    }
    Err("Could not allocate a unique audio file name in the beatmapset folder.".to_string())
}

fn do_copy_audio_into_map_dir(
    map_path: &Path,
    source_audio_path: &Path,
) -> Result<CopiedMapAudio, String> {
    if !source_audio_path.is_file() {
        return Err("The selected audio file does not exist.".to_string());
    }
    let ext = ext_lower(&source_audio_path.to_string_lossy());
    if !is_audio_ext(&ext) {
        return Err(
            "Unsupported audio format. Use .mp3, .ogg, .wav, .flac, or .m4a.".to_string(),
        );
    }
    let map_dir = map_path
        .parent()
        .ok_or_else(|| "Could not determine the beatmapset folder.".to_string())?;
    if !map_dir.is_dir() {
        return Err("The beatmapset folder does not exist on disk.".to_string());
    }

    // If the chosen audio already lives inside the beatmapset folder, reuse it directly
    if let (Ok(canon_dir), Ok(canon_src)) =
        (fs::canonicalize(map_dir), fs::canonicalize(source_audio_path))
    {
        if let Ok(rel) = canon_src.strip_prefix(&canon_dir) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if !rel_str.is_empty() {
                return Ok(CopiedMapAudio {
                    file_name: rel_str,
                    copied: false,
                });
            }
        }
    }

    let raw_name = source_audio_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid audio file name.".to_string())?;

    let (final_name, dest_path) = unique_dest_file(map_dir, raw_name)?;
    fs::copy(source_audio_path, &dest_path)
        .map_err(|e| format!("Could not copy audio file into beatmapset folder: {e}"))?;

    Ok(CopiedMapAudio {
        file_name: final_name,
        copied: true,
    })
}

#[tauri::command]
pub async fn copy_audio_into_map_dir(
    app: AppHandle,
    map_path: String,
    source_audio_path: String,
) -> Result<CopiedMapAudio, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&map_path))?;
        gate.check(Path::new(&source_audio_path))?;
        do_copy_audio_into_map_dir(Path::new(&map_path), Path::new(&source_audio_path))
    })
    .await
    .map_err(|e| format!("Copy audio task failed: {e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedMapBackground {
    pub file_name: String,
    pub copied: bool,
}

fn do_copy_background_into_map_dir(
    map_path: &Path,
    source_bg_path: &Path,
) -> Result<CopiedMapBackground, String> {
    if !source_bg_path.is_file() {
        return Err("The selected background image does not exist.".to_string());
    }
    let ext = ext_lower(&source_bg_path.to_string_lossy());
    if !is_image_ext(&ext) {
        return Err(
            "Unsupported image format. Use .jpg, .jpeg, .png, .webp, or .bmp.".to_string(),
        );
    }
    let map_dir = map_path
        .parent()
        .ok_or_else(|| "Could not determine the beatmapset folder.".to_string())?;
    if !map_dir.is_dir() {
        return Err("The beatmapset folder does not exist on disk.".to_string());
    }

    // Reuse directly if the image already lives inside the beatmapset folder
    if let (Ok(canon_dir), Ok(canon_src)) =
        (fs::canonicalize(map_dir), fs::canonicalize(source_bg_path))
    {
        if let Ok(rel) = canon_src.strip_prefix(&canon_dir) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if !rel_str.is_empty() {
                return Ok(CopiedMapBackground {
                    file_name: rel_str,
                    copied: false,
                });
            }
        }
    }

    let raw_name = source_bg_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid background file name.".to_string())?;

    let (final_name, dest_path) = unique_dest_file(map_dir, raw_name)?;
    fs::copy(source_bg_path, &dest_path)
        .map_err(|e| format!("Could not copy background image into beatmapset folder: {e}"))?;

    Ok(CopiedMapBackground {
        file_name: final_name,
        copied: true,
    })
}

#[tauri::command]
pub async fn copy_background_into_map_dir(
    app: AppHandle,
    map_path: String,
    source_bg_path: String,
) -> Result<CopiedMapBackground, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&map_path))?;
        gate.check(Path::new(&source_bg_path))?;
        do_copy_background_into_map_dir(Path::new(&map_path), Path::new(&source_bg_path))
    })
    .await
    .map_err(|e| format!("Copy background task failed: {e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedMapVideo {
    pub file_name: String,
    pub copied: bool,
}

fn do_copy_video_into_map_dir(
    map_path: &Path,
    source_video_path: &Path,
) -> Result<CopiedMapVideo, String> {
    if !source_video_path.is_file() {
        return Err("The selected video does not exist.".to_string());
    }
    let ext = ext_lower(&source_video_path.to_string_lossy());
    if !is_video_ext(&ext) {
        return Err(
            "Unsupported video format. Use .mp4, .webm, .m4v, .mov, .mkv, .avi, .flv, .mpg, or .mpeg."
                .to_string(),
        );
    }
    let map_dir = map_path
        .parent()
        .ok_or_else(|| "Could not determine the beatmapset folder.".to_string())?;
    if !map_dir.is_dir() {
        return Err("The beatmapset folder does not exist on disk.".to_string());
    }

    // Reuse directly if the video already lives inside the beatmapset folder
    if let (Ok(canon_dir), Ok(canon_src)) =
        (fs::canonicalize(map_dir), fs::canonicalize(source_video_path))
    {
        if let Ok(rel) = canon_src.strip_prefix(&canon_dir) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if !rel_str.is_empty() {
                return Ok(CopiedMapVideo {
                    file_name: rel_str,
                    copied: false,
                });
            }
        }
    }

    let raw_name = source_video_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid video file name.".to_string())?;

    let (final_name, dest_path) = unique_dest_file(map_dir, raw_name)?;
    fs::copy(source_video_path, &dest_path)
        .map_err(|e| format!("Could not copy video into beatmapset folder: {e}"))?;

    Ok(CopiedMapVideo {
        file_name: final_name,
        copied: true,
    })
}

#[tauri::command]
pub async fn copy_video_into_map_dir(
    app: AppHandle,
    map_path: String,
    source_video_path: String,
) -> Result<CopiedMapVideo, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&map_path))?;
        gate.check(Path::new(&source_video_path))?;
        do_copy_video_into_map_dir(Path::new(&map_path), Path::new(&source_video_path))
    })
    .await
    .map_err(|e| format!("Copy video task failed: {e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedHitsoundFile {
    pub rel_path: String,
    pub full_path: String,
    pub copied: bool,
}

fn do_import_map_hitsounds(
    map_path: &Path,
    source_paths: &[PathBuf],
) -> Result<Vec<ImportedHitsoundFile>, String> {
    let map_dir = map_path
        .parent()
        .ok_or_else(|| "Could not determine the beatmapset folder.".to_string())?;
    if !map_dir.is_dir() {
        return Err("The beatmapset folder does not exist on disk.".to_string());
    }

    let canon_dir = fs::canonicalize(map_dir).ok();
    let mut imported: Vec<ImportedHitsoundFile> = Vec::new();

    for src in source_paths {
        if !src.is_file() {
            continue;
        }
        let ext = ext_lower(&src.to_string_lossy());
        if !is_audio_ext(&ext) {
            continue;
        }

        // Reuse directly if the file already lives inside the beatmapset folder
        if let (Some(base), Ok(canon_src)) = (canon_dir.as_ref(), fs::canonicalize(src)) {
            if let Ok(rel) = canon_src.strip_prefix(base) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if !rel_str.is_empty() {
                    imported.push(ImportedHitsoundFile {
                        rel_path: rel_str,
                        full_path: canon_src.to_string_lossy().to_string(),
                        copied: false,
                    });
                    continue;
                }
            }
        }

        let Some(raw_name) = src.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let (final_name, dest_path) = unique_dest_file(map_dir, raw_name)?;
        fs::copy(src, &dest_path)
            .map_err(|e| format!("Could not copy hitsound \"{raw_name}\": {e}"))?;

        imported.push(ImportedHitsoundFile {
            rel_path: final_name,
            full_path: dest_path.to_string_lossy().to_string(),
            copied: true,
        });
    }

    if imported.is_empty() {
        return Err("No compatible audio files (.wav, .ogg, .mp3, .flac) were imported.".to_string());
    }

    Ok(imported)
}

#[tauri::command]
pub async fn import_map_hitsounds(
    app: AppHandle,
    map_path: String,
    source_paths: Vec<String>,
) -> Result<Vec<ImportedHitsoundFile>, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&map_path))?;
        let paths: Vec<PathBuf> = source_paths
            .into_iter()
            .map(PathBuf::from)
            .filter(|p| gate.allows(p))
            .collect();
        do_import_map_hitsounds(Path::new(&map_path), &paths)
    })
    .await
    .map_err(|e| format!("Import hitsounds task failed: {e}"))?
}

const MAX_PACKAGE_FILES: usize = 5000;
const MAX_PACKAGE_BYTES: u64 = 1024 * 1024 * 1024; // 1 GiB uncompressed cap
const MAX_EXTERNAL_CHART_BYTES: u64 = 25 * 1024 * 1024; // 25 MiB cap for loose .qua/.sm/.ssc

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedChartPackage {
    pub folder_name: String,
    pub folder_path: String,
    pub osu_paths: Vec<String>,
    pub qua_paths: Vec<String>,
    pub sm_paths: Vec<String>,
    pub audio_files: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedOsuFileInput {
    pub file_name: String,
    pub content: String,
}

// Validates a relative archive or asset path against Zip Slip and traversal attacks.
fn sanitize_rel_segments(raw: &str) -> Option<Vec<String>> {
    if raw.contains('\0') {
        return None;
    }
    let normalized = raw.replace('\\', "/");
    if normalized.starts_with('/') {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return None;
        }
        parts.push(seg.to_string());
    }
    Some(parts)
}

fn is_ignored_archive_entry(segments: &[String]) -> bool {
    if segments.is_empty() {
        return true;
    }
    if segments[0].eq_ignore_ascii_case("__MACOSX") {
        return true;
    }
    if let Some(last) = segments.last() {
        if last.eq_ignore_ascii_case(".DS_Store") || last.eq_ignore_ascii_case("Thumbs.db") {
            return true;
        }
    }
    false
}

pub(crate) fn ext_lower(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

pub(crate) fn is_audio_ext(ext: &str) -> bool {
    matches!(ext, "mp3" | "ogg" | "wav" | "flac" | "m4a")
}

pub(crate) fn is_image_ext(ext: &str) -> bool {
    matches!(ext, "jpg" | "jpeg" | "png" | "webp" | "bmp")
}

// Same list collab shares as video (collab/assets.rs)
pub(crate) fn is_video_ext(ext: &str) -> bool {
    matches!(
        ext,
        "mp4" | "webm" | "avi" | "flv" | "mkv" | "m4v" | "mov" | "mpg" | "mpeg"
    )
}

// Fast header check for Mode: 3 (osu!mania) inside a zipped .osu entry.
fn is_mania_osu_header(header: &str) -> bool {
    for raw_line in header.lines() {
        let line = raw_line.trim();
        if line.eq_ignore_ascii_case("[HitObjects]") {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("Mode") && v.trim() == "3" {
                return true;
            }
        }
    }
    false
}

// `single_song_root`: where a package holding one song goes instead (the
// StepMania pack the user chose). One with several songs is a pack already.
fn do_extract_chart_package(
    source_archive_path: &Path,
    target_library_root: &Path,
    single_song_root: Option<&Path>,
) -> Result<ExtractedChartPackage, String> {
    if !source_archive_path.is_file() {
        return Err("The selected package file does not exist.".to_string());
    }

    let file = fs::File::open(source_archive_path)
        .map_err(|e| format!("Could not open package archive: {e}"))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid or corrupted archive: {e}"))?;

    let entry_count = archive.len();
    if entry_count == 0 {
        return Err("This archive is empty.".to_string());
    }
    if entry_count > MAX_PACKAGE_FILES {
        return Err(format!(
            "Archive has too many files ({entry_count}, limit is {MAX_PACKAGE_FILES})."
        ));
    }

    struct EntryPlan {
        index: usize,
        segments: Vec<String>,
    }

    let mut files_to_extract: Vec<EntryPlan> = Vec::new();
    let mut declared_bytes: u64 = 0;
    let mut has_playable_chart = false;

    for i in 0..entry_count {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Could not inspect archive entry: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let segments = sanitize_rel_segments(entry.name()).ok_or_else(|| {
            format!("Archive contains an unsafe file path: {}", entry.name())
        })?;
        if is_ignored_archive_entry(&segments) {
            continue;
        }

        declared_bytes = declared_bytes.saturating_add(entry.size());
        if declared_bytes > MAX_PACKAGE_BYTES {
            return Err("Archive exceeds the 1 GB safety extraction limit.".to_string());
        }

        if !has_playable_chart {
            let ext = ext_lower(segments.last().map(String::as_str).unwrap_or(""));
            if matches!(ext.as_str(), "qua" | "sm" | "ssc") {
                has_playable_chart = true;
            } else if ext == "osu" {
                let mut buf = Vec::new();
                let _ = (&mut entry).take(4096).read_to_end(&mut buf);
                let header = String::from_utf8_lossy(&buf);
                if is_mania_osu_header(&header) {
                    has_playable_chart = true;
                }
            }
        }

        files_to_extract.push(EntryPlan { index: i, segments });
    }

    if !has_playable_chart {
        return Err(
            "This archive does not contain any osu!mania (Mode 3), Quaver (.qua), or StepMania (.sm/.ssc) charts."
                .to_string(),
        );
    }

    // Strip a single common top-level wrapper folder (common in .zip packs) so
    // beatmap files sit directly inside the destination beatmapset folder.
    let common_root: Option<String> = if files_to_extract
        .iter()
        .all(|p| p.segments.len() >= 2)
    {
        let first = files_to_extract[0].segments[0].clone();
        if files_to_extract
            .iter()
            .all(|p| p.segments[0].eq_ignore_ascii_case(&first))
        {
            Some(first)
        } else {
            None
        }
    } else {
        None
    };

    let depth_in_folder = |p: &EntryPlan| p.segments.len() - usize::from(common_root.is_some());
    let holds_several_songs = files_to_extract.iter().any(|p| {
        depth_in_folder(p) >= 2
            && is_chart_ext(&ext_lower(p.segments.last().map(String::as_str).unwrap_or("")))
    });
    let target_library_root = match single_song_root {
        Some(root) if !holds_several_songs => root,
        _ => target_library_root,
    };

    let raw_folder_name = common_root
        .as_deref()
        .or_else(|| {
            source_archive_path
                .file_stem()
                .and_then(|s| s.to_str())
        })
        .unwrap_or("Imported Map");
    let base_folder = sanitize_folder_name(raw_folder_name);

    fs::create_dir_all(target_library_root)
        .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
    let (folder_name, dest_dir) = unique_dest_folder(target_library_root, &base_folder)?;
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create beatmapset folder: {e}"))?;

    let extract_result = (|| -> Result<ExtractedChartPackage, String> {
        let mut osu_paths: Vec<String> = Vec::new();
        let mut qua_paths: Vec<String> = Vec::new();
        let mut sm_paths: Vec<String> = Vec::new();
        let mut audio_files: Vec<String> = Vec::new();
        let mut remaining_bytes = MAX_PACKAGE_BYTES;

        for plan in &files_to_extract {
            let rel_slice = if common_root.is_some() {
                &plan.segments[1..]
            } else {
                &plan.segments[..]
            };
            if rel_slice.is_empty() {
                continue;
            }

            let mut out_path = dest_dir.clone();
            for seg in rel_slice {
                out_path.push(seg);
            }
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create subfolder: {e}"))?;
            }

            let mut entry = archive
                .by_index(plan.index)
                .map_err(|e| format!("Could not read archive entry: {e}"))?;
            let mut out_file = fs::File::create(&out_path)
                .map_err(|e| format!("Could not write extracted file: {e}"))?;
            let copied = io::copy(
                &mut (&mut entry).take(remaining_bytes.saturating_add(1)),
                &mut out_file,
            )
            .map_err(|e| format!("Could not extract file: {e}"))?;

            if copied > remaining_bytes {
                return Err("Archive exceeded the 1 GB safety extraction limit.".to_string());
            }
            remaining_bytes -= copied;

            let rel_joined = rel_slice.join("/");
            let ext = ext_lower(&rel_joined);
            let out_str = out_path.to_string_lossy().to_string();
            match ext.as_str() {
                "osu" => osu_paths.push(out_str),
                "qua" => qua_paths.push(out_str),
                "sm" | "ssc" => sm_paths.push(out_str),
                _ if is_audio_ext(&ext) => {
                    if rel_slice.len() == 1 {
                        audio_files.push(rel_joined.clone());
                    }
                }
                _ => {}
            }
        }

        audio_files.sort();
        Ok(ExtractedChartPackage {
            folder_name: folder_name.clone(),
            folder_path: dest_dir.to_string_lossy().to_string(),
            osu_paths,
            qua_paths,
            sm_paths,
            audio_files,
        })
    })();

    if let Err(err) = extract_result {
        let _ = fs::remove_dir_all(&dest_dir);
        return Err(err);
    }

    extract_result
}

#[tauri::command]
pub async fn extract_chart_package(
    app: AppHandle,
    source_archive_path: String,
    target_library_root: String,
    single_song_root: Option<String>,
) -> Result<ExtractedChartPackage, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&source_archive_path))?;
        gate.check(Path::new(&target_library_root))?;
        if let Some(root) = single_song_root.as_deref() {
            gate.check(Path::new(root))?;
        }
        do_extract_chart_package(
            Path::new(&source_archive_path),
            Path::new(&target_library_root),
            single_song_root.as_deref().map(Path::new),
        )
    })
    .await
    .map_err(|e| format!("Package extraction task failed: {e}"))?
}

#[tauri::command]
pub async fn read_external_chart_text(source_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&source_path);
        let ext = ext_lower(&source_path);
        if !matches!(ext.as_str(), "osu" | "qua" | "sm" | "ssc") {
            return Err("Unsupported chart file extension.".to_string());
        }
        let meta = fs::metadata(path)
            .map_err(|e| format!("Could not access chart file: {e}"))?;
        if !meta.is_file() {
            return Err("Selected path is not a file.".to_string());
        }
        if meta.len() > MAX_EXTERNAL_CHART_BYTES {
            return Err("Chart file is too large to import (limit 25 MB).".to_string());
        }
        let bytes = fs::read(path)
            .map_err(|e| format!("Could not read chart file: {e}"))?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
    .await
    .map_err(|e| format!("Read chart task failed: {e}"))?
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportedChartSource {
    pub folder_name: String,
    pub folder_path: String,
    pub imported_whole_folder: bool,
    pub primary_map_path: String,
    pub osu_paths: Vec<String>,
    pub qua_paths: Vec<String>,
    pub sm_paths: Vec<String>,
    pub audio_files: Vec<String>,
}

pub(crate) fn is_chart_ext(ext: &str) -> bool {
    matches!(ext, "osu" | "qua" | "sm" | "ssc")
}

fn is_foreign_loose_ext(ext: &str) -> bool {
    matches!(
        ext,
        "exe"
            | "msi"
            | "bat"
            | "cmd"
            | "ps1"
            | "lnk"
            | "url"
            | "pdf"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "iso"
            | "dmg"
            | "pkg"
            | "deb"
            | "rpm"
            | "zip"
            | "rar"
            | "7z"
            | "tar"
            | "gz"
            | "osz"
            | "qp"
            | "osk"
            | "db"
            | "sqlite"
            | "realm"
    )
}

fn is_song_related_ext(ext: &str) -> bool {
    matches!(
        ext,
        "osu"
            | "qua"
            | "sm"
            | "ssc"
            | "dwi"
            | "osb"
            | "mp3"
            | "ogg"
            | "wav"
            | "flac"
            | "m4a"
            | "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "bmp"
            | "gif"
            | "mp4"
            | "webm"
            | "avi"
            | "flv"
            | "mkv"
            | "txt"
            | "ini"
            | "cfg"
            | "lua"
            | "xml"
            | "json"
            | "old"
    )
}

fn is_generic_loose_folder(dir: &Path) -> bool {
    if dir.parent().is_none() {
        return true;
    }
    let Ok(canon_dir) = fs::canonicalize(dir) else {
        return true;
    };

    let mut blocked: Vec<PathBuf> = Vec::new();
    for env_key in ["TEMP", "TMP"] {
        if let Some(val) = std::env::var_os(env_key) {
            blocked.push(PathBuf::from(val));
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        blocked.push(PathBuf::from(local).join("Temp"));
    }

    let common_subdirs = [
        "Desktop",
        "Downloads",
        "Documents",
        "Music",
        "Pictures",
        "Videos",
        "OneDrive",
        "AppData",
    ];
    for env_key in [
        "USERPROFILE",
        "HOME",
        "OneDrive",
        "OneDriveConsumer",
        "OneDriveCommercial",
    ] {
        if let Some(val) = std::env::var_os(env_key) {
            let base = PathBuf::from(val);
            blocked.push(base.clone());
            for sub in common_subdirs {
                blocked.push(base.join(sub));
            }
        }
    }

    for candidate in blocked {
        if let Ok(canon_cand) = fs::canonicalize(&candidate) {
            if canon_cand == canon_dir {
                return true;
            }
        }
    }

    false
}

// Collects all relative file paths inside `source_dir` if it looks like a dedicated
// beatmap/song folder. Returns `None` if it looks like a loose/shared directory
// (Desktop, Downloads, pack root with nested charts, mixed unrelated files, or oversized).
fn collect_song_folder_files(
    source_dir: &Path,
    target_library_root: &Path,
) -> Option<Vec<Vec<String>>> {
    if is_generic_loose_folder(source_dir) {
        return None;
    }

    let canon_src = fs::canonicalize(source_dir).ok()?;
    if let Ok(canon_target) = fs::canonicalize(target_library_root) {
        if canon_target.starts_with(&canon_src) {
            return None;
        }
    }

    let mut stack: Vec<(PathBuf, Vec<String>)> = vec![(source_dir.to_path_buf(), Vec::new())];
    let mut files: Vec<Vec<String>> = Vec::new();
    let mut total_bytes: u64 = 0;
    let mut top_level_unknown: usize = 0;

    while let Some((dir, prefix)) = stack.pop() {
        let entries = fs::read_dir(&dir).ok()?;
        for entry in entries {
            let entry = entry.ok()?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).ok()?;
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let mut segments = prefix.clone();
            segments.push(name);
            if is_ignored_archive_entry(&segments) {
                continue;
            }

            if meta.is_dir() {
                stack.push((path, segments));
            } else if meta.is_file() {
                let ext = ext_lower(segments.last().map(String::as_str).unwrap_or(""));
                if prefix.is_empty() {
                    if is_foreign_loose_ext(&ext) {
                        return None;
                    }
                    if !is_song_related_ext(&ext) {
                        top_level_unknown += 1;
                        if top_level_unknown > 25 {
                            return None;
                        }
                    }
                } else if is_chart_ext(&ext) {
                    // Nested chart files mean `source_dir` is a pack/library folder, not one song
                    return None;
                }

                total_bytes = total_bytes.saturating_add(meta.len());
                if files.len() >= MAX_PACKAGE_FILES || total_bytes > MAX_PACKAGE_BYTES {
                    return None;
                }
                files.push(segments);
            }
        }
    }

    Some(files)
}

fn do_import_chart_source(
    source_chart_path: &Path,
    target_library_root: &Path,
    fallback_folder_name: &str,
    referenced_assets: &[String],
) -> Result<ImportedChartSource, String> {
    if !source_chart_path.is_file() {
        return Err("The selected chart file does not exist.".to_string());
    }
    let primary_ext = ext_lower(&source_chart_path.to_string_lossy());
    if !is_chart_ext(&primary_ext) {
        return Err("Unsupported chart file format.".to_string());
    }
    let source_dir = source_chart_path
        .parent()
        .ok_or_else(|| "Could not determine the source folder.".to_string())?;
    let source_file_name = source_chart_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid chart file name.".to_string())?
        .to_string();

    let whole_folder_files = collect_song_folder_files(source_dir, target_library_root);
    let imported_whole_folder = whole_folder_files.is_some();

    let raw_folder = if imported_whole_folder {
        source_dir
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback_folder_name)
    } else {
        fallback_folder_name
    };
    let base_folder = sanitize_folder_name(raw_folder);

    fs::create_dir_all(target_library_root)
        .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
    let (folder_name, dest_dir) = unique_dest_folder(target_library_root, &base_folder)?;
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create beatmapset folder: {e}"))?;

    let copy_res = (|| -> Result<ImportedChartSource, String> {
        let mut osu_paths: Vec<String> = Vec::new();
        let mut qua_paths: Vec<String> = Vec::new();
        let mut sm_paths: Vec<String> = Vec::new();
        let mut audio_files: Vec<String> = Vec::new();

        let record_copied = |segments: &[String],
                             dst_path: &Path,
                             osu_paths: &mut Vec<String>,
                             qua_paths: &mut Vec<String>,
                             sm_paths: &mut Vec<String>,
                             audio_files: &mut Vec<String>| {
            let rel_joined = segments.join("/");
            let ext = ext_lower(&rel_joined);
            let out_str = dst_path.to_string_lossy().to_string();
            match ext.as_str() {
                "osu" => osu_paths.push(out_str),
                "qua" => qua_paths.push(out_str),
                "sm" | "ssc" => sm_paths.push(out_str),
                _ if is_audio_ext(&ext) && segments.len() == 1 => {
                    audio_files.push(rel_joined);
                }
                _ => {}
            }
        };

        if let Some(files) = whole_folder_files {
            for segments in files {
                let mut src_path = source_dir.to_path_buf();
                let mut dst_path = dest_dir.clone();
                for seg in &segments {
                    src_path.push(seg);
                    dst_path.push(seg);
                }
                if let Some(parent) = dst_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create subfolder: {e}"))?;
                }
                fs::copy(&src_path, &dst_path).map_err(|e| {
                    format!("Could not copy \"{}\": {e}", segments.join("/"))
                })?;
                record_copied(
                    &segments,
                    &dst_path,
                    &mut osu_paths,
                    &mut qua_paths,
                    &mut sm_paths,
                    &mut audio_files,
                );
            }
        } else {
            // Loose file: copy only the chosen chart + its referenced assets in original format
            let dest_chart = dest_dir.join(&source_file_name);
            fs::copy(source_chart_path, &dest_chart)
                .map_err(|e| format!("Could not copy chart file: {e}"))?;
            let chart_segments = vec![source_file_name.clone()];
            record_copied(
                &chart_segments,
                &dest_chart,
                &mut osu_paths,
                &mut qua_paths,
                &mut sm_paths,
                &mut audio_files,
            );

            // Containment below is only trustworthy with a resolved folder
            let canon_src_dir = fs::canonicalize(source_dir)
                .map_err(|e| format!("Could not resolve the source folder: {e}"))?;
            let mut copied_assets: HashSet<String> = HashSet::new();
            copied_assets.insert(source_file_name.to_ascii_lowercase());

            for raw_rel in referenced_assets {
                let Some(segments) = sanitize_rel_segments(raw_rel) else {
                    continue;
                };
                if segments.is_empty() {
                    continue;
                }
                let dedup_key = segments.join("/").to_ascii_lowercase();
                if !copied_assets.insert(dedup_key) {
                    continue;
                }

                let mut src_path = source_dir.to_path_buf();
                let mut dst_path = dest_dir.clone();
                for seg in &segments {
                    src_path.push(seg);
                    dst_path.push(seg);
                }
                if !src_path.is_file() {
                    continue;
                }
                let Ok(canon_file) = fs::canonicalize(&src_path) else {
                    continue;
                };
                if !canon_file.starts_with(&canon_src_dir) {
                    continue;
                }
                if let Some(parent) = dst_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create asset subfolder: {e}"))?;
                }
                fs::copy(&src_path, &dst_path).map_err(|e| {
                    format!("Could not copy asset \"{}\": {e}", segments.join("/"))
                })?;
                record_copied(
                    &segments,
                    &dst_path,
                    &mut osu_paths,
                    &mut qua_paths,
                    &mut sm_paths,
                    &mut audio_files,
                );
            }
        }

        osu_paths.sort();
        qua_paths.sort();
        sm_paths.sort();
        audio_files.sort();

        Ok(ImportedChartSource {
            folder_name: folder_name.clone(),
            folder_path: dest_dir.to_string_lossy().to_string(),
            imported_whole_folder,
            primary_map_path: dest_dir.join(&source_file_name).to_string_lossy().to_string(),
            osu_paths,
            qua_paths,
            sm_paths,
            audio_files,
        })
    })();

    if let Err(err) = copy_res {
        let _ = fs::remove_dir_all(&dest_dir);
        return Err(err);
    }

    copy_res
}

#[tauri::command]
pub async fn import_chart_source(
    app: AppHandle,
    source_chart_path: String,
    target_library_root: String,
    fallback_folder_name: String,
    referenced_assets: Vec<String>,
) -> Result<ImportedChartSource, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&source_chart_path))?;
        gate.check(Path::new(&target_library_root))?;
        do_import_chart_source(
            Path::new(&source_chart_path),
            Path::new(&target_library_root),
            &fallback_folder_name,
            &referenced_assets,
        )
    })
    .await
    .map_err(|e| format!("Import chart source task failed: {e}"))?
}

// Off the main thread: exists() on an offline network drive can block for a
// long time and would freeze the UI
#[tauri::command]
pub async fn open_in_file_manager(app: AppHandle, path: String) -> Result<(), String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        // Only folders/files Hiro was given; the gate also refuses network
        // paths no granted folder covers before anything touches them
        #[cfg(target_os = "windows")]
        let checked = path.replace('/', "\\");
        #[cfg(not(target_os = "windows"))]
        let checked = path.clone();
        gate.check(Path::new(&checked))?;
        do_open_in_file_manager(path)
    })
    .await
    .map_err(|e| format!("Open folder task failed: {e}"))?
}

fn do_open_in_file_manager(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let normalized = path.replace('/', "\\");
    #[cfg(not(target_os = "windows"))]
    let normalized = path;

    let target = Path::new(&normalized);
    if !target.exists() {
        return Err(format!("Path does not exist: {normalized}"));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let clean = normalized
            .strip_prefix(r"\\?\")
            .unwrap_or(&normalized)
            .to_string();

        if target.is_file() {
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{}\"", clean.replace('"', "")))
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        } else {
            std::process::Command::new("explorer.exe")
                .arg(&clean)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if target.is_file() {
            cmd.arg("-R");
        }
        cmd.arg(target);
        cmd.spawn()
            .map_err(|e| format!("Failed to open Finder: {e}"))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_file() {
            target.parent().unwrap_or(target)
        } else {
            target
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {e}"))?;
        return Ok(());
    }
}

// osu!lazer stores every file of every set side by side under files/<hash>,
// so the "set folder" of a lazer map holds other maps' files too
pub(crate) fn reject_lazer_paths(library_root: &Path, map_path: &Path) -> Result<(), String> {
    if lazer_realm::find_lazer_root(library_root).is_some()
        || lazer_realm::lazer_root_and_hash_from_map_path(map_path).is_some()
    {
        return Err("osu!lazer files cannot be deleted from Hiro.".to_string());
    }
    Ok(())
}

// True when a subfolder of `dir` holds chart files: `dir` is then a pack or
// library folder holding other beatmapsets (e.g. a loose .osu sitting next to
// set folders), not a dedicated beatmapset folder
fn has_nested_charts(dir: &Path) -> bool {
    const MAX_DEPTH: u8 = 4;
    let mut stack: Vec<(PathBuf, u8)> = vec![(dir.to_path_buf(), 0)];
    while let Some((current, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            if ft.is_dir() {
                if depth < MAX_DEPTH {
                    stack.push((path, depth + 1));
                }
            } else if depth > 0
                && ft.is_file()
                && is_chart_ext(&ext_lower(&path.to_string_lossy()))
            {
                return true;
            }
        }
    }
    false
}

fn do_delete_beatmapset_folder(library_root: &Path, map_path: &Path) -> Result<(), String> {
    reject_lazer_paths(library_root, map_path)?;
    let set_dir = map_path
        .parent()
        .ok_or_else(|| "Could not determine the beatmapset folder.".to_string())?;
    let canon_root = fs::canonicalize(library_root)
        .map_err(|e| format!("Could not resolve library root: {e}"))?;
    let canon_set = fs::canonicalize(set_dir)
        .map_err(|e| format!("Beatmapset folder no longer exists: {e}"))?;

    if !canon_set.is_dir() {
        return Err("Target beatmapset path is not a folder.".to_string());
    }
    if canon_set == canon_root || !canon_set.starts_with(&canon_root) {
        return Err("Refusing to delete a folder outside the selected library.".to_string());
    }
    if has_nested_charts(&canon_set) {
        return Err(
            "This folder also contains other beatmapsets in its subfolders, so Hiro will not delete it. Remove the files manually if you really want to."
                .to_string(),
        );
    }

    // To the Recycle Bin, not gone for good: the folder can hold the user's
    // own files too (audio, video, storyboard), and libraries can be any folder
    move_to_trash(&canon_set)
        .map_err(|e| format!("Could not move the beatmapset folder to the Recycle Bin: {e}"))
}

// The OS trash (Recycle Bin on Windows). The verbatim "\\?\" prefix that
// canonicalize adds is stripped first: the shell API does not accept it.
#[cfg(not(test))]
pub(crate) fn move_to_trash(path: &Path) -> Result<(), trash::Error> {
    let raw = path.to_string_lossy();
    let plain = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    };
    trash::delete(&plain)
}

// Unit tests delete their temporary files for real instead of filling the
// developer's Recycle Bin
#[cfg(test)]
pub(crate) fn move_to_trash(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

#[tauri::command]
pub async fn delete_beatmapset_folder(
    app: AppHandle,
    library_root: String,
    map_path: String,
) -> Result<(), String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&library_root))?;
        do_delete_beatmapset_folder(Path::new(&library_root), Path::new(&map_path))
    })
    .await
    .map_err(|e| format!("Delete set task failed: {e}"))?
}

// Deletes one chart file (.osu / .qua, or a .sm / .ssc holding a single chart;
// multi-chart files are edited in TypeScript instead)
fn do_delete_osu_file(library_root: &Path, map_path: &Path) -> Result<(), String> {
    if !matches!(
        ext_lower(&map_path.to_string_lossy()).as_str(),
        "osu" | "qua" | "sm" | "ssc"
    ) {
        return Err(
            "Only .osu, .qua, .sm and .ssc chart files can be deleted individually.".to_string(),
        );
    }
    reject_lazer_paths(library_root, map_path)?;
    let canon_root = fs::canonicalize(library_root)
        .map_err(|e| format!("Could not resolve library root: {e}"))?;
    let canon_file = fs::canonicalize(map_path)
        .map_err(|e| format!("Chart file no longer exists: {e}"))?;

    if !canon_file.is_file() {
        return Err("Target chart path is not a file.".to_string());
    }
    if !canon_file.starts_with(&canon_root) {
        return Err("Refusing to delete a file outside the selected library.".to_string());
    }

    move_to_trash(&canon_file)
        .map_err(|e| format!("Could not move the chart file to the Recycle Bin: {e}"))
}

#[tauri::command]
pub async fn delete_osu_file(
    app: AppHandle,
    library_root: String,
    map_path: String,
) -> Result<(), String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&library_root))?;
        do_delete_osu_file(Path::new(&library_root), Path::new(&map_path))
    })
    .await
    .map_err(|e| format!("Delete file task failed: {e}"))?
}

// ---------------------------------------------------------------------------
// Copying sets and charts between libraries
// ---------------------------------------------------------------------------

const STAGING_PREFIX: &str = ".hiro-copy-";
// While staged, charts have this after their extension, so neither Hiro nor a
// game scanning the library picks up a set that is still being copied
const STAGED_CHART_SUFFIX: &str = ".hiro-tmp";
const STAGING_MAX_AGE: Duration = Duration::from_secs(60 * 60);

// A folder being written next to its final place (same volume), which only
// gets its real name once everything is in it. Dropped without `commit`, it
// disappears.
pub(crate) struct StagedFolder {
    parent: PathBuf,
    // Parent folder made for this copy (a new pack)
    created_parent: bool,
    stage: PathBuf,
    charts: Vec<PathBuf>,
}

impl StagedFolder {
    pub(crate) fn new(parent: &Path) -> Result<Self, String> {
        let created_parent = !parent.exists();
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
        remove_stale_staging(parent, STAGING_MAX_AGE);
        let pid = std::process::id();
        for n in 0..1000 {
            let stage = parent.join(format!("{STAGING_PREFIX}{pid}-{n}"));
            match fs::create_dir(&stage) {
                Ok(()) => {
                    return Ok(StagedFolder {
                        parent: parent.to_path_buf(),
                        created_parent,
                        stage,
                        charts: Vec::new(),
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(format!("Could not create the folder for the copy: {e}")),
            }
        }
        Err("Could not create the folder for the copy.".to_string())
    }

    // Where a file of the copy goes for now, with its subfolder made
    fn place(&mut self, segments: &[String]) -> Result<PathBuf, String> {
        let mut path = self.stage.clone();
        path.extend(segments);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Could not create subfolder: {e}"))?;
        }
        if !is_chart_ext(&ext_lower(&path.to_string_lossy())) {
            return Ok(path);
        }
        let staged = staged_chart_path(&path);
        // Names that only differ in case are the same file on Windows
        if !staged.exists() {
            self.charts.push(path);
        }
        Ok(staged)
    }

    pub(crate) fn add_file(&mut self, src: &Path, segments: &[String]) -> Result<(), String> {
        let name = segments.join("/");
        let dst = self.place(segments)?;
        let copied =
            fs::copy(src, &dst).map_err(|e| format!("Could not copy \"{name}\": {e}"))?;
        let expected = fs::metadata(src)
            .map_err(|e| format!("Could not check \"{name}\": {e}"))?
            .len();
        let meta = fs::metadata(&dst).map_err(|e| format!("Could not check \"{name}\": {e}"))?;
        if copied != expected || meta.len() != expected {
            return Err(format!("\"{name}\" was not copied in full."));
        }
        // The copy is there to be edited
        let mut permissions = meta.permissions();
        if permissions.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(&dst, permissions);
        }
        Ok(())
    }

    fn add_bytes(&mut self, bytes: &[u8], segments: &[String]) -> Result<(), String> {
        let dst = self.place(segments)?;
        fs_util::write_synced(&dst, bytes)
            .map_err(|e| format!("Could not write \"{}\": {e}", segments.join("/")))
    }

    // Gives the folder its final name: "Name", or "Name (2)"... when taken
    pub(crate) fn commit(mut self, base_name: &str) -> Result<(String, PathBuf), String> {
        for chart in std::mem::take(&mut self.charts) {
            fs::rename(staged_chart_path(&chart), &chart)
                .map_err(|e| format!("Could not finish the copy: {e}"))?;
        }
        let mut attempts = 0;
        loop {
            let (folder_name, dest) = unique_dest_folder(&self.parent, base_name)?;
            match fs::rename(&self.stage, &dest) {
                Ok(()) => return Ok((folder_name, dest)),
                // An antivirus or indexer may still hold one of the new files
                Err(_) if attempts < 10 => {
                    attempts += 1;
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(format!("Could not finish the copy: {e}")),
            }
        }
    }
}

impl Drop for StagedFolder {
    fn drop(&mut self) {
        // After a commit there is nothing left at this path
        if self.stage.exists() {
            let _ = fs::remove_dir_all(&self.stage);
        }
        if self.created_parent {
            // Only works while it is empty
            let _ = fs::remove_dir(&self.parent);
        }
    }
}

fn staged_chart_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(STAGED_CHART_SUFFIX);
    PathBuf::from(name)
}

// What a crash or a power cut in the middle of a copy left behind. Recent
// ones may belong to another Hiro that is still copying.
fn remove_stale_staging(parent: &Path, max_age: Duration) {
    for entry in fs::read_dir(parent).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let is_staging = name.strip_prefix(STAGING_PREFIX).is_some_and(|rest| {
            rest.split_once('-').is_some_and(|(pid, n)| {
                [pid, n]
                    .iter()
                    .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            })
        });
        if !is_staging || !entry.file_type().is_ok_and(|ft| ft.is_dir()) {
            continue;
        }
        let age = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok());
        if age.is_some_and(|age| age >= max_age) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

// Where the songs of a library live, and the folder its scanner names them
// from: a library can be the folder of the game, with "Songs" inside
fn songs_folder(library_root: &Path, library_kind: &str) -> (PathBuf, PathBuf) {
    let songs = match library_kind {
        "osu-stable" => osu_db::find_osu_db(library_root)
            .map(|db| osu_db::osu_songs_dir(library_root, &db)),
        "quaver" => ext_db::find_quaver_db(library_root)
            .map(|db| ext_db::quaver_songs_dir(library_root, &db)),
        "stepmania" => ext_db::find_etterna_db(library_root)
            .map(|db| ext_db::etterna_songs_dir(library_root, &db)),
        _ => return (library_root.to_path_buf(), library_root.to_path_buf()),
    };
    if let Some(songs) = songs {
        return (songs.clone(), songs);
    }
    // Without the database of the game, the scan starts at the library root
    let songs = library_root.join("Songs");
    if songs.is_dir() {
        (songs, library_root.to_path_buf())
    } else {
        (library_root.to_path_buf(), library_root.to_path_buf())
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SongDestination {
    // Folder the song folder goes in
    pub target_root: String,
    // Folder the names of the song folders are relative to
    pub folder_base: String,
}

fn do_resolve_song_destination(
    library_root: &Path,
    library_kind: &str,
    pack: Option<&str>,
) -> Result<SongDestination, String> {
    if library_kind == "osu-lazer" || lazer_realm::find_lazer_root(library_root).is_some() {
        return Err("Maps cannot be copied into osu!lazer.".to_string());
    }
    let (songs, base) = songs_folder(library_root, library_kind);
    let pack = pack.map(str::trim).filter(|p| !p.is_empty());
    let target = match pack {
        Some(pack) if library_kind == "stepmania" => {
            let exact = sanitize_rel_segments(pack).is_some_and(|segments| segments == [pack])
                && songs.join(pack).is_dir();
            if exact {
                songs.join(pack)
            } else {
                songs.join(sanitize_folder_name(pack))
            }
        }
        _ => songs,
    };
    Ok(SongDestination {
        target_root: target.to_string_lossy().to_string(),
        folder_base: base.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn resolve_song_destination(
    app: AppHandle,
    library_root: String,
    library_kind: String,
    pack: Option<String>,
) -> Result<SongDestination, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&library_root))?;
        do_resolve_song_destination(Path::new(&library_root), &library_kind, pack.as_deref())
    })
    .await
    .map_err(|e| format!("Destination lookup failed: {e}"))?
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SongPacks {
    pub packs: Vec<String>,
    // Some songs sit right in the songs folder, without a pack
    pub has_loose_songs: bool,
}

fn do_list_song_packs(library_root: &Path) -> Result<SongPacks, String> {
    let (songs, _) = songs_folder(library_root, "stepmania");
    let mut out = SongPacks {
        packs: Vec::new(),
        has_loose_songs: false,
    };
    let entries =
        fs::read_dir(&songs).map_err(|e| format!("Could not read the songs folder: {e}"))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // Links are skipped like the scanner does
        if !entry.file_type().is_ok_and(|ft| ft.is_dir()) || name.starts_with(STAGING_PREFIX) {
            continue;
        }
        let is_song = fs::read_dir(entry.path())
            .into_iter()
            .flatten()
            .flatten()
            .any(|f| is_chart_ext(&ext_lower(&f.file_name().to_string_lossy())));
        if is_song {
            out.has_loose_songs = true;
        } else {
            out.packs.push(name);
        }
    }
    out.packs.sort_by_key(|name| name.to_lowercase());
    Ok(out)
}

#[tauri::command]
pub async fn list_song_packs(app: AppHandle, library_root: String) -> Result<SongPacks, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&library_root))?;
        do_list_song_packs(Path::new(&library_root))
    })
    .await
    .map_err(|e| format!("Pack list failed: {e}"))?
}

// The chart without the ids that link it to its page online. Works on bytes:
// older files may not be UTF-8, and everything else must stay as it is.
fn clear_online_ids(bytes: &[u8], ext: &str) -> Vec<u8> {
    let ids: &[(&[u8], &[u8])] = match ext {
        "osu" => &[(b"BeatmapID", b"0"), (b"BeatmapSetID", b"-1")],
        "qua" => &[(b"MapId", b"-1"), (b"MapSetId", b"-1")],
        _ => return bytes.to_vec(),
    };
    let mut in_metadata = ext == "qua";
    let mut out = Vec::with_capacity(bytes.len());
    for line in bytes.split_inclusive(|&b| b == b'\n') {
        let body = line.trim_ascii_end();
        if ext == "osu" && body.trim_ascii_start().starts_with(b"[") {
            in_metadata = body.trim_ascii().eq_ignore_ascii_case(b"[Metadata]");
        }
        let colon = body.iter().position(|&b| b == b':').filter(|_| in_metadata);
        let id = colon.and_then(|colon| {
            let key = &body[..colon];
            // Nested keys of a .qua are not the ids of the map
            let key = if ext == "osu" { key.trim_ascii() } else { key };
            ids.iter().find(|(name, _)| *name == key).map(|(_, value)| (colon, value))
        });
        let Some((colon, value)) = id else {
            out.extend_from_slice(line);
            continue;
        };
        let spaces = body[colon + 1..].iter().take_while(|&&b| b == b' ').count();
        out.extend_from_slice(&body[..colon + 1 + spaces]);
        if ext == "qua" && spaces == 0 {
            out.push(b' ');
        }
        out.extend_from_slice(value);
        out.extend_from_slice(&line[body.len()..]);
    }
    out
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyToLibraryRequest {
    pub source_map_path: String,
    pub library_root: String,
    pub library_kind: String,
    // StepMania: the pack folder, new or existing
    pub pack: Option<String>,
    // Name for the folder of a single chart; None copies the whole folder
    pub chart_folder_name: Option<String>,
    // The chart file to write instead of the one on disk, one character per
    // byte (one chart cut out of a .sm / .ssc)
    pub chart_bytes: Option<String>,
    pub keep_online_ids: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CopiedToLibrary {
    #[serde(flatten)]
    pub source: ImportedChartSource,
    pub folder_base: String,
    // Audio and images the chart names that its folder does not have
    pub missing_assets: Vec<String>,
    // Links to other places, left out of the copy
    pub skipped_links: Vec<String>,
}

fn library_reads_ext(library_kind: &str, ext: &str) -> bool {
    match library_kind {
        "hiro" => is_chart_ext(ext),
        "osu-stable" => ext == "osu",
        "quaver" => ext == "qua",
        "stepmania" => matches!(ext, "sm" | "ssc"),
        _ => false,
    }
}

fn do_copy_to_library(request: &CopyToLibraryRequest) -> Result<CopiedToLibrary, String> {
    let source_map = Path::new(&request.source_map_path);
    let library_root = Path::new(&request.library_root);
    if lazer_realm::lazer_root_and_hash_from_map_path(source_map).is_some() {
        return Err("osu!lazer sets are copied from their own dialog.".to_string());
    }
    if !source_map.is_file() {
        return Err("The chart file no longer exists.".to_string());
    }
    if !library_root.is_dir() {
        return Err("The library folder does not exist.".to_string());
    }
    if !library_reads_ext(&request.library_kind, &ext_lower(&request.source_map_path)) {
        return Err("That library does not read this chart format.".to_string());
    }
    let source_dir = source_map
        .parent()
        .ok_or_else(|| "Could not determine the source folder.".to_string())?;
    let source_name = source_map
        .file_name()
        .ok_or_else(|| "Invalid chart file name.".to_string())?;
    let destination = do_resolve_song_destination(
        library_root,
        &request.library_kind,
        request.pack.as_deref(),
    )?;

    let (files, missing_assets, skipped_links, raw_name) = match &request.chart_folder_name {
        Some(name) => {
            let picked = set_assets::files_for_chart(source_map)?;
            (picked.files, picked.missing, Vec::new(), name.clone())
        }
        None => {
            // The folder of the library, or a pack, is not one set
            let canon_source = fs::canonicalize(source_dir)
                .map_err(|e| format!("Could not resolve the source folder: {e}"))?;
            let canon_library = fs::canonicalize(library_root)
                .map_err(|e| format!("Could not resolve library root: {e}"))?;
            if canon_library.starts_with(&canon_source) || has_nested_charts(&canon_source) {
                return Err(
                    "This folder also contains other beatmapsets, so it cannot be copied as one set. Copy its charts one by one instead."
                        .to_string(),
                );
            }
            let listing = set_assets::list_folder(source_dir, false)?;
            let name = source_dir
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            (listing.files, Vec::new(), listing.links, name)
        }
    };

    let mut staged = StagedFolder::new(Path::new(&destination.target_root))?;
    let mut chart_segments: Vec<Vec<String>> = Vec::new();
    let mut audio_files: Vec<String> = Vec::new();
    for file in &files {
        let ext = file.ext();
        if is_ignored_archive_entry(&file.segments) || file.rel().ends_with(STAGED_CHART_SUFFIX) {
            continue;
        }
        if is_audio_ext(&ext) && file.segments.len() == 1 {
            audio_files.push(file.rel());
        }
        if !is_chart_ext(&ext) {
            staged.add_file(&file.path, &file.segments)?;
            continue;
        }
        let bytes = match &request.chart_bytes {
            Some(text) if file.path == source_map => text
                .chars()
                .map(|c| u8::try_from(u32::from(c)))
                .collect::<Result<Vec<u8>, _>>()
                .map_err(|_| "Invalid chart contents.".to_string())?,
            _ => fs::read(&file.path)
                .map_err(|e| format!("Could not read \"{}\": {e}", file.rel()))?,
        };
        let bytes = if request.keep_online_ids {
            bytes
        } else {
            clear_online_ids(&bytes, &ext)
        };
        staged.add_bytes(&bytes, &file.segments)?;
        chart_segments.push(file.segments.clone());
    }
    if chart_segments.is_empty() {
        return Err("No charts were found in this folder.".to_string());
    }

    let (folder_name, dest_dir) = staged.commit(&sanitize_folder_name(&raw_name))?;
    let mut source = ImportedChartSource {
        folder_name,
        folder_path: dest_dir.to_string_lossy().to_string(),
        imported_whole_folder: request.chart_folder_name.is_none(),
        primary_map_path: dest_dir.join(source_name).to_string_lossy().to_string(),
        osu_paths: Vec::new(),
        qua_paths: Vec::new(),
        sm_paths: Vec::new(),
        audio_files,
    };
    for segments in chart_segments {
        let mut path = dest_dir.clone();
        path.extend(&segments);
        let path = path.to_string_lossy().to_string();
        match ext_lower(&path).as_str() {
            "osu" => source.osu_paths.push(path),
            "qua" => source.qua_paths.push(path),
            _ => source.sm_paths.push(path),
        }
    }
    Ok(CopiedToLibrary {
        source,
        folder_base: destination.folder_base,
        missing_assets,
        skipped_links,
    })
}

#[tauri::command]
pub async fn copy_to_library(
    app: AppHandle,
    request: CopyToLibraryRequest,
) -> Result<CopiedToLibrary, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&request.source_map_path))?;
        gate.check(Path::new(&request.library_root))?;
        do_copy_to_library(&request)
    })
    .await
    .map_err(|e| format!("Copy task failed: {e}"))?
}

// A chart converted to another format, for a library that reads that format
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedSetRequest {
    // The chart it was made from: the files it uses are next to it
    pub source_map_path: String,
    pub library_root: String,
    pub library_kind: String,
    pub folder_name: String,
    pub chart_file_name: String,
    pub chart_content: String,
    // Relative to the folder of the source chart
    pub asset_files: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedSet {
    pub map_path: String,
    pub folder_name: String,
    pub folder_base: String,
    pub missing_assets: Vec<String>,
}

fn do_create_converted_set(request: &ConvertedSetRequest) -> Result<ConvertedSet, String> {
    let source_map = Path::new(&request.source_map_path);
    let library_root = Path::new(&request.library_root);
    if lazer_realm::lazer_root_and_hash_from_map_path(source_map).is_some() {
        return Err("osu!lazer maps are read-only. Copy the set to a library first.".to_string());
    }
    if !library_root.is_dir() {
        return Err("The library folder does not exist.".to_string());
    }
    let chart_name = sanitize_chart_file_name(&request.chart_file_name);
    if !library_reads_ext(&request.library_kind, &ext_lower(&chart_name)) {
        return Err("That library does not read this chart format.".to_string());
    }
    let source_dir = source_map
        .parent()
        .ok_or_else(|| "Could not determine the source folder.".to_string())?;
    let canon_source = fs::canonicalize(source_dir)
        .map_err(|e| format!("Could not resolve the source folder: {e}"))?;
    let destination = do_resolve_song_destination(library_root, &request.library_kind, None)?;

    let mut staged = StagedFolder::new(Path::new(&destination.target_root))?;
    let mut missing_assets: Vec<String> = Vec::new();
    for raw_rel in &request.asset_files {
        let segments = sanitize_rel_segments(raw_rel)
            .filter(|s| s.last().is_some_and(|name| !is_chart_ext(&ext_lower(name))));
        let Some(segments) = segments else {
            missing_assets.push(raw_rel.clone());
            continue;
        };
        let mut path = source_dir.to_path_buf();
        path.extend(&segments);
        let inside = path.is_file()
            && fs::canonicalize(&path).is_ok_and(|canon| canon.starts_with(&canon_source));
        if !inside {
            missing_assets.push(raw_rel.clone());
            continue;
        }
        staged.add_file(&path, &segments)?;
    }
    staged.add_bytes(request.chart_content.as_bytes(), std::slice::from_ref(&chart_name))?;

    let (folder_name, dest_dir) = staged.commit(&sanitize_folder_name(&request.folder_name))?;
    Ok(ConvertedSet {
        map_path: dest_dir.join(&chart_name).to_string_lossy().to_string(),
        folder_name,
        folder_base: destination.folder_base,
        missing_assets,
    })
}

#[tauri::command]
pub async fn create_converted_set(
    app: AppHandle,
    request: ConvertedSetRequest,
) -> Result<ConvertedSet, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&request.source_map_path))?;
        gate.check(Path::new(&request.library_root))?;
        do_create_converted_set(&request)
    })
    .await
    .map_err(|e| format!("Convert task failed: {e}"))?
}

const MAX_EXPORT_TEXT_BYTES: usize = 64 * 1024 * 1024; // 64 MiB

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPackageResult {
    pub output_path: String,
    pub files_written: usize,
    pub missing_assets: Vec<String>,
}

fn temp_sibling_path(dest: &Path) -> PathBuf {
    let file_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("export");
    let pid = std::process::id();
    dest.with_file_name(format!(".{file_name}.{pid}.hiro-tmp"))
}

fn is_already_compressed_ext(ext: &str) -> bool {
    matches!(
        ext,
        "mp3" | "ogg" | "flac" | "m4a" | "jpg" | "jpeg" | "png" | "webp" | "mp4" | "mkv" | "webm"
    )
}

fn do_export_chart_package(
    dest_path: &Path,
    source_dir: &Path,
    wrapper_folder: Option<&str>,
    chart_files: &[ConvertedOsuFileInput],
    asset_files: &[String],
) -> Result<ExportPackageResult, String> {
    if chart_files.is_empty() {
        return Err("No chart files to export.".to_string());
    }
    if let Some(parent) = dest_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create destination folder: {e}"))?;
        }
    }

    let prefix = match wrapper_folder.map(str::trim) {
        Some(raw) if !raw.is_empty() => format!("{}/", sanitize_folder_name(raw)),
        _ => String::new(),
    };

    let tmp_path = temp_sibling_path(dest_path);
    let build_res = (|| -> Result<(usize, Vec<String>), String> {
        let out_file = fs::File::create(&tmp_path)
            .map_err(|e| format!("Could not create export archive: {e}"))?;
        let mut zip = ZipWriter::new(out_file);
        let mut used_entries: HashSet<String> = HashSet::new();
        let mut files_written: usize = 0;
        let mut missing_assets: Vec<String> = Vec::new();

        let text_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        for item in chart_files {
            if item.content.len() > MAX_EXPORT_TEXT_BYTES {
                return Err(format!(
                    "Chart file \"{}\" exceeds the 64 MB limit.",
                    item.file_name
                ));
            }
            let segments = sanitize_rel_segments(&item.file_name)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("Invalid export file name: {}", item.file_name))?;
            let entry_name = format!("{prefix}{}", segments.join("/"));
            if !used_entries.insert(entry_name.to_ascii_lowercase()) {
                continue;
            }
            zip.start_file(&entry_name, text_opts)
                .map_err(|e| format!("Could not add \"{entry_name}\" to archive: {e}"))?;
            zip.write_all(item.content.as_bytes())
                .map_err(|e| format!("Could not write \"{entry_name}\" to archive: {e}"))?;
            files_written += 1;
        }

        // Containment below is only trustworthy with a resolved folder
        let canon_src_dir = if asset_files.is_empty() {
            PathBuf::new()
        } else {
            fs::canonicalize(source_dir)
                .map_err(|e| format!("Could not resolve the source folder: {e}"))?
        };
        for raw_rel in asset_files {
            let Some(segments) = sanitize_rel_segments(raw_rel) else {
                continue;
            };
            if segments.is_empty() {
                continue;
            }
            let rel_joined = segments.join("/");
            let entry_name = format!("{prefix}{rel_joined}");
            if !used_entries.insert(entry_name.to_ascii_lowercase()) {
                continue;
            }

            let mut src_path = source_dir.to_path_buf();
            for seg in &segments {
                src_path.push(seg);
            }
            if !src_path.is_file() {
                missing_assets.push(rel_joined);
                continue;
            }
            let contained = fs::canonicalize(&src_path)
                .is_ok_and(|canon_file| canon_file.starts_with(&canon_src_dir));
            if !contained {
                missing_assets.push(rel_joined);
                continue;
            }

            let ext = ext_lower(&rel_joined);
            let method = if is_already_compressed_ext(&ext) {
                CompressionMethod::Stored
            } else {
                CompressionMethod::Deflated
            };
            let asset_opts = SimpleFileOptions::default().compression_method(method);
            let mut src_file = fs::File::open(&src_path)
                .map_err(|e| format!("Could not read asset \"{rel_joined}\": {e}"))?;
            zip.start_file(&entry_name, asset_opts)
                .map_err(|e| format!("Could not add asset \"{rel_joined}\": {e}"))?;
            io::copy(&mut src_file, &mut zip)
                .map_err(|e| format!("Could not pack asset \"{rel_joined}\": {e}"))?;
            files_written += 1;
        }

        let finished = zip
            .finish()
            .map_err(|e| format!("Could not finalize archive: {e}"))?;
        // Flushed before the rename so a power loss cannot leave an empty file
        finished
            .sync_all()
            .map_err(|e| format!("Could not finalize archive: {e}"))?;
        drop(finished);

        fs::rename(&tmp_path, dest_path)
            .map_err(|e| format!("Could not save export archive: {e}"))?;
        Ok((files_written, missing_assets))
    })();

    match build_res {
        Ok((files_written, missing_assets)) => Ok(ExportPackageResult {
            output_path: dest_path.to_string_lossy().to_string(),
            files_written,
            missing_assets,
        }),
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn export_chart_package(
    app: AppHandle,
    dest_path: String,
    source_dir: String,
    wrapper_folder: Option<String>,
    chart_files: Vec<ConvertedOsuFileInput>,
    asset_files: Vec<String>,
) -> Result<ExportPackageResult, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&dest_path))?;
        gate.check(Path::new(&source_dir))?;
        do_export_chart_package(
            Path::new(&dest_path),
            Path::new(&source_dir),
            wrapper_folder.as_deref(),
            &chart_files,
            &asset_files,
        )
    })
    .await
    .map_err(|e| format!("Export package task failed: {e}"))?
}

fn do_write_export_file(dest_path: &Path, content: &str) -> Result<String, String> {
    if content.len() > MAX_EXPORT_TEXT_BYTES {
        return Err("Exported file exceeds the 64 MB text size limit.".to_string());
    }
    if let Some(parent) = dest_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create destination folder: {e}"))?;
        }
    }
    let tmp_path = temp_sibling_path(dest_path);
    let write_res = (|| -> Result<(), String> {
        crate::fs_util::write_synced(&tmp_path, content.as_bytes())
            .map_err(|e| format!("Could not write export file: {e}"))?;
        fs::rename(&tmp_path, dest_path)
            .map_err(|e| format!("Could not save export file: {e}"))?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(dest_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn write_export_file(
    app: AppHandle,
    dest_path: String,
    content: String,
) -> Result<String, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&dest_path))?;
        do_write_export_file(Path::new(&dest_path), &content)
    })
    .await
    .map_err(|e| format!("Write export file task failed: {e}"))?
}

// Writes a text file and flushes it to disk before returning. Chart saves
// write their temporary file through here, so the rename that follows never
// swaps in a file whose data still sits only in the OS cache (a power loss
// could otherwise leave a zero-length chart, see fs_util.rs).
#[tauri::command]
pub async fn write_text_file_synced(
    app: AppHandle,
    path: String,
    content: String,
) -> Result<(), String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let target = Path::new(&path);
        gate.check(target)?;
        crate::fs_util::write_synced(target, content.as_bytes())
            .map_err(|e| format!("Could not write \"{}\": {e}", target.display()))
    })
    .await
    .map_err(|e| format!("Write file task failed: {e}"))?
}

const MAX_TEMPLATE_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB

#[tauri::command]
pub async fn read_text_template(app: AppHandle, source_path: String) -> Result<String, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&source_path);
        gate.check(path)?;
        let meta = fs::metadata(path)
            .map_err(|e| format!("Could not access template file: {e}"))?;
        if !meta.is_file() {
            return Err("Selected template path is not a file.".to_string());
        }
        if meta.len() > MAX_TEMPLATE_BYTES {
            return Err("Template file is too large (limit 2 MB).".to_string());
        }
        let bytes = fs::read(path)
            .map_err(|e| format!("Could not read template file: {e}"))?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
    .await
    .map_err(|e| format!("Read template task failed: {e}"))?
}

#[derive(Serialize, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupCleanupScan {
    pub total_maps: usize,
    pub original_files: usize,
    pub original_bytes: u64,
    pub dated_files: usize,
    pub dated_bytes: u64,
    pub removable_files: usize,
    pub removable_bytes: u64,
    pub affected_maps: usize,
}

#[derive(Serialize, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupPurgeResult {
    pub deleted_files: usize,
    pub freed_bytes: u64,
    pub affected_maps: usize,
    pub failed_files: usize,
}

// Mirrors src/core/backup.ts `backupTag`: extracts the final `[...]` before a
// supported chart extension (.osu, .qua, .sm, .ssc).
fn backup_tag(file_name: &str) -> Option<&str> {
    let ext = Path::new(file_name).extension()?.to_str()?;
    if !matches!(
        ext.to_ascii_lowercase().as_str(),
        "osu" | "qua" | "sm" | "ssc"
    ) {
        return None;
    }
    // Safe UTF-8 boundary: '.' + ASCII extension at the end of `file_name`.
    let stem = &file_name[..file_name.len() - ext.len() - 1];
    let inner = stem.strip_suffix(']')?;
    let open = inner.rfind('[')?;
    let tag = &inner[open + 1..];
    if tag.contains(']') {
        return None;
    }
    Some(tag)
}

// Exact match for `formatStamp`: "YYYYMMDD-HHMMSS-mmm" (19 ASCII bytes).
fn is_valid_backup_stamp(tag: &str) -> bool {
    let b = tag.as_bytes();
    if b.len() != 19 || b[8] != b'-' || b[15] != b'-' {
        return false;
    }
    b.iter()
        .enumerate()
        .all(|(i, ch)| i == 8 || i == 15 || ch.is_ascii_digit())
}

fn modified_epoch_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

fn is_dated_backup_removable(
    tag: &str,
    meta: &fs::Metadata,
    cutoff_stamp: Option<&str>,
    cutoff_epoch_ms: Option<u64>,
) -> bool {
    if tag.eq_ignore_ascii_case("original") {
        return false;
    }
    // Autosave backups are "<stamp>-auto" (see src/core/backup.ts)
    let stamp = tag.strip_suffix("-auto").unwrap_or(tag);
    match cutoff_stamp {
        None => true,
        Some(cutoff) => {
            if is_valid_backup_stamp(stamp) {
                stamp < cutoff
            } else if let (Some(mtime_ms), Some(limit_ms)) =
                (modified_epoch_ms(meta), cutoff_epoch_ms)
            {
                mtime_ms < limit_ms
            } else {
                false
            }
        }
    }
}

fn resolve_backups_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("backups"))
        .map_err(|e| format!("Could not resolve app data directory: {e}"))
}

fn do_scan_backup_cleanup(
    backups_root: &Path,
    cutoff_stamp: Option<&str>,
    cutoff_epoch_ms: Option<u64>,
) -> Result<BackupCleanupScan, String> {
    let mut scan = BackupCleanupScan::default();
    if !backups_root.is_dir() {
        return Ok(scan);
    }

    let map_dirs = fs::read_dir(backups_root)
        .map_err(|e| format!("Could not read backups directory: {e}"))?;

    for dir_entry in map_dirs.flatten() {
        let map_dir = dir_entry.path();
        let Ok(dir_meta) = fs::symlink_metadata(&map_dir) else {
            continue;
        };
        if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
            continue;
        }

        let Ok(files) = fs::read_dir(&map_dir) else {
            continue;
        };
        let mut map_has_backups = false;
        let mut map_has_removable = false;

        for file_entry in files.flatten() {
            let file_path = file_entry.path();
            let Ok(meta) = fs::symlink_metadata(&file_path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_file() {
                continue;
            }
            let Some(name) = file_entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(tag) = backup_tag(&name) else {
                continue;
            };

            map_has_backups = true;
            let bytes = meta.len();

            if tag.eq_ignore_ascii_case("original") {
                scan.original_files += 1;
                scan.original_bytes = scan.original_bytes.saturating_add(bytes);
                continue;
            }

            scan.dated_files += 1;
            scan.dated_bytes = scan.dated_bytes.saturating_add(bytes);

            if is_dated_backup_removable(tag, &meta, cutoff_stamp, cutoff_epoch_ms) {
                scan.removable_files += 1;
                scan.removable_bytes = scan.removable_bytes.saturating_add(bytes);
                map_has_removable = true;
            }
        }

        if map_has_backups {
            scan.total_maps += 1;
        }
        if map_has_removable {
            scan.affected_maps += 1;
        }
    }

    Ok(scan)
}

fn do_purge_old_backups(
    backups_root: &Path,
    cutoff_stamp: Option<&str>,
    cutoff_epoch_ms: Option<u64>,
) -> Result<BackupPurgeResult, String> {
    let mut result = BackupPurgeResult::default();
    if !backups_root.is_dir() {
        return Ok(result);
    }

    let map_dirs = fs::read_dir(backups_root)
        .map_err(|e| format!("Could not read backups directory: {e}"))?;

    for dir_entry in map_dirs.flatten() {
        let map_dir = dir_entry.path();
        let Ok(dir_meta) = fs::symlink_metadata(&map_dir) else {
            continue;
        };
        if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
            continue;
        }

        let Ok(files) = fs::read_dir(&map_dir) else {
            continue;
        };
        let mut deleted_in_map = false;

        for file_entry in files.flatten() {
            let file_path = file_entry.path();
            let Ok(meta) = fs::symlink_metadata(&file_path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_file() {
                continue;
            }
            let Some(name) = file_entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(tag) = backup_tag(&name) else {
                continue;
            };
            if !is_dated_backup_removable(tag, &meta, cutoff_stamp, cutoff_epoch_ms) {
                continue;
            }

            let bytes = meta.len();
            match fs::remove_file(&file_path) {
                Ok(()) => {
                    result.deleted_files += 1;
                    result.freed_bytes = result.freed_bytes.saturating_add(bytes);
                    deleted_in_map = true;
                }
                Err(_) => {
                    result.failed_files += 1;
                }
            }
        }

        if deleted_in_map {
            result.affected_maps += 1;
            // Remove the map subfolder only if it is now completely empty
            if fs::read_dir(&map_dir)
                .map(|mut it| it.next().is_none())
                .unwrap_or(false)
            {
                let _ = fs::remove_dir(&map_dir);
            }
        }
    }

    Ok(result)
}

#[tauri::command]
pub async fn scan_backup_cleanup(
    app: tauri::AppHandle,
    cutoff_stamp: Option<String>,
    cutoff_epoch_ms: Option<u64>,
) -> Result<BackupCleanupScan, String> {
    let root = resolve_backups_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        do_scan_backup_cleanup(&root, cutoff_stamp.as_deref(), cutoff_epoch_ms)
    })
    .await
    .map_err(|e| format!("Backup scan task failed: {e}"))?
}

#[tauri::command]
pub async fn purge_old_backups(
    app: tauri::AppHandle,
    cutoff_stamp: Option<String>,
    cutoff_epoch_ms: Option<u64>,
) -> Result<BackupPurgeResult, String> {
    let root = resolve_backups_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        do_purge_old_backups(&root, cutoff_stamp.as_deref(), cutoff_epoch_ms)
    })
    .await
    .map_err(|e| format!("Backup cleanup task failed: {e}"))?
}

#[cfg(test)]
mod import_source_tests {
    use super::do_import_chart_source;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("hiro_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn refuses_to_delete_osu_lazer_files() {
        let lazer_root = make_temp_dir("lazer_delete");
        fs::write(lazer_root.join("client.realm"), b"T-DB").unwrap();
        let hash = "ab".to_string() + &"c".repeat(62);
        let hash_dir = lazer_root.join("files").join("a").join("ab");
        fs::create_dir_all(&hash_dir).unwrap();
        let map_path = hash_dir.join(&hash);
        fs::write(&map_path, b"osu file").unwrap();
        fs::write(hash_dir.join("other-map-asset"), b"x").unwrap();

        assert!(super::do_delete_beatmapset_folder(&lazer_root, &map_path).is_err());
        // Even when the library root does not look like osu!lazer
        let elsewhere = make_temp_dir("lazer_delete_root");
        assert!(super::do_delete_beatmapset_folder(&elsewhere, &map_path).is_err());
        assert!(hash_dir.join("other-map-asset").is_file());

        let osu_path = lazer_root.join("files").join("x.osu");
        fs::write(&osu_path, b"x").unwrap();
        assert!(super::do_delete_osu_file(&lazer_root, &osu_path).is_err());
        assert!(osu_path.is_file());

        let _ = fs::remove_dir_all(&lazer_root);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn deletes_single_chart_files_of_every_format() {
        let root = make_temp_dir("chart_delete");
        let set = root.join("Set");
        fs::create_dir_all(&set).unwrap();
        for name in ["a.osu", "b.qua", "c.sm", "d.ssc"] {
            let path = set.join(name);
            fs::write(&path, b"chart").unwrap();
            assert!(super::do_delete_osu_file(&root, &path).is_ok(), "{name}");
            assert!(!path.exists(), "{name}");
        }
        let audio = set.join("audio.mp3");
        fs::write(&audio, b"x").unwrap();
        assert!(super::do_delete_osu_file(&root, &audio).is_err());
        assert!(audio.is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_to_delete_a_pack_folder_holding_other_sets() {
        let root = make_temp_dir("pack_delete");
        let pack = root.join("Pack");
        let nested_set = pack.join("Nested Set");
        fs::create_dir_all(&nested_set).unwrap();
        let loose_map = pack.join("loose.osu");
        fs::write(&loose_map, b"osu file").unwrap();
        fs::write(nested_set.join("nested.osu"), b"osu file").unwrap();

        assert!(super::do_delete_beatmapset_folder(&root, &loose_map).is_err());
        assert!(nested_set.join("nested.osu").is_file());

        // A dedicated set folder (subfolders without charts) is still deleted
        fs::create_dir_all(nested_set.join("samples")).unwrap();
        fs::write(nested_set.join("samples").join("kick.wav"), b"x").unwrap();
        let nested_map = nested_set.join("nested.osu");
        assert!(super::do_delete_beatmapset_folder(&root, &nested_map).is_ok());
        assert!(!nested_set.exists());
        assert!(loose_map.is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn imports_entire_song_folder_preserving_original_formats() {
        let root = make_temp_dir("whole_import");
        let song_dir = root.join("Artist - Track");
        let lib_dir = root.join("Library");
        fs::create_dir_all(song_dir.join("samples")).unwrap();
        fs::create_dir_all(&lib_dir).unwrap();

        let qua_a = song_dir.join("easy.qua");
        let qua_b = song_dir.join("hard.qua");
        fs::write(&qua_a, "AudioFile: song.mp3\n").unwrap();
        fs::write(&qua_b, "AudioFile: song.mp3\n").unwrap();
        fs::write(song_dir.join("song.mp3"), b"mp3").unwrap();
        fs::write(song_dir.join("bg.jpg"), b"jpg").unwrap();
        fs::write(song_dir.join("samples").join("kick.wav"), b"wav").unwrap();

        let res = do_import_chart_source(
            &qua_a,
            &lib_dir,
            "Fallback",
            &["song.mp3".to_string()],
        )
        .unwrap();

        assert!(res.imported_whole_folder);
        assert_eq!(res.folder_name, "Artist - Track");
        assert_eq!(res.qua_paths.len(), 2);
        assert!(PathBuf::from(&res.folder_path).join("bg.jpg").is_file());
        assert!(PathBuf::from(&res.folder_path)
            .join("samples")
            .join("kick.wav")
            .is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn treats_mixed_folder_with_foreign_files_as_loose_chart() {
        let root = make_temp_dir("loose_import");
        let mixed_dir = root.join("RandomDownloads");
        let lib_dir = root.join("Library");
        fs::create_dir_all(&mixed_dir).unwrap();
        fs::create_dir_all(&lib_dir).unwrap();

        let qua = mixed_dir.join("single.qua");
        fs::write(&qua, "AudioFile: song.mp3\n").unwrap();
        fs::write(mixed_dir.join("other.qua"), "AudioFile: other.mp3\n").unwrap();
        fs::write(mixed_dir.join("song.mp3"), b"mp3").unwrap();
        fs::write(mixed_dir.join("invoice.pdf"), b"pdf").unwrap();

        let res = do_import_chart_source(
            &qua,
            &lib_dir,
            "Artist - Single",
            &["song.mp3".to_string()],
        )
        .unwrap();

        assert!(!res.imported_whole_folder);
        assert_eq!(res.folder_name, "Artist - Single");
        assert_eq!(res.qua_paths.len(), 1);
        assert!(PathBuf::from(&res.folder_path).join("song.mp3").is_file());
        assert!(!PathBuf::from(&res.folder_path).join("other.qua").exists());
        assert!(!PathBuf::from(&res.folder_path).join("invoice.pdf").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn imports_hitsound_files_into_map_dir_and_reuses_existing() {
        let root = make_temp_dir("hitsound_import");
        let map_dir = root.join("MapSet");
        let ext_dir = root.join("External");
        fs::create_dir_all(&map_dir).unwrap();
        fs::create_dir_all(&ext_dir).unwrap();

        let map_path = map_dir.join("diff.osu");
        let existing_hs = map_dir.join("clap.wav");
        let external_hs = ext_dir.join("piano_c4.ogg");
        fs::write(&map_path, "osu file format v14\n").unwrap();
        fs::write(&existing_hs, b"wav").unwrap();
        fs::write(&external_hs, b"ogg").unwrap();

        let res = super::do_import_map_hitsounds(
            &map_path,
            &[existing_hs.clone(), external_hs.clone()],
        )
        .unwrap();

        assert_eq!(res.len(), 2);
        assert_eq!(res[0].rel_path, "clap.wav");
        assert!(!res[0].copied);
        assert_eq!(res[1].rel_path, "piano_c4.ogg");
        assert!(res[1].copied);
        assert!(map_dir.join("piano_c4.ogg").is_file());

        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn backup_cleanup_purges_old_dated_backups_and_always_keeps_original() {
        let root = make_temp_dir("backup_cleanup");
        let map_a = root.join("map_a-12345678");
        let map_b = root.join("map_b-87654321");
        fs::create_dir_all(&map_a).unwrap();
        fs::create_dir_all(&map_b).unwrap();

        let orig_a = map_a.join("Mapper - Song (4K)[original].osu");
        let old_a = map_a.join("Mapper - Song (4K)[20260901-120000-000].osu");
        let new_a = map_a.join("Mapper - Song (4K)[20261201-120000-000].osu");
        let note_a = map_a.join("notes.txt"); // non-backup file must stay untouched

        let orig_b = map_b.join("Stepper - Track (Hard)[original].ssc");
        let old_b = map_b.join("Stepper - Track (Hard)[20261015-083000-000].ssc");

        fs::write(&orig_a, b"original-a").unwrap(); // 10 bytes
        fs::write(&old_a, b"old-backup-a").unwrap(); // 12 bytes
        fs::write(&new_a, b"recent-backup-a").unwrap(); // 15 bytes
        fs::write(&note_a, b"keep-me").unwrap();
        fs::write(&orig_b, b"original-b").unwrap(); // 10 bytes
        fs::write(&old_b, b"old-backup-b!").unwrap(); // 13 bytes

        // Cutoff: 2026-11-01 -> removes old_a (12B) and old_b (13B), keeps originals and new_a
        let scan = super::do_scan_backup_cleanup(
            &root,
            Some("20261101-000000-000"),
            None,
        )
        .unwrap();
        assert_eq!(scan.total_maps, 2);
        assert_eq!(scan.original_files, 2);
        assert_eq!(scan.original_bytes, 20);
        assert_eq!(scan.dated_files, 3);
        assert_eq!(scan.removable_files, 2);
        assert_eq!(scan.removable_bytes, 25);
        assert_eq!(scan.affected_maps, 2);

        let purged = super::do_purge_old_backups(
            &root,
            Some("20261101-000000-000"),
            None,
        )
        .unwrap();
        assert_eq!(purged.deleted_files, 2);
        assert_eq!(purged.freed_bytes, 25);
        assert_eq!(purged.affected_maps, 2);
        assert_eq!(purged.failed_files, 0);

        assert!(orig_a.is_file());
        assert!(orig_b.is_file());
        assert!(new_a.is_file());
        assert!(note_a.is_file());
        assert!(!old_a.exists());
        assert!(!old_b.exists());

        // Mode "all" (cutoff = None) removes remaining dated backups, still keeps [original]
        let purge_all = super::do_purge_old_backups(&root, None, None).unwrap();
        assert_eq!(purge_all.deleted_files, 1);
        assert_eq!(purge_all.freed_bytes, 15);
        assert!(orig_a.is_file());
        assert!(orig_b.is_file());
        assert!(note_a.is_file());
        assert!(!new_a.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_external_bg_reuses_local_bg_and_avoids_overwrite() {
        let root = make_temp_dir("bg_copy");
        let map_dir = root.join("MapSet");
        let ext_dir = root.join("External");
        fs::create_dir_all(&map_dir).unwrap();
        fs::create_dir_all(&ext_dir).unwrap();

        let map_path = map_dir.join("diff.osu");
        let local_bg = map_dir.join("bg.png");
        let ext_bg = ext_dir.join("bg.png");
        let bad_file = ext_dir.join("notes.txt");
        fs::write(&map_path, "osu file format v14\n").unwrap();
        fs::write(&local_bg, b"local-png").unwrap();
        fs::write(&ext_bg, b"external-png").unwrap();
        fs::write(&bad_file, b"txt").unwrap();

        // Already in map folder -> reused directly
        let local_res = super::do_copy_background_into_map_dir(&map_path, &local_bg).unwrap();
        assert_eq!(local_res.file_name, "bg.png");
        assert!(!local_res.copied);

        // External file with same name -> copied as bg (2).png without overwriting
        let ext_res = super::do_copy_background_into_map_dir(&map_path, &ext_bg).unwrap();
        assert_eq!(ext_res.file_name, "bg (2).png");
        assert!(ext_res.copied);
        assert_eq!(fs::read(&local_bg).unwrap(), b"local-png");
        assert_eq!(fs::read(map_dir.join("bg (2).png")).unwrap(), b"external-png");

        // Non-image rejected
        assert!(super::do_copy_background_into_map_dir(&map_path, &bad_file).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_external_video_reuses_local_video_and_avoids_overwrite() {
        let root = make_temp_dir("video_copy");
        let map_dir = root.join("MapSet");
        let ext_dir = root.join("External");
        fs::create_dir_all(&map_dir).unwrap();
        fs::create_dir_all(&ext_dir).unwrap();

        let map_path = map_dir.join("diff.osu");
        let local_video = map_dir.join("mv.mp4");
        let ext_video = ext_dir.join("mv.mp4");
        let bad_file = ext_dir.join("bg.png");
        fs::write(&map_path, "osu file format v14\n").unwrap();
        fs::write(&local_video, b"local-mp4").unwrap();
        fs::write(&ext_video, b"external-mp4").unwrap();
        fs::write(&bad_file, b"png").unwrap();

        // Already in map folder -> reused directly
        let local_res = super::do_copy_video_into_map_dir(&map_path, &local_video).unwrap();
        assert_eq!(local_res.file_name, "mv.mp4");
        assert!(!local_res.copied);

        // External file with same name -> copied as mv (2).mp4 without overwriting
        let ext_res = super::do_copy_video_into_map_dir(&map_path, &ext_video).unwrap();
        assert_eq!(ext_res.file_name, "mv (2).mp4");
        assert!(ext_res.copied);
        assert_eq!(fs::read(&local_video).unwrap(), b"local-mp4");
        assert_eq!(fs::read(map_dir.join("mv (2).mp4")).unwrap(), b"external-mp4");

        // Non-video rejected
        assert!(super::do_copy_video_into_map_dir(&map_path, &bad_file).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn creates_sibling_osu_and_qua_difficulties_without_overwriting() {
        let root = make_temp_dir("sibling_diff");
        let set_dir = root.join("Artist - Song");
        fs::create_dir_all(&set_dir).unwrap();

        let base_osu = set_dir.join("Artist - Song (Mapper) [Normal].osu");
        fs::write(&base_osu, "osu file format v14\n").unwrap();

        let created_osu = super::do_create_sibling_osu_difficulty(
            &base_osu,
            "Artist - Song (Mapper) [Hard].osu",
            "osu-hard",
        )
        .unwrap();
        assert!(PathBuf::from(&created_osu.map_path)
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .ends_with("[Hard].osu"));

        // Duplicate name gets a (2) suffix instead of overwriting
        let dup_osu = super::do_create_sibling_osu_difficulty(
            &base_osu,
            "Artist - Song (Mapper) [Hard].osu",
            "osu-hard-2",
        )
        .unwrap();
        assert!(PathBuf::from(&dup_osu.map_path)
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .ends_with("[Hard] (2).osu"));
        assert_eq!(fs::read_to_string(&created_osu.map_path).unwrap(), "osu-hard");

        // Works for .qua sibling files too
        let created_qua = super::do_create_sibling_osu_difficulty(
            &base_osu,
            "Artist - Song [7K].qua",
            "qua-content",
        )
        .unwrap();
        assert!(created_qua.map_path.ends_with(".qua"));
        assert_eq!(fs::read_to_string(&created_qua.map_path).unwrap(), "qua-content");

        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod copy_to_library_tests {
    use super::*;
    use std::time::SystemTime;

    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("hiro_copy_{tag}_{nanos}"));
            fs::create_dir_all(&dir).unwrap();
            TempRoot(dir)
        }

        fn write(&self, rel: &str, bytes: impl AsRef<[u8]>) -> PathBuf {
            let path = self.0.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        }

        fn names(&self, rel: &str) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(self.0.join(rel))
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn request(map: &Path, library: &Path, kind: &str) -> CopyToLibraryRequest {
        fs::create_dir_all(library).unwrap();
        CopyToLibraryRequest {
            source_map_path: map.to_string_lossy().to_string(),
            library_root: library.to_string_lossy().to_string(),
            library_kind: kind.to_string(),
            pack: None,
            chart_folder_name: None,
            chart_bytes: None,
            keep_online_ids: false,
        }
    }

    const OSU: &str = "osu file format v14\r\n[General]\r\nAudioFilename: song.mp3\r\nMode: 3\r\n\
        [Metadata]\r\nTitle:BeatmapID:7\r\nBeatmapID:123\r\nBeatmapSetID:456\r\n[HitObjects]\r\n";

    #[test]
    fn copies_a_whole_set_and_never_overwrites() {
        let tmp = TempRoot::new("set");
        let map = tmp.write("a/Set/x.osu", OSU);
        tmp.write("a/Set/song.mp3", b"audio");
        tmp.write("a/Set/sb/deep/s.png", b"png");
        tmp.write("a/Set/Thumbs.db", b"junk");
        let target = tmp.0.join("b");
        tmp.write("b/Set/mine.txt", b"mine");

        let copied = do_copy_to_library(&request(&map, &target, "osu-stable")).unwrap();
        assert_eq!(copied.source.folder_name, "Set (2)");
        assert_eq!(copied.source.osu_paths.len(), 1);
        assert!(Path::new(&copied.source.primary_map_path).is_file());
        assert_eq!(tmp.names("b"), ["Set", "Set (2)"]);
        assert_eq!(tmp.names("b/Set"), ["mine.txt"]);
        assert_eq!(tmp.names("b/Set (2)"), ["sb", "song.mp3", "x.osu"]);
        assert_eq!(fs::read(tmp.0.join("b/Set (2)/sb/deep/s.png")).unwrap(), b"png");
        // The original is left alone
        assert_eq!(fs::read_to_string(&map).unwrap(), OSU);

        // Into its own library too
        let again = do_copy_to_library(&request(&map, &tmp.0.join("a"), "hiro")).unwrap();
        assert_eq!(again.source.folder_name, "Set (2)");
    }

    #[test]
    fn a_failed_copy_leaves_nothing_behind() {
        let tmp = TempRoot::new("fail");
        let library = tmp.0.join("Songs");
        let pack = library.join("New Pack");
        fs::create_dir_all(&library).unwrap();
        let mut staged = StagedFolder::new(&pack).unwrap();
        let src = tmp.write("x.osu", OSU);
        staged.add_file(&src, &["x.osu".to_string()]).unwrap();
        // No chart is visible while the copy is not finished
        assert!(!has_nested_charts(&library));
        assert!(staged.add_file(&tmp.0.join("gone.mp3"), &["gone.mp3".to_string()]).is_err());
        drop(staged);
        assert!(tmp.names("Songs").is_empty());
    }

    #[test]
    fn clears_what_a_crashed_copy_left() {
        let tmp = TempRoot::new("stale");
        tmp.write(".hiro-copy-12-0/x.osu.hiro-tmp", b"x");
        tmp.write(".hiro-copy-mine/x.osu", b"x");
        tmp.write("Set/x.osu", b"x");
        remove_stale_staging(&tmp.0, STAGING_MAX_AGE);
        assert_eq!(tmp.names("").len(), 3);
        remove_stale_staging(&tmp.0, Duration::ZERO);
        assert_eq!(tmp.names(""), [".hiro-copy-mine", "Set"]);
    }

    #[test]
    fn online_ids_are_cleared_unless_kept() {
        let cleared = OSU
            .replace("\r\nBeatmapID:123", "\r\nBeatmapID:0")
            .replace("BeatmapSetID:456", "BeatmapSetID:-1");
        assert_eq!(clear_online_ids(OSU.as_bytes(), "osu"), cleared.as_bytes());

        let qua = b"MapId: 5\nMapSetId: 9\nTitle: \xff\nX:\n  MapId: 5\n";
        assert_eq!(
            clear_online_ids(qua, "qua"),
            b"MapId: -1\nMapSetId: -1\nTitle: \xff\nX:\n  MapId: 5\n"
        );
        assert_eq!(clear_online_ids(b"BeatmapID:5\n", "osu"), b"BeatmapID:5\n");

        let tmp = TempRoot::new("ids");
        let map = tmp.write("a/Set/x.osu", OSU);
        let mut keep = request(&map, &tmp.0.join("b"), "hiro");
        keep.keep_online_ids = true;
        let copied = do_copy_to_library(&keep).unwrap();
        assert_eq!(fs::read_to_string(&copied.source.primary_map_path).unwrap(), OSU);
    }

    fn converted(map: &Path, library: &Path, kind: &str, name: &str) -> ConvertedSetRequest {
        fs::create_dir_all(library).unwrap();
        ConvertedSetRequest {
            source_map_path: map.to_string_lossy().to_string(),
            library_root: library.to_string_lossy().to_string(),
            library_kind: kind.to_string(),
            folder_name: "Artist - Title".to_string(),
            chart_file_name: name.to_string(),
            chart_content: "AudioFile: song.mp3\n".to_string(),
            asset_files: Vec::new(),
        }
    }

    #[test]
    fn creates_a_converted_set_with_the_files_it_uses() {
        let tmp = TempRoot::new("convert");
        let map = tmp.write("a/Set/x.osu", OSU);
        tmp.write("a/Set/song.mp3", b"audio");
        tmp.write("a/Set/hits/kick.wav", b"kick");
        tmp.write("a/Set/unused.png", b"png");
        tmp.write("a/secret.mp3", b"secret");
        let library = tmp.0.join("b");
        let mut request = converted(&map, &library, "quaver", "A - T [D].qua");
        request.asset_files = ["song.mp3", "hits/kick.wav", "gone.png", "../secret.mp3", "x.osu"]
            .map(String::from)
            .to_vec();

        let made = do_create_converted_set(&request).unwrap();
        assert_eq!(made.folder_name, "Artist - Title");
        assert_eq!(made.missing_assets, ["gone.png", "../secret.mp3", "x.osu"]);
        assert_eq!(fs::read_to_string(&made.map_path).unwrap(), request.chart_content);
        assert_eq!(tmp.names("b/Artist - Title"), ["A - T [D].qua", "hits", "song.mp3"]);
        assert_eq!(tmp.names("b/Artist - Title/hits"), ["kick.wav"]);
        assert_eq!(fs::read_to_string(&map).unwrap(), OSU);

        // Again: a folder of its own, the first one is not touched
        let again = do_create_converted_set(&request).unwrap();
        assert_eq!(again.folder_name, "Artist - Title (2)");
        assert_eq!(tmp.names("b"), ["Artist - Title", "Artist - Title (2)"]);
    }

    #[test]
    fn refuses_a_library_that_does_not_read_the_converted_chart() {
        let tmp = TempRoot::new("convert_kind");
        let map = tmp.write("a/Set/x.osu", OSU);
        let library = tmp.0.join("b");
        for (kind, name) in [("osu-stable", "x.qua"), ("quaver", "x.osu"), ("osu-lazer", "x.osu")] {
            assert!(do_create_converted_set(&converted(&map, &library, kind, name)).is_err());
        }
        assert!(tmp.names("b").is_empty());
    }

    #[test]
    fn copies_one_chart_with_its_files() {
        let tmp = TempRoot::new("chart");
        let map = tmp.write("a/Set/x.osu", OSU);
        tmp.write("a/Set/y.osu", OSU.replace("song.mp3", "y.mp3"));
        tmp.write("a/Set/song.mp3", b"audio");
        tmp.write("a/Set/y.mp3", b"audio");
        let mut one = request(&map, &tmp.0.join("b"), "osu-stable");
        one.chart_folder_name = Some("Artist - Title: A/B".to_string());
        let copied = do_copy_to_library(&one).unwrap();
        assert_eq!(copied.source.folder_name, "Artist - Title_ A_B");
        assert_eq!(tmp.names("b/Artist - Title_ A_B"), ["song.mp3", "x.osu"]);
        assert!(copied.missing_assets.is_empty());

        // One chart of a .sm, byte for byte as sent
        let sm = tmp.write("a/Song/s.sm", b"#TITLE:\xe9;\n#NOTES:1;\n#NOTES:2;\n");
        let mut cut = request(&sm, &tmp.0.join("c"), "stepmania");
        cut.chart_folder_name = Some("Song".to_string());
        cut.chart_bytes = Some("#TITLE:\u{e9};\n#NOTES:2;\n".to_string());
        cut.pack = Some("My: Pack".to_string());
        let copied = do_copy_to_library(&cut).unwrap();
        assert_eq!(fs::read(&copied.source.primary_map_path).unwrap(), b"#TITLE:\xe9;\n#NOTES:2;\n");
        assert_eq!(tmp.names("c/My_ Pack"), ["Song"]);
    }

    #[test]
    fn refuses_wrong_destinations_and_folders_with_other_sets() {
        let tmp = TempRoot::new("refuse");
        let map = tmp.write("a/Set/x.osu", OSU);
        let err = |r: &CopyToLibraryRequest| do_copy_to_library(r).unwrap_err();
        assert!(err(&request(&map, &tmp.0.join("b"), "quaver")).contains("format"));
        assert!(err(&request(&map, &tmp.0.join("b"), "osu-lazer")).contains("format"));
        tmp.write("lazer/client.realm", b"T-DB");
        fs::create_dir_all(tmp.0.join("lazer/files")).unwrap();
        assert!(err(&request(&map, &tmp.0.join("lazer"), "hiro")).contains("lazer"));

        // A loose chart next to the sets of its library
        let loose = tmp.write("a/loose.osu", OSU);
        fs::create_dir_all(tmp.0.join("b")).unwrap();
        assert!(err(&request(&loose, &tmp.0.join("b"), "hiro")).contains("other beatmapsets"));
        assert!(tmp.names("b").is_empty());
    }

    #[test]
    fn finds_the_songs_folder_and_the_packs_of_a_library() {
        let tmp = TempRoot::new("packs");
        tmp.write("game/Cache/cache.db", b"");
        tmp.write("game/Songs/Pack B/Song/s.sm", b"x");
        tmp.write("game/Songs/pack a/Song/s.ssc", b"x");
        fs::create_dir_all(tmp.0.join("game/Songs/Empty")).unwrap();
        let game = tmp.0.join("game");
        let songs = game.join("Songs");

        for root in [&game, &songs] {
            let listed = do_list_song_packs(root).unwrap();
            assert_eq!(listed.packs, ["Empty", "pack a", "Pack B"]);
            assert!(!listed.has_loose_songs);
            let dest = do_resolve_song_destination(root, "stepmania", Some("Pack B")).unwrap();
            assert_eq!(Path::new(&dest.target_root), songs.join("Pack B"));
            assert_eq!(Path::new(&dest.folder_base), songs);
        }
        // A pack name cannot leave the songs folder
        let dest = do_resolve_song_destination(&songs, "stepmania", Some("..\\..\\x")).unwrap();
        assert_eq!(Path::new(&dest.target_root).parent(), Some(songs.as_path()));

        tmp.write("game/Songs/Loose/s.sm", b"x");
        assert!(do_list_song_packs(&game).unwrap().has_loose_songs);

        // Without the database, folders are named from the library root
        tmp.write("nodb/Songs/Pack/Song/s.sm", b"x");
        let nodb = tmp.0.join("nodb");
        let dest = do_resolve_song_destination(&nodb, "stepmania", Some("Pack")).unwrap();
        assert_eq!(Path::new(&dest.target_root), nodb.join("Songs").join("Pack"));
        assert_eq!(Path::new(&dest.folder_base), nodb);
    }

    #[test]
    fn finds_the_songs_folder_of_osu_and_quaver() {
        for (kind, db) in [("osu-stable", "osu!.db"), ("quaver", "quaver.db")] {
            let tmp = TempRoot::new(kind);
            tmp.write(&format!("game/{db}"), b"");
            // A set that happens to be called like the folder
            fs::create_dir_all(tmp.0.join("game/Songs/Songs")).unwrap();
            let game = tmp.0.join("game");
            let songs = game.join("Songs");
            for root in [&game, &songs] {
                let dest = do_resolve_song_destination(root, kind, None).unwrap();
                assert_eq!(Path::new(&dest.target_root), songs, "{kind}");
                assert_eq!(Path::new(&dest.folder_base), songs, "{kind}");
            }

            // A plain folder of maps takes them itself
            let plain = tmp.0.join("plain");
            fs::create_dir_all(&plain).unwrap();
            let dest = do_resolve_song_destination(&plain, kind, None).unwrap();
            assert_eq!(Path::new(&dest.target_root), plain, "{kind}");
            assert_eq!(Path::new(&dest.folder_base), plain, "{kind}");
        }
    }

    #[test]
    fn a_package_with_one_song_goes_in_the_chosen_pack() {
        let tmp = TempRoot::new("zip");
        let zip_with = |name: &str, files: &[&str]| {
            let path = tmp.0.join(name);
            let mut zip = ZipWriter::new(File::create(&path).unwrap());
            for file in files {
                zip.start_file(*file, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"#TITLE:T;").unwrap();
            }
            zip.finish().unwrap();
            path
        };
        let songs = tmp.0.join("Songs");
        let pack = songs.join("My Pack");

        let song = zip_with("song.zip", &["Song/s.sm", "Song/song.ogg"]);
        let out = do_extract_chart_package(&song, &songs, Some(&pack)).unwrap();
        assert_eq!(Path::new(&out.folder_path), pack.join("Song"));

        let whole = zip_with("pack.zip", &["Other/A/a.sm", "Other/B/b.sm"]);
        let out = do_extract_chart_package(&whole, &songs, Some(&pack)).unwrap();
        assert_eq!(Path::new(&out.folder_path), songs.join("Other"));
    }
}
