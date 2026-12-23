use serde::Serialize;
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use zip::ZipArchive;
use crate::path_guard;

// Hiro's own skins folder, resolved here instead of trusting a path from JS
fn hiro_skins_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(path_guard::app_data_root(app)?.join("skins"))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkinLaneColor {
    note: String,
    ln_body: String,
    ln_tail: String,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkinLaneSprites {
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ln_head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ln_body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ln_tail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key_down: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkinKeymodeConfig {
    key_count: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    sprites: Option<Vec<SkinLaneSprites>>,
    flip_upside_down: bool,
    ln_body_style: u8,
    #[serde(flatten)]
    ini_layout: SkinIniLayout,
}

// What a [Mania] section says about the stage; None when skin.ini has no value
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkinIniLayout {
    // One per column, in osu! units (480 px tall screen)
    #[serde(skip_serializing_if = "Option::is_none")]
    column_widths: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    judgement_line: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage_light: Option<SkinStageLight>,
}

// Light of a pressed key; no frames: the skin wants no light
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkinStageLight {
    frames: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fps: Option<u32>,
    // "#rrggbbaa", one per column
    #[serde(skip_serializing_if = "Option::is_none")]
    colors: Option<Vec<String>>,
    // How far below the hit position it starts, in osu! units
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<f64>,
    // 2 for @2x images
    #[serde(skip_serializing_if = "Option::is_none")]
    pixel_ratio: Option<u8>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkinPalette {
    lane1: SkinLaneColor,
    lane2: SkinLaneColor,
    lane_s: SkinLaneColor,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeSkinFile {
    version: u8,
    id: String,
    name: String,
    author: String,
    kind: &'static str,
    resolution: &'static str,
    source_format: &'static str,
    note_shape: &'static str,
    note_height_scale: f64,
    palette: SkinPalette,
    keymodes: BTreeMap<u8, SkinKeymodeConfig>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSkinResult {
    pub id: String,
    pub name: String,
    pub resolution: String,
    pub keymodes: Vec<u8>,
    pub asset_count: usize,
    pub skin_json: String,
}

#[derive(Default)]
struct ManiaSection {
    keys: u8,
    note_images: HashMap<usize, Vec<String>>,
    ln_heads: HashMap<usize, Vec<String>>,
    ln_bodies: HashMap<usize, Vec<String>>,
    ln_tails: HashMap<usize, Vec<String>>,
    key_images: HashMap<usize, Vec<String>>,
    key_down_images: HashMap<usize, Vec<String>>,
    flip_upside_down: bool,
    ln_body_style: u8,
    // As written in skin.ini: Keys may come later, so the count is not known
    column_widths: Option<Vec<f64>>,
    judgement_line: Option<bool>,
    light: LightIni,
}

#[derive(Default)]
struct LightIni {
    image: Option<String>,
    fps: Option<i32>,
    position: Option<f64>,
    hit_position: Option<f64>,
    // By column, from 1 as in skin.ini
    colors: HashMap<usize, String>,
}

impl LightIni {
    // The first section of a keymode wins, as in osu!
    fn merge(&mut self, later: LightIni) {
        self.image = self.image.take().or(later.image);
        self.fps = self.fps.or(later.fps);
        self.position = self.position.or(later.position);
        self.hit_position = self.hit_position.or(later.hit_position);
        for (column, color) in later.colors {
            self.colors.entry(column).or_insert(color);
        }
    }
}

// osu!'s width of the columns that ColumnWidth leaves out
const OSU_DEFAULT_COLUMN_WIDTH: f64 = 30.0;
const OSU_DEFAULT_LIGHT_POSITION: f64 = 413.0;
const OSU_DEFAULT_HIT_POSITION: f64 = 402.0;
const OSU_DEFAULT_LIGHT_FPS: i32 = 60;
const MAX_LIGHT_FRAMES: usize = 120;

impl ManiaSection {
    fn ini_layout(&self) -> SkinIniLayout {
        SkinIniLayout {
            column_widths: self.column_widths.as_ref().map(|widths| {
                (0..self.keys as usize)
                    .map(|i| widths.get(i).copied().unwrap_or(OSU_DEFAULT_COLUMN_WIDTH))
                    .collect()
            }),
            judgement_line: self.judgement_line,
            // Needs its images copied first (copy_stage_light)
            stage_light: None,
        }
    }

    fn has_explicit_images(&self) -> bool {
        !self.note_images.is_empty()
            || !self.ln_heads.is_empty()
            || !self.ln_bodies.is_empty()
            || !self.ln_tails.is_empty()
            || !self.key_images.is_empty()
            || !self.key_down_images.is_empty()
    }
}

#[derive(Default)]
struct ParsedSkinIni {
    name: String,
    author: String,
    mania: BTreeMap<u8, ManiaSection>,
}

enum SlotResolution {
    Found {
        sd: Option<String>,
        hd: Option<String>,
    },
    ExplicitBlank,
    Missing,
}

// Limits for skins coming from untrusted folders and .osk archives. Only
// skin.ini and the sprites it references are ever read, never every entry.
const MAX_SKIN_ENTRIES: usize = 20_000;
const MAX_SKIN_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_SKIN_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const SKIN_SPRITE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

enum SkinSource {
    Folder {
        root: PathBuf,
        files: HashMap<String, PathBuf>,
        used: Cell<u64>,
    },
    Zip {
        zip_path: PathBuf,
        entries: HashMap<String, String>,
        used: Cell<u64>,
    },
}

// Adds `bytes` to what this import already read, failing past the total limit
fn charge_skin_bytes(used: &Cell<u64>, bytes: u64) -> Result<(), String> {
    let total = used.get().saturating_add(bytes);
    if total > MAX_SKIN_TOTAL_BYTES {
        return Err("This skin is too large to import (over 512 MB of images).".to_string());
    }
    used.set(total);
    Ok(())
}

fn skin_file_too_large(name: &str) -> String {
    format!("Skin file \"{name}\" is too large (limit 32 MB).")
}

impl SkinSource {
    fn open(source_path: &Path) -> Result<Self, String> {
        if source_path.is_dir() {
            let mut files = HashMap::new();
            collect_dir_files(source_path, source_path, &mut files, 0);
            if files.len() > MAX_SKIN_ENTRIES {
                return Err("This skin folder has too many files to import.".to_string());
            }
            if let Some(prefix) = find_skin_ini_prefix(files.keys().map(|s| s.as_str())) {
                let mut rebased = HashMap::new();
                for (k, v) in files {
                    if let Some(rest) = k.strip_prefix(&prefix) {
                        rebased.insert(rest.to_string(), v);
                    }
                }
                return Ok(SkinSource::Folder {
                    root: source_path.to_path_buf(),
                    files: rebased,
                    used: Cell::new(0),
                });
            }
            return Ok(SkinSource::Folder {
                root: source_path.to_path_buf(),
                files,
                used: Cell::new(0),
            });
        }

        if source_path.is_file() {
            let ext = source_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if ext != "osk" && ext != "zip" {
                return Err(
                    "Select an osu! skin folder or a .osk/.zip skin archive.".to_string(),
                );
            }
            let file =
                File::open(source_path).map_err(|e| format!("Could not open .osk file: {e}"))?;
            let mut archive =
                ZipArchive::new(file).map_err(|e| format!("Invalid .osk archive: {e}"))?;
            if archive.len() > MAX_SKIN_ENTRIES {
                return Err("This .osk archive has too many files to import.".to_string());
            }
            let mut raw_entries = HashMap::new();
            for i in 0..archive.len() {
                if let Ok(entry) = archive.by_index(i) {
                    if entry.is_dir() {
                        continue;
                    }
                    let exact = entry.name().to_string();
                    let norm = normalize_rel_key(&exact);
                    if !norm.is_empty() {
                        raw_entries.insert(norm, exact);
                    }
                }
            }
            let entries = if let Some(prefix) =
                find_skin_ini_prefix(raw_entries.keys().map(|s| s.as_str()))
            {
                raw_entries
                    .into_iter()
                    .filter_map(|(k, v)| k.strip_prefix(&prefix).map(|r| (r.to_string(), v)))
                    .collect()
            } else {
                raw_entries
            };
            return Ok(SkinSource::Zip {
                zip_path: source_path.to_path_buf(),
                entries,
                used: Cell::new(0),
            });
        }

        Err("The selected skin path does not exist.".to_string())
    }

    fn contains(&self, norm_key: &str) -> bool {
        match self {
            SkinSource::Folder { files, .. } => files.contains_key(norm_key),
            SkinSource::Zip { entries, .. } => entries.contains_key(norm_key),
        }
    }

    fn read_bytes(&self, norm_key: &str) -> Result<Vec<u8>, String> {
        match self {
            SkinSource::Folder { files, used, .. } => {
                let path = files
                    .get(norm_key)
                    .ok_or_else(|| format!("Asset not found: {norm_key}"))?;
                let len = fs::metadata(path)
                    .map_err(|e| format!("Failed to read {norm_key}: {e}"))?
                    .len();
                if len > MAX_SKIN_FILE_BYTES {
                    return Err(skin_file_too_large(norm_key));
                }
                charge_skin_bytes(used, len)?;
                fs::read(path).map_err(|e| format!("Failed to read {norm_key}: {e}"))
            }
            SkinSource::Zip {
                zip_path,
                entries,
                used,
            } => {
                let exact = entries
                    .get(norm_key)
                    .ok_or_else(|| format!("Asset not found in .osk: {norm_key}"))?;
                let file = File::open(zip_path)
                    .map_err(|e| format!("Could not reopen .osk file: {e}"))?;
                let mut archive =
                    ZipArchive::new(file).map_err(|e| format!("Invalid .osk archive: {e}"))?;
                let mut entry = archive
                    .by_name(exact)
                    .map_err(|e| format!("Could not extract {exact}: {e}"))?;
                // The declared size can lie: read at most one byte past the limit
                if entry.size() > MAX_SKIN_FILE_BYTES {
                    return Err(skin_file_too_large(exact));
                }
                let mut buf = Vec::with_capacity(entry.size() as usize);
                (&mut entry)
                    .take(MAX_SKIN_FILE_BYTES + 1)
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("Could not read {exact}: {e}"))?;
                if buf.len() as u64 > MAX_SKIN_FILE_BYTES {
                    return Err(skin_file_too_large(exact));
                }
                charge_skin_bytes(used, buf.len() as u64)?;
                Ok(buf)
            }
        }
    }

    fn read_skin_ini(&self) -> Option<String> {
        let bytes = self.read_bytes("skin.ini").ok()?;
        Some(String::from_utf8_lossy(&bytes).to_string())
    }

    fn fallback_name(&self, source_path: &Path) -> String {
        match self {
            SkinSource::Folder { root, .. } => root
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Imported Skin")
                .to_string(),
            SkinSource::Zip { .. } => source_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Imported Skin")
                .to_string(),
        }
    }
}

fn normalize_rel_key(raw: &str) -> String {
    raw.trim()
        .trim_matches('"')
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_ascii_lowercase()
}

fn collect_dir_files(root: &Path, dir: &Path, out: &mut HashMap<String, PathBuf>, depth: u8) {
    if depth > 8 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        // One past the limit is enough for SkinSource::open to refuse it
        if out.len() > MAX_SKIN_ENTRIES {
            return;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_dir_files(root, &path, out, depth + 1);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                let key = normalize_rel_key(&rel.to_string_lossy());
                if !key.is_empty() {
                    out.insert(key, path);
                }
            }
        }
    }
}

fn find_skin_ini_prefix<'a>(keys: impl Iterator<Item = &'a str>) -> Option<String> {
    let mut best: Option<String> = None;
    for k in keys {
        if k == "skin.ini" {
            return None;
        }
        if let Some(prefix) = k.strip_suffix("/skin.ini") {
            let candidate = format!("{prefix}/");
            if best.as_ref().is_none_or(|b| candidate.len() < b.len()) {
                best = Some(candidate);
            }
        }
    }
    best
}

fn strip_ini_comment(line: &str) -> &str {
    if let Some(idx) = line.find("//") {
        line[..idx].trim()
    } else {
        line.trim()
    }
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    // `get` returns None when the cut falls inside a multi-byte character
    let head = s.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        s.get(prefix.len()..)
    } else {
        None
    }
}

