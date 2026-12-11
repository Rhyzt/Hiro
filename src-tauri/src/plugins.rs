use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const MAX_PLUGIN_BYTES: u64 = 2 * 1024 * 1024; // 2 MB

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredUserPlugin {
    pub file_name: String,
    pub path: String,
    pub code: String,
    pub modified_ms: u64,
}

fn plugins_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve appDataDir: {e}"))?;
    let dir = base.join("plugins");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create plugins folder: {e}"))?;
    Ok(dir)
}

// A bare "name.js" that stays inside the plugins folder when joined. Rejects
// separators, "..", and Windows drive-relative names like "C:x.js" (joining
// those replaces the base folder).
fn is_plain_plugin_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(['/', '\\', ':'])
        && !name.contains("..")
        && Path::new(name).file_name().and_then(|n| n.to_str()) == Some(name)
        && name.to_ascii_lowercase().ends_with(".js")
}

fn sanitize_js_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let stem = trimmed
        .strip_suffix(".js")
        .or_else(|| trimmed.strip_suffix(".JS"))
        .unwrap_or(trimmed);
    let mut out = String::with_capacity(stem.len());
    for ch in stem.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let clean = out.trim().trim_matches('.');
    let final_stem = if clean.is_empty() { "plugin" } else { clean };
    format!("{final_stem}.js")
}

fn unique_plugin_file(dir: &Path, safe_name: &str) -> Result<(String, PathBuf), String> {
    let first = dir.join(safe_name);
    if !first.exists() {
        return Ok((safe_name.to_string(), first));
    }
    let stem = safe_name.strip_suffix(".js").unwrap_or(safe_name);
    for i in 2..=1000 {
        let name = format!("{stem}-{i}.js");
        let candidate = dir.join(&name);
        if !candidate.exists() {
            return Ok((name, candidate));
        }
    }
    Err("Could not allocate a unique plugin file name.".to_string())
}

fn read_plugin_file(path: &Path, file_name: String) -> Result<StoredUserPlugin, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Could not stat plugin: {e}"))?;
    if meta.len() > MAX_PLUGIN_BYTES {
        return Err(format!(
            "Plugin \"{file_name}\" exceeds the 2 MB size limit."
        ));
    }
    let code = fs::read_to_string(path).map_err(|e| format!("Could not read plugin: {e}"))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(StoredUserPlugin {
        file_name,
        path: path.to_string_lossy().to_string(),
        code,
        modified_ms,
    })
}

#[tauri::command]
pub async fn list_user_plugins(app: AppHandle) -> Result<Vec<StoredUserPlugin>, String> {
    let dir = plugins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut plugins = Vec::new();
        let entries = fs::read_dir(&dir)
            .map_err(|e| format!("Could not read plugins directory: {e}"))?;

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext_ok = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("js"));
            if !ext_ok {
                continue;
            }
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if let Ok(loaded) = read_plugin_file(&path, name.to_string()) {
                    plugins.push(loaded);
                }
            }
        }

        plugins.sort_by(|a, b| {
            a.file_name
                .to_lowercase()
                .cmp(&b.file_name.to_lowercase())
        });
        Ok(plugins)
    })
    .await
    .map_err(|e| format!("List plugins task failed: {e}"))?
}

#[tauri::command]
pub async fn import_user_plugin(
    app: AppHandle,
    source_path: String,
) -> Result<StoredUserPlugin, String> {
    let dir = plugins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let src = Path::new(&source_path);
        if !src.is_file() {
            return Err("Selected plugin file does not exist.".to_string());
        }
        let ext_ok = src
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("js"));
        if !ext_ok {
            return Err("Only .js plugin files can be imported.".to_string());
        }
        let meta = fs::metadata(src).map_err(|e| format!("Could not read file info: {e}"))?;
        if meta.len() > MAX_PLUGIN_BYTES {
            return Err("Plugin file exceeds the 2 MB size limit.".to_string());
        }

        let raw_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("plugin.js");
        let safe_name = sanitize_js_name(raw_name);
        let (final_name, dest) = unique_plugin_file(&dir, &safe_name)?;
        fs::copy(src, &dest).map_err(|e| format!("Could not copy plugin: {e}"))?;
        read_plugin_file(&dest, final_name)
    })
    .await
    .map_err(|e| format!("Import plugin task failed: {e}"))?
}

