use crate::library::{
    bpm_range_from_str, build_sm_diff_name, parse_qua_mode_keys, scan_sm_song_folder_entries,
    stepstype_key_count, RawScanProgress, ScannedLibraryMap,
};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(60);

fn join_rel_path(base: &Path, rel_slash: &str) -> PathBuf {
    let mut out = base.to_path_buf();
    for seg in rel_slash.split('/').filter(|s| !s.is_empty()) {
        out.push(seg);
    }
    out
}

fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn open_readonly_db(db_path: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Could not open SQLite DB {}: {e}", db_path.display()))
}

fn list_tables(conn: &Connection) -> Result<HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .map_err(|e| format!("Could not inspect tables: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("Could not query sqlite_master: {e}"))?;
    let mut out = HashMap::new();
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("Error reading sqlite_master: {e}"))?
    {
        if let Ok(name) = row.get::<_, String>(0) {
            out.insert(name.to_ascii_lowercase(), name);
        }
    }
    Ok(out)
}

fn list_columns(conn: &Connection, table: &str) -> Result<HashMap<String, String>, String> {
    let sql = format!("PRAGMA table_info({})", quote_ident(table));
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Could not inspect columns for {table}: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("Could not query PRAGMA table_info({table}): {e}"))?;
    let mut out = HashMap::new();
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("Error reading PRAGMA table_info({table}): {e}"))?
    {
        if let Ok(name) = row.get::<_, String>(1) {
            out.insert(name.to_ascii_lowercase(), name);
        }
    }
    Ok(out)
}

fn pick_col(cols: &HashMap<String, String>, alias: &str, candidates: &[&str]) -> Option<String> {
    for &cand in candidates {
        if let Some(actual) = cols.get(cand) {
            return Some(format!("{alias}.{}", quote_ident(actual)));
        }
    }
    None
}

fn opt_col_expr(cols: &HashMap<String, String>, alias: &str, candidates: &[&str]) -> String {
    pick_col(cols, alias, candidates).unwrap_or_else(|| "NULL".to_string())
}

fn val_to_string(v: ValueRef<'_>) -> String {
    match v {
        ValueRef::Text(b) => String::from_utf8_lossy(b).trim().to_string(),
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(f) => {
            if f.is_finite() {
                f.to_string()
            } else {
                String::new()
            }
        }
        ValueRef::Null | ValueRef::Blob(_) => String::new(),
    }
}

fn val_to_i64(v: ValueRef<'_>) -> Option<i64> {
    match v {
        ValueRef::Integer(n) => Some(n),
        ValueRef::Real(f) => f.is_finite().then_some(f.round() as i64),
        ValueRef::Text(b) => String::from_utf8_lossy(b).trim().parse::<i64>().ok(),
        ValueRef::Null | ValueRef::Blob(_) => None,
    }
}

fn val_to_f64(v: ValueRef<'_>) -> Option<f64> {
    match v {
        ValueRef::Real(f) => f.is_finite().then_some(f),
        ValueRef::Integer(n) => Some(n as f64),
        ValueRef::Text(b) => String::from_utf8_lossy(b)
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite()),
        ValueRef::Null | ValueRef::Blob(_) => None,
    }
}

fn val_to_bool(v: ValueRef<'_>) -> bool {
    match v {
        ValueRef::Integer(n) => n != 0,
        ValueRef::Real(f) => f != 0.0,
        ValueRef::Text(b) => {
            let s = String::from_utf8_lossy(b);
            let t = s.trim();
            t == "1" || t.eq_ignore_ascii_case("true") || t.eq_ignore_ascii_case("yes")
        }
        ValueRef::Null | ValueRef::Blob(_) => false,
    }
}

fn read_top_dirs(root: &Path) -> (HashSet<String>, Option<String>) {
    let mut set = HashSet::new();
    let mut sample = None;
    if let Ok(rd) = fs::read_dir(root) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if sample.is_none() {
                sample = Some(name.clone());
            }
            set.insert(name.to_lowercase());
        }
    }
    (set, sample)
}

fn round_bpm_1(bpm: f64) -> f64 {
    if bpm.is_finite() && bpm > 0.0 {
        (bpm * 10.0).round() / 10.0
    } else {
        0.0
    }
}

