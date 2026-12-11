// This Hiro's collab identity: an iroh secret key kept in
// `<app data>/collab/identity.key`. Its public key (the endpoint id) is the
// mapper's UID: the QUIC handshake proves it, so nobody can pose as another
// mapper. While this Hiro runs, the file stays open without sharing
// (Windows), so a second Hiro on the same computer gets a temporary identity
// instead of fighting over the same endpoint id.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use iroh::SecretKey;

const KEY_BYTES: usize = 32;

pub struct Identity {
    pub key: SecretKey,
    // False: a temporary identity (another Hiro holds the file, or it could
    // not be written); other mappers see a new person each run
    pub persistent: bool,
}

struct Loaded {
    key: SecretKey,
    persistent: bool,
    // Kept open for the life of the app (the lock on Windows)
    _file: Option<File>,
}

static IDENTITY: Mutex<Option<Loaded>> = Mutex::new(None);

fn slot() -> MutexGuard<'static, Option<Loaded>> {
    IDENTITY.lock().unwrap_or_else(|e| e.into_inner())
}

fn random_key() -> Result<SecretKey, String> {
    let mut bytes = [0u8; KEY_BYTES];
    getrandom::fill(&mut bytes).map_err(|e| format!("No randomness available: {e}"))?;
    Ok(SecretKey::from_bytes(&bytes))
}

fn open_exclusive(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // No sharing: another process cannot open the file while we hold it
        options.share_mode(0);
    }
    options.open(path)
}

// Reads the key in `file`, or writes a new one when it is empty or broken
fn read_or_create(file: &mut File) -> Result<SecretKey, String> {
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if let Ok(raw) = <[u8; KEY_BYTES]>::try_from(bytes.as_slice()) {
        return Ok(SecretKey::from_bytes(&raw));
    }
    let key = random_key()?;
    file.set_len(0).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    file.write_all(&key.to_bytes()).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    Ok(key)
}

fn load(path: &Path) -> Result<Loaded, String> {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    match open_exclusive(path) {
        Ok(mut file) => match read_or_create(&mut file) {
            Ok(key) => Ok(Loaded {
                key,
                persistent: true,
                _file: Some(file),
            }),
            Err(e) => {
                eprintln!("[collab] could not keep the identity ({e}); using a temporary one");
                temporary()
            }
        },
        Err(e) => {
            eprintln!("[collab] identity file busy or unreadable ({e}); using a temporary one");
            temporary()
        }
    }
}

fn temporary() -> Result<Loaded, String> {
    Ok(Loaded {
        key: random_key()?,
        persistent: false,
        _file: None,
    })
}

// The identity of this run, loaded (or created) on first use
pub fn identity(path: &Path) -> Result<Identity, String> {
    let mut slot = slot();
    if slot.is_none() {
        *slot = Some(load(path)?);
    }
    let loaded = slot.as_ref().ok_or("No collab identity")?;
    Ok(Identity {
        key: loaded.key.clone(),
        persistent: loaded.persistent,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_same_key_across_loads() {
        let dir = std::env::temp_dir().join("hiro_collab_identity_keep");
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("identity.key");
        let first = load(&path).unwrap();
        assert!(first.persistent);
        let id = first.key.public();
        drop(first);
        let second = load(&path).unwrap();
        assert!(second.persistent);
        assert_eq!(second.key.public(), id);
        drop(second);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replaces_a_broken_key_file() {
        let dir = std::env::temp_dir().join("hiro_collab_identity_broken");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("identity.key");
        fs::write(&path, b"short").unwrap();
        let loaded = load(&path).unwrap();
        assert!(loaded.persistent);
        drop(loaded);
        assert_eq!(fs::read(&path).unwrap().len(), KEY_BYTES);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_second_holder_gets_a_temporary_identity() {
        let dir = std::env::temp_dir().join("hiro_collab_identity_busy");
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("identity.key");
        let first = load(&path).unwrap();
        let second = load(&path).unwrap();
        assert!(first.persistent);
        assert!(!second.persistent);
        assert_ne!(first.key.public(), second.key.public());
        drop(first);
        drop(second);
        let _ = fs::remove_dir_all(&dir);
    }
}
