// Map files shared in a collab session: the song, the background, the video
// and the hitsound samples the chart uses.
//
// The host lists them in a manifest (id, relative path, size, blake3 hash,
// kind). Guests download them by id (never by path) over extra QUIC streams
// of the same connection (transfer.rs) into a folder of their own session.
// Every file goes through a content-addressed cache, so joining the same map
// again, reconnecting or getting back a file the guest uploaded itself costs
// no transfer.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

const MB: u64 = 1024 * 1024;
// Mirrors of src/core/collab/assets.ts: keep both sides equal
pub const MAX_AUDIO_BYTES: u64 = 100 * MB;
pub const MAX_IMAGE_BYTES: u64 = 25 * MB;
pub const MAX_SAMPLE_BYTES: u64 = 10 * MB;
pub const MAX_VIDEO_BYTES: u64 = 1024 * MB;
pub const MAX_TOTAL_BYTES: u64 = 1536 * MB;
pub const MAX_PREVIEW_BYTES: usize = 256 * 1024;
pub const MAX_ASSET_PATH_CHARS: usize = 260;
pub const MAX_ASSETS: usize = 2000;
// Downloaded files kept for later sessions (oldest dropped first)
const CACHE_MAX_BYTES: u64 = 2048 * MB;
const HASH_CHUNK: usize = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetKind {
    Audio,
    Background,
    Video,
    Sample,
}

impl AssetKind {
    pub fn max_bytes(self) -> u64 {
        match self {
            AssetKind::Audio => MAX_AUDIO_BYTES,
            AssetKind::Background => MAX_IMAGE_BYTES,
            AssetKind::Video => MAX_VIDEO_BYTES,
            AssetKind::Sample => MAX_SAMPLE_BYTES,
        }
    }

