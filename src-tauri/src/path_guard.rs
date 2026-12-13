// Decides which filesystem locations Rust commands may touch on behalf of the
// frontend: Hiro's own data folder, plus whatever the user granted through a
// native file or folder dialog (Tauri's fs scope, persisted across runs).
// Paths sent from JavaScript are never trusted on their own.

use std::fs;
use std::path::{Component, Path, PathBuf, Prefix};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_fs::FsExt;

pub fn app_data_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve Hiro's data folder: {e}"))
}

pub struct PathGate {
    // Canonical folders that are always allowed (Hiro's data folder)
    roots: Vec<PathBuf>,
    fs_scope: Option<tauri::fs::Scope>,
}

impl PathGate {
    pub fn from_app<R: Runtime>(app: &AppHandle<R>) -> Self {
        let roots = app_data_root(app)
            .ok()
            .map(|p| canonical_or_self(&p))
            .into_iter()
            .collect();
        PathGate {
            roots,
            fs_scope: app.try_fs_scope(),
        }
    }

    #[cfg(test)]
    pub fn with_roots(roots: &[PathBuf]) -> Self {
        PathGate {
            roots: roots.iter().map(|p| canonical_or_self(p)).collect(),
            fs_scope: None,
        }
    }

    pub fn allows(&self, path: &Path) -> bool {
        if !is_plain_absolute(path) {
            return false;
        }
        // Network paths are only touched once a granted folder covers them
        // lexically: canonicalizing an arbitrary \\host\share would make
        // Windows authenticate against that host (leaking the NTLM hash)
        if is_network_path(path) && !self.lexically_granted(path) {
            return false;
        }
        let resolved = resolve_for_compare(path);
        if self.roots.iter().any(|root| resolved.starts_with(root)) {
            return true;
        }
        self.fs_scope
            .as_ref()
            .is_some_and(|scope| scope.is_allowed(path))
    }

    // Pure text match against the granted patterns (no disk or network
    // access), trying both the plain "\\host\share" and the verbatim
    // "\\?\UNC\host\share" spelling
    fn lexically_granted(&self, path: &Path) -> bool {
        let raw = path.to_string_lossy();
        let mut variants = vec![raw.to_string()];
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            variants.push(format!(r"\\{rest}"));
        } else if let Some(rest) = raw.strip_prefix(r"\\") {
            variants.push(format!(r"\\?\UNC\{rest}"));
        }
        // Hiro's own data folder may itself live on a network share
        if variants
            .iter()
            .any(|v| self.roots.iter().any(|root| Path::new(v).starts_with(root)))
        {
            return true;
        }
        let Some(scope) = self.fs_scope.as_ref() else {
            return false;
        };
        let patterns = scope.allowed_patterns();
        variants.iter().any(|v| {
            let candidate = Path::new(v);
            patterns.iter().any(|p| p.matches_path(candidate))
        })
    }

    pub fn check(&self, path: &Path) -> Result<(), String> {
        if self.allows(path) {
            Ok(())
        } else {
            Err(format!(
                "Hiro has no access to \"{}\". Choose it again through a file or folder dialog.",
                path.display()
            ))
        }
    }
}

// Windows device names (CON, NUL, COM1, ...): a file or folder named like
// one, in any case and with any extension, opens the device instead
pub fn is_windows_reserved_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or("").trim_end_matches(' ');
    let upper = stem.to_uppercase();
    if matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) {
        return true;
    }
    let mut chars = upper.chars();
    let prefix: String = chars.by_ref().take(3).collect();
    let rest: Vec<char> = chars.collect();
    (prefix == "COM" || prefix == "LPT")
        && rest.len() == 1
        && matches!(rest[0], '0'..='9' | '¹' | '²' | '³')
}

// Absolute path without "." or ".." segments (no traversal tricks)
pub fn is_plain_absolute(path: &Path) -> bool {
    path.is_absolute()
        && path
            .components()
            .all(|c| !matches!(c, Component::ParentDir | Component::CurDir))
}

// \\host\share\... or \\?\UNC\host\share\... (a remote machine)
pub fn is_network_path(path: &Path) -> bool {
    match path.components().next() {
        Some(Component::Prefix(prefix)) => {
            matches!(prefix.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..))
        }
        _ => {
            let raw = path.to_string_lossy();
            raw.starts_with(r"\\") && !raw.starts_with(r"\\?\") && !raw.starts_with(r"\\.\")
        }
    }
}

