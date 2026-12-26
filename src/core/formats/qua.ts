import {
    type Chart,
    type Note,
    type SVPoint,
    type TimingPoint,
    type OriginalData,
    type QuaCustomSample,
    type QuaEmptyFields,
    type QuaKeySound,
    isHoldNote,
} from "../model";
import { dominantBpm, MAX_ABS_SV } from "../svEdit";
import { timingPointAt } from "../timing";
import { roundBpm, sanitizeBpm } from "../timingEdit";
import { singleLine } from "./fileText";
import { osuTimeMs } from "./osu";

interface QuaTimingPoint {
    startTime: number;
    bpm: number;
    signature: number;
    hidden: boolean;
}

interface QuaSvPoint {
    startTime: number;
    multiplier: number;
}

interface QuaHitObject {
    startTime: number;
    lane: number; // 1-based
    endTime: number;
    hitSound: string;
    type: string;
    editorLayer: number;
    keySounds: QuaKeySound[];
}

interface RawQua {
    audioFile: string;
    backgroundFile: string;
    songPreviewTime: number;
    mode: string;
    hasScratchKey: boolean;
    title: string;
    artist: string;
    creator: string;
    difficultyName: string;
    source: string;
    tags: string;
    initialScrollVelocity: number;
    bpmDoesNotAffectSv: boolean;
    customAudioSamples: QuaCustomSample[];
    timingPoints: QuaTimingPoint[];
    sliderVelocities: QuaSvPoint[];
    hitObjects: QuaHitObject[];
    extraBlocks: string[];
}

export interface QuaParseResult {
    chart: Chart;
    skippedMines: number;
}

const DEFAULT_QUA_OFFSET_MS = 0;
// Shown for metadata that is empty in the file
const QUA_PLACEHOLDER_TITLE = "Untitled";
const QUA_PLACEHOLDER_ARTIST = "Unknown";

// osu!-style sample string ("0:0:0:volume:path") of one KeySound, as the
// hitsound tools read it
function keySoundToSound(
    ks: QuaKeySound,
    samples: readonly QuaCustomSample[],
): string | undefined {
    const samplePath = ks.sample >= 1 ? samples[ks.sample - 1]?.path : undefined;
    return samplePath ? `0:0:0:${ks.volume}:${samplePath}` : undefined;
}

export interface QuaParseOptions {
    offsetMs?: number;
}

// Quickly extracts the AudioFile value from a .qua header.
export function peekQuaAudioFile(text: string): string {
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    for (const rawLine of lines) {
        const noComment = stripYamlComment(rawLine);
        if (noComment.trim() === "") continue;
        const indent = noComment.length - noComment.trimStart().length;
        if (indent !== 0) continue;
        const trimmed = noComment.trim();
        if (trimmed.startsWith("-")) continue;
        const kv = parseKeyValue(trimmed);
        if (!kv) continue;
        if (kv.key === "AudioFile") return unquoteYaml(kv.value);
        if (kv.key === "TimingPoints" || kv.key === "HitObjects") break;
    }
    return "";
}

// Strips trailing YAML comments (# ...) outside single or double quotes.
function stripYamlComment(line: string): string {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'" && !inDouble) {
            if (inSingle && line[i + 1] === "'") {
                i++;
                continue;
            }
            inSingle = !inSingle;
        } else if (ch === '"' && !inSingle) {
            if (inDouble && line[i - 1] === "\\") continue;
            inDouble = !inDouble;
        } else if (
            ch === "#" &&
            !inSingle &&
            !inDouble &&
            (i === 0 || /\s/.test(line[i - 1]))
        ) {
            return line.slice(0, i);
        }
    }
    return line;
}

function unquoteYaml(raw: string): string {
    const s = raw.trim();
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
        return s
            .slice(1, -1)
            .replace(/\\n/g, "\n")
            .replace(/\\r/g, "\r")
            .replace(/\\t/g, "\t")
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, "\\");
    }
    if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
        return s.slice(1, -1).replace(/''/g, "'");
    }
    return s;
}

function parseYamlNumber(raw: string, fallback: number): number {
    const n = Number(unquoteYaml(raw));
    return Number.isFinite(n) ? n : fallback;
}

function parseYamlBool(raw: string, fallback: boolean): boolean {
    const lower = unquoteYaml(raw).toLowerCase();
    if (lower === "true" || lower === "yes") return true;
    if (lower === "false" || lower === "no") return false;
    return fallback;
}

function parseKeyValue(text: string): { key: string; value: string } | null {
    const idx = text.indexOf(":");
    if (idx === -1) return null;
    return {
        key: text.slice(0, idx).trim(),
        value: text.slice(idx + 1).trim(),
    };
}

