use crate::library::{RawScanProgress, ScannedOsuMap};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;

const DOTNET_EPOCH_TICKS: i64 = 621_355_968_000_000_000;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(60);

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    fn read_bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(n)
            .ok_or_else(|| "Unexpected EOF in osu!.db".to_string())?;
        if end > self.data.len() {
            return Err("Unexpected EOF in osu!.db".to_string());
        }
        let slice = &self.data[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn skip(&mut self, n: usize) -> Result<(), String> {
        self.read_bytes(n).map(|_| ())
    }

    fn read_u8(&mut self) -> Result<u8, String> {
        Ok(self.read_bytes(1)?[0])
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        let b = self.read_bytes(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_i32(&mut self) -> Result<i32, String> {
        let b = self.read_bytes(4)?;
        Ok(i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_i64(&mut self) -> Result<i64, String> {
        let b = self.read_bytes(8)?;
        Ok(i64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_f32(&mut self) -> Result<f32, String> {
        let b = self.read_bytes(4)?;
        Ok(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_uleb128(&mut self) -> Result<usize, String> {
        let mut result: usize = 0;
        let mut shift: u32 = 0;
        loop {
            let byte = self.read_u8()?;
            result |= ((byte & 0x7f) as usize) << shift;
            if (byte & 0x80) == 0 {
                return Ok(result);
            }
            shift += 7;
            if shift > 35 {
                return Err("Invalid ULEB128 in osu!.db".to_string());
            }
        }
    }

    fn read_str_bytes(&mut self) -> Result<&'a [u8], String> {
        match self.read_u8()? {
            0x00 => Ok(&[]),
            0x0b => {
                let len = self.read_uleb128()?;
                self.read_bytes(len)
            }
            other => Err(format!("Invalid string marker in osu!.db: {other:#x}")),
        }
    }

    fn skip_string(&mut self) -> Result<(), String> {
        self.read_str_bytes().map(|_| ())
    }
}

fn ticks_to_unix_ms(ticks: i64) -> u64 {
    if ticks <= DOTNET_EPOCH_TICKS {
        return 0;
    }
    ((ticks - DOTNET_EPOCH_TICKS) / 10_000) as u64
}

fn bpm_range_from_timing_slice(slice: &[u8]) -> (f64, f64) {
    let mut min_bpm = f64::INFINITY;
    let mut max_bpm = 0.0_f64;

    for chunk in slice.chunks_exact(17) {
        let uninherited = chunk[16] != 0;
        if !uninherited {
            continue;
        }
        let beat_len = f64::from_le_bytes([
            chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
        ]);
        if beat_len.is_finite() && beat_len > 0.0 {
            let bpm = 60000.0 / beat_len;
            if bpm.is_finite() && (1.0..=10000.0).contains(&bpm) {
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
    } else {
        (0.0, 0.0)
    }
}

// Looks for osu!.db next to the Songs folder (standard osu! stable layout).
pub fn find_osu_db(songs_root: &Path) -> Option<PathBuf> {
    if let Some(parent) = songs_root.parent() {
        let candidate = parent.join("osu!.db");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let direct = songs_root.join("osu!.db");
    if direct.is_file() {
        return Some(direct);
    }
    None
}

// The folder the paths of osu!.db are relative to
pub fn osu_songs_dir(songs_root: &Path, db_path: &Path) -> PathBuf {
    if db_path.parent() == Some(songs_root) && songs_root.join("Songs").is_dir() {
        songs_root.join("Songs")
    } else {
        songs_root.to_path_buf()
    }
}

pub struct OsuDbScan {
    pub maps: Vec<ScannedOsuMap>,
    // Songs folder the db's relative folder names point into
    pub songs_root: PathBuf,
    // Top-level set folders osu!.db does not describe reliably: changed on
    // disk after osu! last wrote the db (e.g. difficulties or rates created
    // in Hiro, deleted difficulties) or missing from the db. Their db entries
    // are left out of `maps`; the caller scans these folders on disk instead.
    pub stale_dirs: Vec<PathBuf>,
}

fn system_time_ms(t: SystemTime) -> Option<u64> {
    t.duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn top_dir_key(folder_norm: &str) -> String {
    folder_norm.split('/').next().unwrap_or("").to_lowercase()
}

// Parses osu!.db into ScannedOsuMap entries for osu!mania maps.
// Returns Err on any format mismatch so callers can fall back to .osu scanning.
pub fn scan_from_osu_db(
    songs_root: &Path,
    db_path: &Path,
    on_progress: &Channel<RawScanProgress>,
) -> Result<OsuDbScan, String> {
    let bytes = fs::read(db_path).map_err(|e| format!("Could not read osu!.db: {e}"))?;
    let mut r = Reader::new(&bytes);

    let osu_version = r.read_u32()?;
    let _folder_count = r.read_u32()?;
    r.skip(1)?; // account_unlocked
    r.skip(8)?; // date_unlocked
    r.skip_string()?; // player_name
    let num_beatmaps = r.read_u32()? as usize;

    let effective_root = osu_songs_dir(songs_root, db_path);

    let started = Instant::now();
    let mut existing_top_dirs: HashSet<String> = HashSet::new();
    let mut sample_disk_dir: Option<String> = None;
    // (lowercase name, path) of every top-level folder
    let mut disk_dirs: Vec<(String, PathBuf)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&effective_root) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if sample_disk_dir.is_none() {
                sample_disk_dir = Some(name.clone());
            }
            let key = name.to_lowercase();
            if entry.file_type().is_ok_and(|ft| ft.is_dir()) {
                disk_dirs.push((key.clone(), entry.path()));
            }
            existing_top_dirs.insert(key);
        }
    }
    // Top-level folders the db knows about, in any game mode
    let mut db_top_dirs: HashSet<String> = HashSet::new();

    let mut maps = Vec::new();
    let mut folders_seen: HashSet<String> = HashSet::new();
    let mut last_emit = Instant::now();
    let mut skipped_missing = 0usize;
    let mut first_missing_folder: Option<String> = None;

    for i in 0..num_beatmaps {
        if osu_version < 20191106 {
            let _entry_size = r.read_u32()?;
        }

        let artist_b = r.read_str_bytes()?;
        let artist_uni_b = r.read_str_bytes()?;
        let title_b = r.read_str_bytes()?;
        let title_uni_b = r.read_str_bytes()?;
        let mapper_b = r.read_str_bytes()?;
        let diff_b = r.read_str_bytes()?;
        r.skip_string()?; // audio_file
        r.skip_string()?; // md5_hash
        let osu_file_b = r.read_str_bytes()?;

        r.skip(1 + 2 + 2 + 2)?; // ranked_status + hitcircles + sliders + spinners
        let last_modified_ticks = r.read_i64()?;

        let cs = if osu_version < 20140609 {
            r.skip(1)?; // AR
            let cs_byte = r.read_u8()? as f32;
            r.skip(2)?; // HP, OD
            cs_byte
        } else {
            r.skip(4)?; // AR
            let cs_val = r.read_f32()?;
            r.skip(8)?; // HP, OD
            cs_val
        };

        r.skip(8)?; // slider_velocity

        // Star rating pairs (4 modes). Reads value type tag dynamically to support
        // both f64 (< 20250107) and f32 (>= 20250107) entries.
        if osu_version >= 20140609 {
            for _ in 0..4 {
                let count = r.read_i32()?;
                if count < 0 {
                    return Err("Negative star rating count in osu!.db".to_string());
                }
                for _ in 0..(count as usize) {
                    let key_tag = r.read_u8()?;
                    if key_tag != 0x08 {
                        return Err(format!("Unexpected SR key tag in osu!.db: {key_tag:#x}"));
                    }
                    r.skip(4)?; // mods
                    match r.read_u8()? {
                        0x0c => r.skip(4)?, // Single (f32)
                        0x0d => r.skip(8)?, // Double (f64)
                        other => {
                            return Err(format!(
                                "Unexpected SR value tag in osu!.db: {other:#x}"
                            ));
                        }
                    }
                }
            }
        }

        r.skip(4)?; // drain_time (s)
        let total_time_ms = r.read_i32()?; // total_time (ms)
        r.skip(4)?; // preview_time

        let tp_count = r.read_i32()?;
        if tp_count < 0 {
            return Err("Negative timing point count in osu!.db".to_string());
        }
        let tp_bytes = (tp_count as usize)
            .checked_mul(17)
            .ok_or_else(|| "Timing point size overflow".to_string())?;
        let tp_slice = r.read_bytes(tp_bytes)?;

        let _beatmap_id = r.read_i32()?;
        let raw_set_id = r.read_i32()?;
        let _thread_id = r.read_i32()?;
        r.skip(4)?; // grades (std, taiko, catch, mania)
        r.skip(2)?; // local_offset
        r.skip(4)?; // stack_leniency
        let mode = r.read_u8()?;
        r.skip_string()?; // song_source
        r.skip_string()?; // song_tags
        r.skip(2)?; // online_offset
        r.skip_string()?; // title_font
        r.skip(1 + 8 + 1)?; // is_unplayed, last_played, is_osz2
        let folder_b = r.read_str_bytes()?;
        {
            let raw_folder = String::from_utf8_lossy(folder_b);
            let folder_norm = raw_folder
                .trim()
                .trim_matches(|c| c == '/' || c == '\\')
                .replace('\\', "/");
            db_top_dirs.insert(top_dir_key(&folder_norm));
        }
        r.skip(8 + 5)?; // last_checked + 5 bool flags
        if osu_version < 20140609 {
            r.skip(2)?;
        }
        r.skip(4 + 1)?; // last_modification_time, mania_scroll_speed

        if mode == 3 {
            let rounded_cs = cs.round();
            if (1.0..=18.0).contains(&rounded_cs) {
                let raw_folder = String::from_utf8_lossy(folder_b);
                let folder_clean = raw_folder.trim().trim_matches(|c| c == '/' || c == '\\');
                let raw_file = String::from_utf8_lossy(osu_file_b);
                let file_clean = raw_file.trim().trim_matches(|c| c == '/' || c == '\\');

                if !folder_clean.is_empty() && !file_clean.is_empty() {
                    let folder_norm = folder_clean.replace('\\', "/");
                    let top_dir = folder_norm.split('/').next().unwrap_or("");
                    if !existing_top_dirs.contains(&top_dir.to_lowercase()) {
                        skipped_missing += 1;
                        if first_missing_folder.is_none() {
                            first_missing_folder = Some(folder_norm);
                        }
                        continue;
                    }

                    let full_path = effective_root.join(folder_clean).join(file_clean);
                    folders_seen.insert(folder_norm.clone());

                    let mut title = String::from_utf8_lossy(title_b).trim().to_string();
                    if title.is_empty() {
                        title = Path::new(file_clean)
                            .file_stem()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_else(|| "Untitled".to_string());
                    }

                    let folder_norm = folder_clean.replace('\\', "/");
                    let (min_bpm, max_bpm) = bpm_range_from_timing_slice(tp_slice);

                    maps.push(ScannedOsuMap {
                        map_path: full_path.to_string_lossy().to_string(),
                        folder_name: folder_norm,
                        title,
                        beatmapset_id: (raw_set_id > 0).then_some(raw_set_id),
                        title_unicode: String::from_utf8_lossy(title_uni_b).trim().to_string(),
                        artist: String::from_utf8_lossy(artist_b).trim().to_string(),
                        artist_unicode: String::from_utf8_lossy(artist_uni_b).trim().to_string(),
                        mapper: String::from_utf8_lossy(mapper_b).trim().to_string(),
                        diff_name: String::from_utf8_lossy(diff_b).trim().to_string(),
                        key_count: rounded_cs as u8,
                        min_bpm,
                        max_bpm,
                        length_ms: (total_time_ms > 0).then_some(total_time_ms as f64),
                        background_file: None,
                        modified_ms: ticks_to_unix_ms(last_modified_ticks),
                    });
                }
            }
        }

        if last_emit.elapsed() >= PROGRESS_INTERVAL {
            last_emit = Instant::now();
            let _ = on_progress.send(RawScanProgress {
                folders_scanned: folders_seen.len(),
                files_checked: i + 1,
                mania_found: maps.len(),
            });
        }
    }

    // Trailing field in osu!.db is user_permissions (4 bytes)
    if r.remaining() > 16 {
        return Err("Unexpected trailing bytes in osu!.db".to_string());
    }

    // If none of the sampled files exist under songs_root, this osu!.db belongs elsewhere
    if maps.is_empty() && skipped_missing > 0 {
        let db_sample = first_missing_folder.unwrap_or_default();
        let disk_sample = sample_disk_dir.unwrap_or_else(|| "(empty)".to_string());
        return Err(format!(
            "osu!.db entries do not match Songs folder (db: {db_sample} | disk: {disk_sample} | disk entries: {})",
            existing_top_dirs.len()
        ));
    }

    // osu! only rewrites osu!.db on its own schedule: folders changed after
    // that (or unknown to it) are scanned on disk by the caller. Without the
    // db's time nothing can be compared, so the db is trusted as before.
    let db_modified = fs::metadata(db_path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(system_time_ms);
    let mut stale_dirs: Vec<PathBuf> = Vec::new();
    if let Some(db_ms) = db_modified {
        let mania_top_dirs: HashSet<String> =
            maps.iter().map(|m| top_dir_key(&m.folder_name)).collect();
        let mut stale_keys: HashSet<String> = HashSet::new();
        for (key, path) in disk_dirs {
            let stale = if !db_top_dirs.contains(&key) {
                true
            } else if mania_top_dirs.contains(&key) {
                // The listing's folder times lag behind on NTFS, so the real
                // time is read, and only for mania sets (the only ones Hiro
                // can add or delete difficulties in)
                fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(system_time_ms)
                    .is_some_and(|modified| modified > db_ms)
            } else {
                false
            };
            if stale {
                stale_keys.insert(key);
                stale_dirs.push(path);
            }
        }
        if !stale_keys.is_empty() {
            maps.retain(|m| !stale_keys.contains(&top_dir_key(&m.folder_name)));
        }
    }

    eprintln!(
        "[hiro] osu!.db loaded {} mania maps in {} ms (skipped {} missing, {} folders to rescan)",
        maps.len(),
        started.elapsed().as_millis(),
        skipped_missing,
        stale_dirs.len()
    );

    let _ = on_progress.send(RawScanProgress {
        folders_scanned: folders_seen.len(),
        files_checked: num_beatmaps,
        mania_found: maps.len(),
    });

    Ok(OsuDbScan {
        maps,
        songs_root: effective_root,
        stale_dirs,
    })
}