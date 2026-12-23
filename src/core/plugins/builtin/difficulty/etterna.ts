// Etterna MinaCalc v527 (MSD). The calculator itself is native C++ run by the
// Tauri backend (minacalc-rs); this module only prepares note rows and turns
// the skillset scores into a difficulty report. The backend is injected from
// the platform layer so core stays pure and testable.

import { isHoldNote, type Chart, type Note } from "../../../model";
import type {
    DifficultyBreakdownItem,
    DifficultyCalculator,
    DifficultyCalcOptions,
    DifficultyReport,
    DifficultyTimelineBin,
} from "./types";
import { playableChartNotes, unsupportedDifficultyReport } from "./types";

export const MINACALC_MIN_RATE = 0.7;
export const MINACALC_MAX_RATE = 2.0;
export const MINACALC_KEYMODES: readonly number[] = [4, 6, 7];

export interface MinaCalcRow {
    notes: number; // column bitmask (bit 0 = leftmost column)
    time: number; // seconds at 1.0x
}

export interface MinaCalcScores {
    rate: number;
    overall: number;
    stream: number;
    jumpstream: number;
    handstream: number;
    stamina: number;
    jackspeed: number;
    chordjack: number;
    technical: number;
}

// `cancelKey`: see DifficultyCalcOptions (a newer request with the same key
// supersedes this one, which then rejects)
export type MinaCalcBackend = (
    rows: MinaCalcRow[],
    keyCount: number,
    rates: number[],
    cancelKey?: string,
) => Promise<MinaCalcScores[]>;

// Rates each block of a chart on its own (null: nothing to rate in it)
export type MinaCalcBlocksBackend = (
    blocks: MinaCalcRow[][],
    keyCount: number,
    rate: number,
    cancelKey?: string,
) => Promise<(MinaCalcScores | null)[]>;

let backend: MinaCalcBackend | null = null;
let blocksBackend: MinaCalcBlocksBackend | null = null;

export function setMinaCalcBlocksBackend(
    fn: MinaCalcBlocksBackend | null,
): void {
    blocksBackend = fn;
}

export function setMinaCalcBackend(fn: MinaCalcBackend | null): void {
    backend = fn;
}

export function isMinaCalcRateSupported(rate: number): boolean {
    return (
        Number.isFinite(rate) &&
        rate >= MINACALC_MIN_RATE - 1e-4 &&
        rate <= MINACALC_MAX_RATE + 1e-4
    );
}

// Merges simultaneous note heads into MinaCalc rows. Mines are ignored and
// holds count as taps (MinaCalc rates note rows only).
export function buildMinaCalcRows(
    notes: readonly Note[],
    keyCount: number,
): MinaCalcRow[] {
    const byTime = new Map<number, number>();
    for (const n of notes) {
        if (n.type === "mine" || n.lane < 0 || n.lane >= keyCount) continue;
        // Microsecond grid so float times from .sm/.qua still form chords
        const key = Math.round(Math.max(0, n.time) * 1000);
        byTime.set(key, (byTime.get(key) ?? 0) | (1 << n.lane));
    }
    return [...byTime.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([us, mask]) => ({ notes: mask, time: us / 1_000_000 }));
}

const SKILLSETS: readonly {
    key: keyof Omit<MinaCalcScores, "rate" | "overall">;
    label: string;
    color: string;
}[] = [
    { key: "stream", label: "Stream", color: "#5ab0f0" },
    { key: "jumpstream", label: "Jumpstream", color: "#6ad0c0" },
    { key: "handstream", label: "Handstream", color: "#8ad06a" },
    { key: "stamina", label: "Stamina", color: "#f0c85a" },
    { key: "jackspeed", label: "JackSpeed", color: "#f07a5a" },
    { key: "chordjack", label: "Chordjack", color: "#f05a9a" },
    { key: "technical", label: "Technical", color: "#c58af0" },
];