function parseModeKeyCount(mode: string, hasScratchKey: boolean): number {
    const match = /^keys(\d+)$/i.exec(mode.trim());
    const base = match ? Number(match[1]) : 4;
    const total = hasScratchKey ? base + 1 : base;
    return Math.min(18, Math.max(1, Number.isFinite(total) ? total : 4));
}

function parseQuaHitSoundMask(raw: string): number {
    if (!raw) return 0;
    let mask = 0;
    for (const token of raw.split(/[,\s|]+/)) {
        const lower = token.trim().toLowerCase();
        if (lower === "whistle") mask |= 2;
        else if (lower === "finish") mask |= 4;
        else if (lower === "clap") mask |= 8;
    }
    return mask;
}

function parseQuaTags(raw: string): string[] {
    if (!raw.trim()) return [];
    const parts = raw.includes(",") ? raw.split(",") : raw.split(/\s+/);
    const out: string[] = [];
    for (const part of parts) {
        const clean = part.trim().replace(/\s+/g, "_");
        if (clean) out.push(clean);
    }
    return out;
}

function parseRawQua(text: string): RawQua {
    const raw: RawQua = {
        audioFile: "",
        backgroundFile: "",
        songPreviewTime: -1,
        mode: "Keys4",
        hasScratchKey: false,
        title: "",
        artist: "",
        creator: "",
        difficultyName: "",
        source: "",
        tags: "",
        initialScrollVelocity: 1,
        bpmDoesNotAffectSv: false,
        customAudioSamples: [],
        timingPoints: [],
        sliderVelocities: [],
        hitObjects: [],
        extraBlocks: [],
    };

    // Raw lines of the unknown top-level block being read, if any
    let extraLines: string[] | null = null;
    const flushExtra = () => {
        if (extraLines === null) return;
        while (
            extraLines.length > 1 &&
            extraLines[extraLines.length - 1].trim() === ""
        ) {
            extraLines.pop();
        }
        raw.extraBlocks.push(extraLines.join("\n"));
        extraLines = null;
    };

    type Section =
        | ""
        | "CustomAudioSamples"
        | "TimingPoints"
        | "SliderVelocities"
        | "HitObjects"
        | "Other";

    let section: Section = "";
    let inKeySounds = false;

    let currentSample: QuaCustomSample | null = null;
    let currentTp: QuaTimingPoint | null = null;
    let currentSv: QuaSvPoint | null = null;
    let currentHo: QuaHitObject | null = null;
    let currentKs: QuaKeySound | null = null;

    const flushKeySound = () => {
        if (currentKs && currentHo) {
            currentHo.keySounds.push(currentKs);
            currentKs = null;
        }
    };

    const flushItem = () => {
        flushKeySound();
        inKeySounds = false;
        if (currentSample !== null) {
            raw.customAudioSamples.push(currentSample);
            currentSample = null;
        }
        if (currentTp) {
            raw.timingPoints.push(currentTp);
            currentTp = null;
        }
        if (currentSv) {
            raw.sliderVelocities.push(currentSv);
            currentSv = null;
        }
        if (currentHo) {
            raw.hitObjects.push(currentHo);
            currentHo = null;
        }
    };

    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);

    for (const rawLine of lines) {
        const noComment = stripYamlComment(rawLine);
        const indent = noComment.length - noComment.trimStart().length;
        const trimmed = noComment.trim();
        const isTopLevelKey =
            trimmed !== "" && indent === 0 && !trimmed.startsWith("-");

        // Everything up to the next top-level key belongs to an unknown block
        // (nested items, block scalars, their blank lines and comments)
        if (extraLines !== null && !isTopLevelKey) {
            extraLines.push(rawLine.trimEnd());
            continue;
        }
        if (trimmed === "") continue;

        // Top-level key (indent 0, not a list item)
        if (isTopLevelKey) {
            flushItem();
            flushExtra();
            const kv = parseKeyValue(trimmed);
            if (!kv) continue;
            const val = kv.value;

            switch (kv.key) {
                case "AudioFile":
                    raw.audioFile = unquoteYaml(val);
                    section = "";
                    break;
                case "BackgroundFile":
                    raw.backgroundFile = unquoteYaml(val);
                    section = "";
                    break;
                case "SongPreviewTime":
                    raw.songPreviewTime = Math.round(parseYamlNumber(val, -1));
                    section = "";
                    break;
                case "Mode":
                    raw.mode = unquoteYaml(val) || "Keys4";
                    section = "";
                    break;
                case "HasScratchKey":
                    raw.hasScratchKey = parseYamlBool(val, false);
                    section = "";
                    break;
                case "Title":
                    raw.title = unquoteYaml(val);
                    section = "";
                    break;
                case "Artist":
                    raw.artist = unquoteYaml(val);
                    section = "";
                    break;
                case "Creator":
                    raw.creator = unquoteYaml(val);
                    section = "";
                    break;
                case "DifficultyName":
                    raw.difficultyName = unquoteYaml(val);
                    section = "";
                    break;
                case "Source":
                    raw.source = unquoteYaml(val);
                    section = "";
                    break;
                case "Tags":
                    raw.tags = unquoteYaml(val);
                    section = "";
                    break;
                case "InitialScrollVelocity":
                    raw.initialScrollVelocity = parseYamlNumber(val, 1);
                    section = "";
                    break;
                case "BPMDoesNotAffectScrollVelocity":
                    raw.bpmDoesNotAffectSv = parseYamlBool(val, false);
                    section = "";
                    break;
                case "CustomAudioSamples":
                    section = val === "[]" ? "" : "CustomAudioSamples";
                    break;
                case "TimingPoints":
                    section = val === "[]" ? "" : "TimingPoints";
                    break;
                case "SliderVelocities":
                    section = val === "[]" ? "" : "SliderVelocities";
                    break;
                case "HitObjects":
                    section = val === "[]" ? "" : "HitObjects";
                    break;
                default:
                    section = val === "" ? "Other" : "";
                    extraLines = [rawLine.trimEnd()];
                    break;
            }
            continue;
        }

        if (section === "" || section === "Other") continue;

        // Nested KeySounds list inside a HitObject
        if (section === "HitObjects" && inKeySounds && indent >= 2) {
            if (trimmed.startsWith("- ") || trimmed === "-") {
                // Distinguish a new HitObject at indent 0 from a KeySound item at deeper indent
                if (indent > 0) {
                    flushKeySound();
                    currentKs = { sample: 0, volume: 100 };
                    const rest = trimmed.slice(1).trim();
                    if (rest) {
                        const kv = parseKeyValue(rest);
                        if (kv) applyKeySoundField(currentKs, kv.key, kv.value);
                    }
                    continue;
                }
            } else if (currentKs && indent >= 4) {
                const kv = parseKeyValue(trimmed);
                if (kv) {
                    applyKeySoundField(currentKs, kv.key, kv.value);
                    continue;
                }
            } else {
                flushKeySound();
                inKeySounds = false;
            }
        }

        const isListItem = trimmed === "-" || trimmed.startsWith("- ");
        const body = isListItem ? trimmed.slice(1).trim() : trimmed;
        const kv = body ? parseKeyValue(body) : null;

        if (section === "CustomAudioSamples") {
            if (isListItem) {
                flushItem();
                currentSample = { path: "", extra: [] };
                if (kv && kv.key === "Path") {
                    currentSample.path = unquoteYaml(kv.value);
                } else if (!kv && body) {
                    currentSample.path = unquoteYaml(body);
                } else if (kv) {
                    currentSample.extra.push(`  ${body}`);
                }
            } else if (currentSample !== null && kv && kv.key === "Path") {
                currentSample.path = unquoteYaml(kv.value);
            } else if (currentSample !== null) {
                // Other fields (UnaffectedByRate...) go back verbatim
                currentSample.extra.push(rawLine.trimEnd());
            }
            continue;
        }

        if (section === "TimingPoints") {
            if (isListItem) {
                flushItem();
                currentTp = {
                    startTime: 0,
                    bpm: 120,
                    signature: 4,
                    hidden: false,
                };
            }
            if (currentTp && kv) {
                if (kv.key === "StartTime") {
                    currentTp.startTime = parseYamlNumber(kv.value, 0);
                } else if (kv.key === "Bpm") {
                    currentTp.bpm = parseYamlNumber(kv.value, 120);
                } else if (kv.key === "Signature") {
                    currentTp.signature = parseQuaSignature(kv.value);
                } else if (kv.key === "Hidden") {
                    currentTp.hidden = parseYamlBool(kv.value, false);
                }
            }
            continue;
        }

        if (section === "SliderVelocities") {
            if (isListItem) {
                flushItem();
                currentSv = { startTime: 0, multiplier: 0 };
            }
            if (currentSv && kv) {
                if (kv.key === "StartTime") {
                    currentSv.startTime = parseYamlNumber(kv.value, 0);
                } else if (kv.key === "Multiplier") {
                    currentSv.multiplier = parseYamlNumber(kv.value, 0);
                }
            }
            continue;
        }

        if (section === "HitObjects") {
            if (isListItem && indent <= 2) {
                flushItem();
                currentHo = {
                    startTime: 0,
                    lane: 1,
                    endTime: 0,
                    hitSound: "",
                    type: "Normal",
                    editorLayer: 0,
                    keySounds: [],
                };
            }
            if (currentHo && kv) {
                switch (kv.key) {
                    case "StartTime":
                        currentHo.startTime = parseYamlNumber(kv.value, 0);
                        break;
                    case "Lane":
                        currentHo.lane = Math.round(
                            parseYamlNumber(kv.value, 1),
                        );
                        break;
                    case "EndTime":
                        currentHo.endTime = parseYamlNumber(kv.value, 0);
                        break;
                    case "HitSound":
                        currentHo.hitSound = unquoteYaml(kv.value);
                        break;
                    case "Type":
                        currentHo.type = unquoteYaml(kv.value);
                        break;
                    case "EditorLayer":
                        currentHo.editorLayer = Math.max(
                            0,
                            Math.round(parseYamlNumber(kv.value, 0)),
                        );
                        break;
                    case "KeySounds":
                        inKeySounds = kv.value !== "[]";
                        break;
                }
            }
        }
    }

    flushItem();
    flushExtra();
    return raw;
}