    pub fn allows_extension(self, ext: &str) -> bool {
        let ext = ext.to_ascii_lowercase();
        match self {
            AssetKind::Audio | AssetKind::Sample => {
                matches!(ext.as_str(), "mp3" | "ogg" | "wav" | "flac" | "m4a" | "opus")
            }
            AssetKind::Background => {
                matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "bmp")
            }
            AssetKind::Video => {
                matches!(
                    ext.as_str(),
                    "mp4" | "webm" | "avi" | "flv" | "mkv" | "m4v" | "mov" | "mpg" | "mpeg"
                )
            }
        }
    }

    // Guests may only offer these to the host
    pub fn is_uploadable(self) -> bool {
        matches!(self, AssetKind::Background | AssetKind::Sample)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetEntry {
    pub id: u64,
    pub path: String,
    pub size: u64,
    pub hash: String,
    pub kind: AssetKind,
}

// A file the host frontend wants to share (relative to the map folder)
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetSpec {
    pub path: String,
    pub kind: AssetKind,
}

fn extension_of(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rfind('.') {
        Some(dot) if dot > 0 => &name[dot + 1..],
        _ => "",
    }
}

// "a/b.wav" with forward slashes; None for anything that could leave the
// folder it is joined to (absolute, "..", drive letters, empty segments)
pub fn clean_rel_path(raw: &str) -> Option<String> {
    if raw.contains('\0') || raw.chars().count() > MAX_ASSET_PATH_CHARS {
        return None;
    }
    let normalized = raw.trim().replace('\\', "/");
    if normalized.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') || seg.trim().is_empty() {
            return None;
        }
        // Windows drops trailing dots and spaces: "a." and "a" are one file
        if seg.ends_with('.') || seg.ends_with(' ') {
            return None;
        }
        // "CON.wav" would open a device, not a file
        if crate::path_guard::is_windows_reserved_name(seg) {
            return None;
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

// A plain file name (no folders), for uploads
pub fn clean_file_name(raw: &str) -> Option<String> {
    let clean = clean_rel_path(raw)?;
    if clean.contains('/') {
        return None;
    }
    Some(clean)
}

pub fn join_rel(base: &Path, rel: &str) -> PathBuf {
    let mut out = base.to_path_buf();
    for seg in rel.split('/') {
        out.push(seg);
    }
    out
}

pub fn is_valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

// What a guest accepts from the host before writing anything
pub fn is_valid_entry(entry: &AssetEntry) -> bool {
    clean_rel_path(&entry.path).as_deref() == Some(entry.path.as_str())
        && entry.size <= entry.kind.max_bytes()
        && is_valid_hash(&entry.hash)
        && entry.kind.allows_extension(extension_of(&entry.path))
}

// Size and blake3 hash (lowercase hex) of a file, read in chunks
pub fn hash_file(path: &Path) -> io::Result<(u64, String)> {
    let mut file = fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; HASH_CHUNK];
    let mut size: u64 = 0;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((size, hasher.finalize().to_hex().to_string()))
}

// --- Host manifest ---

#[derive(Debug, Clone)]
pub struct ScannedAsset {
    path: String,
    kind: AssetKind,
    size: u64,
    hash: String,
    modified: Option<SystemTime>,
}

#[derive(Debug, Default)]
pub struct AssetScan {
    pub found: Vec<ScannedAsset>,
    // Relative paths that could not be shared, with the reason
    pub skipped: Vec<String>,
}

// Hash already known for a file that did not change on disk
#[derive(Debug, Clone)]
pub struct KnownHash {
    size: u64,
    modified: Option<SystemTime>,
    hash: String,
}

// Reads the files of `specs` inside `map_dir` (canonical). Blocking: call it
// off the async runtime, without holding the manifest lock.
pub fn scan_assets(
    map_dir: &Path,
    specs: &[AssetSpec],
    known: &HashMap<String, KnownHash>,
) -> AssetScan {
    let mut scan = AssetScan::default();
    let mut seen: Vec<String> = Vec::new();
    for spec in specs.iter().take(MAX_ASSETS) {
        let Some(rel) = clean_rel_path(&spec.path) else {
            scan.skipped.push(format!("{} (invalid path)", spec.path));
            continue;
        };
        let key = rel.to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key.clone());
        if !spec.kind.allows_extension(extension_of(&rel)) {
            scan.skipped.push(format!("{rel} (unsupported file type)"));
            continue;
        }
        let full = join_rel(map_dir, &rel);
        // Only files inside the map folder, symlinks resolved
        let inside = fs::canonicalize(&full)
            .is_ok_and(|canon| canon.starts_with(map_dir) && canon.is_file());
        if !inside {
            scan.skipped.push(format!("{rel} (not found in the map folder)"));
            continue;
        }
        let Ok(meta) = fs::metadata(&full) else {
            scan.skipped.push(format!("{rel} (unreadable)"));
            continue;
        };
        let size = meta.len();
        if size > spec.kind.max_bytes() {
            scan.skipped.push(format!(
                "{rel} (larger than {} MB)",
                spec.kind.max_bytes() / MB
            ));
            continue;
        }
        let modified = meta.modified().ok();
        let hash = match known.get(&key) {
            Some(k) if k.size == size && k.modified == modified && modified.is_some() => {
                k.hash.clone()
            }
            _ => match hash_file(&full) {
                Ok((hashed_size, hash)) if hashed_size == size => hash,
                _ => {
                    scan.skipped.push(format!("{rel} (changed while reading)"));
                    continue;
                }
            },
        };
        scan.found.push(ScannedAsset {
            path: rel,
            kind: spec.kind,
            size,
            hash,
            modified,
        });
    }
    scan
}

pub struct HostManifest {
    map_dir: PathBuf,
    // Latest entry per path (lowercase key), in the order they were added
    entries: Vec<AssetEntry>,
    known: HashMap<String, KnownHash>,
    next_id: u64,
}

impl HostManifest {
    pub fn new(map_dir: &Path) -> Result<Self, String> {
        let canon = fs::canonicalize(map_dir)
            .map_err(|e| format!("Could not open the map folder: {e}"))?;
        if !canon.is_dir() {
            return Err("The map folder does not exist".to_string());
        }
        Ok(HostManifest {
            map_dir: canon,
            entries: Vec::new(),
            known: HashMap::new(),
            next_id: 1,
        })
    }

    pub fn map_dir(&self) -> &Path {
        &self.map_dir
    }

    pub fn known_hashes(&self) -> HashMap<String, KnownHash> {
        self.known.clone()
    }

    pub fn entries(&self) -> &[AssetEntry] {
        &self.entries
    }

    fn total_bytes_without(&self, key: &str) -> u64 {
        self.entries
            .iter()
            .filter(|e| e.path.to_lowercase() != key)
            .map(|e| e.size)
            .sum()
    }

