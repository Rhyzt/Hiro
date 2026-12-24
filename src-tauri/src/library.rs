use crate::osu_db;
use crate::ext_db;
use crate::lazer_realm;
use crate::path_guard::{self, PathGate};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::AppHandle;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;



const MAX_SCAN_DEPTH: u8 = 3;
const MAX_SM_SCAN_DEPTH: u8 = 4;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(60);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedOsuMap {
    pub map_path: String,
    pub folder_name: String,
    pub beatmapset_id: Option<i32>,
    pub title: String,
    pub title_unicode: String,
    pub artist: String,
    pub artist_unicode: String,
    pub mapper: String,
    pub diff_name: String,
    pub key_count: u8,
    pub min_bpm: f64,
    pub max_bpm: f64,
    // Chart length (ms); None when it could not be read
    #[serde(skip_serializing_if = "Option::is_none")]
    pub length_ms: Option<f64>,
    pub background_file: Option<String>,
    pub modified_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedLibraryMap {
    pub map_path: String,
    pub folder_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart_index: Option<usize>,
    pub beatmapset_id: Option<i32>,
    pub title: String,
    pub title_unicode: String,
    // StepMania / Etterna #SUBTITLE (transliterated when available)
    #[serde(skip_serializing_if = "String::is_empty")]
    pub subtitle: String,
    pub artist: String,
    pub artist_unicode: String,
    pub mapper: String,
    pub diff_name: String,
    pub key_count: u8,
    pub min_bpm: f64,
    pub max_bpm: f64,
    // Chart length (ms); None when it could not be read
    #[serde(skip_serializing_if = "Option::is_none")]
    pub length_ms: Option<f64>,
    pub background_file: Option<String>,
    pub modified_ms: u64,
}

impl From<ScannedOsuMap> for ScannedLibraryMap {
    fn from(m: ScannedOsuMap) -> Self {
        Self {
            map_path: m.map_path,
            folder_name: m.folder_name,
            pack_name: None,
            chart_index: None,
            beatmapset_id: m.beatmapset_id,
            title: m.title,
            title_unicode: m.title_unicode,
            subtitle: String::new(),
            artist: m.artist,
            artist_unicode: m.artist_unicode,
            mapper: m.mapper,
            diff_name: m.diff_name,
            key_count: m.key_count,
            min_bpm: m.min_bpm,
            max_bpm: m.max_bpm,
            length_ms: m.length_ms,
            background_file: m.background_file,
            modified_ms: m.modified_ms,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScan {
    pub maps: Vec<ScannedLibraryMap>,
    // Folders of `written_folders` the game's database is up to date with
    pub settled_folders: Vec<String>,
}

impl From<Vec<ScannedLibraryMap>> for LibraryScan {
    fn from(maps: Vec<ScannedLibraryMap>) -> Self {
        Self {
            maps,
            settled_folders: Vec::new(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawScanProgress {
    pub folders_scanned: usize,
    pub files_checked: usize,
    pub mania_found: usize,
}

#[derive(Copy, Clone, PartialEq, Eq)]
enum Section {
    None,
    General,
    Metadata,
    Difficulty,
    Events,
    TimingPoints,
    Other,
}

struct ScanState<'a, T> {
    out: Vec<T>,
    folders_scanned: usize,
    files_checked: usize,
    last_emit: Instant,
    on_progress: &'a Channel<RawScanProgress>,
}

impl<'a, T> ScanState<'a, T> {
    fn maybe_emit(&mut self, force: bool) {
        if !force && self.last_emit.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        self.last_emit = Instant::now();
        let _ = self.on_progress.send(RawScanProgress {
            folders_scanned: self.folders_scanned,
            files_checked: self.files_checked,
            mania_found: self.out.len(),
        });
    }
}

fn file_modified_ms(file: &File) -> u64 {
    file.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Bytes read from the end of a chart file to find its last notes
const LENGTH_TAIL_BYTES: u64 = 16 * 1024;

// Text of the hit object section found in the last LENGTH_TAIL_BYTES of the
// file (hit objects are the last section of .osu and .qua files). When the
// section header is not in the tail, the first (possibly cut) line is dropped.
fn hit_object_tail(file: &mut File, marker: &str) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(LENGTH_TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::with_capacity((len - start) as usize);
    file.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if let Some(pos) = text.rfind(marker) {
        return Some(text[pos + marker.len()..].to_string());
    }
    if start == 0 {
        // Whole file read and no hit object section
        return None;
    }
    text.split_once('\n').map(|(_, rest)| rest.to_string())
}

// End time (ms) of the latest .osu hit object in `section` text
fn osu_hit_objects_end_ms(section: &str) -> Option<f64> {
    let mut end = 0.0_f64;
    for line in section.lines() {
        let parts: Vec<&str> = line.trim().split(',').collect();
        if parts.len() < 5 {
            continue;
        }
        let Ok(time) = parts[2].trim().parse::<f64>() else {
            continue;
        };
        let Ok(kind) = parts[3].trim().parse::<u32>() else {
            continue;
        };
        let mut obj_end = time;
        // osu!mania hold: "endTime:hitSample" in the sixth field
        if kind & 128 != 0 && parts.len() > 5 {
            if let Some(Ok(hold_end)) = parts[5].split(':').next().map(|s| s.trim().parse::<f64>()) {
                obj_end = obj_end.max(hold_end);
            }
        }
        if obj_end.is_finite() {
            end = end.max(obj_end);
        }
    }
    (end > 0.0).then_some(end)
}

// End time (ms) of the latest .qua hit object in `section` text
fn qua_hit_objects_end_ms(section: &str) -> Option<f64> {
    let mut end = 0.0_f64;
    for line in section.lines() {
        let body = line.trim().trim_start_matches('-').trim();
        let Some((key, value)) = body.split_once(':') else {
            continue;
        };
        if key.trim() != "StartTime" && key.trim() != "EndTime" {
            continue;
        }
        if let Ok(t) = unquote_yaml(value).parse::<f64>() {
            if t.is_finite() {
                end = end.max(t);
            }
        }
    }
    (end > 0.0).then_some(end)
}

fn path_modified_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn ext_lower(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

fn relative_folder_name(path: &Path, root: &Path) -> String {
    path.parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "(root)".to_string())
}

// File name of an [Events] line from its third field on (`"a,b.jpg",0,0`):
// a quoted name ends at its closing quote, so it may hold commas
pub(crate) fn event_file_field(rest: &str) -> &str {
    let rest = rest.trim_start();
    if let Some(quoted) = rest.strip_prefix('"') {
        return match quoted.find('"') {
            Some(end) => &quoted[..end],
            None => quoted.split(',').next().unwrap_or(""),
        };
    }
    rest.split(',').next().unwrap_or("").trim()
}

fn resolve_sibling_file(map_path: &Path, rel: &str, gate: &PathGate) -> Option<PathBuf> {
    let cleaned = rel.trim().trim_matches('"').trim();
    if cleaned.is_empty() {
        return None;
    }
    // Absolute, drive-letter and UNC references are never followed: a chart
    // could otherwise make Hiro read any file or contact a network share
    // (leaking the Windows credentials hash over SMB)
    if path_guard::is_absolute_reference(cleaned) {
        return None;
    }
    let dir = map_path.parent()?;
    let rel_path = Path::new(cleaned);
    let climbs = rel_path
        .components()
        .any(|c| matches!(c, Component::ParentDir));
    let direct = if climbs {
        // "../banner.png" (StepMania packs) only while it stays in an allowed folder
        let joined = path_guard::join_lexically(dir, rel_path)?;
        if !gate.allows(&joined) {
            return None;
        }
        joined
    } else {
        dir.join(cleaned)
    };
    if direct.is_file() {
        return Some(direct);
    }
    // Case-insensitive single-file fallback for Linux/macOS
    if !cleaned.contains('/') && !cleaned.contains('\\') {
        if let Ok(rd) = fs::read_dir(dir) {
            for entry in rd.flatten() {
                if entry.file_name().to_string_lossy().eq_ignore_ascii_case(cleaned) {
                    let p = entry.path();
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// osu! (.osu) scanner
// ---------------------------------------------------------------------------

// Reads only the header sections of a .osu file and stops at [HitObjects].
// Returns None for non-mania maps or unreadable/malformed files.
pub(crate) fn parse_osu_header(path: &Path, folder_name: &str) -> Option<ScannedOsuMap> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(8192, file);
    let mut beatmapset_id: Option<i32> = None;
    let mut buf: Vec<u8> = Vec::with_capacity(256);

    let mut section = Section::None;
    let mut is_first_line = true;
    let mut mode: Option<u8> = None;
    let mut key_count: Option<u8> = None;
    let mut title = String::new();
    let mut title_unicode = String::new();
    let mut artist = String::new();
    let mut artist_unicode = String::new();
    let mut mapper = String::new();
    let mut diff_name = String::new();
    let mut background_file: Option<String> = None;
    let mut min_bpm = f64::INFINITY;
    let mut max_bpm = 0.0_f64;

    loop {
        buf.clear();
        let bytes_read = reader.read_until(b'\n', &mut buf).ok()?;
        if bytes_read == 0 {
            break;
        }

        // Lossy UTF-8 avoids failing on legacy .osu files with non-UTF-8 comments
        let raw = String::from_utf8_lossy(&buf);
        let mut line = raw.trim();
        if is_first_line {
            line = line.trim_start_matches('\u{feff}');
            is_first_line = false;
        }

        if line.is_empty() || line.starts_with("//") {
            continue;
        }

        if line.starts_with('[') && line.ends_with(']') {
            section = match line {
                "[General]" => Section::General,
                "[Metadata]" => Section::Metadata,
                "[Difficulty]" => Section::Difficulty,
                "[Events]" => Section::Events,
                "[TimingPoints]" => Section::TimingPoints,
                "[HitObjects]" => break,
                _ => Section::Other,
            };
            continue;
        }

        match section {
            Section::General => {
                if let Some((key, value)) = line.split_once(':') {
                    if key.trim() == "Mode" {
                        let parsed = value.trim().parse::<u8>().ok()?;
                        if parsed != 3 {
                            return None; // Not osu!mania; abort early
                        }
                        mode = Some(parsed);
                    }
                }
            }
            Section::Metadata => {
                if let Some((key, value)) = line.split_once(':') {
                    let val = value.trim();
                    match key.trim() {
                        "Title" => title = val.to_string(),
                        "TitleUnicode" => title_unicode = val.to_string(),
                        "Artist" => artist = val.to_string(),
                        "ArtistUnicode" => artist_unicode = val.to_string(),
                        "Creator" => mapper = val.to_string(),
                        "Version" => diff_name = val.to_string(),
                        "BeatmapSetID" => {
                            if let Ok(id) = val.parse::<i32>() {
                                if id > 0 {
                                    beatmapset_id = Some(id);
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            Section::Difficulty => {
                if let Some((key, value)) = line.split_once(':') {
                    if key.trim() == "CircleSize" {
                        if let Ok(cs) = value.trim().parse::<f64>() {
                            let rounded = cs.round();
                            if (1.0..=18.0).contains(&rounded) {
                                key_count = Some(rounded as u8);
                            }
                        }
                    }
                }
            }
            Section::Events => {
                if background_file.is_none() {
                    let mut parts = line.splitn(3, ',');
                    let p0 = parts.next().map(str::trim);
                    let p1 = parts.next().map(str::trim);
                    let p2 = parts.next().map(event_file_field);
                    if p0 == Some("0") && p1 == Some("0") {
                        if let Some(raw_bg) = p2 {
                            let cleaned = raw_bg.trim();
                            if !cleaned.is_empty() {
                                background_file = Some(cleaned.to_string());
                            }
                        }
                    }
                }
            }
            Section::TimingPoints => {
                let mut parts = line.split(',');
                let _time = parts.next();
                if let Some(beat_raw) = parts.next() {
                    let beat_str = beat_raw.trim();
                    if beat_str.starts_with('-') {
                        continue;
                    }
                    let uninherited = parts.nth(4).map(|s| s.trim() == "1").unwrap_or(true);
                    if uninherited {
                        if let Ok(beat_len) = beat_str.parse::<f64>() {
                            if beat_len.is_finite() && beat_len > 0.0 {
                                let bpm = 60000.0 / beat_len;
                                if bpm.is_finite() && (1.0..=10000.0).contains(&bpm) {
                                    min_bpm = min_bpm.min(bpm);
                                    max_bpm = max_bpm.max(bpm);
                                }
                            }
                        }
                    }
                }
            }
            Section::None | Section::Other => {}
        }
    }

    if mode != Some(3) {
        return None;
    }
    let key_count = key_count?;
    let mut file = reader.into_inner();
    let modified_ms = file_modified_ms(&file);
    let length_ms = hit_object_tail(&mut file, "[HitObjects]")
        .and_then(|section| osu_hit_objects_end_ms(&section));

    if title.is_empty() {
        title = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".to_string());
    }

    let (min_bpm, max_bpm) = if min_bpm.is_finite() && max_bpm > 0.0 {
        (
            (min_bpm * 10.0).round() / 10.0,
            (max_bpm * 10.0).round() / 10.0,
        )
    } else {
        (0.0, 0.0)
    };

    Some(ScannedOsuMap {
        map_path: path.to_string_lossy().to_string(),
        folder_name: folder_name.to_string(),
        title,
        title_unicode,
        beatmapset_id,
        artist,
        artist_unicode,
        mapper,
        diff_name,
        key_count,
        min_bpm,
        max_bpm,
        length_ms,
        background_file,
        modified_ms,
    })
}

fn walk_osu_dir(dir: &Path, root: &Path, depth: u8, state: &mut ScanState<'_, ScannedOsuMap>) {
    let entries = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };

    state.folders_scanned += 1;
    state.maybe_emit(false);

    let mut subdirs = Vec::new();
    let mut found_osu_here = false;

    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }

        let path = entry.path();
        if file_type.is_dir() {
            if depth < MAX_SCAN_DEPTH {
                subdirs.push(path);
            }
            continue;
        }

        if !file_type.is_file() || ext_lower(&path) != "osu" {
            continue;
        }

        found_osu_here = true;
        state.files_checked += 1;

        let folder_name = relative_folder_name(&path, root);
        if let Some(scanned) = parse_osu_header(&path, &folder_name) {
            state.out.push(scanned);
        }

        state.maybe_emit(false);
    }

    // Beatmap folders with .osu files don't contain nested beatmaps (only sb/hitsounds)
    if !found_osu_here {
        for dir_path in subdirs {
            walk_osu_dir(&dir_path, root, depth + 1, state);
        }
    }
}

fn scan_osu_dir(
    root_path: &str,
    on_progress: &Channel<RawScanProgress>,
) -> Result<Vec<ScannedOsuMap>, String> {
    let root = Path::new(root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("Library folder does not exist: {root_path}"));
    }

    // Fast path: read osu!.db next to Songs when available and valid, then
    // scan on disk only the set folders that changed since osu! wrote it
    if let Some(db_path) = osu_db::find_osu_db(root) {
        match osu_db::scan_from_osu_db(root, &db_path, on_progress) {
            Ok(db_scan) => {
                if db_scan.stale_dirs.is_empty() {
                    return Ok(db_scan.maps);
                }
                let mut state = ScanState {
                    out: db_scan.maps,
                    folders_scanned: 0,
                    files_checked: 0,
                    last_emit: Instant::now(),
                    on_progress,
                };
                for dir in &db_scan.stale_dirs {
                    walk_osu_dir(dir, &db_scan.songs_root, 1, &mut state);
                }
                state.maybe_emit(true);
                return Ok(state.out);
            }
            Err(err) => eprintln!("[hiro] osu!.db fallback: {err}"),
        }
    }

    let mut state = ScanState {
        out: Vec::new(),
        folders_scanned: 0,
        files_checked: 0,
        last_emit: Instant::now(),
        on_progress,
    };
    walk_osu_dir(root, root, 0, &mut state);
    state.maybe_emit(true);
    Ok(state.out)
}

// ---------------------------------------------------------------------------
// Quaver (.qua) scanner
// ---------------------------------------------------------------------------

pub(crate) fn strip_yaml_comment(line: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i];
        if ch == b'\'' && !in_double {
            if in_single && i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                i += 2;
                continue;
            }
            in_single = !in_single;
        } else if ch == b'"' && !in_single {
            if !(in_double && i > 0 && bytes[i - 1] == b'\\') {
                in_double = !in_double;
            }
        } else if ch == b'#' && !in_single && !in_double {
            if i == 0 || bytes[i - 1].is_ascii_whitespace() {
                return &line[..i];
            }
        }
        i += 1;
    }
    line
}

pub(crate) fn unquote_yaml(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        return s[1..s.len() - 1]
            .replace("\\\"", "\"")
            .replace("\\\\", "\\");
    }
    if s.len() >= 2 && s.starts_with('\'') && s.ends_with('\'') {
        return s[1..s.len() - 1].replace("''", "'");
    }
    s.to_string()
}

pub(crate) fn parse_qua_mode_keys(mode: &str, has_scratch: bool) -> Option<u8> {
    let trimmed = mode.trim();
    // `get` instead of slicing: byte 4 may fall inside a multi-byte character
    let rest = match (trimmed.get(..4), trimmed.get(4..)) {
        (Some(prefix), Some(rest)) if prefix.eq_ignore_ascii_case("keys") => rest,
        _ => return None,
    };
    let base: u8 = rest.parse().ok()?;
    let total = base.saturating_add(if has_scratch { 1 } else { 0 });
    if (1..=18).contains(&total) {
        Some(total)
    } else {
        None
    }
}

fn parse_qua_header(path: &Path, folder_name: &str) -> Option<ScannedLibraryMap> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(8192, file);
    let mut buf: Vec<u8> = Vec::with_capacity(256);

    let mut is_first_line = true;
    let mut in_timing = false;
    let mut seen_timing = false;

    let mut mode = String::from("Keys4");
    let mut has_scratch = false;
    let mut title = String::new();
    let mut artist = String::new();
    let mut mapper = String::new();
    let mut diff_name = String::new();
    let mut background_file: Option<String> = None;
    let mut min_bpm = f64::INFINITY;
    let mut max_bpm = 0.0_f64;
    let mut min_any_bpm = f64::INFINITY;
    let mut max_any_bpm = 0.0_f64;

    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).ok()? == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let mut line = raw.as_ref();
        if is_first_line {
            line = line.trim_start_matches('\u{feff}');
            is_first_line = false;
        }
        let no_comment = strip_yaml_comment(line);
        let trimmed = no_comment.trim();
        if trimmed.is_empty() {
            continue;
        }
        let indent = no_comment.len() - no_comment.trim_start().len();

        if indent == 0 && !trimmed.starts_with('-') {
            in_timing = false;
            let Some((raw_key, raw_val)) = trimmed.split_once(':') else {
                continue;
            };
            let key = raw_key.trim();
            let val = raw_val.trim();
            match key {
                "Title" => title = unquote_yaml(val),
                "Artist" => artist = unquote_yaml(val),
                "Creator" => mapper = unquote_yaml(val),
                "DifficultyName" => diff_name = unquote_yaml(val),
                "BackgroundFile" => {
                    let bg = unquote_yaml(val);
                    if !bg.is_empty() {
                        background_file = Some(bg);
                    }
                }
                "Mode" => mode = unquote_yaml(val),
                "HasScratchKey" => {
                    let v = unquote_yaml(val);
                    has_scratch = v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("yes");
                }
                "TimingPoints" => {
                    seen_timing = true;
                    in_timing = val != "[]";
                }
                "SliderVelocities" | "HitObjects" => {
                    // Skip scanning 40k+ SV lines or HitObjects once TimingPoints are read
                    if seen_timing {
                        break;
                    }
                }
                _ => {}
            }
            continue;
        }

        if in_timing {
            let body = trimmed.strip_prefix('-').unwrap_or(trimmed).trim();
            if let Some((raw_key, raw_val)) = body.split_once(':') {
                if raw_key.trim() == "Bpm" {
                    if let Ok(bpm) = unquote_yaml(raw_val).parse::<f64>() {
                        if bpm.is_finite() && bpm > 0.0 {
                            min_any_bpm = min_any_bpm.min(bpm);
                            max_any_bpm = max_any_bpm.max(bpm);
                            if (1.0..=10000.0).contains(&bpm) {
                                min_bpm = min_bpm.min(bpm);
                                max_bpm = max_bpm.max(bpm);
                            }
                        }
                    }
                }
            }
        }
    }

    let key_count = parse_qua_mode_keys(&mode, has_scratch)?;
    let mut file = reader.into_inner();
    let modified_ms = file_modified_ms(&file);
    let length_ms = hit_object_tail(&mut file, "HitObjects:")
        .and_then(|section| qua_hit_objects_end_ms(&section));

    if title.is_empty() {
        title = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".to_string());
    }
    if diff_name.is_empty() {
        diff_name = format!("{key_count}K");
    }

    let (final_min, final_max) = if min_bpm.is_finite() && max_bpm > 0.0 {
        (
            (min_bpm * 10.0).round() / 10.0,
            (max_bpm * 10.0).round() / 10.0,
        )
    } else if min_any_bpm.is_finite() && max_any_bpm > 0.0 {
        (
            (min_any_bpm * 10.0).round() / 10.0,
            (max_any_bpm * 10.0).round() / 10.0,
        )
    } else {
        (0.0, 0.0)
    };

    Some(ScannedLibraryMap {
        map_path: path.to_string_lossy().to_string(),
        folder_name: folder_name.to_string(),
        pack_name: None,
        chart_index: None,
        beatmapset_id: None,
        title,
        title_unicode: String::new(),
        subtitle: String::new(),
        artist,
        artist_unicode: String::new(),
        mapper,
        diff_name,
        key_count,
        min_bpm: final_min,
        max_bpm: final_max,
        length_ms,
        background_file,
        modified_ms,
    })
}

fn collect_qua_files(
    dir: &Path,
    root: &Path,
    depth: u8,
    folders_scanned: &mut usize,
    jobs: &mut Vec<(PathBuf, String)>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    *folders_scanned += 1;

    let mut subdirs = Vec::new();
    let mut found_qua_here = false;

    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            if depth < MAX_SCAN_DEPTH {
                subdirs.push(path);
            }
            continue;
        }
        if ft.is_file() && ext_lower(&path) == "qua" {
            found_qua_here = true;
            let folder_name = relative_folder_name(&path, root);
            jobs.push((path, folder_name));
        }
    }

    if !found_qua_here {
        for sub in subdirs {
            collect_qua_files(&sub, root, depth + 1, folders_scanned, jobs);
        }
    }
}

fn scan_quaver_dir_parallel(
    root: &Path,
    on_progress: &Channel<RawScanProgress>,
) -> Vec<ScannedLibraryMap> {
    let mut folders_scanned = 0usize;
    let mut jobs = Vec::new();
    collect_qua_files(root, root, 0, &mut folders_scanned, &mut jobs);

    if jobs.is_empty() {
        let _ = on_progress.send(RawScanProgress {
            folders_scanned,
            files_checked: 0,
            mania_found: 0,
        });
        return Vec::new();
    }

    let next_idx = AtomicUsize::new(0);
    let files_checked = AtomicUsize::new(0);
    let found_count = AtomicUsize::new(0);
    let last_emit = Mutex::new(Instant::now());
    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(jobs.len());

    let out = std::thread::scope(|s| {
        let mut handles = Vec::with_capacity(num_threads);
        for _ in 0..num_threads {
            handles.push(s.spawn(|| {
                let mut local = Vec::new();
                loop {
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= jobs.len() {
                        break;
                    }
                    let (path, folder_name) = &jobs[idx];
                    if let Some(scanned) = parse_qua_header(path, folder_name) {
                        local.push(scanned);
                        found_count.fetch_add(1, Ordering::Relaxed);
                    }
                    let checked = files_checked.fetch_add(1, Ordering::Relaxed) + 1;
                    if let Ok(mut guard) = last_emit.try_lock() {
                        if guard.elapsed() >= PROGRESS_INTERVAL {
                            *guard = Instant::now();
                            let _ = on_progress.send(RawScanProgress {
                                folders_scanned,
                                files_checked: checked,
                                mania_found: found_count.load(Ordering::Relaxed),
                            });
                        }
                    }
                }
                local
            }));
        }
        let mut merged = Vec::with_capacity(jobs.len());
        for h in handles {
            if let Ok(part) = h.join() {
                merged.extend(part);
            }
        }
        merged
    });

    let _ = on_progress.send(RawScanProgress {
        folders_scanned,
        files_checked: jobs.len(),
        mania_found: out.len(),
    });
    out
}

pub(crate) fn scan_sm_song_folder_entries(
    sm_files: &[PathBuf],
    ssc_files: &[PathBuf],
    folder_name: &str,
    pack_name: Option<String>,
) -> Vec<ScannedLibraryMap> {
    let need_dedup = !sm_files.is_empty() && !ssc_files.is_empty();
    let mut out = Vec::new();

    if !need_dedup {
        for path in sm_files.iter().chain(ssc_files.iter()) {
            for entry in parse_sm_or_ssc_file(path, folder_name, pack_name.clone(), false) {
                out.push(entry.map);
            }
        }
        return out;
    }

    let mut seen_sm_fingerprints: HashSet<SmChartFingerprint> = HashSet::new();
    for path in sm_files {
        for entry in parse_sm_or_ssc_file(path, folder_name, pack_name.clone(), true) {
            seen_sm_fingerprints.insert(entry.fingerprint);
            out.push(entry.map);
        }
    }
    for path in ssc_files {
        for entry in parse_sm_or_ssc_file(path, folder_name, pack_name.clone(), true) {
            if seen_sm_fingerprints.contains(&entry.fingerprint) {
                continue;
            }
            out.push(entry.map);
        }
    }
    out
}

struct SmFolderJob {
    folder_name: String,
    pack_name: Option<String>,
    sm_files: Vec<PathBuf>,
    ssc_files: Vec<PathBuf>,
}

fn collect_sm_folders(
    dir: &Path,
    root: &Path,
    depth: u8,
    folders_scanned: &mut usize,
    jobs: &mut Vec<SmFolderJob>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    *folders_scanned += 1;

    let mut subdirs = Vec::new();
    let mut sm_files = Vec::new();
    let mut ssc_files = Vec::new();

    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            if depth < MAX_SM_SCAN_DEPTH {
                subdirs.push(path);
            }
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        match ext_lower(&path).as_str() {
            "sm" => sm_files.push(path),
            "ssc" => ssc_files.push(path),
            _ => {}
        }
    }

    if !sm_files.is_empty() || !ssc_files.is_empty() {
        sm_files.sort();
        ssc_files.sort();
        let sample = sm_files.first().or_else(|| ssc_files.first()).unwrap();
        let folder_name = relative_folder_name(sample, root);
        let pack_name = folder_name
            .split_once('/')
            .map(|(pack, _)| pack.to_string());
        jobs.push(SmFolderJob {
            folder_name,
            pack_name,
            sm_files,
            ssc_files,
        });
        return;
    }

    for sub in subdirs {
        collect_sm_folders(&sub, root, depth + 1, folders_scanned, jobs);
    }
}

fn scan_stepmania_dir_parallel(
    root: &Path,
    on_progress: &Channel<RawScanProgress>,
) -> Vec<ScannedLibraryMap> {
    let mut folders_scanned = 0usize;
    let mut jobs = Vec::new();
    collect_sm_folders(root, root, 0, &mut folders_scanned, &mut jobs);

    if jobs.is_empty() {
        let _ = on_progress.send(RawScanProgress {
            folders_scanned,
            files_checked: 0,
            mania_found: 0,
        });
        return Vec::new();
    }

    let total_files: usize = jobs
        .iter()
        .map(|j| j.sm_files.len() + j.ssc_files.len())
        .sum();
    let next_idx = AtomicUsize::new(0);
    let files_checked = AtomicUsize::new(0);
    let found_count = AtomicUsize::new(0);
    let last_emit = Mutex::new(Instant::now());
    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(jobs.len());

    let out = std::thread::scope(|s| {
        let mut handles = Vec::with_capacity(num_threads);
        for _ in 0..num_threads {
            handles.push(s.spawn(|| {
                let mut local = Vec::new();
                loop {
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= jobs.len() {
                        break;
                    }
                    let job = &jobs[idx];
                    let entries = scan_sm_song_folder_entries(
                        &job.sm_files,
                        &job.ssc_files,
                        &job.folder_name,
                        job.pack_name.clone(),
                    );
                    let added = entries.len();
                    local.extend(entries);
                    let checked = files_checked
                        .fetch_add(job.sm_files.len() + job.ssc_files.len(), Ordering::Relaxed)
                        + job.sm_files.len()
                        + job.ssc_files.len();
                    let total_found = found_count.fetch_add(added, Ordering::Relaxed) + added;
                    if let Ok(mut guard) = last_emit.try_lock() {
                        if guard.elapsed() >= PROGRESS_INTERVAL {
                            *guard = Instant::now();
                            let _ = on_progress.send(RawScanProgress {
                                folders_scanned,
                                files_checked: checked,
                                mania_found: total_found,
                            });
                        }
                    }
                }
                local
            }));
        }
        let mut merged = Vec::new();
        for h in handles {
            if let Ok(part) = h.join() {
                merged.extend(part);
            }
        }
        merged
    });

    let _ = on_progress.send(RawScanProgress {
        folders_scanned,
        files_checked: total_files,
        mania_found: out.len(),
    });
    out
}

fn walk_hiro_workspace_dir<F>(
    dir: &Path,
    root: &Path,
    depth: u8,
    out: &mut Vec<ScannedLibraryMap>,
    folders_scanned: &mut usize,
    files_checked: &mut usize,
    on_tick: &mut F,
) where
    F: FnMut(usize, usize, usize),
{
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    *folders_scanned += 1;
    on_tick(*folders_scanned, *files_checked, out.len());

    let mut subdirs = Vec::new();
    let mut osu_files = Vec::new();
    let mut qua_files = Vec::new();
    let mut sm_files = Vec::new();
    let mut ssc_files = Vec::new();

    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            if depth < MAX_SM_SCAN_DEPTH {
                subdirs.push(path);
            }
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        match ext_lower(&path).as_str() {
            "osu" => osu_files.push(path),
            "qua" => qua_files.push(path),
            "sm" => sm_files.push(path),
            "ssc" => ssc_files.push(path),
            _ => {}
        }
    }

    let has_charts = !osu_files.is_empty()
        || !qua_files.is_empty()
        || !sm_files.is_empty()
        || !ssc_files.is_empty();

    if has_charts {
        for path in &osu_files {
            *files_checked += 1;
            let folder_name = relative_folder_name(path, root);
            if let Some(scanned) = parse_osu_header(path, &folder_name) {
                out.push(ScannedLibraryMap::from(scanned));
            }
            on_tick(*folders_scanned, *files_checked, out.len());
        }

        for path in &qua_files {
            *files_checked += 1;
            let folder_name = relative_folder_name(path, root);
            if let Some(scanned) = parse_qua_header(path, &folder_name) {
                out.push(scanned);
            }
            on_tick(*folders_scanned, *files_checked, out.len());
        }

        if !sm_files.is_empty() || !ssc_files.is_empty() {
            sm_files.sort();
            ssc_files.sort();
            *files_checked += sm_files.len() + ssc_files.len();
            let sample = sm_files.first().or_else(|| ssc_files.first()).unwrap();
            let folder_name = relative_folder_name(sample, root);
            let sm_entries = scan_sm_song_folder_entries(&sm_files, &ssc_files, &folder_name, None);
            out.extend(sm_entries);
            on_tick(*folders_scanned, *files_checked, out.len());
        }

        return;
    }

    for sub in subdirs {
        walk_hiro_workspace_dir(
            &sub,
            root,
            depth + 1,
            out,
            folders_scanned,
            files_checked,
            on_tick,
        );
    }
}

// Path as text to compare folders with (Windows ignores the case)
fn path_key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").to_lowercase()
}

// `rel` ("Pack/Song") inside `root`; None when it is not a plain subfolder
fn written_dir(root: &Path, rel: &str) -> Option<PathBuf> {
    let mut dir = root.to_path_buf();
    for seg in rel.split('/') {
        let mut parts = Path::new(seg).components();
        match (parts.next(), parts.next()) {
            (Some(Component::Normal(name)), None) => dir.push(name),
            _ => return None,
        }
    }
    Some(dir)
}

// The charts one song folder holds right now, named like the game's database
// names them (relative to `songs_dir`)
fn scan_song_folder(dir: &Path, songs_dir: &Path, library_kind: &str) -> Vec<ScannedLibraryMap> {
    let mut qua_files = Vec::new();
    let mut sm_files = Vec::new();
    let mut ssc_files = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        if !entry.file_type().is_ok_and(|ft| ft.is_file()) {
            continue;
        }
        let path = entry.path();
        match ext_lower(&path).as_str() {
            "qua" => qua_files.push(path),
            "sm" => sm_files.push(path),
            "ssc" => ssc_files.push(path),
            _ => {}
        }
    }
    if library_kind == "quaver" {
        return qua_files
            .iter()
            .filter_map(|path| parse_qua_header(path, &relative_folder_name(path, songs_dir)))
            .collect();
    }
    sm_files.sort();
    ssc_files.sort();
    let Some(sample) = sm_files.first().or_else(|| ssc_files.first()) else {
        return Vec::new();
    };
    let folder_name = relative_folder_name(sample, songs_dir);
    let pack_name = folder_name
        .split_once('/')
        .map(|(pack, _)| pack.to_string());
    scan_sm_song_folder_entries(&sm_files, &ssc_files, &folder_name, pack_name)
}

// Whether the database lists what the folder holds: the same charts with the
// same names. BPMs only have to be inside the range of the file, since games
// may store a single one. Chart indexes are left out: cache.db has its own
// row order.
fn same_song_folder(in_db: &[ScannedLibraryMap], on_disk: &[ScannedLibraryMap]) -> bool {
    fn sorted(maps: &[ScannedLibraryMap]) -> Vec<(String, u8, [&str; 5], f64, f64)> {
        let mut out: Vec<_> = maps
            .iter()
            .map(|m| {
                (
                    path_key(Path::new(&m.map_path)),
                    m.key_count,
                    [&m.title, &m.subtitle, &m.artist, &m.mapper, &m.diff_name]
                        .map(|s| s.trim()),
                    m.min_bpm,
                    m.max_bpm,
                )
            })
            .collect();
        out.sort_by(|a, b| (&a.0, a.1, &a.2).cmp(&(&b.0, b.1, &b.2)));
        out
    }
    let (db, disk) = (sorted(in_db), sorted(on_disk));
    db.len() == disk.len()
        && db.iter().zip(&disk).all(|(a, b)| {
            (&a.0, a.1, &a.2) == (&b.0, b.1, &b.2) && a.3 >= b.3 - 0.11 && a.4 <= b.4 + 0.11
        })
}

// The game writes its database only when it runs, so the folders Hiro wrote
// to since (`written`, relative to the library root) are read from disk
// until the database has the same.
fn reconcile_written_folders(
    root: &Path,
    songs_dir: &Path,
    library_kind: &str,
    db_maps: Vec<ScannedLibraryMap>,
    written: &[String],
) -> LibraryScan {
    let dirs: Vec<Option<PathBuf>> = written.iter().map(|rel| written_dir(root, rel)).collect();
    let mut listed: HashMap<String, Vec<ScannedLibraryMap>> = dirs
        .iter()
        .flatten()
        .map(|dir| (path_key(dir), Vec::new()))
        .collect();
    if listed.is_empty() {
        return db_maps.into();
    }

    let mut maps = Vec::with_capacity(db_maps.len());
    for map in db_maps {
        let folder = Path::new(&map.map_path).parent().map(path_key);
        match folder.and_then(|key| listed.get_mut(&key)) {
            Some(in_db) => in_db.push(map),
            None => maps.push(map),
        }
    }

    let mut settled_folders = Vec::new();
    for (rel, dir) in written.iter().zip(dirs) {
        let in_db = dir.as_ref().and_then(|dir| listed.remove(&path_key(dir)));
        let (Some(dir), Some(in_db)) = (dir, in_db) else {
            settled_folders.push(rel.clone());
            continue;
        };
        let on_disk = scan_song_folder(&dir, songs_dir, library_kind);
        if same_song_folder(&in_db, &on_disk) {
            settled_folders.push(rel.clone());
            maps.extend(in_db);
        } else {
            maps.extend(on_disk);
        }
    }
    LibraryScan {
        maps,
        settled_folders,
    }
}

fn scan_library_dir(
    root_path: &str,
    library_kind: &str,
    skip_lazer_hardlinks: bool,
    written_folders: &[String],
    on_progress: &Channel<RawScanProgress>,
) -> Result<LibraryScan, String> {
    let root = Path::new(root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("Library folder does not exist: {root_path}"));
    }

    match library_kind {
        "quaver" => {
            if let Some(db_path) = ext_db::find_quaver_db(root) {
                match ext_db::scan_from_quaver_db(root, &db_path, on_progress) {
                    Ok(maps) => {
                        let songs_dir = ext_db::quaver_songs_dir(root, &db_path);
                        return Ok(reconcile_written_folders(
                            root,
                            &songs_dir,
                            library_kind,
                            maps,
                            written_folders,
                        ));
                    }
                    Err(err) => eprintln!("[hiro] quaver.db fallback: {err}"),
                }
            }
            Ok(scan_quaver_dir_parallel(root, on_progress).into())
        }
        "stepmania" => {
            if let Some(db_path) = ext_db::find_etterna_db(root) {
                match ext_db::scan_from_etterna_db(root, &db_path, on_progress) {
                    Ok(maps) => {
                        let songs_dir = ext_db::etterna_songs_dir(root, &db_path);
                        return Ok(reconcile_written_folders(
                            root,
                            &songs_dir,
                            library_kind,
                            maps,
                            written_folders,
                        ));
                    }
                    Err(err) => eprintln!("[hiro] Etterna cache.db fallback: {err}"),
                }
            }
            Ok(scan_stepmania_dir_parallel(root, on_progress).into())
        }
        "hiro" => {
            let mut out = Vec::new();
            let mut folders_scanned = 0usize;
            let mut files_checked = 0usize;
            let mut last_emit = Instant::now();
            let mut on_tick = |folders: usize, files: usize, found: usize| {
                if last_emit.elapsed() >= PROGRESS_INTERVAL {
                    last_emit = Instant::now();
                    let _ = on_progress.send(RawScanProgress {
                        folders_scanned: folders,
                        files_checked: files,
                        mania_found: found,
                    });
                }
            };
            walk_hiro_workspace_dir(
                root,
                root,
                0,
                &mut out,
                &mut folders_scanned,
                &mut files_checked,
                &mut on_tick,
            );
            let _ = on_progress.send(RawScanProgress {
                folders_scanned,
                files_checked,
                mania_found: out.len(),
            });
            Ok(out.into())
        }
        "osu-lazer" => {
            lazer_realm::scan_from_lazer_realm(root, skip_lazer_hardlinks, on_progress)
                .map(LibraryScan::from)
        }
        _ => {
            let osu_maps = scan_osu_dir(root_path, on_progress)?;
            let maps: Vec<_> = osu_maps.into_iter().map(ScannedLibraryMap::from).collect();
            Ok(maps.into())
        }
    }
}