// Quaver writes its TimeSignature enum by name for 3/4 ("Triple") and as a
// plain number for the others; 4/4 ("Quadruple") is the default
function parseQuaSignature(raw: string): number {
    const name = unquoteYaml(raw).trim().toLowerCase();
    if (name === "triple") return 3;
    if (name === "quadruple") return 4;
    return Math.min(16, Math.max(1, Math.round(parseYamlNumber(raw, 4))));
}

function formatQuaSignature(meter: number): string {
    return meter === 3 ? "Triple" : String(meter);
}

function applyKeySoundField(ks: QuaKeySound, key: string, value: string): void {
    if (key === "Sample") {
        ks.sample = Math.round(parseYamlNumber(value, 0));
    } else if (key === "Volume") {
        ks.volume = Math.min(
            100,
            Math.max(0, Math.round(parseYamlNumber(value, 100))),
        );
    }
}

// Converts Quaver SliderVelocities into osu!mania SVPoints.
// Preserves negative and 0x multipliers. When BPMDoesNotAffectScrollVelocity is
// true, adds compensating multipliers on red lines so scroll stays faithful.
function clampRawSv(multiplier: number): number {
    if (!Number.isFinite(multiplier)) return 0;
    const bounded = Math.max(-MAX_ABS_SV, Math.min(MAX_ABS_SV, multiplier));
    return Object.is(bounded, -0) ? 0 : bounded;
}

