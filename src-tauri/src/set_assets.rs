// Which files of a song folder its charts use. Two features depend on it:
// copying one chart with its files, and moving the leftovers of a set to the
// Recycle Bin.
//
// References are read from the text of every chart (also the .osu of other
// game modes, which Hiro cannot open but which use files of the set). When in
// doubt a file counts as used, or is listed as doubtful: wrongly keeping a
// file costs disk space, wrongly offering one can cost the user a file.

use crate::library::{event_file_field, parse_msd_tags_fast, strip_yaml_comment, unquote_yaml};
use crate::path_guard::{self, PathGate};
use crate::workspace;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::AppHandle;

// A song folder never gets near this: more files mean it is something else
const MAX_FOLDER_FILES: usize = 20_000;
// Readmes and the like are only searched for file names
const MAX_SIDE_TEXT_BYTES: u64 = 4 * 1024 * 1024;

pub(crate) struct FolderFile {
    // Relative to the folder, as on disk
    pub segments: Vec<String>,
    pub path: PathBuf,
    pub size: u64,
    pub modified_ms: u64,
}

impl FolderFile {
    pub fn rel(&self) -> String {
        self.segments.join("/")
    }

    fn name(&self) -> &str {
        self.segments.last().map(String::as_str).unwrap_or("")
    }

    // The path written like normalize_ref does, to compare both
    fn key(&self) -> String {
        path_key(&self.segments)
    }

    pub fn ext(&self) -> String {
        workspace::ext_lower(self.name())
    }

    fn is_top_level(&self) -> bool {
        self.segments.len() == 1
    }
}

pub(crate) struct FolderListing {
    pub files: Vec<FolderFile>,
    // Symbolic links and junctions: never followed, copied or deleted
    pub links: Vec<String>,
}

// Every file under `dir`. Any folder or file that cannot be read is an error:
// both callers need the full list. `skip_song_folders` leaves out subfolders
// that hold charts of their own (a loose chart next to other songs).
pub(crate) fn list_folder(dir: &Path, skip_song_folders: bool) -> Result<FolderListing, String> {
    let mut listing = FolderListing {
        files: Vec::new(),
        links: Vec::new(),
    };
    list_into(dir, &[], skip_song_folders, &mut listing)?;
    listing.files.sort_by_key(|f| f.rel().to_lowercase());
    Ok(listing)
}

fn list_into(
    dir: &Path,
    prefix: &[String],
    skip_song_folders: bool,
    out: &mut FolderListing,
) -> Result<(), String> {
    let read_error = |path: &Path, e: std::io::Error| format!("Could not read \"{}\": {e}", path.display());
    for entry in fs::read_dir(dir).map_err(|e| read_error(dir, e))? {
        let entry = entry.map_err(|e| read_error(dir, e))?;
        let path = entry.path();
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| format!("\"{}\" has a name Hiro cannot read.", path.display()))?;
        let mut segments = prefix.to_vec();
        segments.push(name);
        let meta = fs::symlink_metadata(&path).map_err(|e| read_error(&path, e))?;
        if meta.file_type().is_symlink() {
            out.links.push(segments.join("/"));
        } else if meta.is_dir() {
            let mut sub = FolderListing {
                files: Vec::new(),
                links: Vec::new(),
            };
            list_into(&path, &segments, skip_song_folders, &mut sub)?;
            if skip_song_folders && sub.files.iter().any(|f| workspace::is_chart_ext(&f.ext())) {
                continue;
            }
            out.files.append(&mut sub.files);
            out.links.append(&mut sub.links);
        } else if meta.is_file() {
            out.files.push(FolderFile {
                segments,
                path,
                size: meta.len(),
                modified_ms: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0),
            });
        }
        if out.files.len() > MAX_FOLDER_FILES {
            return Err(format!(
                "\"{}\" has too many files to be a single song folder.",
                dir.display()
            ));
        }
    }
    Ok(())
}

// A file or folder name without the spaces around it: charts lose them when
// they are read. Windows also ignores spaces and dots at the end of a name.
fn clean_segment(seg: &str) -> &str {
    seg.trim_end_matches([' ', '.']).trim()
}

fn path_key(segments: &[String]) -> String {
    let cleaned: Vec<&str> = segments.iter().map(|s| clean_segment(s)).collect();
    cleaned.join("/").to_lowercase()
}

// Reference as written in a chart -> lowercase path relative to the folder.
// None for absolute paths and for ones that leave the folder.
fn normalize_ref(raw: &str) -> Option<String> {
    let cleaned = raw.trim().trim_matches('"').trim();
    if cleaned.is_empty() || path_guard::is_absolute_reference(cleaned) {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    let slashed = cleaned.replace('\\', "/");
    for seg in slashed.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(clean_segment(seg)),
        }
    }
    let joined = parts.join("/").to_lowercase();
    (!joined.is_empty()).then_some(joined)
}

// "sb/star.png" -> "sb/star"
fn without_ext(key: &str) -> &str {
    let name_start = key.rfind('/').map_or(0, |i| i + 1);
    match key[name_start..].rfind('.') {
        Some(dot) if dot > 0 => &key[..name_start + dot],
        _ => key,
    }
}

fn is_number(raw: &str) -> bool {
    raw.trim().parse::<f64>().is_ok()
}

#[derive(Default)]
struct References {
    // Everything a chart names (normalize_ref)
    names: HashSet<String>,
    // Frames of storyboard animations: ("sb/run", ".png") for sb/run0.png...
    animations: Vec<(String, String)>,
    // Images skin.ini names without extension or frame number
    skin_prefixes: Vec<String>,
    // The audio and images charts name first, to notice the ones not found
    audio: HashSet<String>,
    images: HashSet<String>,
    // Values of StepMania tags, lowercase
    sm_values: String,
    // Contents of scripts and of chart formats Hiro does not read, lowercase
    scripts: String,
    // Everything else worth searching for a file name, lowercase
    texts: String,
    // Sample indexes used by a timing line or a note (.osu)
    sample_indexes: HashSet<u32>,
    script_dirs: Vec<String>,
    has_osu: bool,
    has_stepmania: bool,
    // A StepMania chart without #MUSIC: the game takes the audio it finds
    sm_without_music: bool,
    // ... and without #BACKGROUND or #BANNER: it guesses among the images
    sm_without_images: bool,
    has_other_formats: bool,
    // A chart is not UTF-8: names in it may not match the ones on disk
    lossy: bool,
    // The same for skin.ini
    skin_lossy: bool,
}