fn parse_display_bpm_range(raw: &str) -> (f64, f64) {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "*" {
        return (0.0, 0.0);
    }
    if trimmed.contains('=') {
        return bpm_range_from_str(trimmed);
    }
    let parts: Vec<f64> = trimmed
        .split(|c| c == ':' || c == '-' || c == ',')
        .filter_map(|p| p.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .collect();
    if parts.is_empty() {
        return (0.0, 0.0);
    }
    let min_v = parts.iter().copied().fold(f64::INFINITY, f64::min);
    let max_v = parts.iter().copied().fold(0.0_f64, f64::max);
    (round_bpm_1(min_v), round_bpm_1(max_v))
}

fn ext_lower(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Quaver (quaver.db) fast reader
// ---------------------------------------------------------------------------

pub fn find_quaver_db(songs_root: &Path) -> Option<PathBuf> {
    if let Some(parent) = songs_root.parent() {
        let candidate = parent.join("quaver.db");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let direct = songs_root.join("quaver.db");
    if direct.is_file() {
        return Some(direct);
    }
    None
}

// The folder the paths of quaver.db are relative to
pub fn quaver_songs_dir(songs_root: &Path, db_path: &Path) -> PathBuf {
    if db_path.parent() == Some(songs_root) && songs_root.join("Songs").is_dir() {
        songs_root.join("Songs")
    } else {
        songs_root.to_path_buf()
    }
}

fn quaver_mode_key_count(val: ValueRef<'_>, has_scratch: bool) -> Option<u8> {
    let base: u8 = match val {
        ValueRef::Integer(n) => match n {
            1 => Some(4),
            2 => Some(7),
            3 => Some(1),
            4 => Some(2),
            5 => Some(3),
            6 => Some(5),
            7 => Some(6),
            8 => Some(8),
            9 => Some(9),
            10 => Some(10),
            _ => None,
        },
        ValueRef::Text(b) => {
            let s = String::from_utf8_lossy(b);
            if let Ok(n) = s.trim().parse::<i64>() {
                return quaver_mode_key_count(ValueRef::Integer(n), has_scratch);
            }
            return parse_qua_mode_keys(s.trim(), has_scratch);
        }
        _ => None,
    }?;
    let total = base.saturating_add(if has_scratch { 1 } else { 0 });
    (1..=18).contains(&total).then_some(total)
}

pub fn scan_from_quaver_db(
    songs_root: &Path,
    db_path: &Path,
    on_progress: &Channel<RawScanProgress>,
) -> Result<Vec<ScannedLibraryMap>, String> {
    let started = Instant::now();
    let conn = open_readonly_db(db_path)?;
    let tables = list_tables(&conn)?;

    let table = tables
        .get("map")
        .or_else(|| tables.get("maps"))
        .cloned()
        .ok_or_else(|| {
            let names: Vec<_> = tables.values().cloned().collect();
            format!("quaver.db missing Map table (found: {:?})", names)
        })?;

    let cols = list_columns(&conn, &table)?;
    let col_dir = pick_col(&cols, "m", &["directory", "folder", "dir"]).ok_or_else(|| {
        let names: Vec<_> = cols.values().cloned().collect();
        format!("quaver.db Map missing Directory column (found: {:?})", names)
    })?;
    let col_path = pick_col(&cols, "m", &["path", "filename", "mappath"]).ok_or_else(|| {
        let names: Vec<_> = cols.values().cloned().collect();
        format!("quaver.db Map missing Path column (found: {:?})", names)
    })?;

    let sql = format!(
        "SELECT {dir}, {path}, {title}, {artist}, {creator}, {diff}, {bg}, {mode}, {scratch}, {bpm}, {length} FROM {tbl} m",
        dir = col_dir,
        path = col_path,
        title = opt_col_expr(&cols, "m", &["title"]),
        artist = opt_col_expr(&cols, "m", &["artist"]),
        creator = opt_col_expr(&cols, "m", &["creator", "mapper"]),
        diff = opt_col_expr(&cols, "m", &["difficultyname", "difficulty"]),
        bg = opt_col_expr(&cols, "m", &["backgroundpath", "backgroundfile", "background"]),
        mode = opt_col_expr(&cols, "m", &["mode"]),
        scratch = opt_col_expr(&cols, "m", &["hasscratchkey"]),
        bpm = opt_col_expr(&cols, "m", &["bpm"]),
        // Song length in ms
        length = opt_col_expr(&cols, "m", &["songlength"]),
        tbl = quote_ident(&table),
    );

    let effective_root = quaver_songs_dir(songs_root, db_path);

    let (existing_top_dirs, sample_disk_dir) = read_top_dirs(&effective_root);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed preparing quaver.db query: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("Failed querying quaver.db: {e}"))?;

    let mut maps = Vec::new();
    let mut folders_seen: HashSet<String> = HashSet::new();
    let mut rows_checked = 0usize;
    let mut skipped_missing = 0usize;
    let mut first_missing: Option<String> = None;
    let mut last_emit = Instant::now();

    while let Some(row) = rows
        .next()
        .map_err(|e| format!("Error reading quaver.db row: {e}"))?
    {
        rows_checked += 1;

        let raw_dir = val_to_string(row.get_ref(0).unwrap_or(ValueRef::Null));
        let raw_path = val_to_string(row.get_ref(1).unwrap_or(ValueRef::Null));
        if raw_dir.is_empty() || raw_path.is_empty() {
            continue;
        }
        // Skip linked osu! maps stored inside quaver.db; only index native .qua files
        if !raw_path.to_ascii_lowercase().ends_with(".qua") {
            continue;
        }

        let dir_norm = raw_dir
            .replace('\\', "/")
            .trim_matches('/')
            .to_string();
        let file_clean = raw_path
            .replace('\\', "/")
            .trim_matches('/')
            .to_string();
        if dir_norm.is_empty() || file_clean.is_empty() {
            continue;
        }

        let top_dir = dir_norm.split('/').next().unwrap_or("");
        if !existing_top_dirs.contains(&top_dir.to_lowercase()) {
            skipped_missing += 1;
            if first_missing.is_none() {
                first_missing = Some(dir_norm);
            }
            continue;
        }

        let has_scratch = val_to_bool(row.get_ref(8).unwrap_or(ValueRef::Null));
        let key_count = match quaver_mode_key_count(
            row.get_ref(7).unwrap_or(ValueRef::Null),
            has_scratch,
        ) {
            Some(k) => k,
            None => continue,
        };

        let mut title = val_to_string(row.get_ref(2).unwrap_or(ValueRef::Null));
        if title.is_empty() {
            title = Path::new(&file_clean)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Untitled".to_string());
        }
        let artist = val_to_string(row.get_ref(3).unwrap_or(ValueRef::Null));
        let mapper = val_to_string(row.get_ref(4).unwrap_or(ValueRef::Null));
        let mut diff_name = val_to_string(row.get_ref(5).unwrap_or(ValueRef::Null));
        if diff_name.is_empty() {
            diff_name = format!("{key_count}K");
        }
        let bg_raw = val_to_string(row.get_ref(6).unwrap_or(ValueRef::Null));
        let background_file = (!bg_raw.is_empty()).then_some(bg_raw);
        let bpm = val_to_f64(row.get_ref(9).unwrap_or(ValueRef::Null))
            .map(round_bpm_1)
            .unwrap_or(0.0);
        let length_ms = val_to_f64(row.get_ref(10).unwrap_or(ValueRef::Null))
            .filter(|&ms| ms.is_finite() && ms > 0.0);

        let full_path = join_rel_path(&join_rel_path(&effective_root, &dir_norm), &file_clean);
        folders_seen.insert(dir_norm.clone());

        maps.push(ScannedLibraryMap {
            map_path: full_path.to_string_lossy().to_string(),
            folder_name: dir_norm,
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
            min_bpm: bpm,
            max_bpm: bpm,
            length_ms,
            background_file,
            modified_ms: 0,
        });

        if last_emit.elapsed() >= PROGRESS_INTERVAL {
            last_emit = Instant::now();
            let _ = on_progress.send(RawScanProgress {
                folders_scanned: folders_seen.len(),
                files_checked: rows_checked,
                mania_found: maps.len(),
            });
        }
    }

    if maps.is_empty() && skipped_missing > 0 {
        return Err(format!(
            "quaver.db entries do not match Songs folder (db: {} | disk: {})",
            first_missing.unwrap_or_default(),
            sample_disk_dir.unwrap_or_else(|| "(empty)".to_string()),
        ));
    }

    let _ = on_progress.send(RawScanProgress {
        folders_scanned: folders_seen.len(),
        files_checked: rows_checked,
        mania_found: maps.len(),
    });

    eprintln!(
        "[hiro] quaver.db loaded {} charts in {} ms (skipped {} missing)",
        maps.len(),
        started.elapsed().as_millis(),
        skipped_missing
    );

    Ok(maps)
}

// ---------------------------------------------------------------------------
// Etterna (Cache/cache.db) fast reader with selective .sm <-> .ssc dedup
// ---------------------------------------------------------------------------

pub fn find_etterna_db(songs_root: &Path) -> Option<PathBuf> {
    let candidates = [
        songs_root.parent().map(|p| p.join("Cache").join("cache.db")),
        songs_root.parent().map(|p| p.join("cache.db")),
        Some(songs_root.join("Cache").join("cache.db")),
        Some(songs_root.join("cache.db")),
    ];
    for cand in candidates.into_iter().flatten() {
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

// The folder the paths of cache.db are relative to
pub fn etterna_songs_dir(songs_root: &Path, db_path: &Path) -> PathBuf {
    if songs_root.join("Songs").is_dir() && db_path.starts_with(songs_root) {
        songs_root.join("Songs")
    } else {
        songs_root.to_path_buf()
    }
}

fn etterna_stepstype_id_key_count(id: i64) -> Option<u8> {
    match id {
        0 => Some(4),  // dance-single
        1 => Some(8),  // dance-double
        2 => Some(8),  // dance-couple
        3 => Some(6),  // dance-solo
        4 => Some(3),  // dance-threepanel
        5 => Some(8),  // dance-routine
        6 => Some(5),  // pump-single
        7 => Some(6),  // pump-halfdouble
        8 => Some(10), // pump-double
        9 => Some(10), // pump-couple
        10 => Some(10), // pump-routine
        11 => Some(7), // kb7-single
        12 => Some(5), // ez2-single
        13 => Some(10), // ez2-double
        14 => Some(7), // ez2-real
        15 => Some(5), // para-single
        16 => Some(8), // ds3ddx-single
        17 | 18 => Some(6), // beat-single5 / beat-versus5
        19 => Some(12), // beat-double5
        20 | 21 => Some(8), // beat-single7 / beat-versus7
        22 => Some(16), // beat-double7
        23 => Some(4), // maniax-single
        24 => Some(8), // maniax-double
        25 => Some(4), // techno-single4
        26 => Some(5), // techno-single5
        27 | 28 => Some(8), // techno-single8 / techno-double4
        29 => Some(10), // techno-double5
        30 => Some(16), // techno-double8
        31 => Some(5), // popn-five
        32 => Some(9), // popn-nine
        _ => None,
    }
}

fn etterna_stepstype_key_count(val: ValueRef<'_>) -> Option<u8> {
    match val {
        ValueRef::Integer(n) => etterna_stepstype_id_key_count(n),
        ValueRef::Text(b) => {
            let s = String::from_utf8_lossy(b);
            let trimmed = s.trim();
            if let Some(k) = stepstype_key_count(trimmed) {
                return Some(k);
            }
            if let Ok(n) = trimmed.parse::<i64>() {
                return etterna_stepstype_id_key_count(n);
            }
            None
        }
        _ => None,
    }
}

fn etterna_difficulty_label(val: ValueRef<'_>) -> String {
    let map_id = |n: i64| -> &'static str {
        match n {
            0 => "Beginner",
            1 => "Easy",
            2 => "Medium",
            3 => "Hard",
            4 => "Challenge",
            5 => "Edit",
            _ => "",
        }
    };
    match val {
        ValueRef::Integer(n) => map_id(n).to_string(),
        ValueRef::Text(b) => {
            let s = String::from_utf8_lossy(b).trim().to_string();
            if let Ok(n) = s.parse::<i64>() {
                map_id(n).to_string()
            } else {
                s
            }
        }
        _ => String::new(),
    }
}

fn normalize_etterna_folder(
    raw_dir: &str,
    root_name_lower: &str,
    existing_top_dirs: &HashSet<String>,
) -> Option<String> {
    let cleaned = raw_dir.replace('\\', "/");
    let trimmed = cleaned.trim().trim_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    if let Some((first, rest)) = trimmed.split_once('/') {
        let first_low = first.to_lowercase();
        if first_low == root_name_lower && !rest.is_empty() {
            let top = rest.split('/').next().unwrap_or("");
            if existing_top_dirs.contains(&top.to_lowercase()) {
                return Some(rest.to_string());
            }
        }
        if existing_top_dirs.contains(&first_low) {
            return Some(trimmed.to_string());
        }
        return None;
    }

    if existing_top_dirs.contains(&trimmed.to_lowercase()) {
        return Some(trimmed.to_string());
    }
    None
}

fn extract_file_name(raw: &str) -> Option<String> {
    let norm = raw.replace('\\', "/");
    let trimmed = norm.trim().trim_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let name = trimmed.rsplit('/').next().unwrap_or(trimmed).trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

pub fn scan_from_etterna_db(
    songs_root: &Path,
    db_path: &Path,
    on_progress: &Channel<RawScanProgress>,
) -> Result<Vec<ScannedLibraryMap>, String> {
    let started = Instant::now();
    let conn = open_readonly_db(db_path)?;
    let tables = list_tables(&conn)?;

    let songs_tbl = tables
        .get("songs")
        .or_else(|| tables.get("song"))
        .cloned()
        .ok_or_else(|| {
            let names: Vec<_> = tables.values().cloned().collect();
            format!("cache.db missing songs table (found: {:?})", names)
        })?;
    let steps_tbl = tables
        .get("steps")
        .or_else(|| tables.get("charts"))
        .cloned()
        .ok_or_else(|| {
            let names: Vec<_> = tables.values().cloned().collect();
            format!("cache.db missing steps table (found: {:?})", names)
        })?;

    let s_cols = list_columns(&conn, &songs_tbl)?;
    let st_cols = list_columns(&conn, &steps_tbl)?;

    let col_song_id = pick_col(&s_cols, "s", &["id", "songid"]).ok_or_else(|| {
        let names: Vec<_> = s_cols.values().cloned().collect();
        format!("cache.db songs missing ID column (found: {:?})", names)
    })?;
    let col_step_song_id = pick_col(&st_cols, "st", &["songid", "song_id"]).ok_or_else(|| {
        let names: Vec<_> = st_cols.values().cloned().collect();
        format!("cache.db steps missing SONGID column (found: {:?})", names)
    })?;
    let col_dir = pick_col(&s_cols, "s", &["dir", "songdir", "directory"]).ok_or_else(|| {
        let names: Vec<_> = s_cols.values().cloned().collect();
        format!("cache.db songs missing DIR column (found: {:?})", names)
    })?;
    let col_stepstype = pick_col(&st_cols, "st", &["stepstype", "steps_type"]).ok_or_else(|| {
        let names: Vec<_> = st_cols.values().cloned().collect();
        format!("cache.db steps missing STEPSTYPE column (found: {:?})", names)
    })?;

    let order_col = pick_col(&st_cols, "st", &["id", "stepid"]).unwrap_or_else(|| "st.rowid".into());

    let sql = format!(
        "SELECT \
            {dir}, {song_file}, {step_file}, \
            {title}, {title_tr}, {artist}, {artist_tr}, \
            {song_credit}, {step_credit}, {bg}, {banner}, \
            {stepstype}, {diff}, {meter}, {desc}, {chartname}, \
            {st_min_bpm}, {st_max_bpm}, {s_min_bpm}, {s_max_bpm}, \
            {st_bpms}, {s_bpms}, {disp_bpm}, \
            {st_length}, {s_length}, \
            {subtitle}, {subtitle_tr} \
         FROM {steps} st \
         JOIN {songs} s ON {st_fk} = {s_pk} \
         ORDER BY {s_pk} ASC, {ord} ASC",
        dir = col_dir,
        song_file = opt_col_expr(
            &s_cols,
            "s",
            &["song_filename", "songfilename", "filename", "songfile"]
        ),
        step_file = opt_col_expr(&st_cols, "st", &["stepfilename", "step_filename", "filename"]),
        title = opt_col_expr(&s_cols, "s", &["title"]),
        title_tr = opt_col_expr(&s_cols, "s", &["titletranslit", "title_translit"]),
        artist = opt_col_expr(&s_cols, "s", &["artist"]),
        artist_tr = opt_col_expr(&s_cols, "s", &["artisttranslit", "artist_translit"]),
        song_credit = opt_col_expr(&s_cols, "s", &["credit"]),
        step_credit = opt_col_expr(&st_cols, "st", &["credit"]),
        bg = opt_col_expr(&s_cols, "s", &["background"]),
        banner = opt_col_expr(&s_cols, "s", &["banner"]),
        stepstype = col_stepstype,
        diff = opt_col_expr(&st_cols, "st", &["difficulty"]),
        meter = opt_col_expr(&st_cols, "st", &["meter"]),
        desc = opt_col_expr(&st_cols, "st", &["description"]),
        chartname = opt_col_expr(&st_cols, "st", &["chartname", "chart_name"]),
        st_min_bpm = opt_col_expr(&st_cols, "st", &["minbpm", "min_bpm", "displaybpmmin"]),
        st_max_bpm = opt_col_expr(&st_cols, "st", &["maxbpm", "max_bpm", "displaybpmmax"]),
        s_min_bpm = opt_col_expr(
            &s_cols,
            "s",
            &["minbpm", "min_bpm", "specifiedbpmmin", "displaybpmmin"]
        ),
        s_max_bpm = opt_col_expr(
            &s_cols,
            "s",
            &["maxbpm", "max_bpm", "specifiedbpmmax", "displaybpmmax"]
        ),
        st_bpms = opt_col_expr(&st_cols, "st", &["bpms", "timingdata"]),
        s_bpms = opt_col_expr(&s_cols, "s", &["bpms", "timingdata"]),
        disp_bpm = opt_col_expr(&s_cols, "s", &["displaybpm"]),
        // Lengths in seconds: the chart's last note, else the song / music
        // length (NULL when this cache.db version lacks the columns)
        st_length = opt_col_expr(&st_cols, "st", &["lastsecond", "lastsecondhint"]),
        s_length = opt_col_expr(&s_cols, "s", &["lastsecondhint", "musiclength"]),
        // Kept last so the column indices above do not move
        subtitle = opt_col_expr(&s_cols, "s", &["subtitle", "sub_title"]),
        subtitle_tr = opt_col_expr(
            &s_cols,
            "s",
            &["subtitletranslit", "subtitle_translit"]
        ),
        steps = quote_ident(&steps_tbl),
        songs = quote_ident(&songs_tbl),
        st_fk = col_step_song_id,
        s_pk = col_song_id,
        ord = order_col,
    );

    let effective_root = etterna_songs_dir(songs_root, db_path);

    let root_name_lower = effective_root
        .file_name()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "songs".to_string());
    let (existing_top_dirs, sample_disk_dir) = read_top_dirs(&effective_root);

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed preparing Etterna cache.db query: {e}"))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("Failed querying Etterna cache.db: {e}"))?;

    let mut maps: Vec<ScannedLibraryMap> = Vec::new();
    let mut folders_seen: HashSet<String> = HashSet::new();
    let mut chart_counts_by_file: HashMap<String, usize> = HashMap::new();
    let mut ssc_folders_to_check: HashMap<String, (Option<String>, PathBuf)> = HashMap::new();
    let mut missing_filename_folders: HashMap<String, (Option<String>, PathBuf)> = HashMap::new();
    let mut rows_checked = 0usize;
    let mut skipped_missing = 0usize;
    let mut first_missing: Option<String> = None;
    let mut last_emit = Instant::now();

    while let Some(row) = rows
        .next()
        .map_err(|e| format!("Error reading Etterna cache.db row: {e}"))?
    {
        rows_checked += 1;

        let raw_dir = val_to_string(row.get_ref(0).unwrap_or(ValueRef::Null));
        let Some(folder_norm) =
            normalize_etterna_folder(&raw_dir, &root_name_lower, &existing_top_dirs)
        else {
            skipped_missing += 1;
            if first_missing.is_none() && !raw_dir.is_empty() {
                first_missing = Some(raw_dir);
            }
            continue;
        };

        let Some(key_count) = etterna_stepstype_key_count(row.get_ref(11).unwrap_or(ValueRef::Null))
        else {
            continue;
        };

        let pack_name = folder_norm
            .split_once('/')
            .map(|(pack, _)| pack.to_string());
        let song_dir_path = join_rel_path(&effective_root, &folder_norm);

        let step_file_raw = val_to_string(row.get_ref(2).unwrap_or(ValueRef::Null));
        let song_file_raw = val_to_string(row.get_ref(1).unwrap_or(ValueRef::Null));
        let file_name = extract_file_name(&step_file_raw)
            .or_else(|| extract_file_name(&song_file_raw));

        let Some(file_name) = file_name else {
            missing_filename_folders
                .entry(folder_norm.clone())
                .or_insert_with(|| (pack_name, song_dir_path));
            folders_seen.insert(folder_norm);
            continue;
        };

        let full_path = song_dir_path.join(&file_name);
        let map_path = full_path.to_string_lossy().to_string();
        let file_key = map_path.to_lowercase();
        let chart_index = {
            let entry = chart_counts_by_file.entry(file_key).or_insert(0);
            let idx = *entry;
            *entry += 1;
            idx
        };

        if file_name.to_ascii_lowercase().ends_with(".ssc") {
            ssc_folders_to_check
                .entry(folder_norm.clone())
                .or_insert_with(|| (pack_name.clone(), song_dir_path));
        }

        let raw_title = val_to_string(row.get_ref(3).unwrap_or(ValueRef::Null));
        let title_tr = val_to_string(row.get_ref(4).unwrap_or(ValueRef::Null));
        let title = if !title_tr.is_empty() {
            title_tr
        } else if !raw_title.is_empty() {
            raw_title.clone()
        } else {
            Path::new(&file_name)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Untitled".to_string())
        };
        let title_unicode = if raw_title != title {
            raw_title
        } else {
            String::new()
        };

        let raw_subtitle = val_to_string(row.get_ref(25).unwrap_or(ValueRef::Null));
        let subtitle_tr = val_to_string(row.get_ref(26).unwrap_or(ValueRef::Null));
        let subtitle = if !subtitle_tr.is_empty() {
            subtitle_tr
        } else {
            raw_subtitle
        };

        let raw_artist = val_to_string(row.get_ref(5).unwrap_or(ValueRef::Null));
        let artist_tr = val_to_string(row.get_ref(6).unwrap_or(ValueRef::Null));
        let artist = if !artist_tr.is_empty() {
            artist_tr
        } else {
            raw_artist.clone()
        };
        let artist_unicode = if raw_artist != artist {
            raw_artist
        } else {
            String::new()
        };

        let song_credit = val_to_string(row.get_ref(7).unwrap_or(ValueRef::Null));
        let step_credit = val_to_string(row.get_ref(8).unwrap_or(ValueRef::Null));
        let mapper = if !step_credit.is_empty() {
            step_credit
        } else {
            song_credit
        };

        let bg_raw = val_to_string(row.get_ref(9).unwrap_or(ValueRef::Null));
        let banner_raw = val_to_string(row.get_ref(10).unwrap_or(ValueRef::Null));
        let background_file = if !bg_raw.is_empty() {
            Some(bg_raw)
        } else if !banner_raw.is_empty() {
            Some(banner_raw)
        } else {
            None
        };

        let diff_str = etterna_difficulty_label(row.get_ref(12).unwrap_or(ValueRef::Null));
        let meter_str = val_to_i64(row.get_ref(13).unwrap_or(ValueRef::Null))
            .filter(|&m| m > 0)
            .map(|m| m.to_string())
            .unwrap_or_default();
        let desc = val_to_string(row.get_ref(14).unwrap_or(ValueRef::Null));
        let chartname = val_to_string(row.get_ref(15).unwrap_or(ValueRef::Null));
        let effective_desc = if !desc.is_empty() { desc } else { chartname };
        let diff_name = build_sm_diff_name(&diff_str, &meter_str, &effective_desc, &mapper);

        // Resolve BPM range from steps/songs numeric columns or BPMS/DISPLAYBPM strings
        let mut min_bpm = val_to_f64(row.get_ref(16).unwrap_or(ValueRef::Null))
            .filter(|v| *v > 0.0)
            .or_else(|| {
                val_to_f64(row.get_ref(18).unwrap_or(ValueRef::Null)).filter(|v| *v > 0.0)
            })
            .map(round_bpm_1)
            .unwrap_or(0.0);
        let mut max_bpm = val_to_f64(row.get_ref(17).unwrap_or(ValueRef::Null))
            .filter(|v| *v > 0.0)
            .or_else(|| {
                val_to_f64(row.get_ref(19).unwrap_or(ValueRef::Null)).filter(|v| *v > 0.0)
            })
            .map(round_bpm_1)
            .unwrap_or(0.0);

        if max_bpm <= 0.0 {
            let st_bpms = val_to_string(row.get_ref(20).unwrap_or(ValueRef::Null));
            let s_bpms = val_to_string(row.get_ref(21).unwrap_or(ValueRef::Null));
            let disp_bpm = val_to_string(row.get_ref(22).unwrap_or(ValueRef::Null));
            let (lo, hi) = if !st_bpms.is_empty() {
                parse_display_bpm_range(&st_bpms)
            } else if !s_bpms.is_empty() {
                parse_display_bpm_range(&s_bpms)
            } else {
                parse_display_bpm_range(&disp_bpm)
            };
            min_bpm = lo;
            max_bpm = hi;
        }
        if min_bpm <= 0.0 && max_bpm > 0.0 {
            min_bpm = max_bpm;
        }

        let length_ms = [23, 24]
            .into_iter()
            .filter_map(|i| val_to_f64(row.get_ref(i).unwrap_or(ValueRef::Null)))
            .find(|&sec| sec.is_finite() && sec > 0.0)
            .map(|sec| (sec * 1000.0).round());

        folders_seen.insert(folder_norm.clone());
        maps.push(ScannedLibraryMap {
            map_path,
            folder_name: folder_norm,
            pack_name,
            chart_index: Some(chart_index),
            beatmapset_id: None,
            title,
            title_unicode,
            subtitle,
            artist,
            artist_unicode,
            mapper,
            diff_name,
            key_count,
            min_bpm,
            max_bpm,
            length_ms,
            background_file,
            modified_ms: 0,
        });

        if last_emit.elapsed() >= PROGRESS_INTERVAL {
            last_emit = Instant::now();
            let _ = on_progress.send(RawScanProgress {
                folders_scanned: folders_seen.len(),
                files_checked: rows_checked,
                mania_found: maps.len(),
            });
        }
    }

    // If cache.db rows had no filename column, fall back so the parallel scanner indexes them
    if maps.is_empty() && !missing_filename_folders.is_empty() {
        return Err(format!(
            "Etterna cache.db has no song/step filename columns ({} folders unresolved)",
            missing_filename_folders.len()
        ));
    }

    if maps.is_empty() && skipped_missing > 0 {
        return Err(format!(
            "Etterna cache.db entries do not match Songs folder (db: {} | disk: {})",
            first_missing.unwrap_or_default(),
            sample_disk_dir.unwrap_or_else(|| "(empty)".to_string()),
        ));
    }

    // Selective .sm <-> .ssc deduplication: only inspect folders where cache.db pointed to .ssc.
    // Pure .sm folders perform zero extra disk reads.
    let mut deduped_folders = 0usize;
    if !ssc_folders_to_check.is_empty() {
        let jobs: Vec<(String, Option<String>, PathBuf)> = ssc_folders_to_check
            .into_iter()
            .map(|(folder, (pack, dir))| (folder, pack, dir))
            .collect();
        let next_idx = AtomicUsize::new(0);
        let num_threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(2, 8)
            .min(jobs.len());

        let replacements: Vec<(String, Vec<ScannedLibraryMap>)> = std::thread::scope(|s| {
            let mut handles = Vec::with_capacity(num_threads);
            for _ in 0..num_threads {
                handles.push(s.spawn(|| {
                    let mut local = Vec::new();
                    loop {
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= jobs.len() {
                            break;
                        }
                        let (folder_name, pack_name, dir_path) = &jobs[idx];
                        let Ok(rd) = fs::read_dir(dir_path) else {
                            continue;
                        };
                        let mut sm_files = Vec::new();
                        let mut ssc_files = Vec::new();
                        for entry in rd.flatten() {
                            let p = entry.path();
                            if !p.is_file() {
                                continue;
                            }
                            match ext_lower(&p).as_str() {
                                "sm" => sm_files.push(p),
                                "ssc" => ssc_files.push(p),
                                _ => {}
                            }
                        }
                        if sm_files.is_empty() {
                            continue;
                        }
                        sm_files.sort();
                        ssc_files.sort();
                        let entries = scan_sm_song_folder_entries(
                            &sm_files,
                            &ssc_files,
                            folder_name,
                            pack_name.clone(),
                        );
                        local.push((folder_name.clone(), entries));
                    }
                    local
                }));
            }
            let mut all = Vec::new();
            for h in handles {
                if let Ok(part) = h.join() {
                    all.extend(part);
                }
            }
            all
        });

        if !replacements.is_empty() {
            deduped_folders = replacements.len();
            let replaced_set: HashSet<String> =
                replacements.iter().map(|(f, _)| f.clone()).collect();
            maps.retain(|m| !replaced_set.contains(&m.folder_name));
            for (_, entries) in replacements {
                maps.extend(entries);
            }
        }
    }

    let _ = on_progress.send(RawScanProgress {
        folders_scanned: folders_seen.len(),
        files_checked: rows_checked,
        mania_found: maps.len(),
    });

    eprintln!(
        "[hiro] Etterna cache.db loaded {} charts in {} ms (skipped {} missing, deduped {} mixed .sm/.ssc folders)",
        maps.len(),
        started.elapsed().as_millis(),
        skipped_missing,
        deduped_folders
    );

    Ok(maps)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noop_channel() -> Channel<RawScanProgress> {
        Channel::new(|_| Ok(()))
    }

    #[test]
    fn reads_quaver_db_and_skips_non_qua_and_missing_folders() {
        let tmp = std::env::temp_dir().join("hiro_quaver_db_test");
        let _ = fs::remove_dir_all(&tmp);
        let songs = tmp.join("Songs");
        fs::create_dir_all(songs.join("1001")).unwrap();
        let db_path = tmp.join("quaver.db");

        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE Map (
                Id INTEGER PRIMARY KEY,
                Directory TEXT,
                Path TEXT,
                Title TEXT,
                Artist TEXT,
                Creator TEXT,
                DifficultyName TEXT,
                BackgroundPath TEXT,
                Mode INTEGER,
                HasScratchKey INTEGER,
                Bpm REAL
            );
            INSERT INTO Map VALUES (1, '1001', 'a.qua', 'Song A', 'Art A', 'Map A', 'Insane', 'bg.jpg', 1, 0, 180.5);
            INSERT INTO Map VALUES (2, '1001', 'b.qua', 'Song B', 'Art B', 'Map B', '7K+1', 'bg.jpg', 2, 1, 200.0);
            INSERT INTO Map VALUES (3, '1001', 'linked.osu', 'Osu', 'Art', 'Map', 'Diff', '', 1, 0, 150.0);
            INSERT INTO Map VALUES (4, '9999', 'gone.qua', 'Ghost', 'Art', 'Map', 'Diff', '', 1, 0, 120.0);",
        )
        .unwrap();
        drop(conn);

        let maps = scan_from_quaver_db(&songs, &db_path, &noop_channel()).unwrap();
        assert_eq!(maps.len(), 2);
        assert_eq!(maps[0].key_count, 4);
        assert_eq!(maps[0].title, "Song A");
        assert_eq!(maps[0].min_bpm, 180.5);
        assert_eq!(maps[1].key_count, 8); // 7K + scratch

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_etterna_cache_db_and_dedups_mixed_sm_ssc_folder() {
        let tmp = std::env::temp_dir().join("hiro_etterna_db_test");
        let _ = fs::remove_dir_all(&tmp);
        let songs = tmp.join("Songs");
        let pure_sm_dir = songs.join("PackA").join("PureSM");
        let mixed_dir = songs.join("PackA").join("Mixed");
        let cache_dir = tmp.join("Cache");
        fs::create_dir_all(&pure_sm_dir).unwrap();
        fs::create_dir_all(&mixed_dir).unwrap();
        fs::create_dir_all(&cache_dir).unwrap();

        fs::write(
            mixed_dir.join("song.sm"),
            "#TITLE:Mixed;#ARTIST:Art;#OFFSET:0;#BPMS:0=180;\n#NOTES:\ndance-single:\n:\nChallenge:\n15:\n0,0,0,0,0:\n1000\n0100\n0010\n0001\n;\n",
        )
        .unwrap();
        fs::write(
            mixed_dir.join("song.ssc"),
            "#TITLE:Mixed;#ARTIST:Art;#OFFSET:0;#BPMS:0=180;#SCROLLS:0=1;\n#NOTEDATA:;#STEPSTYPE:dance-single;#DIFFICULTY:Challenge;#METER:15;#NOTES:\n1000\n0100\n0010\n0001\n;\n",
        )
        .unwrap();

        let db_path = cache_dir.join("cache.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE songs (
                ID INTEGER PRIMARY KEY,
                DIR TEXT,
                SONG_FILENAME TEXT,
                TITLE TEXT,
                ARTIST TEXT,
                CREDIT TEXT,
                BACKGROUND TEXT,
                DISPLAYBPM TEXT
            );
            CREATE TABLE steps (
                ID INTEGER PRIMARY KEY,
                SONGID INTEGER,
                STEPSTYPE INTEGER,
                DIFFICULTY INTEGER,
                METER INTEGER,
                DESCRIPTION TEXT,
                CREDIT TEXT,
                STEPFILENAME TEXT
            );
            INSERT INTO songs VALUES (1, '/Songs/PackA/PureSM/', '/Songs/PackA/PureSM/pure.sm', 'Pure', 'Artist1', 'Mapper1', 'bg.png', '190');
            INSERT INTO steps VALUES (10, 1, 0, 4, 18, '', '', '/Songs/PackA/PureSM/pure.sm');
            INSERT INTO songs VALUES (2, '/Songs/PackA/Mixed/', '/Songs/PackA/Mixed/song.ssc', 'Mixed', 'Art', 'Mapper2', '', '180');
            INSERT INTO steps VALUES (20, 2, 0, 4, 15, '', '', '/Songs/PackA/Mixed/song.ssc');",
        )
        .unwrap();
        drop(conn);

        let maps = scan_from_etterna_db(&songs, &db_path, &noop_channel()).unwrap();
        assert_eq!(maps.len(), 2);

        let pure = maps.iter().find(|m| m.title == "Pure").unwrap();
        assert_eq!(pure.pack_name.as_deref(), Some("PackA"));
        assert_eq!(pure.key_count, 4);
        assert_eq!(pure.min_bpm, 190.0);
        assert!(pure.map_path.ends_with("pure.sm"));

        // Mixed folder had identical .sm and .ssc -> replaced with .sm!
        let mixed = maps.iter().find(|m| m.title == "Mixed").unwrap();
        assert!(mixed.map_path.ends_with("song.sm"));

        let _ = fs::remove_dir_all(&tmp);
    }
}