function roundTimingKey(time: number): number {
    const rounded = Math.round(time * 1e6) / 1e6;
    return Object.is(rounded, -0) ? 0 : rounded;
}

// Converts Quaver SliderVelocities into osu!mania SVPoints.
// Preserves negative, 0x, and sub-millisecond SVs at full floating-point precision.
function buildSvPointsFromQua(
    timingPoints: TimingPoint[],
    rawSvs: readonly QuaSvPoint[],
    initialSv: number,
    bpmDoesNotAffectSv: boolean,
    songEndMs: number,
): SVPoint[] {
    const safeInitial = Number.isFinite(initialSv) ? initialSv : 1;

    if (!bpmDoesNotAffectSv) {
        const out: SVPoint[] = [];
        const hasSvAtFirstRed =
            timingPoints.length > 0 &&
            rawSvs.some(
                (s) =>
                    Number.isFinite(s.startTime) &&
                    Math.abs(s.startTime - timingPoints[0].time) < 1e-6,
            );
        if (
            Math.abs(safeInitial - 1) > 1e-6 &&
            timingPoints.length > 0 &&
            !hasSvAtFirstRed
        ) {
            out.push({
                time: roundTimingKey(timingPoints[0].time),
                multiplier: clampRawSv(safeInitial),
            });
        }
        for (const sv of rawSvs) {
            if (!Number.isFinite(sv.startTime)) continue;
            const mult = Number.isFinite(sv.multiplier) ? sv.multiplier : 0;
            out.push({
                time: roundTimingKey(sv.startTime),
                multiplier: clampRawSv(mult),
            });
        }
        out.sort((a, b) => a.time - b.time);
        return out;
    }

    // BPMDoesNotAffectScrollVelocity = true: effective speed is purely Quaver SV.
    const baseBpm = dominantBpm(timingPoints, songEndMs);
    const sortedSvs = [...rawSvs]
        .filter((s) => Number.isFinite(s.startTime))
        .sort((a, b) => a.startTime - b.startTime);

    const activeQuaSvAt = (t: number): number => {
        let cur = safeInitial;
        for (const sv of sortedSvs) {
            if (sv.startTime <= t + 1e-6) {
                cur = Number.isFinite(sv.multiplier) ? sv.multiplier : 0;
            } else {
                break;
            }
        }
        return cur;
    };

    const byTime = new Map<number, number>();
    const put = (time: number, mult: number) => {
        byTime.set(roundTimingKey(time), clampRawSv(mult));
    };

    for (const tp of timingPoints) {
        const quaMult = activeQuaSvAt(tp.time);
        const bpm = tp.bpm !== 0 ? tp.bpm : baseBpm;
        const osuMult = (baseBpm / bpm) * quaMult;
        if (
            Math.abs(osuMult - 1) > 1e-6 ||
            sortedSvs.some((s) => Math.abs(s.startTime - tp.time) < 1e-6)
        ) {
            put(tp.time, osuMult);
        }
    }

    for (const sv of sortedSvs) {
        const tp = timingPointAt(timingPoints, sv.startTime) ?? timingPoints[0];
        const bpm = tp && tp.bpm !== 0 ? tp.bpm : baseBpm;
        const quaMult = Number.isFinite(sv.multiplier) ? sv.multiplier : 0;
        put(sv.startTime, (baseBpm / bpm) * quaMult);
    }

    return [...byTime.entries()]
        .map(([time, multiplier]) => ({ time, multiplier }))
        .sort((a, b) => a.time - b.time);
}