fn parse_indexed_note_key(rest: &str, val: &str, sec: &mut ManiaSection) {
    if let Some(num_str) = rest.strip_suffix(['H', 'h']) {
        if let Ok(i) = num_str.parse::<usize>() {
            sec.ln_heads.entry(i).or_default().push(val.to_string());
        }
    } else if let Some(num_str) = rest.strip_suffix(['L', 'l']) {
        if let Ok(i) = num_str.parse::<usize>() {
            sec.ln_bodies.entry(i).or_default().push(val.to_string());
        }
    } else if let Some(num_str) = rest.strip_suffix(['T', 't']) {
        if let Ok(i) = num_str.parse::<usize>() {
            sec.ln_tails.entry(i).or_default().push(val.to_string());
        }
    } else if let Ok(i) = rest.parse::<usize>() {
        sec.note_images.entry(i).or_default().push(val.to_string());
    }
}

// "63,63,63,63"; osu! reads an entry that is not a number as zero
fn parse_column_widths(val: &str) -> Vec<f64> {
    val.split(',')
        .map(|entry| match entry.trim().parse::<f64>() {
            Ok(width) if width.is_finite() => width.max(0.0),
            _ => 0.0,
        })
        .collect()
}

// "255,212,0" or "255,212,0,120" as "#rrggbbaa"; osu! reads alpha 0 as opaque
fn parse_light_color(val: &str) -> Option<String> {
    let parts: Vec<u8> = val
        .split(',')
        .map(|p| p.trim().parse::<u8>().ok())
        .collect::<Option<_>>()?;
    let (r, g, b, a) = match parts[..] {
        [r, g, b] | [r, g, b, 0] => (r, g, b, 255),
        [r, g, b, a] => (r, g, b, a),
        _ => return None,
    };
    Some(format!("#{r:02x}{g:02x}{b:02x}{a:02x}"))
}

