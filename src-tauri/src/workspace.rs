use std::fs::{self, File};
use std::path::{Component, Path, PathBuf};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::UNIX_EPOCH;
use tauri::Manager;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedOsuMap {
    pub map_path: String,
    pub folder_name: String,
}

struct LooseOsuMeta {
    mode: i32,
    audio_file: Option<String>,
    background_file: Option<String>,
    artist: String,
    title: String,
}

fn parse_loose_osu_meta(map_path: &Path) -> Result<LooseOsuMeta, String> {
    let file = File::open(map_path).map_err(|e| format!("Could not open .osu file: {e}"))?;
    let mut reader = BufReader::with_capacity(8192, file);
    let mut buf: Vec<u8> = Vec::with_capacity(256);

    let mut section = String::new();
    let mut mode: i32 = 0;
    let mut audio_file: Option<String> = None;
    let mut background_file: Option<String> = None;
    let mut artist = String::new();
    let mut title = String::new();

    loop {
        buf.clear();
        let n = reader
            .read_until(b'\n', &mut buf)
            .map_err(|e| format!("Could not read .osu file: {e}"))?;
        if n == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let line = raw.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].to_string();
            if section == "TimingPoints" || section == "HitObjects" {
                break;
            }
            continue;
        }

        match section.as_str() {
            "General" => {
                if let Some((k, v)) = line.split_once(':') {
                    let val = v.trim();
                    match k.trim() {
                        "Mode" => {
                            if let Ok(m) = val.parse::<i32>() {
                                mode = m;
                            }
                        }
                        "AudioFilename" if !val.is_empty() => {
                            audio_file = Some(val.to_string());
                        }
                        _ => {}
                    }
                }
            }
            "Metadata" => {
                if let Some((k, v)) = line.split_once(':') {
                    let val = v.trim();
                    match k.trim() {
                        "Artist" => artist = val.to_string(),
                        "Title" => title = val.to_string(),
                        _ => {}
                    }
                }
            }
            "Events" if background_file.is_none() => {
                let mut parts = line.splitn(4, ',');
                let p0 = parts.next().map(str::trim);
                let _p1 = parts.next();
                let p2 = parts.next().map(str::trim);
                if matches!(p0, Some("0") | Some("Background")) {
                    if let Some(raw_bg) = p2 {
                        let cleaned = raw_bg.trim_matches('"').trim();
                        if !cleaned.is_empty() {
                            background_file = Some(cleaned.to_string());
                        }
                    }
                }
            }
            _ => {}
        }
    }

    Ok(LooseOsuMeta {
        mode,
        audio_file,
        background_file,
        artist,
        title,
    })
}