export function parseQuaWithReport(
    text: string,
    options?: QuaParseOptions,
): QuaParseResult {
    const raw = parseRawQua(text);
    const offsetMs =
        options?.offsetMs !== undefined && Number.isFinite(options.offsetMs)
            ? options.offsetMs
            : DEFAULT_QUA_OFFSET_MS;
    if (
        !raw.audioFile &&
        !raw.title &&
        raw.timingPoints.length === 0 &&
        raw.hitObjects.length === 0
    ) {
        throw new Error("This file does not appear to be a valid .qua chart.");
    }

    let keyCount = parseModeKeyCount(raw.mode, raw.hasScratchKey);
    for (const ho of raw.hitObjects) {
        if (ho.lane > keyCount && ho.lane <= 18) {
            keyCount = ho.lane;
        }
    }

    const timingPoints: TimingPoint[] = raw.timingPoints
        .map((tp) => {
            const bpm = sanitizeBpm(tp.bpm);
            if (bpm === null) return null;
            const point: TimingPoint = {
                time: roundTimingKey((tp.startTime + offsetMs) * 1000) / 1000,
                bpm,
                meter: tp.signature || 4,
            };
            return tp.hidden ? { ...point, hidden: true } : point;
        })
        .filter((tp): tp is TimingPoint => tp !== null)
        .sort((a, b) => a.time - b.time);

    if (timingPoints.length === 0) {
        timingPoints.push({ time: Math.round(offsetMs), bpm: 120, meter: 4 });
    }

    const notes: Note[] = [];
    let skippedMines = 0;
    let nextId = 1;
    let songEndMs = 0;

    for (const ho of raw.hitObjects) {
        const lane = ho.lane - 1;
        if (lane < 0 || lane >= keyCount || !Number.isFinite(ho.startTime)) {
            continue;
        }
        const time = Math.max(0, Math.round(ho.startTime + offsetMs));
        const hitSound = parseQuaHitSoundMask(ho.hitSound);

        let sound: string | undefined;
        if (ho.keySounds.length > 0) {
            sound = keySoundToSound(ho.keySounds[0], raw.customAudioSamples);
        }

        const isMine =
            ho.type.toLowerCase() === "mine" || ho.type.trim() === "1";
        // `sound` keeps the first KeySound; the full list is kept when there
        // are more so the writer can put them all back
        const layer = {
            ...(ho.editorLayer > 0 ? { quaEditorLayer: ho.editorLayer } : {}),
            ...(ho.keySounds.length > 1
                ? { quaKeySounds: ho.keySounds.map((ks) => ({ ...ks })) }
                : {}),
        };

        if (isMine) {
            if (time > songEndMs) songEndMs = time;
            notes.push({
                id: nextId++,
                type: "mine",
                lane,
                time,
                ...(hitSound > 0 ? { hitSound } : {}),
                ...(sound ? { sound } : {}),
                ...layer,
            });
        } else if (ho.endTime > ho.startTime + 0.5) {
            const release = Math.max(
                time + 1,
                Math.round(ho.endTime + offsetMs),
            );
            if (release > songEndMs) songEndMs = release;
            notes.push({
                id: nextId++,
                type: "ln",
                lane,
                time,
                release,
                ...(hitSound > 0 ? { hitSound } : {}),
                ...(sound ? { sound } : {}),
                ...layer,
            });
        } else {
            if (time > songEndMs) songEndMs = time;
            notes.push({
                id: nextId++,
                type: "rice",
                lane,
                time,
                ...(hitSound > 0 ? { hitSound } : {}),
                ...(sound ? { sound } : {}),
                ...layer,
            });
        }
    }

    notes.sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);

    const shiftedSvs =
        offsetMs === 0
            ? raw.sliderVelocities
            : raw.sliderVelocities.map((sv) => ({
                  ...sv,
                  startTime: sv.startTime + offsetMs,
              }));

    const svPoints = buildSvPointsFromQua(
        timingPoints,
        shiftedSvs,
        raw.initialScrollVelocity,
        raw.bpmDoesNotAffectSv,
        Math.max(songEndMs, timingPoints[timingPoints.length - 1]?.time ?? 0),
    );

    const previewTime =
        raw.songPreviewTime >= 0
            ? Math.max(0, Math.round(raw.songPreviewTime + offsetMs))
            : -1;

    const emptyFields: QuaEmptyFields = {
        ...(raw.title === "" ? { title: true as const } : {}),
        ...(raw.artist === "" ? { artist: true as const } : {}),
        ...(raw.creator === "" ? { mapper: true as const } : {}),
        ...(raw.difficultyName === "" ? { diffName: true as const } : {}),
    };

    const original: OriginalData = {
        format: "qua",
        bpmDoesNotAffectSv: raw.bpmDoesNotAffectSv,
        initialScrollVelocity: raw.initialScrollVelocity,
        ...(raw.hasScratchKey ? { hasScratchKey: true } : {}),
        ...(raw.extraBlocks.length > 0
            ? { extraBlocks: raw.extraBlocks }
            : {}),
        ...(raw.customAudioSamples.length > 0
            ? { customAudioSamples: raw.customAudioSamples }
            : {}),
        ...(Object.keys(emptyFields).length > 0 ? { emptyFields } : {}),
    };

    const chart: Chart = {
        keyCount,
        metadata: {
            title: raw.title || QUA_PLACEHOLDER_TITLE,
            artist: raw.artist || QUA_PLACEHOLDER_ARTIST,
            mapper: raw.creator || QUA_PLACEHOLDER_ARTIST,
            diffName: raw.difficultyName || `${keyCount}K`,
            source: raw.source,
            tags: parseQuaTags(raw.tags),
        },
        difficulty: { hp: 8, od: 8 },
        audioFile: raw.audioFile,
        ...(raw.backgroundFile ? { backgroundFile: raw.backgroundFile } : {}),
        ...(previewTime >= 0 ? { previewTimeMs: previewTime } : {}),
        ...(original ? { original } : {}),
        timingPoints,
        svPoints,
        breaks: [],
        notes,
    };

    return { chart, skippedMines };
}

