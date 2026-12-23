import {
    collectExportAssets,
    shiftChartTiming,
    type ExportAssetOptions,
    type ExportFileEntry,
} from "./exportChart";
import { chartFormat, isHoldNote, type Chart } from "./model";
import { buildSetFolderName, sanitizeNamePart } from "./newChart";
import { isChartNoteUnjudgeable } from "./smTiming";
import { truncateUtf16 } from "./textEncoding";

export interface BuiltinExportTemplate {
    id: string;
    name: string;
    extension: string;
    description: string;
    template: string;
}

export const BUILTIN_EXPORT_TEMPLATES: readonly BuiltinExportTemplate[] = [
    {
        id: "json",
        name: "JSON (Game Engine)",
        extension: "json",
        description:
            "Structured JSON with metadata, timing points, SVs, and notes.",
        template: `{
  "title": "{{titleJson}}",
  "artist": "{{artistJson}}",
  "mapper": "{{mapperJson}}",
  "difficulty": "{{diffNameJson}}",
  "keyCount": {{keyCount}},
  "audioFile": "{{audioFileJson}}",
  "backgroundFile": "{{backgroundFileJson}}",
  "bpm": {{bpm}},
  "timingPoints": [
{{#timingPoints}}
    { "time": {{time}}, "bpm": {{bpm}}, "meter": {{meter}} }{{#notLast}},{{/notLast}}
{{/timingPoints}}
  ],
  "svPoints": [
{{#svPoints}}
    { "time": {{time}}, "multiplier": {{multiplier}} }{{#notLast}},{{/notLast}}
{{/svPoints}}
  ],
  "notes": [
{{#notes}}
    { "lane": {{lane}}, "time": {{time}}, "type": "{{type}}"{{#isHold}}, "release": {{release}}{{/isHold}}{{#isFake}}, "fake": true{{/isFake}} }{{#notLast}},{{/notLast}}
{{/notes}}
  ]
}
`,
    },
    {
        id: "csv",
        name: "CSV (Note Table)",
        extension: "csv",
        description:
            "Spreadsheet-friendly table of notes with timestamps and durations.",
        template: `time_ms,lane,type,release_ms,duration_ms,fake
{{#notes}}
{{time}},{{lane}},{{type}},{{release}},{{duration}},{{#isFake}}1{{/isFake}}{{^isFake}}0{{/isFake}}
{{/notes}}`,
    },
    {
        id: "plain",
        name: "Plain Text Sections (.txt)",
        extension: "txt",
        description:
            "Readable key-value sections for custom rhythm game parsers.",
        template: `[META]
Title={{title}}
Artist={{artist}}
Mapper={{mapper}}
Difficulty={{diffName}}
Keys={{keyCount}}
Audio={{audioFile}}
{{#backgroundFile}}
Background={{backgroundFile}}
{{/backgroundFile}}

[TIMING]
{{#timingPoints}}
{{time}},{{bpm}},{{meter}}
{{/timingPoints}}

{{#svPoints}}
{{#isFirst}}
[SV]
{{/isFirst}}
{{time}},{{multiplier}}
{{/svPoints}}

[NOTES]
{{#notes}}
{{time}}:{{lane}}:{{type}}{{#isHold}}:{{release}}{{/isHold}}{{#isFake}}:fake{{/isFake}}
{{/notes}}
`,
    },
    {
        id: "minimal",
        name: "Minimal Notes Only (.txt)",
        extension: "txt",
        description: "Compact line-per-note format (time_ms lane1 release_ms).",
        template: `# {{artist}} - {{title}} [{{diffName}}] ({{keyCount}}K, {{noteCount}} notes)
{{#notes}}
{{time}} {{lane1}}{{#isHold}} {{release}}{{/isHold}}
{{/notes}}`,
    },
];

export interface TemplateTokenGuideItem {
    token: string;
    hint: string;
}