fn canonical_or_self(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

// Canonical path, or canonical parent + file name for a file not created yet
fn resolve_for_compare(path: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(path) {
        return canonical;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => canonical_or_self(parent).join(name),
        _ => path.to_path_buf(),
    }
}

// True for rooted, drive-letter or UNC references written inside a chart
// file (e.g. "C:\x.png", "\\server\share\x.png", "/etc/x"). Checked on the
// raw text so nothing reaches the disk (or the network) before rejection.
pub fn is_absolute_reference(raw: &str) -> bool {
    let s = raw.trim();
    let b = s.as_bytes();
    if s.starts_with('/') || s.starts_with('\\') {
        return true;
    }
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        return true;
    }
    let p = Path::new(s);
    p.is_absolute()
        || p
            .components()
            .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir))
}

// Joins `rel` onto `base`, resolving "." and ".." without touching the disk.
// Returns None for rooted parts or when ".." climbs above the filesystem root.
pub fn join_lexically(base: &Path, rel: &Path) -> Option<PathBuf> {
    let mut out = base.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return None;
                }
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(out)
}

// The asset protocol (used to stream videos) only allows Hiro's data folder
// by default. Library folders are re-allowed at startup, but only those the
// user already granted through a folder dialog; anything else is ignored.
// Returns how many folders were allowed. Off the main thread: is_dir() /
// canonicalize on an offline network drive or unplugged USB root can block
// for many seconds and would freeze the window at startup.
#[tauri::command]
pub async fn authorize_library_roots<R: Runtime>(
    app: AppHandle<R>,
    roots: Vec<String>,
) -> Result<usize, String> {
    let gate = PathGate::from_app(&app);
    let asset_scope = app.asset_protocol_scope();
    tauri::async_runtime::spawn_blocking(move || {
        let mut allowed = 0;
        for root in roots {
            let path = Path::new(&root);
            // Gate first: it refuses ungranted network paths without touching them
            if !gate.allows(path) || !path.is_dir() {
                continue;
            }
            if asset_scope.allow_directory(path, true).is_ok() {
                allowed += 1;
            }
        }
        allowed
    })
    .await
    .map_err(|e| format!("Authorize libraries task failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("hiro_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn allows_paths_inside_roots_only() {
        let root = make_temp_dir("gate_root");
        let other = make_temp_dir("gate_other");
        fs::write(root.join("a.txt"), b"x").unwrap();
        fs::write(other.join("b.txt"), b"x").unwrap();
        let gate = PathGate::with_roots(&[root.clone()]);

        assert!(gate.allows(&root.join("a.txt")));
        // A file that does not exist yet (export target) inside the root
        assert!(gate.allows(&root.join("new-export.osz")));
        assert!(!gate.allows(&other.join("b.txt")));
        // Traversal out of the root is rejected before any comparison
        assert!(!gate.allows(&root.join("..").join("x.txt")));
        assert!(!gate.allows(Path::new("relative.txt")));
        assert!(gate.check(&other.join("b.txt")).is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&other);
    }

    #[cfg(windows)]
    #[test]
    fn rejects_ungranted_network_paths_without_touching_them() {
        let root = make_temp_dir("gate_unc");
        let gate = PathGate::with_roots(&[root.clone()]);
        assert!(is_network_path(Path::new(r"\\attacker\share\x.png")));
        assert!(is_network_path(Path::new(r"\\?\UNC\attacker\share\x.png")));
        assert!(!is_network_path(Path::new(r"C:\maps\x.osu")));
        assert!(!is_network_path(Path::new(r"\\?\C:\maps\x.osu")));
        assert!(!gate.allows(Path::new(r"\\attacker\share\x.png")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_absolute_and_unc_references() {
        assert!(is_absolute_reference(r"\\server\share\bg.png"));
        assert!(is_absolute_reference("//server/share/bg.png"));
        assert!(is_absolute_reference(r"C:\Windows\bg.png"));
        assert!(is_absolute_reference("c:bg.png"));
        assert!(is_absolute_reference("/etc/passwd"));
        assert!(is_absolute_reference(r"\bg.png"));
        assert!(!is_absolute_reference("bg.png"));
        assert!(!is_absolute_reference("sub/bg.png"));
        assert!(!is_absolute_reference("../banner.png"));
    }

    #[test]
    fn joins_relative_paths_lexically() {
        let base = Path::new("songs").join("pack").join("song");
        assert_eq!(
            join_lexically(&base, Path::new("../banner.png")),
            Some(Path::new("songs").join("pack").join("banner.png"))
        );
        assert_eq!(
            join_lexically(&base, Path::new("./bg.png")),
            Some(base.join("bg.png"))
        );
        assert_eq!(join_lexically(Path::new("a"), Path::new("../../x")), None);
    }
}