export function parseQua(text: string, options?: QuaParseOptions): Chart {
    return parseQuaWithReport(text, options).chart;
}

function yamlQuote(rawValue: string): string {
    // One value per line: a line break would inject keys into the file
    const value = singleLine(rawValue);
    if (value === "") return "''";
    // Plain, "- x" starts a list and "null" is no text at all
    const reserved = /^(-( .*)?|null)$/i.test(value);
    if (
        !reserved &&
        /^[a-zA-Z0-9 _.\-()]+$/.test(value) &&
        value.trim() === value
    ) {
        return value;
    }
    return `'${value.replace(/'/g, "''")}'`;
}

// Serializes a Hiro Chart into Quaver's .qua YAML format.
function formatQuaHitSound(mask: number | undefined): string {
    if (!mask) return "";
    const parts: string[] = [];
    if ((mask & 2) !== 0) parts.push("Whistle");
    if ((mask & 4) !== 0) parts.push("Finish");
    if ((mask & 8) !== 0) parts.push("Clap");
    return parts.join(", ");
}

function parseNoteCustomSample(
    sound: string | undefined,
): { path: string; volume: number } | null {
    if (!sound) return null;
    const parts = sound.split(":");
    if (parts.length < 5) return null;
    const path = parts.slice(4).join(":").trim();
    if (!path) return null;
    const vol = Number(parts[3]);
    return {
        path,
        volume: Number.isFinite(vol)
            ? Math.min(100, Math.max(0, Math.round(vol)))
            : 100,
    };
}