fn parse_finite(val: &str) -> Option<f64> {
    val.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn parse_skin_ini(text: &str) -> ParsedSkinIni {
    let mut parsed = ParsedSkinIni::default();
    let mut section = String::new();
    let mut current_mania: Option<ManiaSection> = None;

    let flush_mania = |cur: &mut Option<ManiaSection>, map: &mut BTreeMap<u8, ManiaSection>| {
        if let Some(sec) = cur.take() {
            if (1..=18).contains(&sec.keys) {
                if let Some(existing) = map.get_mut(&sec.keys) {
                    for (k, v) in sec.note_images {
                        existing.note_images.entry(k).or_default().extend(v);
                    }
                    for (k, v) in sec.ln_heads {
                        existing.ln_heads.entry(k).or_default().extend(v);
                    }
                    for (k, v) in sec.ln_bodies {
                        existing.ln_bodies.entry(k).or_default().extend(v);
                    }
                    for (k, v) in sec.ln_tails {
                        existing.ln_tails.entry(k).or_default().extend(v);
                    }
                    for (k, v) in sec.key_images {
                        existing.key_images.entry(k).or_default().extend(v);
                    }
                    for (k, v) in sec.key_down_images {
                        existing.key_down_images.entry(k).or_default().extend(v);
                    }
                    existing.flip_upside_down = sec.flip_upside_down;
                    existing.ln_body_style = sec.ln_body_style;
                    // The first section of a keymode wins, as in osu!
                    if existing.column_widths.is_none() {
                        existing.column_widths = sec.column_widths;
                    }
                    if existing.judgement_line.is_none() {
                        existing.judgement_line = sec.judgement_line;
                    }
                    existing.light.merge(sec.light);
                } else {
                    map.insert(sec.keys, sec);
                }
            }
        }
    };

    for (idx, raw_line) in text.lines().enumerate() {
        let mut line = raw_line;
        if idx == 0 {
            line = line.trim_start_matches('\u{feff}');
        }
        let clean = strip_ini_comment(line);
        if clean.is_empty() {
            continue;
        }

        if clean.starts_with('[') && clean.ends_with(']') {
            flush_mania(&mut current_mania, &mut parsed.mania);
            section = clean[1..clean.len() - 1].trim().to_ascii_lowercase();
            if section == "mania" {
                current_mania = Some(ManiaSection {
                    flip_upside_down: true,
                    ..ManiaSection::default()
                });
            }
            continue;
        }

        let Some((raw_key, raw_val)) = clean.split_once(':') else {
            continue;
        };
        let key = raw_key.trim();
        let val = raw_val.trim();
        if val.is_empty() {
            continue;
        }

        if section == "general" {
            if key.eq_ignore_ascii_case("Name") {
                parsed.name = val.to_string();
            } else if key.eq_ignore_ascii_case("Author") {
                parsed.author = val.to_string();
            }
        } else if section == "mania" {
            if let Some(sec) = current_mania.as_mut() {
                if key.eq_ignore_ascii_case("Keys") || key.eq_ignore_ascii_case("Key") {
                    if let Ok(k) = val.parse::<u8>() {
                        sec.keys = k;
                    }
                } else if key.eq_ignore_ascii_case("FlipWhenUpsideDown") {
                    sec.flip_upside_down = val != "0";
                } else if key.eq_ignore_ascii_case("NoteBodyStyle") {
                    if let Ok(style) = val.parse::<u8>() {
                        if style <= 2 {
                            sec.ln_body_style = style;
                        }
                    }
                } else if key.eq_ignore_ascii_case("ColumnWidth") {
                    sec.column_widths = Some(parse_column_widths(val));
                } else if key.eq_ignore_ascii_case("JudgementLine") {
                    sec.judgement_line = Some(val == "1");
                } else if key.eq_ignore_ascii_case("StageLight") {
                    sec.light.image = Some(val.to_string());
                } else if key.eq_ignore_ascii_case("LightFramePerSecond") {
                    sec.light.fps = val.parse().ok();
                } else if key.eq_ignore_ascii_case("LightPosition") {
                    sec.light.position = parse_finite(val);
                } else if key.eq_ignore_ascii_case("HitPosition") {
                    sec.light.hit_position = parse_finite(val);
                } else if let Some(rest) = strip_prefix_ci(key, "ColourLight") {
                    if let (Ok(column), Some(color)) = (rest.parse(), parse_light_color(val)) {
                        sec.light.colors.insert(column, color);
                    }
                } else if let Some(rest) = strip_prefix_ci(key, "NoteImage") {
                    parse_indexed_note_key(rest, val, sec);
                } else if let Some(rest) = strip_prefix_ci(key, "KeyImage") {
                    if let Some(num_str) = rest.strip_suffix(['D', 'd']) {
                        if let Ok(i) = num_str.parse::<usize>() {
                            sec.key_down_images
                                .entry(i)
                                .or_default()
                                .push(val.to_string());
                        }
                    } else if let Ok(i) = rest.parse::<usize>() {
                        sec.key_images.entry(i).or_default().push(val.to_string());
                    }
                }
            }
        }
    }

    flush_mania(&mut current_mania, &mut parsed.mania);
    parsed
}

fn default_lane_role_tag(key_count: u8, lane: usize) -> &'static str {
    let k = key_count as usize;
    if k % 2 == 1 && lane == k / 2 {
        return "S";
    }
    let dist = lane.min(k - 1 - lane);
    if dist % 2 == 0 { "1" } else { "2" }
}

fn strip_image_ext(stem: &str) -> &str {
    for ext in [".png", ".jpg", ".jpeg", ".webp"] {
        if stem.len() <= ext.len() {
            continue;
        }
        let cut = stem.len() - ext.len();
        // `get` returns None when `cut` falls inside a multi-byte character
        // (then the tail cannot be an ASCII extension anyway)
        if let (Some(head), Some(tail)) = (stem.get(..cut), stem.get(cut..)) {
            if tail.eq_ignore_ascii_case(ext) {
                return head;
            }
        }
    }
    stem
}

fn clean_stem(raw: &str) -> Option<String> {
    let norm = normalize_rel_key(raw);
    let stripped = strip_image_ext(&norm)
        .trim_end_matches("@2x")
        .trim_end_matches("@2X");
    if stripped.is_empty() || stripped.contains("..") || stripped.contains(':') {
        return None;
    }
    Some(stripped.to_string())
}

fn is_blank_token(stem: &str) -> bool {
    let file_part = stem.rsplit('/').next().unwrap_or(stem);
    matches!(file_part, "null" | "none" | "_blank" | "blank")
}

fn find_stem_variants(source: &SkinSource, raw_stem: &str) -> (Option<String>, Option<String>) {
    let Some(stem) = clean_stem(raw_stem) else {
        return (None, None);
    };

    let sd_candidates = [
        format!("{stem}.png"),
        format!("{stem}-0.png"),
        format!("{stem}0.png"),
        format!("{stem}.jpg"),
        format!("{stem}.jpeg"),
        format!("{stem}.webp"),
    ];
    let hd_candidates = [
        format!("{stem}@2x.png"),
        format!("{stem}-0@2x.png"),
        format!("{stem}0@2x.png"),
        format!("{stem}@2x.jpg"),
        format!("{stem}@2x.jpeg"),
        format!("{stem}@2x.webp"),
    ];

    let sd = sd_candidates.into_iter().find(|c| source.contains(c));
    let hd = hd_candidates.into_iter().find(|c| source.contains(c));
    (sd, hd)
}