// Converts an .osu asset filename into a safe relative path (blocking ".." or absolute paths).
fn safe_relative_asset(raw: &str) -> Option<PathBuf> {
    let cleaned = raw.trim().trim_matches('"');
    if cleaned.is_empty() {
        return None;
    }
    let mut out = PathBuf::new();
    for segment in cleaned.split(['/', '\\']) {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." || segment.contains(':') {
            return None;
        }
        let part = Path::new(segment);
        for comp in part.components() {
            match comp {
                Component::Normal(os) => out.push(os),
                _ => return None,
            }
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn sanitize_folder_name(raw: &str) -> String {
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
    } else {
        final_name.to_string()
    }
}

fn unique_dest_folder(target_root: &Path, base_name: &str) -> Result<(String, PathBuf), String> {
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

fn copy_asset(src_dir: &Path, dest_dir: &Path, rel: &Path) -> Result<(), String> {
    let src = src_dir.join(rel);
    let dst = dest_dir.join(rel);
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create asset subfolder: {e}"))?;
    }
    fs::copy(&src, &dst).map_err(|e| format!("Could not copy \"{}\": {e}", rel.display()))?;
    Ok(())
}

fn do_import_loose_osu(
    source_osu_path: &Path,
    target_library_root: &Path,
) -> Result<ImportedOsuMap, String> {
    if !source_osu_path.is_file() {
        return Err("The selected .osu file does not exist.".to_string());
    }
    let ext_ok = source_osu_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("osu"));
    if !ext_ok {
        return Err("Only .osu beatmap files can be imported here.".to_string());
    }

    let source_dir = source_osu_path
        .parent()
        .ok_or_else(|| "Could not determine the source folder.".to_string())?;
    let osu_file_name = source_osu_path
        .file_name()
        .ok_or_else(|| "Invalid .osu file name.".to_string())?;

    let meta = parse_loose_osu_meta(source_osu_path)?;
    if meta.mode != 3 {
        return Err(format!("This map is not osu!mania (Mode: {}).", meta.mode));
    }

    let audio_raw = meta.audio_file.as_deref().unwrap_or("");
    let audio_rel = safe_relative_asset(audio_raw).ok_or_else(|| {
        format!(
            "The audio file \"{audio_raw}\" was not found next to the map. A map cannot be edited without its audio."
        )
    })?;
    if !source_dir.join(&audio_rel).is_file() {
        return Err(format!(
            "The audio file \"{audio_raw}\" was not found next to the map. A map cannot be edited without its audio."
        ));
    }

    let bg_rel = meta
        .background_file
        .as_deref()
        .and_then(safe_relative_asset)
        .filter(|rel| source_dir.join(rel).is_file());

    let raw_folder = if !meta.artist.is_empty() && !meta.title.is_empty() {
        format!("{} - {}", meta.artist, meta.title)
    } else if !meta.title.is_empty() {
        meta.title.clone()
    } else {
        source_osu_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Imported Map")
            .to_string()
    };
    let base_name = sanitize_folder_name(&raw_folder);

    fs::create_dir_all(target_library_root)
        .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
    let (folder_name, dest_dir) = unique_dest_folder(target_library_root, &base_name)?;
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create map folder: {e}"))?;

    let dest_osu_path = dest_dir.join(osu_file_name);
    let copy_result = (|| -> Result<(), String> {
        fs::copy(source_osu_path, &dest_osu_path)
            .map_err(|e| format!("Could not copy .osu file: {e}"))?;
        copy_asset(source_dir, &dest_dir, &audio_rel)?;
        if let Some(bg) = &bg_rel {
            // Avoid copying twice if audio and background somehow share a path
            if bg != &audio_rel {
                copy_asset(source_dir, &dest_dir, bg)?;
            }
        }
        Ok(())
    })();

    if let Err(err) = copy_result {
        let _ = fs::remove_dir_all(&dest_dir);
        return Err(err);
    }

    Ok(ImportedOsuMap {
        map_path: dest_osu_path.to_string_lossy().to_string(),
        folder_name,
    })
}

#[tauri::command]
pub async fn import_loose_osu_map(
    source_osu_path: String,
    target_library_root: String,
) -> Result<ImportedOsuMap, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_import_loose_osu(Path::new(&source_osu_path), Path::new(&target_library_root))
    })
    .await
    .map_err(|e| format!("Import task failed: {e}"))?
}

fn sanitize_osu_file_name(raw: &str) -> String {
    let stripped = raw
        .trim()
        .trim_end_matches(|c| c == ' ' || c == '.')
        .strip_suffix(".osu")
        .or_else(|| raw.trim().strip_suffix(".OSU"))
        .unwrap_or(raw.trim());
    let clean = sanitize_folder_name(stripped);
    format!("{clean}.osu")
}