// Drops float noise left by the BPM conversion (1.0000000000000002 -> 1)
function roundSvMultiplier(value: number): number {
    return clampRawSv(Number(value.toPrecision(12)));
}

// Inverse of buildSvPointsFromQua for BPMDoesNotAffectScrollVelocity: true.
// Hiro scrolls at (bpm / baseBpm) * sv and every red line resets sv to 1
// (see buildSvTrack); Quaver scrolls at its SV alone, which persists across
// red lines. Emits one Quaver SV wherever the resulting speed changes.
function bpmIndependentQuaSvs(
    timingPoints: readonly TimingPoint[],
    svPoints: readonly SVPoint[],
    songEndMs: number,
): QuaSvPoint[] {
    type SpeedEvent = { time: number; red: boolean; value: number };
    const events: SpeedEvent[] = [];
    for (const tp of timingPoints) {
        if (Number.isFinite(tp.bpm) && tp.bpm !== 0) {
            events.push({ time: tp.time, red: true, value: tp.bpm });
        }
    }
    for (const sv of svPoints) {
        if (Number.isFinite(sv.time) && Number.isFinite(sv.multiplier)) {
            events.push({ time: sv.time, red: false, value: sv.multiplier });
        }
    }
    // Red lines run before green lines when both share a timestamp
    events.sort(
        (a, b) =>
            a.time - b.time || (a.red === b.red ? 0 : a.red ? -1 : 1),
    );

    const baseBpm = dominantBpm(timingPoints, songEndMs);
    const firstRed = events.find((e) => e.red);
    let curBpm = firstRed ? firstRed.value : baseBpm;
    let curMult = 1;
    // InitialScrollVelocity is always written as 1
    let prev = 1;
    const out: QuaSvPoint[] = [];
    let i = 0;
    while (i < events.length) {
        const t = events[i].time;
        while (i < events.length && Math.abs(events[i].time - t) < 1e-6) {
            const ev = events[i];
            if (ev.red) {
                curBpm = ev.value;
                curMult = 1;
            } else {
                curMult = ev.value;
            }
            i++;
        }
        const speed = roundSvMultiplier((curBpm / baseBpm) * curMult);
        if (speed !== prev) {
            out.push({ startTime: roundTimingKey(t), multiplier: speed });
            prev = speed;
        }
    }
    return out;
}

