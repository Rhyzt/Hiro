// Showcase mode stickers: a global library of images copied into Hiro's own
// data folder (<app data>/showcase/stickers), so they can be placed on any
// map and shown through the asset protocol.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

use crate::path_guard;

const STICKER_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp"];
const MAX_STICKER_BYTES: u64 = 20 * 1024 * 1024;

fn stickers_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(path_guard::app_data_root(app)?
        .join("showcase")
        .join("stickers"))
}

fn sticker_extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    STICKER_EXTENSIONS.contains(&ext.as_str()).then_some(ext)
}

// Lowercase ASCII letters, digits and dashes (at most 40)
fn sticker_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "sticker".to_string()
    } else {
        trimmed.to_string()
    }
}

// Only file names Hiro generates: slug, '_', digits, '.', extension
fn valid_sticker_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && stem
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && STICKER_EXTENSIONS.contains(&ext)
}

fn do_import_sticker(dir: &Path, src: &Path) -> Result<PathBuf, String> {
    let meta = fs::metadata(src).map_err(|_| "The selected image file does not exist.".to_string())?;
    if !meta.is_file() {
        return Err("The selected image file does not exist.".to_string());
    }
    if meta.len() > MAX_STICKER_BYTES {
        return Err("The image is too large for a sticker (limit 20 MB).".to_string());
    }
    let Some(ext) = sticker_extension(src) else {
        return Err("Select a .png, .jpg, .jpeg, .webp, .gif or .bmp image.".to_string());
    };
    fs::create_dir_all(dir).map_err(|e| format!("Could not prepare the stickers folder: {e}"))?;
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file_name = format!("{}_{stamp}.{ext}", sticker_slug(&stem));
    let dest = dir.join(&file_name);
    fs::copy(src, &dest).map_err(|e| format!("Could not copy the sticker image: {e}"))?;
    Ok(dest)
}

fn do_list_stickers(dir: &Path) -> Vec<String> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<String> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(valid_sticker_name)
        })
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    out.sort();
    out
}

// Copies an image into the sticker library; returns its full path
#[tauri::command]
pub async fn import_showcase_sticker(app: AppHandle, source_path: String) -> Result<String, String> {
    let dir = stickers_dir(&app)?;
    let gate = path_guard::PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        // Only images picked through the file dialog (or inside app data)
        gate.check(Path::new(&source_path))?;
        do_import_sticker(&dir, Path::new(&source_path)).map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Sticker import task failed: {e}"))?
}

// Full paths of every sticker in the library
#[tauri::command]
pub async fn list_showcase_stickers(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = stickers_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || Ok(do_list_stickers(&dir)))
        .await
        .map_err(|e| format!("List stickers task failed: {e}"))?
}

// Removes one sticker (by file name) from the library
#[tauri::command]
pub async fn delete_showcase_sticker(app: AppHandle, name: String) -> Result<(), String> {
    let dir = stickers_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_sticker_name(&name) {
            return Err("Invalid sticker name.".to_string());
        }
        let path = dir.join(&name);
        if path.is_file() {
            fs::remove_file(&path).map_err(|e| format!("Could not delete the sticker: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Delete sticker task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("hiro-stickers-{tag}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_accepts_generated_names() {
        assert!(valid_sticker_name("cat-face_1700000000000.png"));
        assert!(!valid_sticker_name("../evil.png"));
        assert!(!valid_sticker_name("a\\b.png"));
        assert!(!valid_sticker_name("Cat.png"));
        assert!(!valid_sticker_name("cat.exe"));
        assert!(!valid_sticker_name(".png"));
    }

    #[test]
    fn slugs_file_names() {
        assert_eq!(sticker_slug("My Cat (1)"), "my-cat-1");
        assert_eq!(sticker_slug("★★★"), "sticker");
    }

    #[test]
    fn imports_and_lists_images_only() {
        let src_dir = temp_dir("src");
        let lib_dir = temp_dir("lib");
        let image = src_dir.join("Happy Face.PNG");
        fs::write(&image, b"not really a png").unwrap();
        let text = src_dir.join("notes.txt");
        fs::write(&text, b"hi").unwrap();

        let copied = do_import_sticker(&lib_dir, &image).unwrap();
        let name = copied.file_name().unwrap().to_str().unwrap().to_string();
        assert!(name.starts_with("happy-face_") && name.ends_with(".png"));
        assert!(do_import_sticker(&lib_dir, &text).is_err());
        assert!(do_import_sticker(&lib_dir, &src_dir.join("missing.png")).is_err());

        let listed = do_list_stickers(&lib_dir);
        assert_eq!(listed.len(), 1);
        assert!(listed[0].ends_with(&name));

        let _ = fs::remove_dir_all(&src_dir);
        let _ = fs::remove_dir_all(&lib_dir);
    }
}