// Resolves a slot from skin.ini candidates (first valid entry wins, matching osu!).
// Explicit blank tokens (`_blank`, `null`, `none`) stop resolution cleanly.
fn resolve_slot(
    source: &SkinSource,
    candidates: Option<&Vec<String>>,
    legacy_default: Option<&str>,
) -> SlotResolution {
    if let Some(list) = candidates {
        for raw in list.iter() {
            let Some(stem) = clean_stem(raw) else {
                continue;
            };
            if is_blank_token(&stem) {
                return SlotResolution::ExplicitBlank;
            }
            let (sd, hd) = find_stem_variants(source, &stem);
            if sd.is_some() || hd.is_some() {
                return SlotResolution::Found { sd, hd };
            }
        }
    }

    if let Some(stem) = legacy_default {
        let (sd, hd) = find_stem_variants(source, stem);
        if sd.is_some() || hd.is_some() {
            return SlotResolution::Found { sd, hd };
        }
    }
    SlotResolution::Missing
}

struct ResolvedLaneSlots {
    note: SlotResolution,
    ln_head: SlotResolution,
    ln_body: SlotResolution,
    ln_tail: SlotResolution,
    key: SlotResolution,
    key_down: SlotResolution,
}

fn resolve_lane_slots(
    source: &SkinSource,
    sec: &ManiaSection,
    lane: usize,
    allow_legacy_defaults: bool,
) -> ResolvedLaneSlots {
    let role = default_lane_role_tag(sec.keys, lane);
    let def_note = format!("mania-note{role}");
    let def_head = format!("mania-note{role}H");
    let def_body = format!("mania-note{role}L");
    let def_tail = format!("mania-note{role}T");
    let def_key = format!("mania-key{role}");
    let def_key_d = format!("mania-key{role}D");

    

    ResolvedLaneSlots {
        note: resolve_slot(
            source,
            sec.note_images.get(&lane),
            allow_legacy_defaults.then_some(def_note.as_str()),
        ),
        ln_head: resolve_slot(
            source,
            sec.ln_heads.get(&lane),
            allow_legacy_defaults.then_some(def_head.as_str()),
        ),
        ln_body: resolve_slot(
            source,
            sec.ln_bodies.get(&lane),
            allow_legacy_defaults.then_some(def_body.as_str()),
        ),
        ln_tail: resolve_slot(
            source,
            sec.ln_tails.get(&lane),
            allow_legacy_defaults.then_some(def_tail.as_str()),
        ),
        key: resolve_slot(
            source,
            sec.key_images.get(&lane),
            allow_legacy_defaults.then_some(def_key.as_str()),
        ),
        key_down: resolve_slot(
            source,
            sec.key_down_images.get(&lane),
            allow_legacy_defaults.then_some(def_key_d.as_str()),
        ),
    }
}

fn default_palette() -> SkinPalette {
    SkinPalette {
        lane1: SkinLaneColor {
            note: "#e6eaf5".to_string(),
            ln_body: "#8f9bb8".to_string(),
            ln_tail: "#ffffff".to_string(),
        },
        lane2: SkinLaneColor {
            note: "#4ea8de".to_string(),
            ln_body: "#2d6a94".to_string(),
            ln_tail: "#90e0ef".to_string(),
        },
        lane_s: SkinLaneColor {
            note: "#f4b942".to_string(),
            ln_body: "#9c7222".to_string(),
            ln_tail: "#ffd97d".to_string(),
        },
    }
}

fn sanitize_slug(raw: &str) -> String {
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
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "imported-skin".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_skin_id(skins_dir: &Path, base_slug: &str) -> String {
    if !skins_dir.join(base_slug).exists() {
        return base_slug.to_string();
    }
    for i in 2..=1000 {
        let candidate = format!("{base_slug}-{i}");
        if !skins_dir.join(&candidate).exists() {
            return candidate;
        }
    }
    format!("{base_slug}-copy")
}

fn validate_skin_id(skin_id: &str) -> Result<&str, String> {
    let trimmed = skin_id.trim();
    // Only the characters Hiro itself generates (sanitize_slug here and
    // sanitizeSkinId in core/skin.ts). A deny-list is not enough on Windows:
    // ". ." or "x." resolve to another folder (". ." is the skins folder
    // itself, so deleting that "skin" would delete every skin).
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid skin identifier.".to_string());
    }
    Ok(trimmed)
}