export function buildEtternaReport(
    scores: MinaCalcScores,
    rate: number,
    rowCount: number,
    activeSec: number,
    noteCount: number,
    hasHolds: boolean,
): DifficultyReport {
    const breakdown: DifficultyBreakdownItem[] = SKILLSETS.map((s) => ({
        label: s.label,
        value: Math.max(0, scores[s.key]),
        valueLabel: scores[s.key].toFixed(2),
        color: s.color,
    }));
    const top = [...SKILLSETS].sort((a, b) => scores[b.key] - scores[a.key])[0];
    const overall = scores.overall;
    const overallNps = noteCount / Math.max(0.5, activeSec / rate);
    const warnings = hasHolds
        ? ["Hold notes are rated as taps: MinaCalc only rates note rows."]
        : [];

    return {
        calculatorId: etternaCalculator.id,
        calculatorName: etternaCalculator.name,
        rating: Math.round(overall * 100) / 100,
        unit: "MSD",
        rate,
        overallNps,
        peakStrain: Math.max(...SKILLSETS.map((s) => scores[s.key])),
        avgStrain: 0,
        metrics: [
            {
                label: "Overall MSD",
                value: overall.toFixed(2),
                hint: `Etterna MinaCalc v527 at ${rate.toFixed(2)}x (93% score goal)`,
                accent:
                    overall >= 28 ? "danger" : overall >= 20 ? "warn" : "accent",
            },
            {
                label: "Top skillset",
                value: top.label,
                hint: `${top.label} ${scores[top.key].toFixed(2)} MSD`,
            },
            {
                label: "Note rows",
                value: String(rowCount),
                hint: `${noteCount} notes merged into chord rows`,
            },
            {
                label: "Avg NPS",
                value: `${overallNps.toFixed(1)}/s`,
                hint: `Effective rate ${rate.toFixed(2)}x`,
            },
        ],
        breakdownTitle: "Skillsets (MSD)",
        breakdown,
        strainCurve: [],
        strainMaxTimeMs: 1,
        hardestSections: [],
        ...(warnings.length > 0 ? { warnings } : {}),
    };
}

const NO_BACKEND_REASON =
    "Etterna MinaCalc runs in Hiro's desktop backend, which is not available here.";

// Rows one blocks request may hold in total (MAX_ROWS in minacalc.rs, which
// refuses bigger requests with the same message)
const MAX_BLOCK_ROWS = 500_000;
const TOO_LONG_FOR_BLOCKS = "The chart is too long to rate in blocks.";

// Why MinaCalc cannot rate this chart at this rate (null when it can)
function unsupportedReason(keyCount: number, rate: number): string | null {
    if (!MINACALC_KEYMODES.includes(keyCount)) {
        return `Etterna MinaCalc only supports 4K, 6K and 7K charts; this chart is ${keyCount}K.`;
    }
    if (!isMinaCalcRateSupported(rate)) {
        return `Etterna MinaCalc only rates ${MINACALC_MIN_RATE.toFixed(2)}x–${MINACALC_MAX_RATE.toFixed(2)}x (selected ${rate.toFixed(2)}x).`;
    }
    return null;
}

// MSD of every `blockMs` of the chart, each block rated on its own. MinaCalc
// does not give its per-interval values, so this is close to them but not
// equal: pure rolls read too high, streams a little low.
export async function calculateEtternaBlocks(
    chart: Chart,
    rate: number,
    blockMs: number,
    cancelKey?: string,
): Promise<DifficultyTimelineBin[]> {
    const reason = unsupportedReason(chart.keyCount, rate);
    if (reason) throw new Error(reason);
    if (!blocksBackend) throw new Error(NO_BACKEND_REASON);

    const blockSec = blockMs / 1000;
    const byBlock = new Map<number, MinaCalcRow[]>();
    const played = playableChartNotes(chart);
    for (const row of buildMinaCalcRows(played, chart.keyCount)) {
        const block = Math.floor(row.time / blockSec + 1e-9);
        const local = {
            notes: row.notes,
            time: Math.max(0, row.time - block * blockSec),
        };
        const rows = byBlock.get(block);
        if (rows) rows.push(local);
        else byBlock.set(block, [local]);
    }
    const blocks = [...byBlock.keys()];
    if (blocks.length === 0) return [];
    const scores = await blocksBackend(
        [...byBlock.values()],
        chart.keyCount,
        rate,
        cancelKey,
    );
    const out: DifficultyTimelineBin[] = [];
    blocks.forEach((block, i) => {
        const overall = scores[i]?.overall;
        if (overall === undefined || !(overall > 0)) return;
        out.push({
            startMs: block * blockMs,
            endMs: (block + 1) * blockMs,
            value: overall,
        });
    });
    return out;
}