// ---------------------------------------------------------------------------
// StepMania / Etterna (.sm / .ssc) scanner with .sm <-> .ssc deduplication
// ---------------------------------------------------------------------------

#[derive(PartialEq, Eq, Hash)]
struct SmChartFingerprint {
    key_count: u8,
    notes_hash: u64,
    timing_hash: u64,
}

struct ParsedSmEntry {
    map: ScannedLibraryMap,
    fingerprint: SmChartFingerprint,
}

const FNV_OFFSET: u64 = 0xcbf29ce484222325;
const FNV_PRIME: u64 = 0x100000001b3;

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= b as u64;
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

// True when only spaces come before `pos` on its line. Like StepMania, a "#"
// there inside a value means the ";" before it is missing (same rule as
// findSmTagSpans in src/core/formats/sm.ts).
fn is_first_on_line(bytes: &[u8], pos: usize) -> bool {
    bytes[..pos]
        .iter()
        .rev()
        .find(|&&b| b != b' ' && b != b'\t')
        .is_some_and(|&b| b == b'\n' || b == b'\r')
}

pub(crate) fn parse_msd_tags_fast(
    text: &str,
    is_ssc: bool,
    include_notes_body: bool,
) -> Vec<(String, String)> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut tags = Vec::new();
    let mut i = 0;

    while i < len {
        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if bytes[i] != b'#' {
            i += 1;
            continue;
        }
        i += 1;

        let key_start = i;
        let mut found_colon = false;
        while i < len {
            let b = bytes[i];
            if b == b':' {
                found_colon = true;
                break;
            }
            if b == b';' || b == b'#' {
                break;
            }
            if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
                break;
            }
            i += 1;
        }
        if !found_colon {
            continue;
        }

        let norm_key = text[key_start..i].trim().to_ascii_uppercase();
        i += 1;

        let skip_notes_body =
            !include_notes_body && (norm_key == "NOTES" || norm_key == "NOTES2");

        if skip_notes_body && is_ssc {
            while i < len {
                let b = bytes[i];
                if b == b'\\' {
                    i = (i + 2).min(len);
                    continue;
                }
                if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
                    i += 2;
                    while i < len && bytes[i] != b'\n' {
                        i += 1;
                    }
                    continue;
                }
                if b == b';' {
                    i += 1;
                    break;
                }
                if b == b'#' && is_first_on_line(bytes, i) {
                    break;
                }
                i += 1;
            }
            if !norm_key.is_empty() {
                tags.push((norm_key, String::new()));
            }
            continue;
        }

        let mut val = String::new();
        let mut colons_seen = 0u8;
        let mut chunk_start = i;

        while i < len {
            let b = bytes[i];
            if b == b'\\' {
                val.push_str(&text[chunk_start..i]);
                i += 1;
                if i < len {
                    let ch = text[i..].chars().next().unwrap();
                    val.push(ch);
                    i += ch.len_utf8();
                }
                chunk_start = i;
                continue;
            }
            if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
                val.push_str(&text[chunk_start..i]);
                i += 2;
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
                chunk_start = i;
                continue;
            }
            if b == b';' {
                val.push_str(&text[chunk_start..i]);
                i += 1;
                chunk_start = i;
                break;
            }
            if b == b'#' && is_first_on_line(bytes, i) {
                break;
            }
            if skip_notes_body && b == b':' {
                colons_seen += 1;
                if colons_seen == 5 {
                    val.push_str(&text[chunk_start..=i]);
                    i += 1;
                    while i < len {
                        let nb = bytes[i];
                        if nb == b'\\' {
                            i = (i + 2).min(len);
                            continue;
                        }
                        if nb == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
                            i += 2;
                            while i < len && bytes[i] != b'\n' {
                                i += 1;
                            }
                            continue;
                        }
                        if nb == b';' {
                            i += 1;
                            break;
                        }
                        if nb == b'#' && is_first_on_line(bytes, i) {
                            break;
                        }
                        i += 1;
                    }
                    chunk_start = i;
                    break;
                }
            }
            i += 1;
        }

        if chunk_start < i {
            val.push_str(&text[chunk_start..i]);
        }

        if !norm_key.is_empty() {
            tags.push((norm_key, val));
        }
    }

    tags
}