fn safe_relative_path(raw: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for seg in raw.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return None;
        }
        for comp in Path::new(seg).components() {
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

fn pick_variant_key(res: &SlotResolution, prefer_hd: bool) -> Option<&str> {
    match res {
        SlotResolution::Found { sd, hd } => {
            if prefer_hd {
                hd.as_deref().or(sd.as_deref())
            } else {
                sd.as_deref().or(hd.as_deref())
            }
        }
        SlotResolution::ExplicitBlank | SlotResolution::Missing => None,
    }
}

struct ResolvedLight {
    // Empty: the skin wants no light
    frames: Vec<SlotResolution>,
    fps: u32,
    colors: Option<Vec<String>>,
    offset: f64,
}

// The image itself, without the animation guesses of find_stem_variants
fn exact_image(source: &SkinSource, stem: &str) -> Option<SlotResolution> {
    let find = |suffix: &str| {
        SKIN_SPRITE_EXTENSIONS
            .iter()
            .map(|ext| format!("{stem}{suffix}.{ext}"))
            .find(|key| source.contains(key))
    };
    let (sd, hd) = (find(""), find("@2x"));
    (sd.is_some() || hd.is_some()).then_some(SlotResolution::Found { sd, hd })
}

// "name-0", "name-1"... when the skin animates it, else "name"
fn find_light_frames(source: &SkinSource, stem: &str) -> Vec<SlotResolution> {
    let animated: Vec<SlotResolution> = (0..MAX_LIGHT_FRAMES)
        .map_while(|i| exact_image(source, &format!("{stem}-{i}")))
        .collect();
    if !animated.is_empty() {
        return animated;
    }
    exact_image(source, stem).into_iter().collect()
}

// None: the skin says nothing about its light and has no image for it
fn resolve_stage_light(source: &SkinSource, sec: &ManiaSection) -> Option<ResolvedLight> {
    let ini = &sec.light;
    let frames = match &ini.image {
        Some(raw) => clean_stem(raw)
            .filter(|stem| !is_blank_token(stem))
            .map(|stem| find_light_frames(source, &stem))
            .unwrap_or_default(),
        None => {
            let frames = find_light_frames(source, "mania-stage-light");
            if frames.is_empty() {
                return None;
            }
            frames
        }
    };
    let fps = ini.fps.unwrap_or(OSU_DEFAULT_LIGHT_FPS);
    let hit_position = ini
        .hit_position
        .unwrap_or(OSU_DEFAULT_HIT_POSITION)
        .clamp(240.0, 480.0);
    Some(ResolvedLight {
        frames,
        fps: if fps > 0 { fps as u32 } else { 24 },
        colors: (!ini.colors.is_empty()).then(|| {
            (1..=sec.keys as usize)
                .map(|column| {
                    ini.colors
                        .get(&column)
                        .cloned()
                        .unwrap_or_else(|| "#ffffffff".to_string())
                })
                .collect()
        }),
        offset: ini.position.unwrap_or(OSU_DEFAULT_LIGHT_POSITION) - hit_position,
    })
}

// `copy` puts one source image in the skin folder and returns its path there
fn copy_stage_light(
    light: &ResolvedLight,
    prefer_hd: bool,
    copy: &mut dyn FnMut(&str) -> Result<Option<String>, String>,
) -> Result<SkinStageLight, String> {
    let keys: Vec<&str> = light
        .frames
        .iter()
        .filter_map(|frame| pick_variant_key(frame, prefer_hd))
        .collect();
    let Some(first) = keys.first() else {
        return Ok(SkinStageLight::default());
    };
    let pixel_ratio = if strip_image_ext(first).ends_with("@2x") {
        2
    } else {
        1
    };
    let mut frames = Vec::with_capacity(keys.len());
    for key in keys {
        frames.extend(copy(key)?);
    }
    Ok(SkinStageLight {
        frames,
        fps: Some(light.fps),
        colors: light.colors.clone(),
        offset: Some(light.offset),
        pixel_ratio: Some(pixel_ratio),
    })
}

type ResolvedSection = (
    bool,
    u8,
    SkinIniLayout,
    Option<ResolvedLight>,
    Vec<ResolvedLaneSlots>,
);

fn emit_variant(
    source: &SkinSource,
    skins_dir: &Path,
    base_name: &str,
    author: &str,
    resolved_sections: &BTreeMap<u8, ResolvedSection>,
    prefer_hd: bool,
    label_suffix: Option<&str>,
) -> Result<ImportedSkinResult, String> {
    let display_name = match label_suffix {
        Some(suf) => format!("{base_name} ({suf})"),
        None => base_name.to_string(),
    };
    let slug_base = match label_suffix {
        Some(suf) => sanitize_slug(&format!("{base_name}-{suf}")),
        None => sanitize_slug(base_name),
    };
    let skin_id = unique_skin_id(skins_dir, &slug_base);
    let dest_dir = skins_dir.join(&skin_id);
    let assets_dir = dest_dir.join("assets");
    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Could not create skin folder: {e}"))?;

    let build_result = (|| -> Result<ImportedSkinResult, String> {
        let mut copied_map: HashMap<String, String> = HashMap::new();
        let mut copy_idx: usize = 0;

        let mut copy_key = |src_key_opt: Option<&str>| -> Result<Option<String>, String> {
            let Some(src_key) = src_key_opt else {
                return Ok(None);
            };
            if let Some(existing) = copied_map.get(src_key) {
                return Ok(Some(existing.clone()));
            }

            let ext = Path::new(src_key)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase();
            // Only image extensions reach the skin folder; anything else is
            // treated like a missing sprite (native drawing is used instead)
            if !SKIN_SPRITE_EXTENSIONS.contains(&ext.as_str()) {
                return Ok(None);
            }
            let file_stem = Path::new(src_key)
                .file_stem()
                .and_then(|s| s.to_str())
                .map(sanitize_slug)
                .unwrap_or_else(|| "sprite".to_string());
            copy_idx += 1;
            let out_name = format!("{copy_idx:03}_{file_stem}.{ext}");
            let rel = format!("assets/{out_name}");

            let bytes = source.read_bytes(src_key)?;
            fs::write(assets_dir.join(&out_name), &bytes)
                .map_err(|e| format!("Could not write skin asset {out_name}: {e}"))?;
            copied_map.insert(src_key.to_string(), rel.clone());
            Ok(Some(rel))
        };

        let palette = default_palette();
        let mut keymodes: BTreeMap<u8, SkinKeymodeConfig> = BTreeMap::new();

        for (&k, (flip_upside_down, ln_body_style, ini_layout, light, lanes)) in resolved_sections {
            let mut sprites = Vec::with_capacity(k as usize);
            let mut has_note_sprite = false;

            for slot in lanes {
                let note = copy_key(pick_variant_key(&slot.note, prefer_hd))?;
                let ln_head = match slot.ln_head {
                    SlotResolution::ExplicitBlank => None,
                    _ => copy_key(pick_variant_key(&slot.ln_head, prefer_hd))?
                        .or_else(|| note.clone()),
                };
                let ln_body = copy_key(pick_variant_key(&slot.ln_body, prefer_hd))?;
                let ln_tail = match slot.ln_tail {
                    SlotResolution::ExplicitBlank => None,
                    SlotResolution::Missing => None,
                    SlotResolution::Found { .. } => {
                        copy_key(pick_variant_key(&slot.ln_tail, prefer_hd))?
                    }
                };
                let key = copy_key(pick_variant_key(&slot.key, prefer_hd))?;
                let key_down = copy_key(pick_variant_key(&slot.key_down, prefer_hd))?;

                if note.is_some() || ln_head.is_some() {
                    has_note_sprite = true;
                }

                sprites.push(SkinLaneSprites {
                    note,
                    ln_head,
                    ln_body,
                    ln_tail,
                    key,
                    key_down,
                });
            }

            if has_note_sprite {
                let stage_light = match light {
                    Some(light) => Some(copy_stage_light(light, prefer_hd, &mut |key| {
                        copy_key(Some(key))
                    })?),
                    None => None,
                };
                keymodes.insert(
                    k,
                    SkinKeymodeConfig {
                        key_count: k,
                        sprites: Some(sprites),
                        flip_upside_down: *flip_upside_down,
                        ln_body_style: *ln_body_style,
                        ini_layout: SkinIniLayout {
                            stage_light,
                            ..ini_layout.clone()
                        },
                    },
                );

                if let Some(first) = keymodes
                    .get(&k)
                    .and_then(|km| km.sprites.as_ref())
                    .and_then(|v| v.first())
                {
                    eprintln!(
                        "[hiro] skin \"{}\" ({}K, bodyStyle={}): note={:?} head={:?} body={:?} tail={:?}",
                        display_name,
                        k,
                        ln_body_style,
                        first.note,
                        first.ln_head,
                        first.ln_body,
                        first.ln_tail
                    );
                }
            }
        }

        if keymodes.is_empty() {
            return Err("No usable osu!mania note sprites were found in this skin.".to_string());
        }

        let keymode_list: Vec<u8> = keymodes.keys().copied().collect();
        let native_file = NativeSkinFile {
            version: 1,
            id: skin_id.clone(),
            name: display_name.clone(),
            author: author.to_string(),
            kind: "imported",
            resolution: if prefer_hd { "hd" } else { "sd" },
            source_format: "osu",
            note_shape: "bar",
            note_height_scale: 1.0,
            palette,
            keymodes,
        };

        let skin_json = serde_json::to_string_pretty(&native_file)
            .map_err(|e| format!("Failed to serialize skin.json: {e}"))?;
        fs::write(dest_dir.join("skin.json"), skin_json.as_bytes())
            .map_err(|e| format!("Failed to save skin.json: {e}"))?;

        Ok(ImportedSkinResult {
            id: skin_id.clone(),
            name: display_name,
            resolution: if prefer_hd {
                "hd".to_string()
            } else {
                "sd".to_string()
            },
            keymodes: keymode_list,
            asset_count: copied_map.len(),
            skin_json,
        })
    })();

    if build_result.is_err() {
        let _ = fs::remove_dir_all(&dest_dir);
    }
    build_result
}

fn do_import_osu_skin(
    source_path: &Path,
    skins_dir: &Path,
) -> Result<Vec<ImportedSkinResult>, String> {
    let source = SkinSource::open(source_path)?;
    let mut parsed = source
        .read_skin_ini()
        .map(|txt| parse_skin_ini(&txt))
        .unwrap_or_default();

    let base_name = if parsed.name.trim().is_empty() {
        source.fallback_name(source_path)
    } else {
        parsed.name.trim().to_string()
    };

    let any_explicit_section = parsed.mania.values().any(|s| s.has_explicit_images());

    // Legacy skin without explicit [Mania] note paths: try default mania-note* for 4K/7K
    if parsed.mania.is_empty() {
        let (sd1, hd1) = find_stem_variants(&source, "mania-note1");
        let (sd2, hd2) = find_stem_variants(&source, "mania-note2");
        if sd1.is_some() || hd1.is_some() || sd2.is_some() || hd2.is_some() {
            for k in [4u8, 7u8] {
                parsed.mania.insert(
                    k,
                    ManiaSection {
                        keys: k,
                        flip_upside_down: true,
                        ..ManiaSection::default()
                    },
                );
            }
        }
    }

    if parsed.mania.is_empty() {
        return Err(
            "No [Mania] sections or osu!mania note sprites were found in this skin.".to_string(),
        );
    }

    let mut resolved_sections: BTreeMap<u8, ResolvedSection> = BTreeMap::new();
    let mut both_variants_exist = false;
    let mut has_hd = false;

    for (&k, sec) in &parsed.mania {
        // Skip empty [Mania] stubs (like Keys: 1 or Keys: 9 with no NoteImage* lines)
        // when the skin defines explicit images in other keymodes.
        if any_explicit_section && !sec.has_explicit_images() {
            continue;
        }
        let allow_legacy = true;
        let mut lanes = Vec::with_capacity(k as usize);
        let mut section_has_notes = false;

        for lane in 0..(k as usize) {
            let slots = resolve_lane_slots(&source, sec, lane, allow_legacy);
            if matches!(slots.note, SlotResolution::Found { .. })
                || matches!(slots.ln_head, SlotResolution::Found { .. })
            {
                section_has_notes = true;
            }
            for res in [
                &slots.note,
                &slots.ln_head,
                &slots.ln_body,
                &slots.ln_tail,
                &slots.key,
                &slots.key_down,
            ] {
                if let SlotResolution::Found { sd, hd } = res {
                    if hd.is_some() {
                        has_hd = true;
                    }
                    if sd.is_some() && hd.is_some() {
                        both_variants_exist = true;
                    }
                }
            }
            lanes.push(slots);
        }

        if section_has_notes {
            resolved_sections.insert(
                k,
                (
                    sec.flip_upside_down,
                    sec.ln_body_style,
                    sec.ini_layout(),
                    resolve_stage_light(&source, sec),
                    lanes,
                ),
            );
        }
    }

    if resolved_sections.is_empty() {
        return Err("No usable osu!mania note sprites were found in this skin.".to_string());
    }

    fs::create_dir_all(skins_dir)
        .map_err(|e| format!("Could not prepare skins folder: {e}"))?;

    let mut emitted = Vec::new();
    if both_variants_exist {
        emitted.push(emit_variant(
            &source,
            skins_dir,
            &base_name,
            &parsed.author,
            &resolved_sections,
            false,
            Some("SD"),
        )?);
        emitted.push(emit_variant(
            &source,
            skins_dir,
            &base_name,
            &parsed.author,
            &resolved_sections,
            true,
            Some("@2x"),
        )?);
    } else if has_hd {
        emitted.push(emit_variant(
            &source,
            skins_dir,
            &base_name,
            &parsed.author,
            &resolved_sections,
            true,
            Some("@2x"),
        )?);
    } else {
        emitted.push(emit_variant(
            &source,
            skins_dir,
            &base_name,
            &parsed.author,
            &resolved_sections,
            false,
            None,
        )?);
    }

    Ok(emitted)
}

#[tauri::command]
pub async fn import_osu_skin(
    app: AppHandle,
    source_path: String,
) -> Result<Vec<ImportedSkinResult>, String> {
    let skins_dir = hiro_skins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        do_import_osu_skin(Path::new(&source_path), Path::new(&skins_dir))
    })
    .await
    .map_err(|e| format!("Skin import task failed: {e}"))?
}