// MSD of a window of `windowMs` starting at every start (sorted), each rated
// on its own like calculateEtternaBlocks. Each result lasts until the next
// start; windows without notes are left out.
export async function calculateEtternaWindows(
    chart: Chart,
    rate: number,
    starts: readonly number[],
    windowMs: number,
    cancelKey?: string,
): Promise<DifficultyTimelineBin[]> {
    const reason = unsupportedReason(chart.keyCount, rate);
    if (reason) throw new Error(reason);
    if (!blocksBackend) throw new Error(NO_BACKEND_REASON);

    const rows = buildMinaCalcRows(playableChartNotes(chart), chart.keyCount);
    const windowSec = windowMs / 1000;
    const rated: number[] = [];
    const windows: MinaCalcRow[][] = [];
    // Overlapping windows copy the same rows: stop before building a
    // request the backend would refuse anyway
    let totalRows = 0;
    let first = 0;
    for (let i = 0; i < starts.length; i++) {
        const startSec = starts[i] / 1000;
        const endSec = startSec + windowSec;
        // Starts only grow: rows before this window are never needed again
        while (first < rows.length && rows[first].time < startSec - 1e-9) {
            first++;
        }
        const local: MinaCalcRow[] = [];
        for (let r = first; r < rows.length; r++) {
            const row = rows[r];
            if (row.time >= endSec - 1e-9) break;
            local.push({
                notes: row.notes,
                time: Math.max(0, row.time - startSec),
            });
        }
        if (local.length === 0) continue;
        totalRows += local.length;
        if (totalRows > MAX_BLOCK_ROWS) throw new Error(TOO_LONG_FOR_BLOCKS);
        rated.push(i);
        windows.push(local);
    }
    if (windows.length === 0) return [];
    const scores = await blocksBackend(
        windows,
        chart.keyCount,
        rate,
        cancelKey,
    );
    const out: DifficultyTimelineBin[] = [];
    rated.forEach((index, i) => {
        const overall = scores[i]?.overall;
        if (overall === undefined || !(overall > 0)) return;
        const start = starts[index];
        out.push({
            startMs: start,
            endMs:
                index + 1 < starts.length ? starts[index + 1] : start + windowMs,
            value: overall,
        });
    });
    return out;
}

export async function calculateEtternaDifficulty(
    chart: Chart,
    options: DifficultyCalcOptions,
): Promise<DifficultyReport> {
    const rate = options.rate || 1;
    const keyCount = chart.keyCount;

    const reason = unsupportedReason(keyCount, rate);
    if (reason) {
        return unsupportedDifficultyReport(etternaCalculator, rate, reason);
    }
    if (!backend) {
        return unsupportedDifficultyReport(
            etternaCalculator,
            rate,
            NO_BACKEND_REASON,
        );
    }

    const playable = playableChartNotes(chart).filter(
        (n) => n.lane >= 0 && n.lane < keyCount,
    );
    const rows = buildMinaCalcRows(playable, keyCount);
    if (rows.length < 2) {
        return unsupportedDifficultyReport(
            etternaCalculator,
            rate,
            "Etterna MinaCalc needs at least 2 note rows.",
        );
    }

    const [scores] = await backend(rows, keyCount, [rate], options.cancelKey);
    if (!scores) {
        throw new Error("MinaCalc returned no result.");
    }
    const activeSec = Math.max(
        0,
        rows[rows.length - 1].time - rows[0].time,
    );
    return buildEtternaReport(
        scores,
        rate,
        rows.length,
        activeSec,
        playable.length,
        playable.some((n) => isHoldNote(n)),
    );
}

export const etternaCalculator: DifficultyCalculator = {
    id: "etterna",
    name: "Etterna MinaCalc (MSD v527)",
    shortName: "Etterna MSD",
    unit: "MSD",
    description:
        "Etterna's MinaCalc v527 run natively through minacalc-rs: overall MSD plus Stream, Jumpstream, Handstream, Stamina, JackSpeed, Chordjack and Technical skillsets (4K/6K/7K, 0.70x–2.00x).",
    supportedKeysLabel: "4K/6K/7K",
    supports: (chart) => MINACALC_KEYMODES.includes(chart.keyCount),
    compute: calculateEtternaDifficulty,
};