fn sanitize_chart_file_name(raw: &str) -> String {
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
    target_library_root: String,
    folder_base_name: String,
    osu_file_name: String,
    osu_content: String,
    source_audio_path: String,
    source_bg_path: Option<String>,
) -> Result<ImportedOsuMap, String> {
    tauri::async_runtime::spawn_blocking(move || {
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

fn read_synchsafe_u32(b: &[u8]) -> u32 {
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
        fs::write(&tmp_path, osu_content.as_bytes())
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
    current_map_path: String,
    osu_file_name: String,
    osu_content: String,
) -> Result<ImportedOsuMap, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    map_path: String,
    source_audio_path: String,
) -> Result<CopiedMapAudio, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    map_path: String,
    source_bg_path: String,
) -> Result<CopiedMapBackground, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_copy_background_into_map_dir(Path::new(&map_path), Path::new(&source_bg_path))
    })
    .await
    .map_err(|e| format!("Copy background task failed: {e}"))?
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
    map_path: String,
    source_paths: Vec<String>,
) -> Result<Vec<ImportedHitsoundFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths: Vec<PathBuf> = source_paths.into_iter().map(PathBuf::from).collect();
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
    pub audio_trim_ms: HashMap<String, i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedOsuFileInput {
    pub file_name: String,
    pub content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedChartSet {
    pub folder_name: String,
    pub folder_path: String,
    pub map_paths: Vec<String>,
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

fn ext_lower(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

fn is_audio_ext(ext: &str) -> bool {
    matches!(ext, "mp3" | "ogg" | "wav" | "flac" | "m4a")
}

fn is_image_ext(ext: &str) -> bool {
    matches!(ext, "jpg" | "jpeg" | "png" | "webp" | "bmp")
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

fn do_extract_chart_package(
    source_archive_path: &Path,
    target_library_root: &Path,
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
        let mut audio_trim_ms: HashMap<String, i32> = HashMap::new();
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
                    if ext == "mp3" {
                        let trim = detect_mp3_priming_ms(&out_path);
                        if trim > 0 {
                            audio_trim_ms.insert(rel_joined.to_ascii_lowercase(), trim);
                            if let Some(name) = rel_slice.last() {
                                audio_trim_ms
                                    .entry(name.to_ascii_lowercase())
                                    .or_insert(trim);
                            }
                        }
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
            audio_trim_ms,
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
    source_archive_path: String,
    target_library_root: String,
) -> Result<ExtractedChartPackage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_extract_chart_package(
            Path::new(&source_archive_path),
            Path::new(&target_library_root),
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

fn do_import_converted_chart_set(
    target_library_root: &Path,
    folder_base_name: &str,
    source_dir: &Path,
    osu_files: &[ConvertedOsuFileInput],
    asset_files: &[String],
) -> Result<ImportedChartSet, String> {
    if osu_files.is_empty() {
        return Err("No converted .osu charts to write.".to_string());
    }

    let base_folder = sanitize_folder_name(folder_base_name);
    fs::create_dir_all(target_library_root)
        .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
    let (folder_name, dest_dir) = unique_dest_folder(target_library_root, &base_folder)?;
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create beatmapset folder: {e}"))?;

    let write_res = (|| -> Result<ImportedChartSet, String> {
        let canon_src_dir = fs::canonicalize(source_dir).ok();
        let mut copied_assets: HashSet<String> = HashSet::new();

        for raw_rel in asset_files {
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
            if let (Some(base), Ok(canon_file)) =
                (canon_src_dir.as_ref(), fs::canonicalize(&src_path))
            {
                if !canon_file.starts_with(base) {
                    continue;
                }
            }

            if let Some(parent) = dst_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create asset subfolder: {e}"))?;
            }
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("Could not copy asset {}: {e}", segments.join("/")))?;
        }

        let mut map_paths: Vec<String> = Vec::with_capacity(osu_files.len());
        let mut used_names: HashSet<String> = HashSet::new();

        for item in osu_files {
            let mut safe_name = sanitize_osu_file_name(&item.file_name);
            let stem = safe_name
                .strip_suffix(".osu")
                .unwrap_or(&safe_name)
                .to_string();
            let mut idx = 2usize;
            while !used_names.insert(safe_name.to_ascii_lowercase()) {
                safe_name = format!("{stem} ({idx}).osu");
                idx += 1;
            }

            let dest_osu = dest_dir.join(&safe_name);
            fs::write(&dest_osu, item.content.as_bytes())
                .map_err(|e| format!("Could not write {safe_name}: {e}"))?;
            map_paths.push(dest_osu.to_string_lossy().to_string());
        }

        Ok(ImportedChartSet {
            folder_name: folder_name.clone(),
            folder_path: dest_dir.to_string_lossy().to_string(),
            map_paths,
        })
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_dir_all(&dest_dir);
        return Err(err);
    }

    write_res
}



#[tauri::command]
pub async fn import_converted_chart_set(
    target_library_root: String,
    folder_base_name: String,
    source_dir: String,
    osu_files: Vec<ConvertedOsuFileInput>,
    asset_files: Vec<String>,
) -> Result<ImportedChartSet, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_import_converted_chart_set(
            Path::new(&target_library_root),
            &folder_base_name,
            Path::new(&source_dir),
            &osu_files,
            &asset_files,
        )
    })
    .await
    .map_err(|e| format!("Import chart set task failed: {e}"))?
}

#[derive(Serialize)]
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

fn is_chart_ext(ext: &str) -> bool {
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

            let canon_src_dir = fs::canonicalize(source_dir).ok();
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
                if let (Some(base), Ok(canon_file)) =
                    (canon_src_dir.as_ref(), fs::canonicalize(&src_path))
                {
                    if !canon_file.starts_with(base) {
                        continue;
                    }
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
    source_chart_path: String,
    target_library_root: String,
    fallback_folder_name: String,
    referenced_assets: Vec<String>,
) -> Result<ImportedChartSource, String> {
    tauri::async_runtime::spawn_blocking(move || {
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

// Computes how many ms Chromium/FFmpeg trims from the start of an MP3 compared
// to StepMania/Etterna (Xing/Info metadata frame + LAME encoder delay + 529-sample
// decoder delay, or VBRI metadata frame). Returns 0 for raw CBR MP3s and non-MP3s.
fn detect_mp3_priming_from_mpeg_bytes(data: &[u8]) -> i32 {
    let mut i = 0usize;
    while i + 40 < data.len() {
        if data[i] == 0xFF && (data[i + 1] & 0xE0) == 0xE0 {
            let ver = (data[i + 1] >> 3) & 0x03;
            let layer = (data[i + 1] >> 1) & 0x03;
            let br_idx = (data[i + 2] >> 4) & 0x0F;
            let sr_idx = (data[i + 2] >> 2) & 0x03;

            if ver != 1 && layer == 1 && br_idx != 0 && br_idx != 15 && sr_idx != 3 {
                let sample_rate: u32 = match ver {
                    3 => [44100, 48000, 32000][sr_idx as usize],
                    2 => [22050, 24000, 16000][sr_idx as usize],
                    _ => [11025, 12000, 8000][sr_idx as usize],
                };
                let samples_per_frame: u32 = if ver == 3 { 1152 } else { 576 };
                let mono = ((data[i + 3] >> 6) & 0x03) == 3;
                let side_info: usize = if ver == 3 {
                    if mono { 17 } else { 32 }
                } else if mono {
                    9
                } else {
                    17
                };

                let tag_pos = i + 4 + side_info;
                if tag_pos + 8 <= data.len()
                    && (&data[tag_pos..tag_pos + 4] == b"Xing"
                        || &data[tag_pos..tag_pos + 4] == b"Info")
                {
                    let mut skipped = samples_per_frame;
                    let flags = u32::from_be_bytes([
                        data[tag_pos + 4],
                        data[tag_pos + 5],
                        data[tag_pos + 6],
                        data[tag_pos + 7],
                    ]);
                    let mut p = tag_pos + 8;
                    if (flags & 0x01) != 0 {
                        p += 4;
                    }
                    if (flags & 0x02) != 0 {
                        p += 4;
                    }
                    if (flags & 0x04) != 0 {
                        p += 100;
                    }
                    if (flags & 0x08) != 0 {
                        p += 4;
                    }

                    if p + 24 <= data.len() {
                        let enc = &data[p..p + 4];
                        let known_enc = enc == b"LAME"
                            || enc == b"Lavc"
                            || enc == b"Lavf"
                            || enc == b"GOGO";
                        let enc_delay =
                            ((data[p + 21] as u32) << 4) | ((data[p + 22] as u32) >> 4);
                        let enc_pad = (((data[p + 22] as u32) & 0x0F) << 8)
                            | (data[p + 23] as u32);
                        if known_enc || (enc_delay > 0 && enc_delay <= 2880 && enc_pad <= 2880) {
                            // FFmpeg adds 529-sample MP3 decoder priming on top of enc_delay
                            skipped += 529 + enc_delay;
                        }
                    }

                    return ((skipped as f64) * 1000.0 / (sample_rate as f64)).round() as i32;
                }

                if i + 40 <= data.len() && &data[i + 36..i + 40] == b"VBRI" {
                    return ((samples_per_frame as f64) * 1000.0 / (sample_rate as f64)).round()
                        as i32;
                }

                return 0;
            }
        }
        i += 1;
    }
    0
}

fn detect_mp3_priming_ms(path: &Path) -> i32 {
    if !ext_lower(&path.to_string_lossy()).eq("mp3") {
        return 0;
    }
    let Ok(mut file) = File::open(path) else {
        return 0;
    };

    // Skip any stacked ID3v2 headers (may contain large cover art)
    for _ in 0..8 {
        let mut hdr = [0u8; 10];
        let Ok(pos) = file.stream_position() else {
            return 0;
        };
        if file.read_exact(&mut hdr).is_err() {
            return 0;
        }
        if &hdr[0..3] != b"ID3" {
            let _ = file.seek(SeekFrom::Start(pos));
            break;
        }
        let size = u64::from(read_synchsafe_u32(&hdr[6..10]));
        let footer = if (hdr[5] & 0x10) != 0 { 10 } else { 0 };
        if file.seek(SeekFrom::Current((size + footer) as i64)).is_err() {
            return 0;
        }
    }

    let mut buf = vec![0u8; 16384];
    let n = file.read(&mut buf).unwrap_or(0);
    buf.truncate(n);
    detect_mp3_priming_from_mpeg_bytes(&buf)
}

#[tauri::command]
pub async fn detect_audio_priming_ms(audio_path: String) -> i32 {
    tauri::async_runtime::spawn_blocking(move || detect_mp3_priming_ms(Path::new(&audio_path)))
        .await
        .unwrap_or(0)
}

#[cfg(test)]
mod mp3_priming_tests {
    use super::detect_mp3_priming_from_mpeg_bytes;

    fn make_mpeg1_stereo_frame(sr_idx: u8) -> Vec<u8> {
        let mut buf = vec![0u8; 256];
        buf[0] = 0xFF;
        buf[1] = 0xFB; // MPEG-1, Layer III, no CRC
        buf[2] = 0x90 | (sr_idx << 2); // 128 kbps + sample rate index
        buf[3] = 0x00; // stereo (side_info = 32 -> tag at offset 36)
        buf
    }

    #[test]
    fn detects_info_lame_delay_like_ns18() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Info");
        frame[40..44].copy_from_slice(&0u32.to_be_bytes()); // flags = 0 -> LAME at 44
        frame[44..53].copy_from_slice(b"LAME3.99r");
        // enc_delay = 64 (0x040), enc_pad = 752 (0x2F0)
        frame[44 + 21] = 0x04;
        frame[44 + 22] = 0x02;
        frame[44 + 23] = 0xF0;
        // (1152 + 529 + 64) / 44.1 = 39.57 -> 40 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 40);
    }

    #[test]
    fn detects_standard_lame_xing_576_delay() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Xing");
        frame[40..44].copy_from_slice(&0x0Fu32.to_be_bytes()); // all fields (+112) -> LAME at 156
        frame[156..165].copy_from_slice(b"LAME3.100");
        // enc_delay = 576 (0x240), enc_pad = 1000 (0x3E8)
        frame[156 + 21] = 0x24;
        frame[156 + 22] = 0x03;
        frame[156 + 23] = 0xE8;
        // (1152 + 529 + 576) / 44.1 = 51.18 -> 51 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 51);
    }

    #[test]
    fn returns_zero_for_raw_cbr_mp3_like_ip5() {
        let mut frame = make_mpeg1_stereo_frame(1); // 48000 Hz
        frame[36..40].copy_from_slice(b"LAME"); // padding string, NOT Xing/Info/VBRI
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 0);
    }
}

#[tauri::command]
pub fn open_in_file_manager(path: String) -> Result<(), String> {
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

fn do_delete_beatmapset_folder(library_root: &Path, map_path: &Path) -> Result<(), String> {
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

    fs::remove_dir_all(&canon_set)
        .map_err(|e| format!("Could not delete beatmapset folder: {e}"))
}

#[tauri::command]
pub async fn delete_beatmapset_folder(
    library_root: String,
    map_path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_delete_beatmapset_folder(Path::new(&library_root), Path::new(&map_path))
    })
    .await
    .map_err(|e| format!("Delete set task failed: {e}"))?
}

fn do_delete_osu_file(library_root: &Path, map_path: &Path) -> Result<(), String> {
    if ext_lower(&map_path.to_string_lossy()) != "osu" {
        return Err("Only .osu chart files can be deleted individually.".to_string());
    }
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

    fs::remove_file(&canon_file).map_err(|e| format!("Could not delete .osu file: {e}"))
}

#[tauri::command]
pub async fn delete_osu_file(library_root: String, map_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_delete_osu_file(Path::new(&library_root), Path::new(&map_path))
    })
    .await
    .map_err(|e| format!("Delete file task failed: {e}"))?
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

        let canon_src_dir = fs::canonicalize(source_dir).ok();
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
            if let (Some(base), Ok(canon_file)) =
                (canon_src_dir.as_ref(), fs::canonicalize(&src_path))
            {
                if !canon_file.starts_with(base) {
                    missing_assets.push(rel_joined);
                    continue;
                }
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
    dest_path: String,
    source_dir: String,
    wrapper_folder: Option<String>,
    chart_files: Vec<ConvertedOsuFileInput>,
    asset_files: Vec<String>,
) -> Result<ExportPackageResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
        fs::write(&tmp_path, content.as_bytes())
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
pub async fn write_export_file(dest_path: String, content: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_write_export_file(Path::new(&dest_path), &content)
    })
    .await
    .map_err(|e| format!("Write export file task failed: {e}"))?
}

const MAX_TEMPLATE_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB

#[tauri::command]
pub async fn read_text_template(source_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&source_path);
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
    match cutoff_stamp {
        None => true,
        Some(cutoff) => {
            if is_valid_backup_stamp(tag) {
                tag < cutoff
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