fn do_read_skin_ini_layout(
    source_path: &Path,
    skin_dir: &Path,
    keymodes: &[u8],
    prefer_hd: bool,
) -> Result<BTreeMap<u8, SkinIniLayout>, String> {
    let source = SkinSource::open(source_path)?;
    let text = source
        .read_skin_ini()
        .ok_or_else(|| "No skin.ini was found in this skin.".to_string())?;

    let assets_dir = skin_dir.join("assets");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    // Keymodes usually share the same light images
    let mut copied: HashMap<String, String> = HashMap::new();
    let mut copy = |key: &str| -> Result<Option<String>, String> {
        if let Some(rel) = copied.get(key) {
            return Ok(Some(rel.clone()));
        }
        let ext = key.rsplit('.').next().unwrap_or("png");
        let file_name = format!("light-{stamp}-{:03}.{ext}", copied.len());
        let bytes = source.read_bytes(key)?;
        fs::create_dir_all(&assets_dir)
            .map_err(|e| format!("Could not prepare skin assets folder: {e}"))?;
        fs::write(assets_dir.join(&file_name), &bytes)
            .map_err(|e| format!("Could not write skin asset {file_name}: {e}"))?;
        let rel = format!("assets/{file_name}");
        copied.insert(key.to_string(), rel.clone());
        Ok(Some(rel))
    };

    let mut layouts = BTreeMap::new();
    for (&k, sec) in &parse_skin_ini(&text).mania {
        if !keymodes.contains(&k) {
            continue;
        }
        let mut layout = sec.ini_layout();
        if let Some(light) = resolve_stage_light(&source, sec) {
            layout.stage_light = Some(copy_stage_light(&light, prefer_hd, &mut copy)?);
        }
        if layout != SkinIniLayout::default() {
            layouts.insert(k, layout);
        }
    }
    Ok(layouts)
}

// Column widths, judgement line and key light of an osu! skin for `keymodes`,
// for a skin imported before Hiro kept them. Only the light images are copied
// into the skin; skin.json is left to the caller.
#[tauri::command]
pub async fn read_skin_ini_layout(
    app: AppHandle,
    source_path: String,
    skin_id: String,
    keymodes: Vec<u8>,
    prefer_hd: bool,
) -> Result<BTreeMap<u8, SkinIniLayout>, String> {
    let skins_dir = hiro_skins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let skin_dir = skins_dir.join(validate_skin_id(&skin_id)?);
        do_read_skin_ini_layout(Path::new(&source_path), &skin_dir, &keymodes, prefer_hd)
    })
    .await
    .map_err(|e| format!("Read skin.ini task failed: {e}"))?
}