pub(crate) fn stepstype_key_count(stepstype: &str) -> Option<u8> {
    match stepstype.trim().to_ascii_lowercase().as_str() {
        "dance-threepanel" => Some(3),
        "dance-single" | "maniax-single" | "techno-single4" => Some(4),
        "pump-single" | "popn-five" | "ez2-single" | "para-single" | "techno-single5" => Some(5),
        "dance-solo" | "pump-halfdouble" | "bm-single5" => Some(6),
        "kb7-single" | "ez2-real" => Some(7),
        "dance-double" | "dance-couple" | "dance-routine" | "maniax-double" | "bm-single7"
        | "techno-single8" | "techno-double4" => Some(8),
        "popn-nine" => Some(9),
        "pump-double" | "pump-couple" | "pump-routine" | "ez2-double" | "techno-double5" => {
            Some(10)
        }
        "techno-double8" => Some(16),
        _ => None,
    }
}

fn parse_beat_value_pairs(raw: &str) -> Vec<(i64, i64)> {
    let mut pairs = Vec::new();
    for item in raw.split(',') {
        let Some((b_str, v_str)) = item.split_once('=') else {
            continue;
        };
        let Ok(beat) = b_str.trim().parse::<f64>() else {
            continue;
        };
        let Ok(val) = v_str.trim().parse::<f64>() else {
            continue;
        };
        if beat.is_finite() && val.is_finite() {
            pairs.push(((beat * 1000.0).round() as i64, (val * 1000.0).round() as i64));
        }
    }
    pairs
}

