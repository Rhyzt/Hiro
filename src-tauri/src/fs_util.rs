// Crash-safe file writes: the new content goes to a temporary file next to
// the target, is flushed to disk (`sync_all`), and only then renamed over the
// target. A crash or power loss leaves either the old file or the new one,
// never a truncated mix (without the flush, NTFS may keep the rename but
// lose the data, leaving a zero-length file).

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

// "<name>.hiro-tmp" next to `path` (same folder, so the rename is atomic)
pub fn temp_path_for(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    name.push(".hiro-tmp");
    path.with_file_name(name)
}

// Writes `bytes` to `path` and flushes them to disk before returning
pub fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

// Temp file + flush + rename; the temp file is removed on any failure
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = temp_path_for(path);
    let result = write_synced(&tmp, bytes).and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_atomically_and_leaves_no_temp_file() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("hiro_fs_util_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("skin.json");
        fs::write(&target, b"old").unwrap();

        write_atomic(&target, b"new").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert!(!temp_path_for(&target).exists());

        // A target inside a missing folder fails and leaves nothing behind
        let missing = dir.join("nope").join("skin.json");
        assert!(write_atomic(&missing, b"x").is_err());
        assert!(!temp_path_for(&missing).exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