// Serializes a Hiro Chart into Quaver's .qua YAML format.
export function writeQua(chart: Chart): string {
    const quaOrig =
        chart.original?.format === "qua" ? chart.original : undefined;
    const hasScratch = Boolean(quaOrig?.hasScratchKey && chart.keyCount >= 2);
    const modeKeys = hasScratch ? chart.keyCount - 1 : chart.keyCount;
    const writableNotes = chart.notes.filter((n) => n.type !== "lift");
    // Keep the map's SV mode: BPM-independent SVs are converted back
    const bpmIndependentSv = quaOrig?.bpmDoesNotAffectSv === true;

    // The file's own sample list comes first and unchanged (used or not), so
    // the KeySound indices read from it stay valid; new paths are appended
    const originalSamples = quaOrig?.customAudioSamples ?? [];
    const customSamples: QuaCustomSample[] = originalSamples.map((s) => ({
        path: s.path,
        extra: [...s.extra],
    }));
    const sampleIndexByPath = new Map<string, number>();
    customSamples.forEach((s, i) => {
        if (!sampleIndexByPath.has(s.path)) sampleIndexByPath.set(s.path, i + 1);
    });
    for (const n of writableNotes) {
        const sample = parseNoteCustomSample(n.sound);
        if (sample && !sampleIndexByPath.has(sample.path)) {
            customSamples.push({ path: sample.path, extra: [] });
            sampleIndexByPath.set(sample.path, customSamples.length);
        }
    }

    // Metadata that was empty in the file stays empty while it still shows
    // its placeholder
    const empty = quaOrig?.emptyFields ?? {};
    const metaOut = (
        value: string,
        wasEmpty: true | undefined,
        placeholder: string,
    ): string => (wasEmpty && value === placeholder ? "" : value);
    const m = chart.metadata;

    const lines: string[] = [
        `AudioFile: ${yamlQuote(chart.audioFile)}`,
        ...(chart.previewTimeMs !== undefined && chart.previewTimeMs >= 0
            ? [`SongPreviewTime: ${Math.round(chart.previewTimeMs)}`]
            : []),
        `BackgroundFile: ${yamlQuote(chart.backgroundFile ?? "")}`,
        `Mode: Keys${modeKeys}`,
        ...(hasScratch ? ["HasScratchKey: true"] : []),
        `Title: ${yamlQuote(metaOut(m.title, empty.title, QUA_PLACEHOLDER_TITLE))}`,
        `Artist: ${yamlQuote(metaOut(m.artist, empty.artist, QUA_PLACEHOLDER_ARTIST))}`,
        `Source: ${yamlQuote(m.source)}`,
        `Tags: ${yamlQuote(m.tags.join(" "))}`,
        `Creator: ${yamlQuote(metaOut(m.mapper, empty.mapper, QUA_PLACEHOLDER_ARTIST))}`,
        `DifficultyName: ${yamlQuote(metaOut(m.diffName, empty.diffName, `${chart.keyCount}K`))}`,
        `BPMDoesNotAffectScrollVelocity: ${bpmIndependentSv ? "true" : "false"}`,
        "InitialScrollVelocity: 1",
        ...(quaOrig?.extraBlocks ?? []),
    ];

    if (customSamples.length > 0) {
        lines.push("CustomAudioSamples:");
        for (const sample of customSamples) {
            lines.push(`- Path: ${yamlQuote(sample.path)}`);
            lines.push(...sample.extra);
        }
    }

    lines.push("TimingPoints:");
    if (chart.timingPoints.length === 0) {
        lines[lines.length - 1] = "TimingPoints: []";
    } else {
        for (const tp of chart.timingPoints) {
            lines.push(`- StartTime: ${roundTimingKey(tp.time)}`);
            lines.push(`  Bpm: ${roundBpm(tp.bpm)}`);
            if (tp.meter && tp.meter !== 4) {
                lines.push(`  Signature: ${formatQuaSignature(tp.meter)}`);
            }
            if (tp.hidden) {
                lines.push("  Hidden: true");
            }
        }
    }

    let songEndMs = 0;
    for (const n of writableNotes) {
        songEndMs = Math.max(songEndMs, isHoldNote(n) ? n.release : n.time);
    }
    const lastTp = chart.timingPoints[chart.timingPoints.length - 1];
    const quaSvs: QuaSvPoint[] = bpmIndependentSv
        ? bpmIndependentQuaSvs(
              chart.timingPoints,
              chart.svPoints,
              Math.max(songEndMs, lastTp?.time ?? 0),
          )
        : chart.svPoints.map((sv) => ({
              startTime: roundTimingKey(sv.time),
              multiplier: clampRawSv(sv.multiplier),
          }));

    if (quaSvs.length === 0) {
        lines.push("SliderVelocities: []");
    } else {
        lines.push("SliderVelocities:");
        for (const sv of quaSvs) {
            lines.push(`- StartTime: ${sv.startTime}`);
            lines.push(`  Multiplier: ${sv.multiplier}`);
        }
    }

    if (writableNotes.length === 0) {
        lines.push("HitObjects: []");
    } else {
        lines.push("HitObjects:");
        for (const n of writableNotes) {
            // Truncated like Quaver's own editor does (see usesWholeMsNotes)
            const time = osuTimeMs(n.time);
            lines.push(`- StartTime: ${time}`);
            lines.push(`  Lane: ${n.lane + 1}`);
            if (isHoldNote(n)) {
                const release = Math.max(time + 1, osuTimeMs(n.release));
                lines.push(`  EndTime: ${release}`);
            }
            if (n.type === "mine") {
                lines.push("  Type: Mine");
            }
            const hs = formatQuaHitSound(n.hitSound);
            if (hs) {
                lines.push(`  HitSound: ${hs}`);
            }
            if (n.quaEditorLayer !== undefined && n.quaEditorLayer > 0) {
                lines.push(`  EditorLayer: ${n.quaEditorLayer}`);
            }
            // Several KeySounds as read, and the first one still the note's
            // sound (not edited since): write them all back unchanged
            const allKeySounds = n.quaKeySounds;
            if (
                allKeySounds &&
                allKeySounds.length > 0 &&
                keySoundToSound(allKeySounds[0], originalSamples) === n.sound
            ) {
                lines.push("  KeySounds:");
                for (const ks of allKeySounds) {
                    lines.push(`  - Sample: ${ks.sample}`);
                    lines.push(`    Volume: ${ks.volume}`);
                }
                continue;
            }
            const sample = parseNoteCustomSample(n.sound);
            if (sample) {
                const idx = sampleIndexByPath.get(sample.path);
                if (idx !== undefined) {
                    lines.push("  KeySounds:");
                    lines.push(`  - Sample: ${idx}`);
                    lines.push(`    Volume: ${sample.volume}`);
                    continue;
                }
            }
            lines.push("  KeySounds: []");
        }
    }

    return lines.join("\n") + "\n";
}