    // Adds new files and replaces the ones whose content changed. Files no
    // longer listed stay shared: an Undo may bring their reference back.
    // Returns the entries guests have to learn about.
    pub fn merge(&mut self, scan: AssetScan) -> (Vec<AssetEntry>, Vec<String>) {
        let mut changed = Vec::new();
        let mut skipped = scan.skipped;
        for item in scan.found {
            let key = item.path.to_lowercase();
            self.known.insert(
                key.clone(),
                KnownHash {
                    size: item.size,
                    modified: item.modified,
                    hash: item.hash.clone(),
                },
            );
            let existing = self.entries.iter().position(|e| e.path.to_lowercase() == key);
            if let Some(i) = existing {
                let e = &self.entries[i];
                if e.hash == item.hash && e.size == item.size && e.kind == item.kind {
                    continue;
                }
            }
            if self.total_bytes_without(&key) + item.size > MAX_TOTAL_BYTES {
                skipped.push(format!(
                    "{} (the session is over {} MB of files)",
                    item.path,
                    MAX_TOTAL_BYTES / MB
                ));
                continue;
            }
            if existing.is_none() && self.entries.len() >= MAX_ASSETS {
                skipped.push(format!("{} (too many files)", item.path));
                continue;
            }
            let entry = AssetEntry {
                id: self.next_id,
                path: item.path,
                size: item.size,
                hash: item.hash,
                kind: item.kind,
            };
            self.next_id += 1;
            match existing {
                Some(i) => self.entries[i] = entry.clone(),
                None => self.entries.push(entry.clone()),
            }
            changed.push(entry);
        }
        (changed, skipped)
    }

    // The file on disk and its entry, for a guest's request
    pub fn file_for(&self, id: u64) -> Option<(PathBuf, AssetEntry)> {
        let entry = self.entries.iter().find(|e| e.id == id)?.clone();
        Some((join_rel(&self.map_dir, &entry.path), entry))
    }
}

// --- Folders and cache ---

pub struct CollabDirs {
    pub sessions: PathBuf,
    pub cache: PathBuf,
    pub incoming: PathBuf,
    // This Hiro's collab identity (identity.rs)
    pub identity: PathBuf,
}

pub fn collab_dirs(app_data: &Path) -> CollabDirs {
    let root = app_data.join("collab");
    CollabDirs {
        sessions: root.join("sessions"),
        cache: root.join("cache"),
        incoming: root.join("incoming"),
        identity: root.join("identity.key"),
    }
}

// Removes everything inside `dir` (the folder itself stays)
pub fn purge_dir_contents(dir: &Path) {
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        let _ = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
    }
}

pub fn cache_path(cache_dir: &Path, hash: &str) -> PathBuf {
    cache_dir.join(hash)
}

// A cached copy of `hash` with the expected size, marked as recently used
pub fn cached_file(cache_dir: &Path, hash: &str, size: u64) -> Option<PathBuf> {
    if !is_valid_hash(hash) {
        return None;
    }
    let path = cache_path(cache_dir, hash);
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() != size {
        return None;
    }
    if let Ok(file) = fs::OpenOptions::new().write(true).open(&path) {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(path)
}

// Puts a copy of `src` at `dst` (a hard link when possible), replacing
// what was there
pub fn place_file(src: &Path, dst: &Path) -> io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    if dst.exists() {
        fs::remove_file(dst)?;
    }
    if fs::hard_link(src, dst).is_err() {
        fs::copy(src, dst)?;
    }
    Ok(())
}

// Copies a local file into the cache under its hash (no-op when present)
pub fn store_in_cache(cache_dir: &Path, src: &Path, hash: &str, size: u64) -> io::Result<()> {
    if cached_file(cache_dir, hash, size).is_some() {
        return Ok(());
    }
    fs::create_dir_all(cache_dir)?;
    let dst = cache_path(cache_dir, hash);
    let part = dst.with_extension("part");
    fs::copy(src, &part)?;
    fs::rename(&part, &dst)
}

// Keeps the cache under its size limit, dropping the least recently used
pub fn prune_cache(cache_dir: &Path) {
    prune_cache_to(cache_dir, CACHE_MAX_BYTES);
}