#[tauri::command]
pub async fn delete_user_plugin(app: AppHandle, file_name: String) -> Result<(), String> {
    let dir = plugins_dir(&app)?;
    if !is_plain_plugin_file_name(&file_name) {
        return Err("Invalid plugin file name.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let target = dir.join(&file_name);
        if target.is_file() {
            fs::remove_file(&target)
                .map_err(|e| format!("Could not delete plugin \"{file_name}\": {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Delete plugin task failed: {e}"))?
}

const SAMPLE_PLUGIN_JS: &str = r#"// Sample Hiro user plugin (place .js files in Hiro's plugins folder)
// Supported kinds: "analysis" | "transform" | "new-difficulty" | "showcase"

module.exports = {
    id: "user.sample-note-stats",
    name: "Sample: Note & Column Summary",
    version: "1.0.0",
    author: "User",
    description: "Example custom analysis plugin that breaks down rice vs LN counts per column.",
    category: "analysis",
    kind: "analysis",
    params: [
        {
            key: "includeLns",
            label: "Include Long Notes",
            type: "boolean",
            default: true,
        },
    ],
    run(ctx, params) {
        const { chart } = ctx;
        const notes = params.includeLns
            ? chart.notes
            : chart.notes.filter((n) => n.type === "rice");

        const counts = new Array(chart.keyCount).fill(0);
        let lnCount = 0;
        for (const n of notes) {
            if (n.lane >= 0 && n.lane < chart.keyCount) counts[n.lane]++;
            if (n.type === "ln") lnCount++;
        }

        const riceCount = notes.length - lnCount;
        const lnPct = notes.length > 0 ? ((lnCount / notes.length) * 100).toFixed(1) : "0.0";

        return {
            type: "analysis",
            summary: `Analyzed ${notes.length} notes across ${chart.keyCount}K.`,
            blocks: [
                {
                    type: "metrics",
                    title: "Overview",
                    items: [
                        { label: "Total", value: String(notes.length), accent: "accent" },
                        { label: "Rice", value: String(riceCount) },
                        { label: "Long Notes", value: `${lnCount} (${lnPct}%)` },
                        { label: "Keymode", value: `${chart.keyCount}K` },
                    ],
                },
                {
                    type: "bars",
                    title: "Notes per column",
                    items: counts.map((count, lane) => ({
                        label: `K${lane + 1}`,
                        value: count,
                        valueLabel: String(count),
                    })),
                },
            ],
        };
    },
};
"#;

// Element for Showcase mode, using Hiro's difficulty calculators
const SAMPLE_SHOWCASE_PLUGIN_JS: &str = include_str!("samples/showcase-difficulty.js");

#[tauri::command]
pub async fn create_sample_plugin(
    app: AppHandle,
    showcase: bool,
) -> Result<StoredUserPlugin, String> {
    let dir = plugins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (name, code) = if showcase {
            ("sample-showcase-difficulty.js", SAMPLE_SHOWCASE_PLUGIN_JS)
        } else {
            ("sample-note-stats.js", SAMPLE_PLUGIN_JS)
        };
        let (final_name, dest) = unique_plugin_file(&dir, name)?;
        fs::write(&dest, code.as_bytes())
            .map_err(|e| format!("Could not write sample plugin: {e}"))?;
        read_plugin_file(&dest, final_name)
    })
    .await
    .map_err(|e| format!("Create sample plugin task failed: {e}"))?
}

#[tauri::command]
pub async fn open_plugins_dir(app: AppHandle) -> Result<(), String> {
    let dir = plugins_dir(&app)?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<String>)
        .map_err(|e| format!("Could not open plugins folder: {e}"))
}