export const TEMPLATE_GUIDE_SECTIONS: readonly {
    title: string;
    items: readonly TemplateTokenGuideItem[];
}[] = [
    {
        title: "Chart & Metadata",
        items: [
            { token: "{{title}}", hint: "Song title (+ {{titleJson}})" },
            { token: "{{artist}}", hint: "Artist (+ {{artistJson}})" },
            { token: "{{mapper}}", hint: "Creator (+ {{mapperJson}})" },
            {
                token: "{{diffName}}",
                hint: "Difficulty name (+ {{diffNameJson}})",
            },
            { token: "{{keyCount}}", hint: "Lane count (4, 7, …)" },
            { token: "{{audioFile}}", hint: "Audio file name" },
            { token: "{{backgroundFile}}", hint: "Background file name" },
            {
                token: "{{previewTime}} / {{previewTimeSec}}",
                hint: "Song preview start in ms / seconds (empty without one; use {{#previewTime}})",
            },
            {
                token: "{{bpm}}",
                hint: "Initial BPM (also {{minBpm}}, {{maxBpm}})",
            },
            { token: "{{hp}} / {{od}}", hint: "HP drain & OD accuracy" },
            {
                token: "{{noteCount}}",
                hint: "Total notes (also {{riceCount}}, {{lnCount}}, {{rollCount}}, {{mineCount}}, {{liftCount}})",
            },
        ],
    },
    {
        title: "Loops & Note Fields",
        items: [
            { token: "{{#notes}}…{{/notes}}", hint: "Loop over every note" },
            { token: "{{lane}} / {{lane1}}", hint: "0-based / 1-based column" },
            {
                token: "{{time}} / {{timeSec}}",
                hint: "Start time in ms / seconds",
            },
            {
                token: "{{release}} / {{duration}}",
                hint: "End ms / hold length ms",
            },
            { token: "{{type}}", hint: "rice, ln, roll, mine, or lift" },
            {
                token: "{{#isHold}} / {{#isRice}} / {{#isMine}} / {{#isRoll}} / {{#isLift}} / {{#isFake}}",
                hint: "Type/flag conditionals (use {{^flag}} for inverse)",
            },
            {
                token: "{{#notLast}},{{/notLast}}",
                hint: "Emit separator except on last item",
            },
            {
                token: "{{#timingPoints}}…{{/timingPoints}}",
                hint: "Fields: {{time}}, {{bpm}}, {{beatLength}}, {{meter}}",
            },
            {
                token: "{{#svPoints}}…{{/svPoints}}",
                hint: "Fields: {{time}}, {{multiplier}}",
            },
            {
                token: "{{#breaks}}…{{/breaks}}",
                hint: "Fields: {{start}}, {{end}}, {{duration}}",
            },
        ],
    },
];

type TemplateScalar = string | number | boolean;
type TemplateRecord = Record<string, TemplateScalar | TemplateRecord[]>;

type AstNode =
    | { kind: "text"; value: string }
    | { kind: "var"; name: string }
    | {
          kind: "section";
          name: string;
          inverted: boolean;
          children: AstNode[];
      };

export interface TemplateRenderResult {
    output: string;
    errors: string[];
}

function escapeJsonString(raw: string): string {
    return JSON.stringify(raw).slice(1, -1);
}

function formatSec(ms: number): string {
    return (ms / 1000).toFixed(3);
}

function roundNumber(val: number, decimals: number = 3): number {
    if (!Number.isFinite(val)) return 0;
    const f = 10 ** decimals;
    const r = Math.round(val * f) / f;
    return Object.is(r, -0) ? 0 : r;
}