impl References {
    fn add(&mut self, raw: &str) {
        if let Some(key) = normalize_ref(raw) {
            self.names.insert(key);
        }
    }

    // For fields that may hold anything: a plain number names no file
    fn add_field(&mut self, raw: &str) {
        if !is_number(raw) {
            self.add(raw);
        }
    }

    fn add_audio(&mut self, raw: &str) {
        self.add(raw);
        self.audio.extend(normalize_ref(raw));
    }

    fn add_image(&mut self, raw: &str) {
        self.add(raw);
        self.images.extend(normalize_ref(raw));
    }

    // .osu and .osb
    fn collect_osu(&mut self, text: &str) {
        let mut section = String::new();
        let mut variables: Vec<(String, String)> = Vec::new();
        for raw in text.lines() {
            let line = raw.trim_start_matches('\u{feff}').trim_end();
            let trimmed = line.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                section = trimmed.to_lowercase();
                continue;
            }
            match section.as_str() {
                "[hitobjects]" => {
                    self.collect_hit_object(trimmed);
                    continue;
                }
                "[timingpoints]" => {
                    if let Some(index) = trimmed.split(',').nth(4) {
                        self.sample_indexes.extend(index.trim().parse::<u32>().ok());
                    }
                    continue;
                }
                _ => {}
            }
            self.texts.push_str(&line.to_lowercase());
            self.texts.push('\n');
            if trimmed.is_empty() || trimmed.starts_with("//") {
                continue;
            }
            match section.as_str() {
                "[events]" => self.collect_event(line, &variables),
                "[variables]" => {
                    if let Some((name, value)) = trimmed.split_once('=') {
                        variables.push((name.to_string(), value.to_string()));
                        // "$sb" before "$s"
                        variables.sort_by_key(|(n, _)| std::cmp::Reverse(n.len()));
                    }
                }
                _ => {
                    if let Some((key, value)) = trimmed.split_once(':') {
                        if key.trim().eq_ignore_ascii_case("AudioFilename") {
                            self.add_audio(value);
                        }
                    }
                }
            }
        }
    }

    fn collect_event(&mut self, raw: &str, variables: &[(String, String)]) {
        // Indented lines are commands of the sprite above, without file names
        if raw.starts_with([' ', '_', '\t']) {
            return;
        }
        let mut line = raw.to_string();
        for (name, value) in variables {
            if line.contains(name.as_str()) {
                line = line.replace(name.as_str(), value);
            }
        }
        let mut fields = line.splitn(3, ',').map(str::trim);
        let kind = fields.next().unwrap_or("").to_lowercase();
        let second = fields.next().unwrap_or("");
        let file = fields.next().map(event_file_field).unwrap_or("");
        if kind == "0" && second == "0" {
            self.add_image(file);
        }

        let mut candidates: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
        candidates.extend(line.split(',').map(str::trim).filter(|f| !is_number(f)));
        for name in candidates {
            self.add(name);
            if kind == "animation" || kind == "6" {
                if let Some(key) = normalize_ref(name) {
                    let stem = without_ext(&key).to_string();
                    let ext = key[stem.len()..].to_string();
                    self.animations.push((stem, ext));
                }
            }
        }
    }

    // x,y,time,type,hitSound,...,normal:addition:index:volume:filename
    // (a hold note has its end time before "normal")
    fn collect_hit_object(&mut self, line: &str) {
        let Some((_, file)) = line.rsplit_once(':') else {
            return;
        };
        self.add_field(file);
        let mut fields = line.splitn(6, ',').skip(3);
        let kind: u32 = fields.next().and_then(|k| k.trim().parse().ok()).unwrap_or(0);
        let rest = fields.nth(1).unwrap_or("");
        let (sample, position) = if kind & 128 != 0 {
            (rest, 3)
        } else if kind & 1 != 0 {
            (rest, 2)
        } else {
            (rest.rsplit(',').next().unwrap_or(""), 2)
        };
        self.sample_indexes
            .extend(sample.split(':').nth(position).and_then(|i| i.trim().parse::<u32>().ok()));
    }

    // Err when a file name is written in a way this reader does not follow
    fn collect_qua(&mut self, text: &str) -> Result<(), String> {
        let mut skipping = false;
        for raw in text.lines() {
            let line = strip_yaml_comment(raw.trim_start_matches('\u{feff}'));
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !line.starts_with([' ', '\t', '-']) {
                let key = trimmed.split(':').next().unwrap_or("");
                skipping = matches!(key, "HitObjects" | "TimingPoints" | "SliderVelocities");
            }
            if skipping {
                continue;
            }
            self.texts.push_str(&trimmed.to_lowercase());
            self.texts.push('\n');
            let item = trimmed.trim_start_matches("- ");
            let Some((key, value)) = item.split_once(':') else {
                self.add_field(&unquote_yaml(item));
                continue;
            };
            let value = value.trim();
            let names_file = matches!(key, "AudioFile" | "BackgroundFile" | "BannerFile" | "Path");
            if names_file {
                let escaped = value.starts_with('"')
                    && value.replace("\\\\", "").replace("\\\"", "").contains('\\');
                let unfinished = value.len() > 1
                    && value.starts_with(['"', '\''])
                    && !value.ends_with(&value[..1]);
                if escaped || unfinished || value.starts_with(['>', '|', '&', '*', '!']) {
                    return Err(format!("its {key} is written in a way Hiro cannot read"));
                }
            }
            let name = unquote_yaml(value);
            match key {
                "AudioFile" => self.add_audio(&name),
                "BackgroundFile" => self.add_image(&name),
                "BannerFile" | "Path" => self.add(&name),
                _ => self.add_field(&name),
            }
        }
        Ok(())
    }

    fn collect_stepmania(&mut self, text: &str, is_ssc: bool) {
        self.has_stepmania = true;
        let (mut music, mut background, mut banner) = (false, false, false);
        for (key, value) in parse_msd_tags_fast(text, is_ssc, false) {
            let named = !value.trim().is_empty();
            match key.as_str() {
                "MUSIC" => {
                    music |= named;
                    self.add_audio(&value);
                }
                "BACKGROUND" => {
                    background |= named;
                    self.add_image(&value);
                }
                "BANNER" => {
                    banner |= named;
                    self.add_image(&value);
                }
                _ => {}
            }
            // #BGCHANGES: beat=file=rate=...,beat=file=... The whole value is
            // searched too, for names holding one of the separators.
            for piece in value.split([',', '=', ':', '\n']) {
                self.add_field(piece);
            }
            // The fields that name a file or folder may hold a number ("1/")
            if key.contains("CHANGES") {
                for change in value.split(',') {
                    let fields: Vec<&str> = change.split('=').collect();
                    for index in [1, 7] {
                        if let Some(name) = fields.get(index) {
                            self.add(name);
                        }
                    }
                }
            }
            self.sm_values.push_str(&value.to_lowercase());
            self.sm_values.push('\n');
        }
        self.sm_without_music |= !music;
        self.sm_without_images |= !background || !banner;
    }

    // Values of the keys that name images ("HitCirclePrefix: fonts/hc",
    // "NoteImage0: notes/left"). Numbers too: an image can be called "1", and
    // the ones that are sizes only keep files with that name.
    fn collect_skin_ini(&mut self, text: &str) {
        for line in text.lines() {
            let line = line.split("//").next().unwrap_or("");
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            if matches!(
                key.trim().to_ascii_lowercase().as_str(),
                "name" | "author" | "version"
            ) {
                continue;
            }
            self.skin_prefixes.extend(normalize_ref(value));
        }
    }

    fn names_file(&self, file: &FolderFile) -> bool {
        let key = file.key();
        let stem = without_ext(&key);
        // The file itself, without its extension, or a folder it is in
        if self.names.contains(&key) || self.names.contains(stem) {
            return true;
        }
        if key
            .match_indices('/')
            .any(|(i, _)| self.names.contains(&key[..i]))
        {
            return true;
        }
        if self.animations.iter().any(|(base, ext)| {
            key.strip_prefix(base.as_str())
                .and_then(|rest| rest.strip_suffix(ext.as_str()))
                .is_some_and(|frame| frame.bytes().all(|b| b.is_ascii_digit()))
        }) {
            return true;
        }
        self.skin_prefixes.iter().any(|prefix| {
            key.strip_prefix(prefix.as_str()).is_some_and(|rest| {
                rest.is_empty() || rest.starts_with(|c: char| matches!(c, '.' | '-' | '@') || c.is_ascii_digit())
            })
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Doubt {
    Mentioned,
    SampleIndex,
    FoundByName,
    OtherExtension,
    Script,
    UnreadableSkin,
    BrokenReference,
    UnknownType,
}

impl Doubt {
    fn text(self) -> &'static str {
        match self {
            Doubt::Mentioned => "Its name appears in another file of the set",
            Doubt::SampleIndex => "Hitsound with a sample number no line or note uses",
            Doubt::FoundByName => "StepMania can pick it up without a chart naming it",
            Doubt::OtherExtension => "A chart uses a file with the same name and another extension",
            Doubt::Script => "A script or another chart format in the set may use it",
            Doubt::UnreadableSkin => "The skin.ini of the set is not valid UTF-8 and may use it",
            Doubt::BrokenReference => "A chart names a file that is missing: this may be it",
            Doubt::UnknownType => "Not an audio, image or video file",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Verdict {
    // Charts, storyboards, scripts and skin.ini: what other files are judged by
    Source,
    Used,
    Doubtful(Doubt),
    Unused,
}

fn is_other_chart_ext(ext: &str) -> bool {
    matches!(
        ext,
        "dwi" | "sma" | "bms" | "bme" | "bml" | "pms" | "bmson" | "ksf" | "mc" | "ojn" | "ojm"
    )
}

fn is_script(file: &FolderFile) -> bool {
    match file.ext().as_str() {
        "lua" | "xml" | "actor" | "redir" | "sprite" | "model" | "frag" | "vert" | "fsh" | "glsl" => true,
        // BGAnimation.ini; a skin.ini at the top is the osu! skin of the set
        "ini" => !file.is_top_level() && !file.name().eq_ignore_ascii_case("desktop.ini"),
        _ => false,
    }
}

fn is_skin_ini(file: &FolderFile) -> bool {
    file.is_top_level() && file.name().eq_ignore_ascii_case("skin.ini")
}

// "soft-hitclap3" -> 3 (no number is index 1)
fn standard_sample_index(stem: &str) -> Option<u32> {
    let rest = stem.strip_prefix("taiko-").unwrap_or(stem);
    let (set, sound) = rest.split_once('-')?;
    if !matches!(set, "normal" | "soft" | "drum") {
        return None;
    }
    let name = sound.trim_end_matches(|c: char| c.is_ascii_digit());
    if !matches!(
        name,
        "hitnormal"
            | "hitwhistle"
            | "hitfinish"
            | "hitclap"
            | "slidertick"
            | "sliderslide"
            | "sliderwhistle"
    ) {
        return None;
    }
    let digits = &sound[name.len()..];
    if digits.is_empty() {
        Some(1)
    } else {
        digits.parse().ok()
    }
}

// Skin images and sounds osu! takes from the folder of the map
fn is_skin_element(stem: &str) -> bool {
    let base = stem.strip_suffix("@2x").unwrap_or(stem);
    // "hit300-0", "menu-back-12": frames of an animation
    let base = match base.rsplit_once('-') {
        Some((head, frame)) if !frame.is_empty() && frame.bytes().all(|b| b.is_ascii_digit()) => head,
        _ => base,
    };
    const PREFIXES: &[&str] = &[
        "mania-", "taiko-", "taikohit", "taikobigcircle", "fruit-", "pippidon", "spinner",
        "scorebar-", "score-", "scoreentry", "pause-", "inputoverlay-", "ranking-", "selection-",
        "menu-", "button-", "mode-", "nightcore-", "click-", "key-", "match-", "comboburst",
        "cursor", "hitcircle", "approachcircle", "lighting", "slider", "reversearrow",
        "followpoint", "particle", "play-", "section-", "arrow-", "multi-", "select-", "check-",
        "metronome",
    ];
    const NAMES: &[&str] = &[
        "default", "score", "combo", "hit0", "hit50", "hit100", "hit100k", "hit200", "hit300",
        "hit300g", "hit300k", "count1", "count2", "count3", "go", "ready", "star", "star2",
        "target", "masking-border", "fail-background", "options-offset-tick", "welcome_text",
        "applause", "failsound", "sectionpass", "sectionfail", "combobreak", "readys", "gos",
        "count", "count1s", "count2s", "count3s", "heartbeat", "seeya", "welcome", "menuback",
        "menuclick", "menuhit", "shutter", "whoosh", "back-button-click", "back-button-hover",
    ];
    NAMES.contains(&base) || PREFIXES.iter().any(|p| base.starts_with(p))
}

// Names StepMania looks for when a chart does not say which image it uses
fn is_stepmania_image_name(stem: &str) -> bool {
    ["banner", "background", "jacket", "cdtitle", "disc", "title"]
        .iter()
        .any(|part| stem.contains(part))
        || ["bn", "bg", "-cd", "-jk", " jk"].iter().any(|end| stem.ends_with(end))
}

struct Analysis {
    refs: References,
    audio_missing: bool,
    images_missing: bool,
}

impl Analysis {
    fn verdict(&self, file: &FolderFile) -> Verdict {
        let refs = &self.refs;
        let ext = file.ext();
        if workspace::is_chart_ext(&ext)
            || ext == "osb"
            || is_other_chart_ext(&ext)
            || is_script(file)
            || is_skin_ini(file)
        {
            return Verdict::Source;
        }

        let key = file.key();
        let name = clean_segment(file.name()).to_lowercase();
        let name_stem = without_ext(&name);
        if refs.names_file(file)
            || refs.sm_values.contains(&name)
            || refs.scripts.contains(&name)
            || refs.script_dirs.iter().any(|dir| key.starts_with(dir.as_str()))
        {
            return Verdict::Used;
        }

        let is_audio = workspace::is_audio_ext(&ext);
        let is_image = workspace::is_image_ext(&ext);
        let is_video = workspace::is_video_ext(&ext);
        if file.is_top_level() {
            if is_audio {
                if let Some(index) = standard_sample_index(name_stem) {
                    return if !refs.has_osu || index <= 1 || refs.sample_indexes.contains(&index) {
                        Verdict::Used
                    } else {
                        Verdict::Doubtful(Doubt::SampleIndex)
                    };
                }
            }
            if refs.has_osu && (is_audio || is_image) && is_skin_element(name_stem) {
                return Verdict::Used;
            }
        }

        if !is_audio && !is_image && !is_video {
            return Verdict::Doubtful(Doubt::UnknownType);
        }
        let key_stem = without_ext(&key);
        if refs
            .names
            .iter()
            .any(|n| n.len() > key_stem.len() && without_ext(n) == key_stem)
        {
            return Verdict::Doubtful(Doubt::OtherExtension);
        }
        if refs.texts.contains(&name) {
            return Verdict::Doubtful(Doubt::Mentioned);
        }
        if refs.has_other_formats || !refs.scripts.is_empty() {
            return Verdict::Doubtful(Doubt::Script);
        }
        if refs.skin_lossy {
            return Verdict::Doubtful(Doubt::UnreadableSkin);
        }
        if refs.has_stepmania
            && file.is_top_level()
            && (is_video
                || (is_audio && refs.sm_without_music)
                || (is_image && (refs.sm_without_images || is_stepmania_image_name(name_stem))))
        {
            return Verdict::Doubtful(Doubt::FoundByName);
        }
        if (is_audio && self.audio_missing) || (is_image && self.images_missing) {
            return Verdict::Doubtful(Doubt::BrokenReference);
        }
        Verdict::Unused
    }
}

// Reads what `files` say about each other. With `only_chart`, the other
// charts are ignored. `strict` (deleting) refuses any chart that cannot be
// read in full; otherwise it is read as well as possible.
fn analyze(
    files: &[FolderFile],
    only_chart: Option<&Path>,
    strict: bool,
) -> Result<Analysis, String> {
    let mut refs = References::default();
    for file in files {
        let ext = file.ext();
        let is_chart = workspace::is_chart_ext(&ext);
        if is_chart && only_chart.is_some_and(|only| only != file.path) {
            continue;
        }
        let other_format = is_other_chart_ext(&ext);
        let script = is_script(file);
        let is_source = is_chart || ext == "osb" || other_format || script || is_skin_ini(file);
        let is_side_text = matches!(
            ext.as_str(),
            "txt" | "ini" | "cfg" | "json" | "old" | "bak" | "crs" | "lrc" | "md" | "csv" | "html"
        );
        if !is_source && !(is_side_text && file.size <= MAX_SIDE_TEXT_BYTES) {
            continue;
        }

        let rel = file.rel();
        let bytes = fs::read(&file.path).map_err(|e| format!("Could not read \"{rel}\": {e}"))?;
        let text = String::from_utf8_lossy(&bytes);
        let is_lossy = matches!(text, std::borrow::Cow::Owned(_));
        if is_chart || ext == "osb" {
            if is_lossy {
                if strict {
                    return Err(format!(
                        "\"{rel}\" is not valid UTF-8, so Hiro cannot tell which files it uses."
                    ));
                }
                refs.lossy = true;
            }
            let has_line = |start: &str| text.lines().any(|l| l.trim_start().starts_with(start));
            let looks_valid = match ext.as_str() {
                "osb" => has_line("["),
                "osu" => has_line("[General]") && has_line("[HitObjects]"),
                "qua" => has_line("AudioFile:") && has_line("HitObjects:"),
                _ => text.contains("#NOTES") || text.contains("#NOTEDATA"),
            };
            if strict && (!looks_valid || text.contains('\0')) {
                return Err(format!(
                    "\"{rel}\" looks damaged, so Hiro cannot tell which files it uses."
                ));
            }
        }

        match ext.as_str() {
            "osu" | "osb" => {
                refs.has_osu |= ext == "osu";
                refs.collect_osu(&text);
            }
            "qua" => {
                if let Err(reason) = refs.collect_qua(&text) {
                    if strict {
                        return Err(format!("\"{rel}\" cannot be read: {reason}."));
                    }
                    refs.lossy = true;
                }
            }
            "sm" | "ssc" => refs.collect_stepmania(&text, ext == "ssc"),
            _ if is_skin_ini(file) => {
                refs.skin_lossy |= is_lossy;
                refs.collect_skin_ini(&text);
            }
            _ if other_format || script => {
                refs.has_other_formats |= other_format;
                refs.scripts.push_str(&text.to_lowercase());
                refs.scripts.push('\n');
                if script && !file.is_top_level() {
                    let dir = &file.segments[..file.segments.len() - 1];
                    refs.script_dirs.push(format!("{}/", path_key(dir)));
                }
            }
            _ => {
                refs.texts.push_str(&text.to_lowercase());
                refs.texts.push('\n');
            }
        }
    }

    let on_disk: HashSet<String> = files.iter().map(FolderFile::key).collect();
    let audio_missing = refs.audio.iter().any(|a| !on_disk.contains(a));
    let images_missing = refs.images.iter().any(|i| !on_disk.contains(i));
    Ok(Analysis {
        refs,
        audio_missing,
        images_missing,
    })
}

pub(crate) struct ChartFiles {
    // The chart itself and everything it needs
    pub files: Vec<FolderFile>,
    // Audio and images it names that are not in the folder
    pub missing: Vec<String>,
}

// The files a copy of this one chart needs
pub(crate) fn files_for_chart(chart: &Path) -> Result<ChartFiles, String> {
    let dir = chart
        .parent()
        .ok_or_else(|| "Could not determine the source folder.".to_string())?;
    let files = list_folder(dir, true)?.files;
    let analysis = analyze(&files, Some(chart), false)?;

    let on_disk: HashSet<String> = files.iter().map(FolderFile::key).collect();
    let mut missing: Vec<String> = analysis
        .refs
        .audio
        .iter()
        .chain(&analysis.refs.images)
        .filter(|name| !on_disk.contains(*name))
        .cloned()
        .collect();
    missing.sort();

    let files = files
        .into_iter()
        .filter(|file| {
            if workspace::is_chart_ext(&file.ext()) {
                return file.path == chart;
            }
            // Names that may have been misread: take everything
            if analysis.refs.lossy {
                return true;
            }
            matches!(
                analysis.verdict(file),
                Verdict::Source
                    | Verdict::Used
                    | Verdict::Doubtful(
                        Doubt::Mentioned
                            | Doubt::FoundByName
                            | Doubt::OtherExtension
                            | Doubt::Script
                            | Doubt::UnreadableSkin
                    )
            )
        })
        .collect();
    Ok(ChartFiles { files, missing })
}

// ---------------------------------------------------------------------------
// Unused files of a set
// ---------------------------------------------------------------------------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UnusedAsset {
    pub rel_path: String,
    pub size: u64,
    pub modified_ms: u64,
    // Why the file may still be needed; None when nothing points to it
    pub doubt: Option<&'static str>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SetAssetScan {
    pub folder_path: String,
    pub total_files: usize,
    pub unused: Vec<UnusedAsset>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetToTrash {
    pub rel_path: String,
    pub size: u64,
    pub modified_ms: u64,
    pub doubtful: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeptAsset {
    pub rel_path: String,
    pub reason: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TrashAssetsResult {
    pub removed: Vec<String>,
    pub kept: Vec<KeptAsset>,
}

// Deleting on a network or removable drive skips the Recycle Bin
#[cfg(windows)]
fn has_recycle_bin(canonical: &Path) -> bool {
    use std::path::{Component, Prefix};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
    }
    const DRIVE_FIXED: u32 = 3;
    let Some(Component::Prefix(prefix)) = canonical.components().next() else {
        return false;
    };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
        return false;
    };
    let root = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
    unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED }
}

#[cfg(not(windows))]
fn has_recycle_bin(_canonical: &Path) -> bool {
    true
}

// The canonical folder of the set, once it is safe to look for leftovers in it
fn checked_set_dir(library_root: &Path, map_path: &Path) -> Result<PathBuf, String> {
    workspace::reject_lazer_paths(library_root, map_path)?;
    let set_dir = map_path
        .parent()
        .ok_or_else(|| "Could not determine the beatmapset folder.".to_string())?;
    let canon_root = fs::canonicalize(library_root)
        .map_err(|e| format!("Could not resolve library root: {e}"))?;
    let canon_set = fs::canonicalize(set_dir)
        .map_err(|e| format!("Beatmapset folder no longer exists: {e}"))?;
    if canon_set == canon_root || !canon_set.starts_with(&canon_root) {
        return Err("This folder is not a beatmapset inside the selected library.".to_string());
    }
    if !has_recycle_bin(&canon_set) {
        return Err(
            "This set is on a network or removable drive, where deleted files skip the Recycle Bin."
                .to_string(),
        );
    }
    Ok(canon_set)
}

fn analyze_set(canon_set: &Path) -> Result<(FolderListing, Analysis), String> {
    let listing = list_folder(canon_set, false)?;
    let is_chart = |f: &&FolderFile| workspace::is_chart_ext(&f.ext());
    if listing.files.iter().filter(is_chart).any(|f| !f.is_top_level()) {
        return Err("This folder also contains other beatmapsets in its subfolders.".to_string());
    }
    if !listing.files.iter().any(|f| is_chart(&f)) {
        return Err("No charts were found in this folder.".to_string());
    }
    let analysis = analyze(&listing.files, None, true)?;
    Ok((listing, analysis))
}

fn do_scan_unused_assets(library_root: &Path, map_path: &Path) -> Result<SetAssetScan, String> {
    let canon_set = checked_set_dir(library_root, map_path)?;
    let (listing, analysis) = analyze_set(&canon_set)?;
    let unused = listing
        .files
        .iter()
        .filter_map(|file| {
            let doubt = match analysis.verdict(file) {
                Verdict::Source | Verdict::Used => return None,
                Verdict::Doubtful(doubt) => Some(doubt.text()),
                Verdict::Unused => None,
            };
            Some(UnusedAsset {
                rel_path: file.rel(),
                size: file.size,
                modified_ms: file.modified_ms,
                doubt,
            })
        })
        .collect();
    Ok(SetAssetScan {
        folder_path: map_path
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        total_files: listing.files.len(),
        unused,
    })
}

// Moves the chosen files to the Recycle Bin. The set is analyzed again first:
// a file that changed, or that a chart started to use, stays.
fn do_trash_unused_assets(
    library_root: &Path,
    map_path: &Path,
    chosen: &[AssetToTrash],
) -> Result<TrashAssetsResult, String> {
    let canon_set = checked_set_dir(library_root, map_path)?;
    let (listing, analysis) = analyze_set(&canon_set)?;
    let mut result = TrashAssetsResult {
        removed: Vec::new(),
        kept: Vec::new(),
    };
    for asset in chosen {
        let outcome = (|| -> Result<(), String> {
            // Only paths of the fresh list are ever deleted
            let file = listing
                .files
                .iter()
                .find(|f| f.rel() == asset.rel_path)
                .ok_or_else(|| "It is no longer there.".to_string())?;
            match analysis.verdict(file) {
                Verdict::Source | Verdict::Used => return Err("It is in use now.".to_string()),
                Verdict::Doubtful(_) if !asset.doubtful => {
                    return Err("It may be in use now.".to_string());
                }
                _ => {}
            }
            if file.size != asset.size || file.modified_ms != asset.modified_ms {
                return Err("It changed since the list was made.".to_string());
            }
            let canon_file = fs::canonicalize(&file.path)
                .map_err(|e| format!("It could not be resolved: {e}"))?;
            if canon_file != file.path || !canon_file.starts_with(&canon_set) {
                return Err("It is not inside the beatmapset folder.".to_string());
            }
            workspace::move_to_trash(&canon_file).map_err(|e| e.to_string())
        })();
        match outcome {
            Ok(()) => result.removed.push(asset.rel_path.clone()),
            Err(reason) => result.kept.push(KeptAsset {
                rel_path: asset.rel_path.clone(),
                reason,
            }),
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn scan_unused_assets(
    app: AppHandle,
    library_root: String,
    map_path: String,
) -> Result<SetAssetScan, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&library_root))?;
        do_scan_unused_assets(Path::new(&library_root), Path::new(&map_path))
    })
    .await
    .map_err(|e| format!("Unused files scan failed: {e}"))?
}

#[tauri::command]
pub async fn trash_unused_assets(
    app: AppHandle,
    library_root: String,
    map_path: String,
    files: Vec<AssetToTrash>,
) -> Result<TrashAssetsResult, String> {
    let gate = PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&library_root))?;
        do_trash_unused_assets(Path::new(&library_root), Path::new(&map_path), &files)
    })
    .await
    .map_err(|e| format!("Unused files cleanup failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    // A library root with one set folder in it
    struct TempSet {
        root: PathBuf,
        dir: PathBuf,
    }

    impl TempSet {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!("hiro_assets_{tag}_{nanos}"));
            let dir = root.join("Set");
            fs::create_dir_all(&dir).unwrap();
            TempSet { root, dir }
        }

        fn write(&self, rel: &str, bytes: impl AsRef<[u8]>) -> &Self {
            let path = self.dir.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
            self
        }

        fn touch(&self, rels: &[&str]) -> &Self {
            for rel in rels {
                self.write(rel, b"data");
            }
            self
        }

        // (unused, doubtful) as listed for this chart file
        fn scan(&self, chart: &str) -> Result<(Vec<String>, Vec<String>), String> {
            let scan = do_scan_unused_assets(&self.root, &self.dir.join(chart))?;
            let (doubtful, unused): (Vec<_>, Vec<_>) =
                scan.unused.into_iter().partition(|f| f.doubt.is_some());
            let names = |list: Vec<UnusedAsset>| list.into_iter().map(|f| f.rel_path).collect();
            Ok((names(unused), names(doubtful)))
        }

        fn assets(&self, chart: &str) -> Vec<AssetToTrash> {
            do_scan_unused_assets(&self.root, &self.dir.join(chart))
                .unwrap()
                .unused
                .into_iter()
                .map(|f| AssetToTrash {
                    rel_path: f.rel_path,
                    size: f.size,
                    modified_ms: f.modified_ms,
                    doubtful: f.doubt.is_some(),
                })
                .collect()
        }
    }

    impl Drop for TempSet {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn osu(mode: u8, audio: &str, events: &str, timing: &str, notes: &str) -> String {
        format!(
            "osu file format v14\r\n\r\n[General]\r\nAudioFilename: {audio}\r\nMode: {mode}\r\n\r\n\
             [Metadata]\r\nTitle:T\r\n\r\n[Events]\r\n{events}\r\n\r\n[TimingPoints]\r\n{timing}\r\n\r\n\
             [HitObjects]\r\n{notes}\r\n"
        )
    }

    const QUA: &str = "AudioFile: song.mp3\nBackgroundFile: 'it''s bg.jpg'\nBannerFile: banner.png\n\
        MapId: 5\nCustomAudioSamples:\n- Path: keys/kick.wav\n  UnaffectedByRate: true\n\
        TimingPoints:\n- StartTime: 0\n  Bpm: 100\nHitObjects:\n- StartTime: 10\n  Lane: 1\n";

    #[test]
    fn osu_references_of_every_kind_count_as_used() {
        let set = TempSet::new("osu");
        set.write(
            "a.osu",
            osu(
                3,
                "song.mp3",
                "0,0,\"BG, wide.jpg\",0,0\r\nVideo,0,\"clip.mp4\"\r\n\
                 Sprite,Pass,Centre,\"sb\\star.png\",320,240\r\n F,0,0,,1\r\n\
                 Animation,Fore,Centre,\"sb/run.png\",0,0,2,100\r\nSample,5,0,\"sb/bell.wav\",70",
                "0,500,4,2,3,60,1,0",
                "64,192,100,1,0,0:0:0:0:clap, one.wav\r\n64,192,200,128,0,300:0:0:4:0:",
            ),
        )
        // A mode Hiro does not open still uses its files
        .write("std.osu", osu(0, "other.ogg", "", "0,500,4,1,0,60,1,0", ""))
        .write(
            "x.osb",
            "[Variables]\r\n$d=sb/deep\r\n[Events]\r\nSprite,Fore,Centre,\"$d/in.png\",0,0\r\n",
        )
        .write("skin.ini", "[Fonts]\r\nHitCirclePrefix: fonts/hc\r\nAuthor: l\r\n")
        .touch(&[
            "song.mp3", "other.ogg", "bg, wide.JPG", "clip.mp4", "clap, one.wav",
            "sb/star.png", "sb/run0.png", "sb/run1.png", "sb/bell.wav", "sb/deep/in.png",
            "fonts/hc-0.png", "mania-key1.png", "hit300g-0.png", "soft-hitclap.wav",
            "soft-hitclap3.wav", "drum-hitnormal4.wav", "soft-hitclap9.wav",
            "left.png", "sb/old.png", "take1.wav", "notes.txt", "raw.psd",
        ]);
        let (unused, doubtful) = set.scan("a.osu").unwrap();
        assert_eq!(unused, ["left.png", "sb/old.png", "take1.wav"]);
        assert_eq!(doubtful, ["notes.txt", "raw.psd", "soft-hitclap9.wav"]);
    }

    #[test]
    fn quaver_references_count_as_used() {
        let set = TempSet::new("qua");
        set.write("a.qua", QUA).touch(&[
            "song.mp3", "it's bg.jpg", "banner.png", "keys/kick.wav", "keys/snare.wav", "extra.jpg",
        ]);
        let (unused, doubtful) = set.scan("a.qua").unwrap();
        assert_eq!(unused, ["extra.jpg", "keys/snare.wav"]);
        assert!(doubtful.is_empty());
    }

    #[test]
    fn stepmania_references_scripts_and_folders_count_as_used() {
        let set = TempSet::new("sm");
        set.write(
            "a.ssc",
            "#VERSION:0.83;\n#TITLE:T;\n#MUSIC:song.ogg;\n#BANNER:bn.png;\n#BACKGROUND:bg.png;\n\
             #CDTITLE:cd.png;\n#KEYSOUNDS:k1.wav,k2.wav;\n\
             #BGCHANGES:0.000=film.avi=1.000=0=0=1=StretchNoLoop====,\n4.000=anim=1=0=0=1,\n8=a\\,b.png=1;\n\
             #FGCHANGES:0=fx=1=0=0=1;\n#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#NOTES:\n0000\n;\n",
        )
        .write("fx/default.lua", "return Def.Sprite{ Texture=\"../shared/glow.png\" }")
        .touch(&[
            "song.ogg", "bn.png", "bg.png", "cd.png", "k1.wav", "k2.wav", "film.avi",
            "anim/frame.png", "a,b.png", "fx/any.png", "shared/glow.png", "shared/dust.png",
        ]);
        let (unused, doubtful) = set.scan("a.ssc").unwrap();
        assert!(unused.is_empty(), "{unused:?}");
        // A script can build names, so nothing is certain
        assert_eq!(doubtful, ["shared/dust.png"]);
    }

    #[test]
    fn stepmania_files_found_without_a_tag_are_doubtful() {
        let set = TempSet::new("sm_auto");
        set.write(
            "a.sm",
            "#TITLE:T;\n#MUSIC:song.ogg;\n#BANNER:bn.png;\n#BACKGROUND:bg.png;\n\
             #NOTES:\n dance-single:\n:\n Hard:\n 9:\n0:\n0000\n;\n",
        )
        .touch(&["song.ogg", "bn.png", "bg.png", "my jacket.png", "loose.avi", "x.png", "old.ogg"]);
        let (unused, doubtful) = set.scan("a.sm").unwrap();
        assert_eq!(unused, ["old.ogg", "x.png"]);
        assert_eq!(doubtful, ["loose.avi", "my jacket.png"]);

        // No #MUSIC and no #BANNER: the game picks among what is there
        set.write("a.sm", "#TITLE:T;\n#MUSIC:;\n#NOTES:\n dance-single:\n:\n Hard:\n 9:\n0:\n0000\n;\n");
        let (unused, _) = set.scan("a.sm").unwrap();
        assert!(unused.is_empty(), "{unused:?}");
    }

    #[test]
    fn files_named_with_a_number_count_as_used() {
        let set = TempSet::new("numbers");
        set.write("a.osu", osu(3, "song.mp3", "", "", ""))
            .write("skin.ini", "[Mania]\r\nNoteImage0: 1\r\nNoteImage1: 2\r\nColumnWidth: 30\r\n")
            .touch(&["song.mp3", "1.png", "2-0.png", "5.png"]);
        assert_eq!(set.scan("a.osu").unwrap().0, ["5.png"]);

        let sm = TempSet::new("numbers_sm");
        sm.write(
            "a.sm",
            "#TITLE:T;\n#MUSIC:song.ogg;\n#BANNER:bn.png;\n#BACKGROUND:bg.png;\n\
             #BGCHANGES:0.000=1=1.000=0=0=1,\n8.000=2=1=0=0=1=x=3;\n\
             #NOTES:\n dance-single:\n:\n Hard:\n 9:\n0:\n0000\n;\n",
        )
        .touch(&["song.ogg", "bn.png", "bg.png", "1/a.png", "2.png", "3/b.png", "8/c.png"]);
        assert_eq!(sm.scan("a.sm").unwrap().0, ["8/c.png"]);
    }

    #[test]
    fn a_skin_ini_that_is_not_utf8_makes_files_doubtful() {
        let set = TempSet::new("skin_legacy");
        set.write("a.osu", osu(3, "song.mp3", "", "", ""))
            .write("skin.ini", b"[Mania]\r\nNoteImage0: \x83\x5c\r\n")
            .touch(&["song.mp3", "x.png"]);
        let (unused, doubtful) = set.scan("a.osu").unwrap();
        assert!(unused.is_empty(), "{unused:?}");
        assert_eq!(doubtful, ["x.png"]);
    }

    #[test]
    fn spaces_around_a_name_do_not_matter() {
        let set = TempSet::new("spaces");
        set.write("a.osu", osu(3, " song.mp3", "0,0,\" bg.jpg\",0,0", "", ""))
            .touch(&[" song.mp3", " bg.jpg", "x.png"]);
        let (unused, doubtful) = set.scan("a.osu").unwrap();
        assert_eq!(unused, ["x.png"]);
        assert!(doubtful.is_empty(), "{doubtful:?}");
    }

    #[test]
    fn a_missing_reference_makes_files_of_its_kind_doubtful() {
        let set = TempSet::new("broken");
        set.write("a.osu", osu(3, "renamed.mp3", "0,0,\"bg.jpg\",0,0", "", ""))
            .touch(&["real song.mp3", "bg.jpg", "x.png"]);
        let (unused, doubtful) = set.scan("a.osu").unwrap();
        assert_eq!(unused, ["x.png"]);
        assert_eq!(doubtful, ["real song.mp3"]);
    }

    #[test]
    fn mentions_and_other_extensions_are_doubtful() {
        let set = TempSet::new("mention");
        set.write(
            "a.osu",
            osu(3, "song.mp3", "//Sprite,Pass,Centre,\"off.png\",0,0\r\n0,0,\"bg.jpg\",0,0", "", ""),
        )
        .write("readme.txt", "Keep COVER.png please")
        .touch(&["song.mp3", "song.wav", "bg.jpg", "bg.png", "off.png", "cover.png"]);
        let (unused, doubtful) = set.scan("a.osu").unwrap();
        assert!(unused.is_empty(), "{unused:?}");
        assert_eq!(doubtful, ["bg.png", "cover.png", "off.png", "readme.txt", "song.wav"]);
    }

    #[test]
    fn a_chart_that_cannot_be_read_blocks_the_cleanup() {
        let set = TempSet::new("blocked");
        let good = osu(3, "song.mp3", "", "", "");
        set.write("a.osu", &good).touch(&["song.mp3", "x.png"]);
        assert!(set.scan("a.osu").is_ok());

        set.write("b.osu", b"[General]\nAudioFilename: \x83\x5c.mp3\n[HitObjects]\n");
        assert!(set.scan("a.osu").unwrap_err().contains("UTF-8"));
        set.write("b.osu", b"");
        assert!(set.scan("a.osu").unwrap_err().contains("damaged"));
        fs::remove_file(set.dir.join("b.osu")).unwrap();

        set.write("c.qua", "AudioFile: \"\\u66f2.mp3\"\nHitObjects: []\n");
        assert!(set.scan("a.osu").unwrap_err().contains("AudioFile"));
        fs::remove_file(set.dir.join("c.qua")).unwrap();

        set.write("Other/b.osu", &good);
        assert!(set.scan("a.osu").unwrap_err().contains("subfolders"));
    }

    #[test]
    fn refuses_folders_outside_the_library_and_the_library_itself() {
        let set = TempSet::new("outside");
        let other = TempSet::new("outside_other");
        let chart = osu(3, "song.mp3", "", "", "");
        set.write("a.osu", &chart);
        assert!(do_scan_unused_assets(&other.root, &set.dir.join("a.osu")).is_err());
        assert!(do_scan_unused_assets(&set.dir, &set.dir.join("a.osu")).is_err());
    }

    #[test]
    fn deletes_only_the_chosen_files_that_are_still_unused() {
        let set = TempSet::new("trash");
        let chart = |bg: &str| osu(3, "song.mp3", &format!("0,0,\"{bg}\",0,0"), "", "");
        set.write("a.osu", chart("bg.jpg"))
            .touch(&["song.mp3", "bg.jpg", "gone.png", "grown.png", "later.jpg", "kept.png"]);
        let mut chosen = set.assets("a.osu");
        chosen.retain(|f| f.rel_path != "kept.png");
        // Requests are never trusted: used files, charts and other folders stay
        for rel in ["song.mp3", "a.osu", "../Set/bg.jpg", "nope.png"] {
            chosen.push(AssetToTrash {
                rel_path: rel.to_string(),
                size: 4,
                modified_ms: 0,
                doubtful: true,
            });
        }
        set.write("grown.png", b"more data");
        set.write("a.osu", chart("later.jpg"));
        set.touch(&["bg.jpg"]);

        let result = do_trash_unused_assets(&set.root, &set.dir.join("a.osu"), &chosen).unwrap();
        assert_eq!(result.removed, ["gone.png"]);
        assert_eq!(result.kept.len(), 6);
        assert!(!set.dir.join("gone.png").exists());
        for rel in ["a.osu", "song.mp3", "bg.jpg", "grown.png", "later.jpg", "kept.png"] {
            assert!(set.dir.join(rel).is_file(), "{rel}");
        }
    }

    #[test]
    fn a_file_that_became_doubtful_is_kept() {
        let set = TempSet::new("doubt");
        set.write("a.osu", osu(3, "song.mp3", "", "", ""))
            .touch(&["song.mp3", "x.png"]);
        let chosen = set.assets("a.osu");
        assert_eq!(chosen.len(), 1);
        set.write("readme.txt", "x.png");
        let result = do_trash_unused_assets(&set.root, &set.dir.join("a.osu"), &chosen).unwrap();
        assert!(result.removed.is_empty());
        assert!(set.dir.join("x.png").is_file());
    }

    #[cfg(windows)]
    #[test]
    fn only_fixed_drives_have_a_recycle_bin() {
        assert!(!has_recycle_bin(Path::new(r"\\?\UNC\server\share\Songs")));
        assert!(!has_recycle_bin(Path::new(r"\\server\share\Songs")));
    }

    #[test]
    fn one_chart_takes_only_its_files() {
        let set = TempSet::new("chart");
        set.write("a.osu", osu(3, "a.mp3", "0,0,\"a.jpg\",0,0", "", "64,192,1,1,0,0:0:0:0:hit.wav"))
            .write("b.osu", osu(3, "b.mp3", "0,0,\"b.jpg\",0,0", "", ""))
            .touch(&["a.mp3", "a.jpg", "hit.wav", "b.mp3", "b.jpg", "normal-hitclap.wav", "x.txt"]);
        // Another song under the same folder is never taken
        set.write("Other/c.osu", osu(3, "a.mp3", "", "", ""));
        let picked = files_for_chart(&set.dir.join("a.osu")).unwrap();
        let names: Vec<String> = picked.files.iter().map(FolderFile::rel).collect();
        assert_eq!(names, ["a.jpg", "a.mp3", "a.osu", "hit.wav", "normal-hitclap.wav"]);
        assert!(picked.missing.is_empty());

        fs::remove_file(set.dir.join("a.jpg")).unwrap();
        assert_eq!(files_for_chart(&set.dir.join("a.osu")).unwrap().missing, ["a.jpg"]);
    }

    #[test]
    fn a_chart_that_is_not_utf8_takes_every_file_but_the_other_charts() {
        let set = TempSet::new("legacy");
        set.write("a.osu", b"[General]\nAudioFilename: \x83\x5c.mp3\n[HitObjects]\n")
            .write("b.osu", osu(3, "b.mp3", "", "", ""))
            .touch(&["song.mp3", "b.mp3"]);
        let picked = files_for_chart(&set.dir.join("a.osu")).unwrap();
        let names: Vec<String> = picked.files.iter().map(FolderFile::rel).collect();
        assert_eq!(names, ["a.osu", "b.mp3", "song.mp3"]);
    }
}