#[tauri::command]
pub async fn import_skin_asset(
    app: AppHandle,
    skin_id: String,
    source_file: String,
    slot_hint: String,
) -> Result<String, String> {
    let skins_dir = hiro_skins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let safe_id = validate_skin_id(&skin_id)?;
        let src = Path::new(&source_file);
        if !src.is_file() {
            return Err("The selected image file does not exist.".to_string());
        }
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
            return Err("Select a .png, .jpg, .jpeg, or .webp image.".to_string());
        }

        let assets_dir = Path::new(&skins_dir).join(safe_id).join("assets");
        fs::create_dir_all(&assets_dir)
            .map_err(|e| format!("Could not prepare skin assets folder: {e}"))?;

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let hint = sanitize_slug(&slot_hint);
        let file_name = format!("{hint}_{stamp}.{ext}");
        fs::copy(src, assets_dir.join(&file_name))
            .map_err(|e| format!("Could not copy skin image: {e}"))?;

        Ok(format!("assets/{file_name}"))
    })
    .await
    .map_err(|e| format!("Import skin asset task failed: {e}"))?
}

#[tauri::command]
pub async fn list_native_skins(app: AppHandle) -> Result<Vec<String>, String> {
    let skins_dir = hiro_skins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&skins_dir);
        if !dir.is_dir() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        let rd = fs::read_dir(dir).map_err(|e| format!("Could not list skins folder: {e}"))?;
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let manifest = path.join("skin.json");
            if manifest.is_file() {
                if let Ok(text) = fs::read_to_string(&manifest) {
                    out.push(text);
                }
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("List skins task failed: {e}"))?
}

#[tauri::command]
pub async fn save_native_skin(
    app: AppHandle,
    skin_id: String,
    skin_json: String,
) -> Result<(), String> {
    let skins_dir = hiro_skins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let safe_id = validate_skin_id(&skin_id)?;
        let dir = Path::new(&skins_dir).join(safe_id);
        fs::create_dir_all(&dir).map_err(|e| format!("Could not create skin folder: {e}"))?;
        // Atomic: a crash mid-write must not wipe the user's skin
        crate::fs_util::write_atomic(&dir.join("skin.json"), skin_json.as_bytes())
            .map_err(|e| format!("Could not write skin.json: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Save skin task failed: {e}"))?
}