// Removes structural whitespace/newline on lines that only contain a single
// section open/close tag (Mustache standalone tag rule).
function stripStandaloneTagLines(template: string): string {
    return template.replace(
        /^[ \t]*(\{\{[#^/][a-zA-Z0-9_]+\}\})[ \t]*(\r?\n|$)/gm,
        "$1",
    );
}

function parseTemplateAst(template: string): {
    nodes: AstNode[];
    errors: string[];
} {
    const cleaned = stripStandaloneTagLines(template);
    const errors: string[] = [];
    const root: AstNode[] = [];
    const stack: {
        name: string;
        inverted: boolean;
        children: AstNode[];
    }[] = [];

    const tagRe = /\{\{\s*([#^/]?)\s*([a-zA-Z0-9_]+)\s*\}\}/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    const currentChildren = () =>
        stack.length > 0 ? stack[stack.length - 1].children : root;

    while ((match = tagRe.exec(cleaned)) !== null) {
        if (match.index > lastIndex) {
            currentChildren().push({
                kind: "text",
                value: cleaned.slice(lastIndex, match.index),
            });
        }
        lastIndex = match.index + match[0].length;

        const prefix = match[1];
        const name = match[2];

        if (prefix === "#" || prefix === "^") {
            stack.push({
                name,
                inverted: prefix === "^",
                children: [],
            });
        } else if (prefix === "/") {
            if (stack.length === 0) {
                errors.push(`Unexpected closing tag {{/${name}}}.`);
                continue;
            }
            const top = stack.pop()!;
            if (top.name !== name) {
                errors.push(
                    `Mismatched closing tag {{/${name}}} (expected {{/${top.name}}}).`,
                );
            }
            currentChildren().push({
                kind: "section",
                name: top.name,
                inverted: top.inverted,
                children: top.children,
            });
        } else {
            currentChildren().push({ kind: "var", name });
        }
    }

    if (lastIndex < cleaned.length) {
        currentChildren().push({
            kind: "text",
            value: cleaned.slice(lastIndex),
        });
    }

    while (stack.length > 0) {
        const unclosed = stack.pop()!;
        errors.push(`Unclosed block tag {{#${unclosed.name}}}.`);
        currentChildren().push({
            kind: "section",
            name: unclosed.name,
            inverted: unclosed.inverted,
            children: unclosed.children,
        });
    }

    return { nodes: root, errors };
}

function lookupValue(
    scopes: readonly TemplateRecord[],
    name: string,
): TemplateScalar | TemplateRecord[] | undefined {
    for (let i = scopes.length - 1; i >= 0; i--) {
        if (Object.prototype.hasOwnProperty.call(scopes[i], name)) {
            return scopes[i][name];
        }
    }
    return undefined;
}

function isTruthy(val: TemplateScalar | TemplateRecord[] | undefined): boolean {
    if (val === undefined || val === false || val === "") return false;
    if (Array.isArray(val)) return val.length > 0;
    return true;
}

// Nested list blocks multiply ({{#notes}} inside {{#notes}} is notes²), so a
// template could freeze the UI long before Rust's 64 MB write limit. Output
// size and work (visited nodes, even with empty bodies) are both capped.
const MAX_TEMPLATE_OUTPUT_CHARS = 64 * 1024 * 1024;
const MAX_TEMPLATE_RENDER_STEPS = 10_000_000;

interface RenderBudget {
    chars: number;
    steps: number;
    exceeded: boolean;
}

function renderNodes(
    nodes: readonly AstNode[],
    scopes: readonly TemplateRecord[],
    budget: RenderBudget,
): string {
    const out: string[] = [];
    const emit = (text: string) => {
        budget.chars += text.length;
        if (budget.chars > MAX_TEMPLATE_OUTPUT_CHARS) {
            budget.exceeded = true;
            return;
        }
        out.push(text);
    };
    // One unit of work (a node or a list item); false once over budget
    const step = (): boolean => {
        if (budget.exceeded) return false;
        budget.steps++;
        if (budget.steps > MAX_TEMPLATE_RENDER_STEPS) {
            budget.exceeded = true;
            return false;
        }
        return true;
    };

    for (const node of nodes) {
        if (!step()) break;
        if (node.kind === "text") {
            emit(node.value);
            continue;
        }
        if (node.kind === "var") {
            const val = lookupValue(scopes, node.name);
            if (val !== undefined && !Array.isArray(val)) {
                emit(String(val));
            }
            continue;
        }

        const val = lookupValue(scopes, node.name);
        if (node.inverted) {
            if (!isTruthy(val)) {
                out.push(renderNodes(node.children, scopes, budget));
            }
            continue;
        }

        if (Array.isArray(val)) {
            for (const item of val) {
                if (!step()) break;
                out.push(renderNodes(node.children, [...scopes, item], budget));
            }
        } else if (isTruthy(val)) {
            out.push(renderNodes(node.children, scopes, budget));
        }
    }

    return out.join("");
}

function buildChartTemplateContext(chart: Chart): TemplateRecord {
    let riceCount = 0;
    let lnCount = 0;
    let rollCount = 0;
    let mineCount = 0;
    let liftCount = 0;
    let fakeCount = 0;

    const noteItems: TemplateRecord[] = chart.notes.map((n, idx) => {
        const hold = isHoldNote(n);
        const time = Math.round(n.time);
        const release = hold ? Math.round(n.release) : time;
        const duration = hold ? Math.max(0, release - time) : 0;
        const fake = isChartNoteUnjudgeable(chart, n);

        if (n.type === "rice") riceCount++;
        else if (n.type === "ln") lnCount++;
        else if (n.type === "roll") rollCount++;
        else if (n.type === "mine") mineCount++;
        else if (n.type === "lift") liftCount++;
        if (fake) fakeCount++;

        const isLast = idx === chart.notes.length - 1;
        return {
            index: idx,
            index1: idx + 1,
            id: n.id,
            lane: n.lane,
            lane1: n.lane + 1,
            time,
            timeSec: formatSec(time),
            release,
            releaseSec: formatSec(release),
            duration,
            type: n.type,
            hitSound: n.hitSound ?? 0,
            sound: n.sound ?? "",
            soundJson: escapeJsonString(n.sound ?? ""),
            isRice: n.type === "rice",
            isLn: n.type === "ln",
            isRoll: n.type === "roll",
            isHold: hold,
            isMine: n.type === "mine",
            isLift: n.type === "lift",
            isFake: fake,
            isFirst: idx === 0,
            isLast,
            notLast: !isLast,
        };
    });

    let minBpm = Infinity;
    let maxBpm = -Infinity;
    const timingItems: TemplateRecord[] = chart.timingPoints.map((tp, idx) => {
        const absBpm = Math.abs(tp.bpm);
        if (absBpm > 0) {
            if (absBpm < minBpm) minBpm = absBpm;
            if (absBpm > maxBpm) maxBpm = absBpm;
        }
        const isLast = idx === chart.timingPoints.length - 1;
        return {
            index: idx,
            index1: idx + 1,
            time: roundNumber(tp.time, 3),
            timeSec: formatSec(tp.time),
            bpm: roundNumber(tp.bpm, 3),
            beatLength: tp.bpm !== 0 ? roundNumber(60000 / tp.bpm, 6) : 0,
            meter: tp.meter || 4,
            isFirst: idx === 0,
            isLast,
            notLast: !isLast,
        };
    });

    const initialBpm = roundNumber(chart.timingPoints[0]?.bpm ?? 120, 3);
    if (!Number.isFinite(minBpm)) minBpm = initialBpm;
    if (!Number.isFinite(maxBpm)) maxBpm = initialBpm;

    const svItems: TemplateRecord[] = chart.svPoints.map((sv, idx) => {
        const isLast = idx === chart.svPoints.length - 1;
        return {
            index: idx,
            index1: idx + 1,
            time: roundNumber(sv.time, 3),
            timeSec: formatSec(sv.time),
            multiplier: roundNumber(sv.multiplier, 4),
            isFirst: idx === 0,
            isLast,
            notLast: !isLast,
        };
    });

    const breakItems: TemplateRecord[] = chart.breaks.map((br, idx) => {
        const isLast = idx === chart.breaks.length - 1;
        return {
            index: idx,
            index1: idx + 1,
            start: Math.round(br.start),
            end: Math.round(br.end),
            duration: Math.max(0, Math.round(br.end - br.start)),
            isFirst: idx === 0,
            isLast,
            notLast: !isLast,
        };
    });

    const rawBookmarks = chart.bookmarks ?? [];
    const bookmarkItems: TemplateRecord[] = rawBookmarks.map((t, idx) => {
        const isLast = idx === rawBookmarks.length - 1;
        return {
            index: idx,
            index1: idx + 1,
            time: Math.round(t),
            timeSec: formatSec(t),
            isFirst: idx === 0,
            isLast,
            notLast: !isLast,
        };
    });

    const bg = chart.backgroundFile ?? "";
    const tagsStr = chart.metadata.tags.join(" ");

    return {
        format: chartFormat(chart),
        title: chart.metadata.title,
        titleJson: escapeJsonString(chart.metadata.title),
        artist: chart.metadata.artist,
        artistJson: escapeJsonString(chart.metadata.artist),
        mapper: chart.metadata.mapper,
        mapperJson: escapeJsonString(chart.metadata.mapper),
        diffName: chart.metadata.diffName,
        diffNameJson: escapeJsonString(chart.metadata.diffName),
        source: chart.metadata.source,
        sourceJson: escapeJsonString(chart.metadata.source),
        tags: tagsStr,
        tagsJson: escapeJsonString(tagsStr),
        keyCount: chart.keyCount,
        hp: chart.difficulty?.hp ?? 8,
        od: chart.difficulty?.od ?? 8,
        audioFile: chart.audioFile,
        audioFileJson: escapeJsonString(chart.audioFile),
        backgroundFile: bg,
        backgroundFileJson: escapeJsonString(bg),
        previewTime: chart.previewTimeMs ?? "",
        previewTimeSec:
            chart.previewTimeMs !== undefined
                ? formatSec(chart.previewTimeMs)
                : "",
        bpm: initialBpm,
        minBpm: roundNumber(minBpm, 3),
        maxBpm: roundNumber(maxBpm, 3),
        noteCount: chart.notes.length,
        riceCount,
        lnCount,
        rollCount,
        mineCount,
        liftCount,
        fakeCount,
        timingCount: timingItems.length,
        svCount: svItems.length,
        breakCount: breakItems.length,
        bookmarkCount: bookmarkItems.length,
        notes: noteItems,
        timingPoints: timingItems,
        svPoints: svItems,
        breaks: breakItems,
        bookmarks: bookmarkItems,
    };
}

export function renderChartTemplate(
    chart: Chart,
    template: string,
    offsetMs: number = 0,
): TemplateRenderResult {
    const shifted = shiftChartTiming(chart, offsetMs);
    const { nodes, errors } = parseTemplateAst(template);
    const ctx = buildChartTemplateContext(shifted);
    const budget: RenderBudget = { chars: 0, steps: 0, exceeded: false };
    const output = renderNodes(nodes, [ctx], budget);
    if (budget.exceeded) {
        return {
            output: "",
            errors: [
                ...errors,
                "Template output is too large (limit 64 MB). Check for list blocks nested inside each other, like {{#notes}} inside {{#notes}}.",
            ],
        };
    }
    return { output, errors };
}

function sanitizeTemplateExtension(raw: string): string {
    const cleaned = raw
        .trim()
        .replace(/^\.+/, "")
        .replace(/[^a-zA-Z0-9_-]/g, "");
    return cleaned.slice(0, 16) || "txt";
}

function buildTemplateFileName(chart: Chart, extension: string): string {
    const ext = sanitizeTemplateExtension(extension);
    const a = sanitizeNamePart(chart.metadata.artist, "Unknown Artist");
    const t = sanitizeNamePart(chart.metadata.title, "Untitled");
    const d = sanitizeNamePart(chart.metadata.diffName, `${chart.keyCount}K`);
    const base = truncateUtf16(`${a} - ${t} [${d}]`, 120).trim();
    return `${base}.${ext}`;
}

export interface TemplateExportPlan {
    isPackage: boolean;
    extension: string;
    suggestedFileName: string;
    wrapperFolder?: string;
    chartFile: ExportFileEntry;
    assetFiles: string[];
    errors: string[];
}

export interface BuildTemplateExportOptions extends ExportAssetOptions {
    template: string;
    extension: string;
    packZip: boolean;
    wrapInFolder: boolean;
    offsetMs?: number;
}

export function buildTemplateExportPlan(
    chart: Chart,
    options: BuildTemplateExportOptions,
): TemplateExportPlan {
    const offsetMs =
        options.offsetMs !== undefined && Number.isFinite(options.offsetMs)
            ? options.offsetMs
            : 0;
    const rendered = renderChartTemplate(chart, options.template, offsetMs);
    const ext = sanitizeTemplateExtension(options.extension);
    const chartFileName = buildTemplateFileName(chart, ext);
    const folderBase = buildSetFolderName(
        chart.metadata.artist,
        chart.metadata.title,
    );
    const assetFiles = options.packZip
        ? collectExportAssets([chart], options)
        : [];

    return {
        isPackage: options.packZip,
        extension: options.packZip ? "zip" : ext,
        suggestedFileName: options.packZip
            ? `${folderBase}.zip`
            : chartFileName,
        ...(options.packZip && options.wrapInFolder
            ? { wrapperFolder: folderBase }
            : {}),
        chartFile: {
            fileName: chartFileName,
            content: rendered.output,
        },
        assetFiles,
        errors: rendered.errors,
    };
}