pub(crate) fn bpm_range_from_str(bpms_raw: &str) -> (f64, f64) {
    let mut min_bpm = f64::INFINITY;
    let mut max_bpm = 0.0_f64;
    let mut min_any = f64::INFINITY;
    let mut max_any = 0.0_f64;

    for item in bpms_raw.split(',') {
        let Some((_, v_str)) = item.split_once('=') else {
            continue;
        };
        let Ok(bpm) = v_str.trim().parse::<f64>() else {
            continue;
        };
        if bpm.is_finite() && bpm > 0.0 {
            min_any = min_any.min(bpm);
            max_any = max_any.max(bpm);
            if (1.0..=10000.0).contains(&bpm) {
                min_bpm = min_bpm.min(bpm);
                max_bpm = max_bpm.max(bpm);
            }
        }
    }

    if min_bpm.is_finite() && max_bpm > 0.0 {
        (
            (min_bpm * 10.0).round() / 10.0,
            (max_bpm * 10.0).round() / 10.0,
        )
    } else if min_any.is_finite() && max_any > 0.0 {
        (
            (min_any * 10.0).round() / 10.0,
            (max_any * 10.0).round() / 10.0,
        )
    } else {
        (0.0, 0.0)
    }
}

fn hash_sm_timing(
    offset_raw: &str,
    bpms_raw: &str,
    stops_raw: &str,
    delays_raw: &str,
    warps_raw: &str,
    scrolls_raw: &str,
) -> u64 {
    let mut h = FNV_OFFSET;

    let offset_ms = offset_raw
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .map(|v| (v * 1000.0).round() as i64)
        .unwrap_or(0);
    fnv1a_update(&mut h, b"O:");
    fnv1a_update(&mut h, &offset_ms.to_le_bytes());

    fnv1a_update(&mut h, b"B:");
    for (b, v) in parse_beat_value_pairs(bpms_raw) {
        fnv1a_update(&mut h, &b.to_le_bytes());
        fnv1a_update(&mut h, &v.to_le_bytes());
    }

    for (tag, raw) in [(b"S:" as &[u8], stops_raw), (b"D:", delays_raw), (b"W:", warps_raw)] {
        fnv1a_update(&mut h, tag);
        for (b, v) in parse_beat_value_pairs(raw) {
            if v != 0 {
                fnv1a_update(&mut h, &b.to_le_bytes());
                fnv1a_update(&mut h, &v.to_le_bytes());
            }
        }
    }

    // Ignore trivial StepMania 5 default `#SCROLLS:0.000=1.000;` so identical .ssc deduplicates cleanly
    let scroll_pairs = parse_beat_value_pairs(scrolls_raw);
    let has_non_trivial_scroll = scroll_pairs.iter().any(|&(_, v)| (v - 1000).abs() > 1);
    fnv1a_update(&mut h, b"C:");
    if has_non_trivial_scroll {
        for (b, v) in scroll_pairs {
            fnv1a_update(&mut h, &b.to_le_bytes());
            fnv1a_update(&mut h, &v.to_le_bytes());
        }
    }

    h
}

fn hash_sm_notedata(notedata: &str, key_count: u8) -> u64 {
    let mut h = FNV_OFFSET;
    let k = key_count as usize;

    for measure in notedata.split(',') {
        let mut rows: Vec<&[u8]> = Vec::new();
        let mut all_zero = true;

        for raw_line in measure.lines() {
            // Work on bytes: a non-ASCII character in a row must not split
            // a char boundary (slicing a &str there panics)
            let Some(row) = raw_line.trim().as_bytes().get(..k) else {
                continue;
            };
            if row.iter().any(|&b| b != b'0') {
                all_zero = false;
            }
            rows.push(row);
        }

        if rows.is_empty() || all_zero {
            fnv1a_update(&mut h, b"M0;");
        } else {
            fnv1a_update(&mut h, b"M:");
            for row in rows {
                for &b in row {
                    let up = b.to_ascii_uppercase();
                    fnv1a_update(&mut h, &[up]);
                }
                fnv1a_update(&mut h, b"\n");
            }
        }
    }

    h
}