#[tauri::command]
pub async fn delete_native_skin(app: AppHandle, skin_id: String) -> Result<(), String> {
    let skins_dir = hiro_skins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let safe_id = validate_skin_id(&skin_id)?;
        let dir = Path::new(&skins_dir).join(safe_id);
        if dir.is_dir() {
            fs::remove_dir_all(&dir).map_err(|e| format!("Could not delete skin folder: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Delete skin task failed: {e}"))?
}

#[tauri::command]
pub async fn read_skin_asset(
    app: AppHandle,
    skin_id: String,
    asset_rel: String,
) -> tauri::ipc::Response {
    let skins_dir = hiro_skins_dir(&app).ok();
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Option<Vec<u8>> {
        let skins_dir = skins_dir?;
        let safe_id = validate_skin_id(&skin_id).ok()?;
        let rel = safe_relative_path(&asset_rel)?;
        let full = Path::new(&skins_dir).join(safe_id).join(rel);
        if full.is_file() {
            fs::read(full).ok()
        } else {
            None
        }
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default();

    tauri::ipc::Response::new(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    #[test]
    fn skin_ids_only_accept_generated_characters() {
        assert_eq!(validate_skin_id("my-skin_2"), Ok("my-skin_2"));
        // Surrounding spaces are trimmed, not rejected
        assert_eq!(validate_skin_id("  Arrow-HD  "), Ok("Arrow-HD"));
        // Ids Hiro generates itself stay valid
        assert!(validate_skin_id(&sanitize_slug("Some Skin! (HD)")).is_ok());
        // Windows resolves some of these to another folder (". ." = skins itself)
        for bad in ["", "   ", ".", "..", ". .", "skin.", "a/b", r"a\b", "c:x", "a b"] {
            assert!(validate_skin_id(bad).is_err(), "accepted {bad:?}");
        }
    }

    #[test]
    fn prefix_and_extension_helpers_tolerate_non_ascii() {
        assert_eq!(strip_prefix_ci("KeyImage0", "KeyImage"), Some("0"));
        assert_eq!(strip_prefix_ci("keyimage1D", "KeyImage"), Some("1D"));
        // The cut falls inside a multi-byte character: no match, no panic
        assert_eq!(strip_prefix_ci("aノート", "KeyImage"), None);
        assert_eq!(strip_prefix_ci("ノート", "Note"), None);
        assert_eq!(strip_image_ext("notes/white.PNG"), "notes/white");
        assert_eq!(strip_image_ext("ノーツ/白"), "ノーツ/白");
        assert_eq!(strip_image_ext("ノーツ/白.jpeg"), "ノーツ/白");
        assert_eq!(strip_image_ext("白白"), "白白");
    }

    fn temp_osk(tag: &str, write: impl FnOnce(&mut ZipWriter<File>)) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!("hiro_{tag}_{nanos}.osk"));
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        write(&mut zip);
        zip.finish().unwrap();
        path
    }

    fn ini_layout_of(text: &str, keys: u8) -> SkinIniLayout {
        parse_skin_ini(text).mania[&keys].ini_layout()
    }

    #[test]
    fn reads_column_widths_and_judgement_line() {
        let ini = "[Mania]\nKeys: 4\nColumnWidth: 63,63,63,63\nJudgementLine: 0\n\
                   [Mania]\nColumnWidth:45, 40,40.5,40,40,40,40,40 // scratch\nKeys: 8\nJudgementLine: 1\n\
                   [Mania]\nKeys: 7\nNoteBodyStyle: 1\n";
        let four = ini_layout_of(ini, 4);
        assert_eq!(four.column_widths, Some(vec![63.0; 4]));
        assert_eq!(four.judgement_line, Some(false));
        // ColumnWidth before Keys, and one width per column
        let eight = ini_layout_of(ini, 8);
        assert_eq!(
            eight.column_widths,
            Some(vec![45.0, 40.0, 40.5, 40.0, 40.0, 40.0, 40.0, 40.0])
        );
        assert_eq!(eight.judgement_line, Some(true));
        assert_eq!(ini_layout_of(ini, 7), SkinIniLayout::default());
    }

    #[test]
    fn reads_odd_column_widths_like_osu() {
        let widths = |val: &str| {
            ini_layout_of(&format!("[Mania]\nKeys: 4\nColumnWidth: {val}\n"), 4).column_widths
        };
        // Not a number: zero. Missing: osu!'s default. Too many: ignored.
        assert_eq!(widths("50,x,-5,NaN"), Some(vec![50.0, 0.0, 0.0, 0.0]));
        assert_eq!(widths("50,50"), Some(vec![50.0, 50.0, 30.0, 30.0]));
        assert_eq!(widths("50,50,50,50,90"), Some(vec![50.0; 4]));
        assert_eq!(widths(""), None);

        let repeated = "[Mania]\nKeys: 4\nColumnWidth: 60,60,60,60\nJudgementLine: 0\n\
                        [Mania]\nKeys: 4\nColumnWidth: 20,20,20,20\nJudgementLine: 1\n";
        let layout = ini_layout_of(repeated, 4);
        assert_eq!(layout.column_widths, Some(vec![60.0; 4]));
        assert_eq!(layout.judgement_line, Some(false));
    }

    #[test]
    fn keeps_the_ini_layout_in_both_imported_variants() {
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let path = temp_osk("osk_layout", |zip| {
            zip.start_file("skin.ini", opts).unwrap();
            zip.write_all(
                b"[General]\nName: Layout\n[Mania]\nKeys: 4\nColumnWidth: 63,63,63,63\nJudgementLine: 0\n",
            )
            .unwrap();
            for name in ["mania-note1.png", "mania-note1@2x.png"] {
                zip.start_file(name, opts).unwrap();
                zip.write_all(b"png").unwrap();
            }
        });
        let skins_dir = path.with_extension("skins");
        let imported = do_import_osu_skin(&path, &skins_dir).unwrap();
        assert_eq!(imported.len(), 2);
        for skin in &imported {
            let json: serde_json::Value = serde_json::from_str(&skin.skin_json).unwrap();
            let km = &json["keymodes"]["4"];
            assert_eq!(km["columnWidths"], serde_json::json!([63.0, 63.0, 63.0, 63.0]));
            assert_eq!(km["judgementLine"], serde_json::json!(false));
        }

        let read = do_read_skin_ini_layout(&path, &skins_dir.join("old"), &[4], false).unwrap();
        assert_eq!(read[&4].column_widths, Some(vec![63.0; 4]));
        // No light in the skin: Hiro keeps its own
        assert_eq!(read[&4].stage_light, None);
        let _ = fs::remove_dir_all(&skins_dir);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn reads_light_colors() {
        assert_eq!(parse_light_color("255,212,0"), Some("#ffd400ff".to_string()));
        assert_eq!(parse_light_color("255, 212, 0, 120"), Some("#ffd40078".to_string()));
        assert_eq!(parse_light_color("1,2,3,0"), Some("#010203ff".to_string()));
        assert_eq!(parse_light_color("1,2"), None);
        assert_eq!(parse_light_color("1,2,300"), None);
    }

    #[test]
    fn copies_the_stage_light_of_each_keymode() {
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let path = temp_osk("osk_light", |zip| {
            zip.start_file("skin.ini", opts).unwrap();
            zip.write_all(
                b"[General]\nName: Light\n\
                  [Mania]\nKeys: 4\nStageLight: Lights\\Beam\nLightFramePerSecond: 24\n\
                  LightPosition: 440\nHitPosition: 460\nColourLight1: 255,0,0,128\n\
                  [Mania]\nKeys: 5\nStageLight: _blank\n\
                  [Mania]\nKeys: 6\nStageLight: missing\n\
                  [Mania]\nKeys: 7\nLightFramePerSecond: 0\n",
            )
            .unwrap();
            for name in [
                "mania-note1.png",
                "mania-note1@2x.png",
                "mania-stage-light.png",
                "lights/beam.png",
                "lights/beam-0.png",
                "lights/beam-0@2x.png",
                "lights/beam-1.png",
                "lights/beam-1@2x.png",
                "lights/beam-3.png",
            ] {
                zip.start_file(name, opts).unwrap();
                zip.write_all(name.as_bytes()).unwrap();
            }
        });
        let skins_dir = path.with_extension("skins");
        let imported = do_import_osu_skin(&path, &skins_dir).unwrap();
        assert_eq!(imported.len(), 2);
        for skin in &imported {
            let json: serde_json::Value = serde_json::from_str(&skin.skin_json).unwrap();
            let light = |k: &str| json["keymodes"][k]["stageLight"].clone();
            let hd = skin.resolution == "hd";
            let four = light("4");
            // The animation wins over "beam" and stops at the first gap
            let frames = four["frames"].as_array().unwrap();
            assert_eq!(frames.len(), 2);
            for (i, frame) in frames.iter().enumerate() {
                let file = skins_dir.join(&skin.id).join(frame.as_str().unwrap());
                let suffix = if hd { "@2x" } else { "" };
                assert_eq!(
                    fs::read_to_string(file).unwrap(),
                    format!("lights/beam-{i}{suffix}.png")
                );
            }
            assert_eq!(four["fps"], serde_json::json!(24));
            assert_eq!(four["offset"], serde_json::json!(-20.0));
            assert_eq!(four["pixelRatio"], serde_json::json!(if hd { 2 } else { 1 }));
            assert_eq!(
                four["colors"],
                serde_json::json!(["#ff000080", "#ffffffff", "#ffffffff", "#ffffffff"])
            );
            assert_eq!(light("5"), serde_json::json!({ "frames": [] }));
            assert_eq!(light("6"), serde_json::json!({ "frames": [] }));
            let seven = light("7");
            assert_eq!(seven["frames"].as_array().unwrap().len(), 1);
            assert_eq!(seven["fps"], serde_json::json!(24));
            assert_eq!(seven["offset"], serde_json::json!(11.0));
            // Only an SD image: its own ratio, also in the @2x variant
            assert_eq!(seven["pixelRatio"], serde_json::json!(1));
        }

        let old_skin = skins_dir.join("old");
        let read = do_read_skin_ini_layout(&path, &old_skin, &[4, 5], true).unwrap();
        assert_eq!(read.keys().copied().collect::<Vec<_>>(), [4, 5]);
        assert_eq!(read[&5].stage_light, Some(SkinStageLight::default()));
        let four = read[&4].stage_light.as_ref().unwrap();
        assert_eq!(four.pixel_ratio, Some(2));
        assert_eq!(
            fs::read_to_string(old_skin.join(&four.frames[1])).unwrap(),
            "lights/beam-1@2x.png"
        );
        assert_eq!(fs::read_dir(old_skin.join("assets")).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&skins_dir);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn refuses_oversized_osk_entries() {
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let path = temp_osk("osk_big", |zip| {
            zip.start_file("skin.ini", opts).unwrap();
            zip.write_all(b"[General]\nName: Big\n").unwrap();
            zip.start_file("huge.png", opts).unwrap();
            let chunk = vec![0u8; 1024 * 1024];
            for _ in 0..=32 {
                zip.write_all(&chunk).unwrap();
            }
        });
        let source = SkinSource::open(&path).unwrap();
        assert!(source.read_skin_ini().is_some());
        let err = source.read_bytes("huge.png").unwrap_err();
        assert!(err.contains("too large"));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn refuses_osk_with_too_many_entries() {
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let path = temp_osk("osk_many", |zip| {
            for i in 0..=MAX_SKIN_ENTRIES {
                zip.start_file(format!("f{i}.png"), opts).unwrap();
            }
        });
        assert!(SkinSource::open(&path).is_err());
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn caps_the_total_bytes_read_per_import() {
        let used = Cell::new(0);
        assert!(charge_skin_bytes(&used, MAX_SKIN_TOTAL_BYTES - 10).is_ok());
        assert!(charge_skin_bytes(&used, 10).is_ok());
        assert!(charge_skin_bytes(&used, 1).is_err());
        assert_eq!(used.get(), MAX_SKIN_TOTAL_BYTES);
    }
}