fn prune_cache_to(cache_dir: &Path, max_bytes: u64) {
    let Ok(read) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        // Leftovers of a transfer that never finished
        if path.extension().is_some_and(|e| e == "part") {
            let _ = fs::remove_file(&path);
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((path, meta.len(), modified));
    }
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort_by_key(|f| f.2);
    for (path, size, _) in files {
        if total <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

pub fn new_folder_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| format!("No randomness available: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

// --- Save a copy (guest) ---

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCopy {
    pub folder_name: String,
    pub folder_path: String,
    pub map_path: String,
}

fn copy_tree(src: &Path, dst: &Path, depth: usize) -> io::Result<()> {
    if depth > 6 {
        return Ok(());
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)?.flatten() {
        let path = entry.path();
        let target = dst.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&path, &target, depth + 1)?;
        } else if kind.is_file() {
            fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

// A new map folder in `target_root` with every file downloaded in the
// session plus the chart file
pub fn save_session_copy(
    session_dir: &Path,
    target_root: &Path,
    folder_name: &str,
    map_file_name: &str,
    chart_text: &str,
) -> Result<SavedCopy, String> {
    if !session_dir.is_dir() {
        return Err("The files of that session are gone".to_string());
    }
    fs::create_dir_all(target_root)
        .map_err(|e| format!("Could not open the Hiro Workspace folder: {e}"))?;
    let base = crate::workspace::sanitize_folder_name(folder_name);
    let (name, folder) = crate::workspace::unique_dest_folder(target_root, &base)?;
    let result = (|| -> Result<PathBuf, String> {
        copy_tree(session_dir, &folder, 0)
            .map_err(|e| format!("Could not copy the map files: {e}"))?;
        let file_name = crate::workspace::sanitize_chart_file_name(map_file_name);
        let map_path = folder.join(&file_name);
        crate::fs_util::write_synced(&map_path, chart_text.as_bytes())
            .map_err(|e| format!("Could not write the chart file: {e}"))?;
        Ok(map_path)
    })();
    match result {
        Ok(map_path) => Ok(SavedCopy {
            folder_name: name,
            folder_path: folder.to_string_lossy().to_string(),
            map_path: map_path.to_string_lossy().to_string(),
        }),
        Err(e) => {
            let _ = fs::remove_dir_all(&folder);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hiro_collab_assets_{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn spec(path: &str, kind: AssetKind) -> AssetSpec {
        AssetSpec {
            path: path.to_string(),
            kind,
        }
    }

    #[test]
    fn cleans_relative_paths_and_refuses_escapes() {
        assert_eq!(clean_rel_path("a\\b.wav").as_deref(), Some("a/b.wav"));
        assert_eq!(clean_rel_path("./song.mp3").as_deref(), Some("song.mp3"));
        assert_eq!(clean_rel_path("Song..mp3").as_deref(), Some("Song..mp3"));
        for bad in [
            "",
            "/abs.mp3",
            "../up.mp3",
            "a/../../b.mp3",
            "C:/x.mp3",
            "c:x.mp3",
            "a\0b",
            "trail./x.mp3",
            "   ",
        ] {
            assert!(clean_rel_path(bad).is_none(), "accepted {bad:?}");
        }
        assert!(clean_file_name("a/b.png").is_none());
        assert_eq!(clean_file_name("b.png").as_deref(), Some("b.png"));
    }

    #[test]
    fn refuses_windows_device_names() {
        for bad in ["CON", "nul.txt", "Aux .png", "com1.wav", "LPT¹.mp3", "a/CON/b.wav", "conin$.ogg"] {
            assert!(clean_rel_path(bad).is_none(), "accepted {bad:?}");
        }
        for ok in ["CONSOLE.mp3", "com10.wav", "icon.png", "lpt.wav"] {
            assert_eq!(clean_rel_path(ok).as_deref(), Some(ok));
        }
        assert_eq!(crate::workspace::sanitize_folder_name("con"), "_con");
        assert_eq!(crate::workspace::sanitize_folder_name("Console"), "Console");
        assert_eq!(crate::workspace::sanitize_chart_file_name("NUL.osu"), "_NUL.osu");
    }

    #[test]
    fn validates_entries_from_the_host() {
        let good = AssetEntry {
            id: 1,
            path: "audio.mp3".to_string(),
            size: 10,
            hash: "a".repeat(64),
            kind: AssetKind::Audio,
        };
        assert!(is_valid_entry(&good));
        let mut bad = good.clone();
        bad.path = "../audio.mp3".to_string();
        assert!(!is_valid_entry(&bad));
        let mut bad = good.clone();
        bad.path = "audio.exe".to_string();
        assert!(!is_valid_entry(&bad));
        let mut bad = good.clone();
        bad.size = MAX_AUDIO_BYTES + 1;
        assert!(!is_valid_entry(&bad));
        let mut bad = good.clone();
        bad.hash = "A".repeat(64);
        assert!(!is_valid_entry(&bad));
    }

    #[test]
    fn manifest_lists_files_inside_the_folder_only() {
        let root = temp_dir("manifest");
        let map_dir = root.join("map");
        fs::create_dir_all(map_dir.join("sfx")).unwrap();
        fs::write(map_dir.join("audio.mp3"), b"song").unwrap();
        fs::write(map_dir.join("sfx/clap.wav"), b"clap").unwrap();
        fs::write(root.join("outside.png"), b"nope").unwrap();

        let mut manifest = HostManifest::new(&map_dir).unwrap();
        let scan = scan_assets(
            manifest.map_dir(),
            &[
                spec("audio.mp3", AssetKind::Audio),
                spec("sfx\\clap.wav", AssetKind::Sample),
                spec("SFX/clap.wav", AssetKind::Sample),
                spec("../outside.png", AssetKind::Background),
                spec("missing.png", AssetKind::Background),
                spec("audio.mp3", AssetKind::Background),
            ],
            &manifest.known_hashes(),
        );
        let (changed, skipped) = manifest.merge(scan);
        let paths: Vec<&str> = changed.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["audio.mp3", "sfx/clap.wav"]);
        assert_eq!(skipped.len(), 2, "{skipped:?}");
        assert_eq!(changed[0].hash, blake3::hash(b"song").to_hex().to_string());
        assert_eq!(changed[0].size, 4);

        // Unchanged files are not announced again; changed ones get a new id
        let scan = scan_assets(
            manifest.map_dir(),
            &[spec("audio.mp3", AssetKind::Audio)],
            &manifest.known_hashes(),
        );
        assert!(manifest.merge(scan).0.is_empty());
        fs::write(map_dir.join("audio.mp3"), b"new song").unwrap();
        let scan = scan_assets(
            manifest.map_dir(),
            &[spec("audio.mp3", AssetKind::Audio)],
            &HashMap::new(),
        );
        let (changed, _) = manifest.merge(scan);
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0].id, 3);
        assert_eq!(manifest.entries().len(), 2);
        let (path, entry) = manifest.file_for(3).unwrap();
        assert_eq!(entry.size, 8);
        assert!(path.ends_with("audio.mp3"));
        assert!(manifest.file_for(1).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn manifest_refuses_files_over_the_limits() {
        let root = temp_dir("limits");
        let big = fs::File::create(root.join("big.wav")).unwrap();
        big.set_len(MAX_SAMPLE_BYTES + 1).unwrap();
        drop(big);
        let mut manifest = HostManifest::new(&root).unwrap();
        let scan = scan_assets(
            manifest.map_dir(),
            &[spec("big.wav", AssetKind::Sample)],
            &manifest.known_hashes(),
        );
        let (changed, skipped) = manifest.merge(scan);
        assert!(changed.is_empty());
        assert_eq!(skipped.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cache_places_and_prunes_files() {
        let root = temp_dir("cache");
        let cache = root.join("cache");
        let src = root.join("bg.png");
        fs::write(&src, b"image").unwrap();
        let (size, hash) = hash_file(&src).unwrap();
        assert!(cached_file(&cache, &hash, size).is_none());
        store_in_cache(&cache, &src, &hash, size).unwrap();
        let cached = cached_file(&cache, &hash, size).unwrap();
        let dst = root.join("session/sub/bg.png");
        place_file(&cached, &dst).unwrap();
        place_file(&cached, &dst).unwrap();
        assert_eq!(fs::read(&dst).unwrap(), b"image");
        assert!(cached_file(&cache, &hash, size + 1).is_none());

        fs::write(cache.join("x.part"), b"partial").unwrap();
        prune_cache_to(&cache, 0);
        assert!(!cache.join("x.part").exists());
        assert!(cached_file(&cache, &hash, size).is_none());
        // The placed copy survives the cache
        assert_eq!(fs::read(&dst).unwrap(), b"image");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn saves_a_copy_of_the_session_folder() {
        let root = temp_dir("save_copy");
        let session = root.join("session");
        fs::create_dir_all(session.join("sfx")).unwrap();
        fs::write(session.join("audio.mp3"), b"song").unwrap();
        fs::write(session.join("sfx/clap.wav"), b"clap").unwrap();
        let target = root.join("workspace");
        let saved =
            save_session_copy(&session, &target, "Artist - Title", "map.osu", "osu file").unwrap();
        let folder = PathBuf::from(&saved.folder_path);
        assert_eq!(saved.folder_name, "Artist - Title");
        assert_eq!(fs::read(folder.join("sfx/clap.wav")).unwrap(), b"clap");
        assert_eq!(fs::read_to_string(&saved.map_path).unwrap(), "osu file");
        let again =
            save_session_copy(&session, &target, "Artist - Title", "map.osu", "osu file").unwrap();
        assert_eq!(again.folder_name, "Artist - Title (2)");
        let _ = fs::remove_dir_all(&root);
    }
}