pub(crate) fn build_sm_diff_name(difficulty: &str, meter: &str, description: &str, mapper: &str) -> String {
    let diff = difficulty.trim();
    let m = meter.trim();
    let desc = description.trim();

    let mut base = if !diff.is_empty() && !m.is_empty() {
        format!("{diff} {m}")
    } else if !diff.is_empty() {
        diff.to_string()
    } else if !m.is_empty() {
        format!("Lv.{m}")
    } else {
        "Chart".to_string()
    };

    if !desc.is_empty()
        && !desc.eq_ignore_ascii_case(diff)
        && !desc.eq_ignore_ascii_case(mapper.trim())
        && !desc.chars().all(|c| c.is_ascii_digit())
    {
        base.push_str(&format!(" ({desc})"));
    }

    base
}

fn parse_sm_or_ssc_file(
    path: &Path,
    folder_name: &str,
    pack_name: Option<String>,
    compute_fingerprints: bool,
) -> Vec<ParsedSmEntry> {
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let is_ssc = ext_lower(path) == "ssc";
    let tags = parse_msd_tags_fast(&text, is_ssc, compute_fingerprints);
    let modified_ms = path_modified_ms(path);

    let mut raw_title = String::new();
    let mut title_translit = String::new();
    let mut raw_subtitle = String::new();
    let mut subtitle_translit = String::new();
    let mut raw_artist = String::new();
    let mut artist_translit = String::new();
    let mut credit = String::new();
    let mut background = String::new();
    let mut banner = String::new();
    let mut song_offset = String::new();
    let mut song_bpms = String::new();
    let mut song_stops = String::new();
    let mut song_delays = String::new();
    let mut song_warps = String::new();
    let mut song_scrolls = String::new();

    struct RawChart {
        chart_index: usize,
        stepstype: String,
        description: String,
        difficulty: String,
        meter: String,
        chart_credit: String,
        notedata: String,
        offset: Option<String>,
        bpms: Option<String>,
        stops: Option<String>,
        delays: Option<String>,
        warps: Option<String>,
        scrolls: Option<String>,
    }

    let mut charts: Vec<RawChart> = Vec::new();
    let mut in_notedata = false;
    let mut current_ssc: Option<RawChart> = None;
    let mut next_chart_index = 0usize;

    for (key, val) in tags {
        if is_ssc && key == "NOTEDATA" {
            if let Some(prev) = current_ssc.take() {
                charts.push(prev);
            }
            in_notedata = true;
            current_ssc = Some(RawChart {
                chart_index: next_chart_index,
                stepstype: String::new(),
                description: String::new(),
                difficulty: String::new(),
                meter: String::new(),
                chart_credit: String::new(),
                notedata: String::new(),
                offset: None,
                bpms: None,
                stops: None,
                delays: None,
                warps: None,
                scrolls: None,
            });
            next_chart_index += 1;
            continue;
        }

        if in_notedata {
            if let Some(cur) = current_ssc.as_mut() {
                let trimmed = val.trim();
                match key.as_str() {
                    "STEPSTYPE" => cur.stepstype = trimmed.to_string(),
                    "DESCRIPTION" => cur.description = trimmed.to_string(),
                    "CHARTNAME" if cur.description.is_empty() => {
                        cur.description = trimmed.to_string()
                    }
                    "DIFFICULTY" => cur.difficulty = trimmed.to_string(),
                    "METER" => cur.meter = trimmed.to_string(),
                    "CREDIT" => cur.chart_credit = trimmed.to_string(),
                    "OFFSET" if !trimmed.is_empty() => cur.offset = Some(trimmed.to_string()),
                    "BPMS" if !trimmed.is_empty() => cur.bpms = Some(trimmed.to_string()),
                    "STOPS" if !trimmed.is_empty() => cur.stops = Some(trimmed.to_string()),
                    "DELAYS" if !trimmed.is_empty() => cur.delays = Some(trimmed.to_string()),
                    "WARPS" if !trimmed.is_empty() => cur.warps = Some(trimmed.to_string()),
                    "SCROLLS" if !trimmed.is_empty() => cur.scrolls = Some(trimmed.to_string()),
                    "NOTES" | "NOTES2" => cur.notedata = val,
                    _ => {}
                }
            }
            continue;
        }

        if !is_ssc && (key == "NOTES" || key == "NOTES2") {
            let parts: Vec<&str> = val.splitn(6, ':').collect();
            let idx = next_chart_index;
            next_chart_index += 1;
            if parts.len() == 6 {
                charts.push(RawChart {
                    chart_index: idx,
                    stepstype: parts[0].trim().to_string(),
                    description: parts[1].trim().to_string(),
                    difficulty: parts[2].trim().to_string(),
                    meter: parts[3].trim().to_string(),
                    chart_credit: String::new(),
                    notedata: parts[5].to_string(),
                    offset: None,
                    bpms: None,
                    stops: None,
                    delays: None,
                    warps: None,
                    scrolls: None,
                });
            }
            continue;
        }

        let trimmed = val.trim();
        match key.as_str() {
            "TITLE" => raw_title = trimmed.to_string(),
            "TITLETRANSLIT" => title_translit = trimmed.to_string(),
            "SUBTITLE" => raw_subtitle = trimmed.to_string(),
            "SUBTITLETRANSLIT" => subtitle_translit = trimmed.to_string(),
            "ARTIST" => raw_artist = trimmed.to_string(),
            "ARTISTTRANSLIT" => artist_translit = trimmed.to_string(),
            "CREDIT" => credit = trimmed.to_string(),
            "BACKGROUND" => background = trimmed.to_string(),
            "BANNER" => banner = trimmed.to_string(),
            "OFFSET" => song_offset = trimmed.to_string(),
            "BPMS" => song_bpms = trimmed.to_string(),
            "STOPS" | "FREEZES" => song_stops = trimmed.to_string(),
            "DELAYS" => song_delays = trimmed.to_string(),
            // StepMania and Etterna ignore these in .sm files (same rule as
            // SSC_ONLY_TIMING_TAGS in src/core/formats/sm.ts)
            "WARPS" if is_ssc => song_warps = trimmed.to_string(),
            "SCROLLS" if is_ssc => song_scrolls = trimmed.to_string(),
            _ => {}
        }
    }

    if let Some(last) = current_ssc.take() {
        charts.push(last);
    }

    let title = if !title_translit.is_empty() {
        title_translit
    } else if !raw_title.is_empty() {
        raw_title.clone()
    } else {
        path.file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".to_string())
    };
    let title_unicode = if raw_title != title {
        raw_title
    } else {
        String::new()
    };
    // Same choice as the title: the transliterated one when there is one
    let subtitle = if !subtitle_translit.is_empty() {
        subtitle_translit
    } else {
        raw_subtitle
    };

    let artist = if !artist_translit.is_empty() {
        artist_translit
    } else {
        raw_artist.clone()
    };
    let artist_unicode = if raw_artist != artist {
        raw_artist
    } else {
        String::new()
    };

    let bg_file = if !background.is_empty() {
        Some(background)
    } else if !banner.is_empty() {
        Some(banner)
    } else {
        None
    };

    let map_path = path.to_string_lossy().to_string();
    let mut out = Vec::new();

    for c in charts {
        let Some(key_count) = stepstype_key_count(&c.stepstype) else {
            continue;
        };

        let eff_offset = c.offset.as_deref().unwrap_or(&song_offset);
        let eff_bpms = c.bpms.as_deref().unwrap_or(&song_bpms);
        let eff_stops = c.stops.as_deref().unwrap_or(&song_stops);
        let eff_delays = c.delays.as_deref().unwrap_or(&song_delays);
        let eff_warps = c.warps.as_deref().unwrap_or(&song_warps);
        let eff_scrolls = c.scrolls.as_deref().unwrap_or(&song_scrolls);

        let (min_bpm, max_bpm) = bpm_range_from_str(eff_bpms);
        let mapper = if !c.chart_credit.is_empty() {
            c.chart_credit
        } else {
            credit.clone()
        };
        let diff_name = build_sm_diff_name(&c.difficulty, &c.meter, &c.description, &mapper);

        let fingerprint = if compute_fingerprints {
            SmChartFingerprint {
                key_count,
                notes_hash: hash_sm_notedata(&c.notedata, key_count),
                timing_hash: hash_sm_timing(
                    eff_offset,
                    eff_bpms,
                    eff_stops,
                    eff_delays,
                    eff_warps,
                    eff_scrolls,
                ),
            }
        } else {
            SmChartFingerprint {
                key_count,
                notes_hash: 0,
                timing_hash: 0,
            }
        };

        out.push(ParsedSmEntry {
            map: ScannedLibraryMap {
                map_path: map_path.clone(),
                folder_name: folder_name.to_string(),
                pack_name: pack_name.clone(),
                chart_index: Some(c.chart_index),
                beatmapset_id: None,
                title: title.clone(),
                title_unicode: title_unicode.clone(),
                subtitle: subtitle.clone(),
                artist: artist.clone(),
                artist_unicode: artist_unicode.clone(),
                mapper,
                diff_name,
                key_count,
                min_bpm,
                max_bpm,
                // Needs beat-to-time conversion of the notes: not read yet
                length_ms: None,
                background_file: bg_file.clone(),
                modified_ms,
            },
            fingerprint,
        });
    }

    out
}


// ---------------------------------------------------------------------------
// Unified library scan commands
// ---------------------------------------------------------------------------
#[tauri::command]
pub async fn scan_osu_library(
    root_path: String,
    on_progress: Channel<RawScanProgress>,
) -> Result<Vec<ScannedOsuMap>, String> {
    tauri::async_runtime::spawn_blocking(move || scan_osu_dir(&root_path, &on_progress))
        .await
        .map_err(|e| format!("Library scan task failed: {e}"))?
}

#[tauri::command]
pub async fn scan_library(
    root_path: String,
    library_kind: String,
    skip_lazer_hardlinks: Option<bool>,
    written_folders: Option<Vec<String>>,
    on_progress: Channel<RawScanProgress>,
) -> Result<LibraryScan, String> {
    let skip_links = skip_lazer_hardlinks.unwrap_or(true);
    let written = written_folders.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        scan_library_dir(&root_path, &library_kind, skip_links, &written, &on_progress)
    })
    .await
    .map_err(|e| format!("Library scan task failed: {e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmTwinChart {
    pub map_path: String,
    pub chart_index: usize,
    pub key_count: u8,
    pub diff_name: String,
}

// A .sm chart and the same one in a .ssc next to it, which the scanner hides
// (scan_sm_song_folder_entries)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmTwin {
    pub sm_path: String,
    pub sm_chart_index: usize,
    pub twin: SmTwinChart,
}

fn sm_twins(sm_paths: &[String]) -> Vec<SmTwin> {
    let mut ssc_by_dir: HashMap<PathBuf, Vec<ParsedSmEntry>> = HashMap::new();
    let mut out = Vec::new();
    for sm_path in sm_paths {
        let path = Path::new(sm_path);
        let Some(dir) = path.parent().filter(|_| ext_lower(path) == "sm") else {
            continue;
        };
        let ssc_entries = ssc_by_dir.entry(dir.to_path_buf()).or_insert_with(|| {
            let mut files: Vec<PathBuf> = fs::read_dir(dir)
                .into_iter()
                .flatten()
                .flatten()
                .map(|entry| entry.path())
                .filter(|p| ext_lower(p) == "ssc" && p.is_file())
                .collect();
            files.sort();
            files
                .iter()
                .flat_map(|p| parse_sm_or_ssc_file(p, "", None, true))
                .collect()
        });
        if ssc_entries.is_empty() {
            continue;
        }
        for sm in parse_sm_or_ssc_file(path, "", None, true) {
            for ssc in ssc_entries.iter().filter(|e| e.fingerprint == sm.fingerprint) {
                out.push(SmTwin {
                    sm_path: sm_path.clone(),
                    sm_chart_index: sm.map.chart_index.unwrap_or(0),
                    twin: SmTwinChart {
                        map_path: ssc.map.map_path.clone(),
                        chart_index: ssc.map.chart_index.unwrap_or(0),
                        key_count: ssc.map.key_count,
                        diff_name: ssc.map.diff_name.clone(),
                    },
                });
            }
        }
    }
    out
}

// The hidden .ssc copies of the charts in these .sm files, so deleting or
// editing a difficulty reaches both
#[tauri::command]
pub async fn find_sm_twins(app: AppHandle, sm_paths: Vec<String>) -> Result<Vec<SmTwin>, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        for path in &sm_paths {
            gate.check(Path::new(path))?;
        }
        Ok(sm_twins(&sm_paths))
    })
    .await
    .map_err(|e| format!("Chart copy lookup failed: {e}"))?
}

fn file_sig(path: &Path) -> String {
    match fs::metadata(path) {
        Ok(meta) => {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            format!("{}:{}", meta.len(), mtime)
        }
        Err(_) => "missing".to_string(),
    }
}

fn dir_entries_hash(dir: &Path, depth: u8, max_depth: u8, hash: &mut u64, count: &mut usize) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<(String, bool, PathBuf)> = Vec::new();
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        items.push((name, ft.is_dir(), entry.path()));
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));

    for (name, is_dir, path) in items {
        *count += 1;
        fnv1a_update(hash, if is_dir { b"D:" } else { b"F:" });
        fnv1a_update(hash, name.as_bytes());
        fnv1a_update(hash, b"\n");
        if is_dir && depth + 1 < max_depth {
            dir_entries_hash(&path, depth + 1, max_depth, hash, count);
        }
    }
}

fn compute_library_fingerprint(root_path: &str, library_kind: &str) -> Result<String, String> {
    let root = Path::new(root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("Library folder does not exist: {root_path}"));
    }

    let mut parts: Vec<String> = Vec::new();
    match library_kind {
        "osu-stable" => {
            if let Some(db) = osu_db::find_osu_db(root) {
                parts.push(format!("db={}", file_sig(&db)));
            }
            let mut h = FNV_OFFSET;
            let mut count = 0usize;
            dir_entries_hash(root, 0, 1, &mut h, &mut count);
            parts.push(format!("dirs={count}:{h:016x}"));
        }
        "quaver" => {
            if let Some(db) = ext_db::find_quaver_db(root) {
                parts.push(format!("db={}", file_sig(&db)));
            }
            let mut h = FNV_OFFSET;
            let mut count = 0usize;
            dir_entries_hash(root, 0, 1, &mut h, &mut count);
            parts.push(format!("dirs={count}:{h:016x}"));
        }
        "stepmania" => {
            if let Some(db) = ext_db::find_etterna_db(root) {
                parts.push(format!("db={}", file_sig(&db)));
            }
            let mut h = FNV_OFFSET;
            let mut count = 0usize;
            dir_entries_hash(root, 0, 2, &mut h, &mut count);
            parts.push(format!("dirs={count}:{h:016x}"));
        }
        "osu-lazer" => {
            let realm = root.join("client.realm");
            parts.push(format!("realm={}", file_sig(&realm)));
        }
        _ => {
            // Hiro Workspace / custom folders: include set folders and chart files inside them
            let mut h = FNV_OFFSET;
            let mut count = 0usize;
            dir_entries_hash(root, 0, 2, &mut h, &mut count);
            parts.push(format!("tree={count}:{h:016x}"));
        }
    }

    Ok(parts.join("|"))
}

#[tauri::command]
pub async fn check_library_fingerprint(
    root_path: String,
    library_kind: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        compute_library_fingerprint(&root_path, &library_kind)
    })
    .await
    .map_err(|e| format!("Library fingerprint task failed: {e}"))?
}

// ---------------------------------------------------------------------------
// Thumbnails & audio previews (multi-format: .osu, .qua, .sm, .ssc)
// ---------------------------------------------------------------------------

fn read_bt_file(library_root: &Path, set_id: i32) -> Option<Vec<u8>> {
    if set_id <= 0 {
        return None;
    }
    let candidates = [
        library_root.parent().map(|p| p.join("Data").join("bt")),
        Some(library_root.join("Data").join("bt")),
    ];
    for bt_dir in candidates.into_iter().flatten() {
        if !bt_dir.is_dir() {
            continue;
        }
        for name in [format!("{set_id}l.jpg"), format!("{set_id}.jpg")] {
            let file_path = bt_dir.join(name);
            if file_path.is_file() {
                if let Ok(bytes) = fs::read(&file_path) {
                    if !bytes.is_empty() {
                        return Some(bytes);
                    }
                }
            }
        }
    }
    None
}

// Fast path: returns raw bytes of osu!'s pre-generated Data\bt thumbnail (empty if absent).
#[tauri::command]
pub async fn read_osu_bt_thumbnail(
    library_root: String,
    beatmapset_id: i32,
) -> tauri::ipc::Response {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_bt_file(Path::new(&library_root), beatmapset_id)
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default();

    tauri::ipc::Response::new(bytes)
}

fn find_bg_in_osu(map_path: &Path, gate: &PathGate) -> Option<String> {
    let file = File::open(map_path).ok()?;
    let mut reader = BufReader::with_capacity(4096, file);
    let mut buf: Vec<u8> = Vec::with_capacity(256);
    let mut in_events = false;

    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).ok()? == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let line = raw.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if in_events {
                break;
            }
            if line == "[Events]" {
                in_events = true;
            } else if line == "[TimingPoints]" || line == "[HitObjects]" {
                break;
            }
            continue;
        }
        if in_events {
            let mut parts = line.splitn(3, ',');
            let p0 = parts.next().map(str::trim);
            let p1 = parts.next().map(str::trim);
            let p2 = parts.next().map(event_file_field);
            if p0 == Some("0") && p1 == Some("0") {
                if let Some(raw_bg) = p2 {
                    return resolve_sibling_file(map_path, raw_bg, gate)
                        .map(|p| p.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

fn find_bg_in_qua(map_path: &Path, gate: &PathGate) -> Option<String> {
    let file = File::open(map_path).ok()?;
    let mut reader = BufReader::with_capacity(4096, file);
    let mut buf: Vec<u8> = Vec::with_capacity(256);
    let mut first = true;

    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).ok()? == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let mut line = raw.as_ref();
        if first {
            line = line.trim_start_matches('\u{feff}');
            first = false;
        }
        let no_comment = strip_yaml_comment(line);
        let trimmed = no_comment.trim();
        if trimmed.is_empty() {
            continue;
        }
        if no_comment.len() == no_comment.trim_start().len() && !trimmed.starts_with('-') {
            if let Some((k, v)) = trimmed.split_once(':') {
                match k.trim() {
                    "BackgroundFile" => {
                        let bg = unquote_yaml(v);
                        return resolve_sibling_file(map_path, &bg, gate)
                            .map(|p| p.to_string_lossy().to_string());
                    }
                    "TimingPoints" | "SliderVelocities" | "HitObjects" => break,
                    _ => {}
                }
            }
        }
    }
    None
}

fn find_bg_in_sm(map_path: &Path, gate: &PathGate) -> Option<String> {
    let bytes = fs::read(map_path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut banner = String::new();
    for (k, v) in parse_msd_tags_fast(&text, ext_lower(map_path) == "ssc", false) {
        match k.as_str() {
            "BACKGROUND" => {
                if let Some(found) = resolve_sibling_file(map_path, &v, gate) {
                    return Some(found.to_string_lossy().to_string());
                }
            }
            "BANNER" => banner = v,
            "NOTES" | "NOTEDATA" => break,
            _ => {}
        }
    }
    if !banner.is_empty() {
        if let Some(found) = resolve_sibling_file(map_path, &banner, gate) {
            return Some(found.to_string_lossy().to_string());
        }
    }
    None
}

fn find_bg_for_map(map_path: &Path, gate: &PathGate) -> Option<String> {
    if let Some(lazer_bg) = lazer_realm::resolve_lazer_background(map_path) {
        return Some(lazer_bg);
    }
    match ext_lower(map_path).as_str() {
        "qua" => find_bg_in_qua(map_path, gate),
        "sm" | "ssc" => find_bg_in_sm(map_path, gate),
        _ => find_bg_in_osu(map_path, gate),
    }
}

#[tauri::command]
pub async fn resolve_map_background(app: AppHandle, map_path: String) -> Option<String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || find_bg_for_map(Path::new(&map_path), &gate))
        .await
        .ok()
        .flatten()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioPreviewInfo {
    pub audio_path: String,
    pub preview_time_ms: i64,
}

fn find_audio_preview_in_osu(map_path: &Path, gate: &PathGate) -> Option<AudioPreviewInfo> {
    let file = File::open(map_path).ok()?;
    let mut reader = BufReader::with_capacity(4096, file);
    let mut buf: Vec<u8> = Vec::with_capacity(256);
    let mut in_general = false;
    let mut audio_file: Option<String> = None;
    let mut preview_time_ms: i64 = -1;

    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).ok()? == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let line = raw.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if in_general {
                break;
            }
            if line == "[General]" {
                in_general = true;
            }
            continue;
        }
        if in_general {
            if let Some((key, value)) = line.split_once(':') {
                let val = value.trim();
                match key.trim() {
                    "AudioFilename" if !val.is_empty() => {
                        audio_file = Some(val.to_string());
                    }
                    "PreviewTime" => {
                        if let Ok(parsed) = val.parse::<f64>() {
                            if parsed.is_finite() {
                                preview_time_ms = parsed.round() as i64;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    let candidate = resolve_sibling_file(map_path, &audio_file?, gate)?;
    Some(AudioPreviewInfo {
        audio_path: candidate.to_string_lossy().to_string(),
        preview_time_ms,
    })
}

fn find_audio_preview_in_qua(map_path: &Path, gate: &PathGate) -> Option<AudioPreviewInfo> {
    let file = File::open(map_path).ok()?;
    let mut reader = BufReader::with_capacity(4096, file);
    let mut buf: Vec<u8> = Vec::with_capacity(256);
    let mut first = true;
    let mut audio_file: Option<String> = None;
    let mut preview_time_ms: i64 = -1;

    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).ok()? == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let mut line = raw.as_ref();
        if first {
            line = line.trim_start_matches('\u{feff}');
            first = false;
        }
        let no_comment = strip_yaml_comment(line);
        let trimmed = no_comment.trim();
        if trimmed.is_empty() {
            continue;
        }
        if no_comment.len() == no_comment.trim_start().len() && !trimmed.starts_with('-') {
            if let Some((k, v)) = trimmed.split_once(':') {
                match k.trim() {
                    "AudioFile" => {
                        let audio = unquote_yaml(v);
                        if !audio.is_empty() {
                            audio_file = Some(audio);
                        }
                    }
                    "SongPreviewTime" => {
                        if let Ok(parsed) = unquote_yaml(v).parse::<f64>() {
                            if parsed.is_finite() {
                                preview_time_ms = parsed.round() as i64;
                            }
                        }
                    }
                    "TimingPoints" | "SliderVelocities" | "HitObjects" => break,
                    _ => {}
                }
            }
        }
    }

    let candidate = resolve_sibling_file(map_path, &audio_file?, gate)?;
    Some(AudioPreviewInfo {
        audio_path: candidate.to_string_lossy().to_string(),
        preview_time_ms,
    })
}

fn find_audio_preview_in_sm(map_path: &Path, gate: &PathGate) -> Option<AudioPreviewInfo> {
    let bytes = fs::read(map_path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut music = String::new();
    let mut preview_time_ms: i64 = -1;

    for (k, v) in parse_msd_tags_fast(&text, ext_lower(map_path) == "ssc", false) {
        match k.as_str() {
            "MUSIC" => music = v.trim().to_string(),
            "SAMPLESTART" => {
                if let Ok(sec) = v.trim().parse::<f64>() {
                    if sec.is_finite() && sec >= 0.0 {
                        preview_time_ms = (sec * 1000.0).round() as i64;
                    }
                }
            }
            "NOTES" | "NOTEDATA" => break,
            _ => {}
        }
    }

    let resolved = if !music.is_empty() {
        resolve_sibling_file(map_path, &music, gate)
    } else {
        None
    }
    .or_else(|| {
        // StepMania fallback: first audio file in the song folder
        let dir = map_path.parent()?;
        for entry in fs::read_dir(dir).ok()?.flatten() {
            let p = entry.path();
            if p.is_file() && matches!(ext_lower(&p).as_str(), "ogg" | "mp3" | "wav" | "flac") {
                return Some(p);
            }
        }
        None
    })?;

    Some(AudioPreviewInfo {
        audio_path: resolved.to_string_lossy().to_string(),
        preview_time_ms,
    })
}

fn find_audio_preview_for_map(map_path: &Path, gate: &PathGate) -> Option<AudioPreviewInfo> {
    if let Some(lazer_audio) = lazer_realm::resolve_lazer_audio_preview(map_path) {
        return Some(lazer_audio);
    }
    match ext_lower(map_path).as_str() {
        "qua" => find_audio_preview_in_qua(map_path, gate),
        "sm" | "ssc" => find_audio_preview_in_sm(map_path, gate),
        _ => find_audio_preview_in_osu(map_path, gate),
    }
}

#[tauri::command]
pub async fn resolve_map_audio_preview(app: AppHandle, map_path: String) -> Option<AudioPreviewInfo> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || find_audio_preview_for_map(Path::new(&map_path), &gate))
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_file_field_keeps_quoted_commas() {
        assert_eq!(event_file_field("\"a,b.jpg\",0,0"), "a,b.jpg");
        assert_eq!(event_file_field(" \"bg.png\",0,0"), "bg.png");
        assert_eq!(event_file_field("bg.png,0,0"), "bg.png");
        assert_eq!(event_file_field("bg.png"), "bg.png");
        // An unclosed quote stops at the next comma, as before
        assert_eq!(event_file_field("\"bg.png,0,0"), "bg.png");
    }

    #[test]
    fn qua_mode_with_multibyte_chars_does_not_panic() {
        assert_eq!(parse_qua_mode_keys("Keys7", false), Some(7));
        assert_eq!(parse_qua_mode_keys("Keys4", true), Some(5));
        // Byte 4 falls inside "é": must be rejected, not panic
        assert_eq!(parse_qua_mode_keys("aéé", false), None);
        assert_eq!(parse_qua_mode_keys("Keyé7", false), None);
        assert_eq!(parse_qua_mode_keys("", false), None);
    }

    #[test]
    fn sm_notedata_hash_tolerates_non_ascii_rows() {
        // Full-width digits are 3 bytes each: cutting at k bytes must not panic
        let weird = "\n１２３４\n0000\n,\n1000\n";
        let _ = hash_sm_notedata(weird, 4);
        // ASCII rows keep hashing exactly as before (cache fingerprints)
        let a = hash_sm_notedata("\n1000\n0100\n,\n0000\n", 4);
        let b = hash_sm_notedata("\n1000\n0100\n,\n0000\n", 4);
        assert_eq!(a, b);
        assert_ne!(a, hash_sm_notedata("\n0100\n1000\n,\n0000\n", 4));
    }

    #[test]
    fn msd_tags_end_at_the_next_tag_when_the_semicolon_is_missing() {
        let find = |tags: &[(String, String)], key: &str| -> Vec<String> {
            tags.iter()
                .filter(|(k, _)| k == key)
                .map(|(_, v)| v.trim().to_string())
                .collect()
        };
        let sm = "#TITLE:Foo\n#ARTIST:#1 Bar;\r\n#MUSIC:a.ogg // x\r\n  #BPMS:0=120\n\
            #NOTES:\n dance-single:\n :\n Hard:\n 5:\n 0:\n1000\n//--- next ---\n\
            #NOTES:\n dance-single:\n :\n Easy:\n 5:\n 0:\n0100\n;\n";
        for include_notes in [false, true] {
            let tags = parse_msd_tags_fast(sm, false, include_notes);
            assert_eq!(find(&tags, "TITLE"), ["Foo"]);
            assert_eq!(find(&tags, "ARTIST"), ["#1 Bar"]);
            assert_eq!(find(&tags, "MUSIC"), ["a.ogg"]);
            assert_eq!(find(&tags, "BPMS"), ["0=120"]);
            assert_eq!(find(&tags, "NOTES").len(), 2);
        }

        let ssc = "#NOTEDATA:;\n#NOTES:\n1000\n#NOTEDATA:;\n#DIFFICULTY:Hard;\n";
        for include_notes in [false, true] {
            let tags = parse_msd_tags_fast(ssc, true, include_notes);
            assert_eq!(find(&tags, "NOTEDATA").len(), 2);
            assert_eq!(find(&tags, "DIFFICULTY"), ["Hard"]);
        }
    }

    fn db_str(out: &mut Vec<u8>, s: &str) {
        out.push(0x0b);
        let mut len = s.len();
        loop {
            let mut byte = (len & 0x7f) as u8;
            len >>= 7;
            if len != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if len == 0 {
                break;
            }
        }
        out.extend_from_slice(s.as_bytes());
    }

    // Minimal osu!.db (version 20250108) with one 4K mania entry per item
    fn build_osu_db(entries: &[(&str, &str, &str)]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&20250108u32.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u32).to_le_bytes());
        out.push(1);
        out.extend_from_slice(&0i64.to_le_bytes());
        db_str(&mut out, "Player");
        out.extend_from_slice(&(entries.len() as u32).to_le_bytes());
        for (folder, file, title) in entries {
            for s in ["Artist", "", title, "", "Mapper", "Diff", "audio.mp3", "md5", file] {
                db_str(&mut out, s);
            }
            out.extend_from_slice(&[0u8; 7]);
            out.extend_from_slice(&0i64.to_le_bytes());
            out.extend_from_slice(&5f32.to_le_bytes()); // AR
            out.extend_from_slice(&4f32.to_le_bytes()); // CS = key count
            out.extend_from_slice(&[0u8; 8]); // HP, OD
            out.extend_from_slice(&[0u8; 8]); // slider velocity
            for _ in 0..4 {
                out.extend_from_slice(&0i32.to_le_bytes()); // star ratings
            }
            out.extend_from_slice(&[0u8; 12]); // drain, total, preview
            out.extend_from_slice(&0i32.to_le_bytes()); // timing points
            out.extend_from_slice(&[0u8; 12]); // beatmap, set, thread ids
            out.extend_from_slice(&[0u8; 10]); // grades, local offset, stack leniency
            out.push(3); // mode: mania
            db_str(&mut out, "");
            db_str(&mut out, "");
            out.extend_from_slice(&[0u8; 2]);
            db_str(&mut out, "");
            out.extend_from_slice(&[0u8; 10]);
            db_str(&mut out, folder);
            out.extend_from_slice(&[0u8; 13]);
            out.extend_from_slice(&[0u8; 5]);
        }
        out.extend_from_slice(&[0u8; 4]); // user permissions
        out
    }

    #[test]
    fn osu_length_is_the_end_of_the_latest_hit_object() {
        let section = "\n64,192,1000,1,0,0:0:0:0:\n192,192,2000,128,0,5000:0:0:0:0:\n320,192,3000,1,0,0:0:0:0:\n";
        // The hold ending at 5000 ms outlasts the last tap at 3000 ms
        assert_eq!(osu_hit_objects_end_ms(section), Some(5000.0));
        assert_eq!(osu_hit_objects_end_ms("\n"), None);
    }

    #[test]
    fn qua_length_is_the_latest_start_or_end_time() {
        let section = "\n- StartTime: 1000\n  Lane: 1\n- StartTime: 2500\n  Lane: 2\n  EndTime: 4200\n- StartTime: 3000\n  Lane: 3\n";
        assert_eq!(qua_hit_objects_end_ms(section), Some(4200.0));
        assert_eq!(qua_hit_objects_end_ms(" []\n"), None);
    }

    #[test]
    fn osu_header_reads_the_chart_length_from_the_file_tail() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("hiro_osu_length_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("len.osu");
        let mut text = mania_osu("Length");
        // Timing points before [HitObjects] must not count as notes
        text = text.replace(
            "[HitObjects]\n",
            "[TimingPoints]\n90000,500,4,1,0,100,1,0\n\n[HitObjects]\n64,192,1500,1,0,0:0:0:0:\n64,192,61500,128,0,62000:0:0:0:0:\n",
        );
        fs::write(&path, text).unwrap();
        let parsed = parse_osu_header(&path, "set").expect("mania map");
        assert_eq!(parsed.length_ms, Some(62000.0));
        let _ = fs::remove_dir_all(&dir);
    }

    fn mania_osu(title: &str) -> String {
        format!(
            "osu file format v14\n\n[General]\nMode: 3\n\n[Metadata]\nTitle:{title}\nArtist:Artist\nCreator:Mapper\nVersion:Diff\n\n[Difficulty]\nCircleSize:4\n\n[HitObjects]\n"
        )
    }

    #[test]
    fn osu_db_scan_rescans_set_folders_changed_after_the_db() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("hiro_osu_db_reconcile_{nanos}"));
        let songs = root.join("Songs");
        let old_set = songs.join("1 Old Set");
        let edited_set = songs.join("2 Edited Set");
        fs::create_dir_all(&old_set).unwrap();
        fs::create_dir_all(&edited_set).unwrap();
        fs::write(old_set.join("a.osu"), mania_osu("Disk A")).unwrap();
        fs::write(edited_set.join("b1.osu"), mania_osu("Disk B1")).unwrap();
        fs::write(edited_set.join("gone.osu"), mania_osu("Disk Gone")).unwrap();

        std::thread::sleep(Duration::from_millis(60));
        let db = build_osu_db(&[
            ("1 Old Set", "a.osu", "Db A"),
            ("2 Edited Set", "b1.osu", "Db B1"),
            ("2 Edited Set", "gone.osu", "Db Gone"),
        ]);
        fs::write(root.join("osu!.db"), db).unwrap();
        std::thread::sleep(Duration::from_millis(60));

        // After osu! wrote its db: a difficulty is created and another is
        // deleted in one set, and a brand new set appears
        fs::write(edited_set.join("b2.osu"), mania_osu("Disk B2")).unwrap();
        fs::remove_file(edited_set.join("gone.osu")).unwrap();
        let new_set = songs.join("3 New Set");
        fs::create_dir_all(&new_set).unwrap();
        fs::write(new_set.join("c.osu"), mania_osu("Disk C")).unwrap();

        let channel = Channel::new(|_| Ok(()));
        let maps = scan_osu_dir(&songs.to_string_lossy(), &channel).unwrap();
        let mut titles: Vec<String> = maps.iter().map(|m| m.title.clone()).collect();
        titles.sort();
        // Untouched set comes from the db; changed and new sets from disk
        assert_eq!(titles, vec!["Db A", "Disk B1", "Disk B2", "Disk C"]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sibling_files_never_leave_allowed_folders() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("hiro_sibling_gate_{nanos}"));
        let song_dir = root.join("Pack").join("Song");
        fs::create_dir_all(&song_dir).unwrap();
        fs::write(song_dir.join("bg.png"), b"x").unwrap();
        fs::write(root.join("Pack").join("banner.png"), b"x").unwrap();
        let map_path = song_dir.join("song.sm");

        let gate = PathGate::with_roots(&[root.clone()]);
        assert!(resolve_sibling_file(&map_path, "bg.png", &gate).is_some());
        // StepMania packs share a banner one folder up
        assert!(resolve_sibling_file(&map_path, "../banner.png", &gate).is_some());
        // Rooted, drive-letter and UNC references are refused before any disk access
        let abs = song_dir.join("bg.png").to_string_lossy().to_string();
        assert!(resolve_sibling_file(&map_path, &abs, &gate).is_none());
        assert!(resolve_sibling_file(&map_path, r"\\server\share\bg.png", &gate).is_none());

        // ".." outside every allowed folder is refused even if the file exists
        let other_gate = PathGate::with_roots(&[song_dir.clone()]);
        assert!(resolve_sibling_file(&map_path, "../banner.png", &other_gate).is_none());
        assert!(resolve_sibling_file(&map_path, "bg.png", &other_gate).is_some());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sm_preview_at_zero_is_a_preview_and_a_negative_one_is_not() {
        let dir = unique_temp_dir("sm_preview");
        fs::write(dir.join("song.mp3"), b"x").unwrap();
        let gate = PathGate::with_roots(&[dir.clone()]);
        let preview_of = |tag: &str| {
            let path = dir.join("song.sm");
            fs::write(&path, format!("#TITLE:T;\n#MUSIC:song.mp3;\n{tag}\n#NOTES:;\n")).unwrap();
            find_audio_preview_in_sm(&path, &gate).unwrap().preview_time_ms
        };
        assert_eq!(preview_of("#SAMPLESTART:0.000;"), 0);
        assert_eq!(preview_of("#SAMPLESTART:12.345;"), 12345);
        assert_eq!(preview_of("#SAMPLESTART:-1.000;"), -1);
        assert_eq!(preview_of(""), -1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deduplicates_identical_ssc_against_sm_and_keeps_unique_ssc_charts() {
        let sm_text = r#"
#TITLE:Test Song;
#ARTIST:Tester;
#CREDIT:Mapper;
#OFFSET:0.000;
#BPMS:0.000=180.000;
#NOTES:
     dance-single:
     :
     Challenge:
     15:
     0,0,0,0,0:
1000
0100
0010
0001
;
"#;
        // Same chart + harmless default #SCROLLS:0.000=1.000;, PLUS a unique second chart
        let ssc_text = r#"
#TITLE:Test Song;
#ARTIST:Tester;
#CREDIT:Mapper;
#OFFSET:0.000000;
#BPMS:0.000000=180.000000;
#SCROLLS:0.000=1.000;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:15;
#NOTES:
1000
0100
0010
0001
;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Edit;
#METER:17;
#WARPS:4.000=2.000;
#NOTES:
1000
0100
0010
0001
;
"#;
        let tmp = std::env::temp_dir().join("hiro_sm_dedup_test");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let sm_path = tmp.join("song.sm");
        let ssc_path = tmp.join("song.ssc");
        fs::write(&sm_path, sm_text).unwrap();
        fs::write(&ssc_path, ssc_text).unwrap();

        let sm_entries = parse_sm_or_ssc_file(&sm_path, "PackA/Test Song", Some("PackA".into()), true);
        let ssc_entries = parse_sm_or_ssc_file(&ssc_path, "PackA/Test Song", Some("PackA".into()), true);

        assert_eq!(sm_entries.len(), 1);
        assert_eq!(ssc_entries.len(), 2);

        let seen: HashSet<_> = sm_entries.into_iter().map(|e| e.fingerprint).collect();
        let kept_ssc: Vec<_> = ssc_entries
            .into_iter()
            .filter(|e| !seen.contains(&e.fingerprint))
            .collect();

        // First SSC chart matches SM -> hidden; second SSC chart has #WARPS -> kept
        assert_eq!(kept_ssc.len(), 1);
        assert_eq!(kept_ssc[0].map.diff_name, "Edit 17");
        assert_eq!(kept_ssc[0].map.chart_index, Some(1));

        let _ = fs::remove_dir_all(&tmp);
    }

    fn unique_temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("hiro_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sm_text(header: &str, slots: &[&str]) -> String {
        let mut out = format!("#TITLE:T;\n#ARTIST:A;\n#CREDIT:C;\n#OFFSET:0;\n#BPMS:0=180;\n{header}");
        for (i, slot) in slots.iter().enumerate() {
            let row = ["1000", "0100", "0010"][i];
            out.push_str(&format!(
                "#NOTES:\ndance-single:\n:\n{slot}:\n5:\n0,0,0,0,0:\n{row}\n0000\n0000\n0000\n;\n"
            ));
        }
        out
    }

    fn ssc_text(header: &str, charts: &[(&str, &str)]) -> String {
        let mut out = format!("#VERSION:0.83;\n#TITLE:T;\n#ARTIST:A;\n#CREDIT:C;\n#OFFSET:0;\n#BPMS:0=180;\n{header}");
        for (slot, row) in charts {
            out.push_str(&format!(
                "#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#DIFFICULTY:{slot};\n#METER:5;\n#NOTES:\n{row}\n0000\n0000\n0000\n;\n"
            ));
        }
        out
    }

    #[test]
    fn ssc_only_tags_of_a_sm_do_not_hide_a_different_ssc() {
        let dir = unique_temp_dir("sm_ignored_tags");
        let (sm, ssc) = (dir.join("s.sm"), dir.join("s.ssc"));
        let tags = "#WARPS:4=2;\n#SCROLLS:0=2;\n";
        let listed = || {
            scan_sm_song_folder_entries(&[sm.clone()], &[ssc.clone()], "s", None).len()
        };
        // The tags work in the .ssc only: the charts play differently
        fs::write(&sm, sm_text(tags, &["Hard"])).unwrap();
        fs::write(&ssc, ssc_text(tags, &[("Hard", "1000")])).unwrap();
        assert_eq!(listed(), 2);
        // Without them in the .ssc both play the same
        fs::write(&ssc, ssc_text("", &[("Hard", "1000")])).unwrap();
        assert_eq!(listed(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_the_ssc_copies_the_scanner_hides() {
        let dir = unique_temp_dir("sm_twins");
        let sm = dir.join("s.sm");
        fs::write(&sm, sm_text("", &["Easy", "Hard"])).unwrap();
        // Another order, plus a chart only the .ssc has
        fs::write(
            dir.join("s.ssc"),
            ssc_text("", &[("Hard", "0100"), ("Edit", "0001"), ("Easy", "1000")]),
        )
        .unwrap();
        let sm_path = sm.to_string_lossy().to_string();
        let pairs: Vec<_> = sm_twins(&[sm_path.clone()])
            .into_iter()
            .map(|t| {
                assert_eq!(t.sm_path, sm_path);
                assert!(t.twin.map_path.ends_with("s.ssc"));
                (t.sm_chart_index, t.twin.chart_index, t.twin.diff_name)
            })
            .collect();
        assert_eq!(
            pairs,
            vec![(0, 2, "Easy 5".to_string()), (1, 0, "Hard 5".to_string())]
        );
        // Nothing to look for next to other formats
        let ssc_path = dir.join("s.ssc").to_string_lossy().to_string();
        assert!(sm_twins(&[ssc_path]).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    fn qua_text(title: &str, diff: &str) -> String {
        format!("AudioFile: a.ogg\nMode: Keys4\nTitle: {title}\nArtist: A\nCreator: C\nDifficultyName: {diff}\nTimingPoints:\n- StartTime: 0\n  Bpm: 150\nHitObjects: []\n")
    }

    #[test]
    fn folders_hiro_wrote_to_are_read_from_disk_until_the_db_matches() {
        let songs = unique_temp_dir("written_folders");
        let write = |folder: &str, file: &str, text: String| {
            fs::create_dir_all(songs.join(folder)).unwrap();
            fs::write(songs.join(folder).join(file), text).unwrap();
        };
        write("1", "a.qua", qua_text("Same", "Hard"));
        write("2", "a.qua", qua_text("Renamed", "Hard"));
        write("2", "b.qua", qua_text("Renamed", "New"));
        write("3", "a.qua", qua_text("Imported", "Hard"));
        write("5", "a.qua", qua_text("Untouched on disk", "Hard"));

        // What the game knew before Hiro wrote to folders 1 to 4
        let row = |folder: &str, title: &str| {
            let path = songs.join(folder).join("a.qua");
            let mut map = parse_qua_header(&songs.join("1").join("a.qua"), folder).unwrap();
            map.map_path = path.to_string_lossy().to_string();
            map.title = title.to_string();
            map.modified_ms = 0;
            map
        };
        let db = || vec![row("1", "Same"), row("2", "Old"), row("4", "Deleted"), row("5", "Db")];
        let written: Vec<String> = ["1", "2", "3", "4", "../x"].map(String::from).to_vec();
        let titles = |scan: &LibraryScan| {
            let mut out: Vec<_> = scan
                .maps
                .iter()
                .map(|m| format!("{}/{}/{}", m.folder_name, m.title, m.diff_name))
                .collect();
            out.sort();
            out
        };

        let scan = reconcile_written_folders(&songs, &songs, "quaver", db(), &written);
        assert_eq!(
            titles(&scan),
            [
                "1/Same/Hard",
                "2/Renamed/Hard",
                "2/Renamed/New",
                "3/Imported/Hard",
                // Not written by Hiro: the db is trusted
                "5/Db/Hard",
            ]
        );
        assert_eq!(scan.settled_folders, ["1", "../x"]);

        // A different BPM is a difference too
        let mut slower = db();
        slower[0].min_bpm = 100.0;
        slower[0].max_bpm = 100.0;
        let scan = reconcile_written_folders(&songs, &songs, "quaver", slower, &written);
        assert!(!scan.settled_folders.contains(&"1".to_string()));

        // Nothing written: exactly what the db has
        let scan = reconcile_written_folders(&songs, &songs, "quaver", db(), &[]);
        assert_eq!(scan.maps.len(), 4);
        let _ = fs::remove_dir_all(&songs);
    }

    #[test]
    fn written_stepmania_songs_keep_their_pack() {
        let songs = unique_temp_dir("written_sm");
        let song = songs.join("Pack").join("Song");
        fs::create_dir_all(&song).unwrap();
        fs::write(song.join("s.sm"), sm_text("", &["Easy", "Hard"])).unwrap();
        fs::write(song.join("s.ssc"), ssc_text("", &[("Easy", "1000")])).unwrap();
        let written = ["Pack/Song".to_string()];

        let scan = reconcile_written_folders(&songs, &songs, "stepmania", Vec::new(), &written);
        assert_eq!(scan.maps.len(), 2);
        assert!(scan.settled_folders.is_empty());
        for map in &scan.maps {
            assert_eq!(map.folder_name, "Pack/Song");
            assert_eq!(map.pack_name.as_deref(), Some("Pack"));
        }
        // Once the db lists the same charts (in its own order), it is used
        let mut db = scan.maps;
        db.reverse();
        let scan = reconcile_written_folders(&songs, &songs, "stepmania", db, &written);
        assert_eq!(scan.settled_folders, written);
        assert_eq!(scan.maps.len(), 2);
        let _ = fs::remove_dir_all(&songs);
    }

    #[test]
    fn fingerprint_changes_when_song_folders_are_added_or_removed() {
        let tmp = std::env::temp_dir().join("hiro_lib_fingerprint_test");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("PackA").join("Song1")).unwrap();

        let root_str = tmp.to_string_lossy().to_string();
        let fp1 = compute_library_fingerprint(&root_str, "stepmania").unwrap();
        let fp1_again = compute_library_fingerprint(&root_str, "stepmania").unwrap();
        assert_eq!(fp1, fp1_again);

        fs::create_dir_all(tmp.join("PackA").join("Song2")).unwrap();
        let fp2 = compute_library_fingerprint(&root_str, "stepmania").unwrap();
        assert_ne!(fp1, fp2);

        fs::remove_dir_all(tmp.join("PackA").join("Song2")).unwrap();
        let fp3 = compute_library_fingerprint(&root_str, "stepmania").unwrap();
        assert_eq!(fp1, fp3);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn hiro_workspace_scanner_indexes_osu_qua_sm_and_ssc() {
        let tmp = std::env::temp_dir().join("hiro_workspace_multiformat_test");
        let _ = fs::remove_dir_all(&tmp);
        let sm_dir = tmp.join("Song SM");
        let qua_dir = tmp.join("Song QUA");
        fs::create_dir_all(&sm_dir).unwrap();
        fs::create_dir_all(&qua_dir).unwrap();

        fs::write(
            sm_dir.join("track.sm"),
            "#TITLE:SM Map;\n#ARTIST:A;\n#CREDIT:M;\n#OFFSET:0;\n#BPMS:0=180;\n#NOTES:\n     dance-single:\n     :\n     Challenge:\n     14:\n     0,0,0,0,0:\n1000\n0100\n0010\n0001\n;\n",
        )
        .unwrap();
        fs::write(
            qua_dir.join("diff.qua"),
            "AudioFile: a.ogg\nMode: Keys4\nTitle: Qua Map\nArtist: B\nCreator: C\nDifficultyName: 4K\nTimingPoints:\n- StartTime: 0\n  Bpm: 150\nHitObjects: []\n",
        )
        .unwrap();

        let mut out = Vec::new();
        let mut folders = 0usize;
        let mut files = 0usize;
        let mut noop = |_: usize, _: usize, _: usize| {};
        walk_hiro_workspace_dir(&tmp, &tmp, 0, &mut out, &mut folders, &mut files, &mut noop);

        assert_eq!(out.len(), 2);
        assert!(out.iter().any(|m| m.map_path.ends_with(".sm") && m.chart_index == Some(0)));
        assert!(out.iter().any(|m| m.map_path.ends_with(".qua")));

        let _ = fs::remove_dir_all(&tmp);
    }
}