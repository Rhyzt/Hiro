import { chartFormat, type Chart } from "../../../model";
import type {
    AnalysisBlock,
    AnalysisMetricItem,
    AnalysisTableRow,
    HiroPlugin,
} from "../../types";
import { etternaCalculator } from "./etterna";
import { osuManiaCalculator } from "./osuMania";
import { quaverCalculator } from "./quaver";
import { SUNNY_DEFAULT_OD, sunnyCalculator } from "./sunny";
import type {
    DifficultyCalcOptions,
    DifficultyCalculator,
    DifficultyReport,
} from "./types";
import { unsupportedDifficultyReport } from "./types";

// Add future VSRG difficulty calculators (BMS, o2jam, etc.) here.
export const DIFFICULTY_CALCULATORS: readonly DifficultyCalculator[] = [
    osuManiaCalculator,
    quaverCalculator,
    sunnyCalculator,
    etternaCalculator,
];

const QUICK_RATES = [0.75, 1.0, 1.25, 1.5] as const;

type RateMode = "editor" | "1.0" | "0.75" | "1.5" | "custom";
type OdMode = "chart" | "custom";

// Runs worker-safe calculators off the main thread (set by the platform
// layer). Without it every calculator runs inline, as in tests.
export type DifficultyWorkerExecutor = (
    calcId: string,
    chart: Chart,
    options: DifficultyCalcOptions,
) => Promise<DifficultyReport>;

let workerExecutor: DifficultyWorkerExecutor | null = null;

export function setDifficultyWorkerExecutor(
    fn: DifficultyWorkerExecutor | null,
): void {
    workerExecutor = fn;
}

// Computes one report, refusing keymodes the calculator can't rate
export async function computeDifficulty(
    calc: DifficultyCalculator,
    chart: Chart,
    options: DifficultyCalcOptions,
): Promise<DifficultyReport> {
    if (calc.supports && !calc.supports(chart)) {
        return unsupportedDifficultyReport(
            calc,
            options.rate,
            `${calc.shortName} only supports ${calc.supportedKeysLabel ?? "other"} charts; this chart is ${chart.keyCount}K.`,
        );
    }
    if (workerExecutor && calc.workerSafe) {
        return workerExecutor(calc.id, chart, options);
    }
    return calc.compute(chart, options);
}

function formatRating(
    calc: DifficultyCalculator,
    report: DifficultyReport,
    withUnit = true,
): string {
    if (report.unsupported) return "N/A";
    if (calc.unit === "★") return `${report.rating.toFixed(2)}★`;
    return withUnit
        ? `${report.rating.toFixed(2)} ${calc.unit}`
        : report.rating.toFixed(2);
}

function formatMsShort(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const m = Math.floor(safe / 60000);
    const s = Math.floor((safe % 60000) / 1000);
    const tenths = Math.floor((safe % 1000) / 100);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

function resolveRate(
    rateMode: RateMode,
    customRate: number,
    editorRate: number,
): number {
    switch (rateMode) {
        case "editor":
            return Math.min(3, Math.max(0.1, editorRate || 1));
        case "0.75":
            return 0.75;
        case "1.5":
            return 1.5;
        case "custom":
            return Math.min(3, Math.max(0.1, customRate || 1));
        case "1.0":
        default:
            return 1.0;
    }
}

export function getDifficultyCalculator(
    id: string,
): DifficultyCalculator | undefined {
    return DIFFICULTY_CALCULATORS.find((c) => c.id === id);
}

// Calculator of the map's own game. MinaCalc only rates some keymodes: other
// .sm / .ssc charts use the osu!mania one (it rates every keymode).
export function defaultCalculatorId(chart: Chart): string {
    switch (chartFormat(chart)) {
        case "qua":
            return "quaver";
        case "sm":
        case "ssc":
            return etternaCalculator.supports?.(chart) === false
                ? "osu-mania"
                : "etterna";
        default:
            return "osu-mania";
    }
}

function buildSingleCalculatorBlocks(
    calc: DifficultyCalculator,
    report: DifficultyReport,
    maxTimeMs: number,
    rateTableRows: AnalysisTableRow[] | null,
): AnalysisBlock[] {
    if (report.unsupported) {
        const notice: AnalysisBlock[] = [
            {
                type: "notice",
                tone: "warn",
                text: report.unsupported,
            },
        ];
        // Rates the calculator does support are still listed (e.g. MinaCalc
        // outside 0.70x–2.00x)
        const hasSupportedRate = rateTableRows?.some(
            (r) => r.cells[1] !== "N/A",
        );
        if (rateTableRows && hasSupportedRate) {
            notice.push({
                type: "table",
                title: "Rate scaling (HT / NM / DT)",
                columns: ["Rate", "Rating", "Avg NPS"],
                rows: rateTableRows,
            });
        }
        return notice;
    }

    const blocks: AnalysisBlock[] = [
        {
            type: "metrics",
            title: `${calc.shortName} · ${report.rate.toFixed(2)}x`,
            items: report.metrics,
        },
    ];

    if (report.strainCurve.length > 0) {
        blocks.push({
            type: "series",
            title: "Strain over time (click to seek)",
            yLabel: calc.unit === "★" ? "strain" : calc.unit,
            xMaxMs: Math.max(maxTimeMs, report.strainMaxTimeMs),
            points: report.strainCurve,
            threshold: report.avgStrain,
        });
    }

    if (report.breakdown.length > 0) {
        blocks.push({
            type: "bars",
            title: report.breakdownTitle,
            items: report.breakdown,
        });
    }

    if (report.hardestSections.length > 0) {
        blocks.push({
            type: "table",
            title: "Hardest sections (click to jump & select)",
            columns: ["#", "Time", "Strain", "Notes"],
            rows: report.hardestSections.map((sec, i) => ({
                cells: [
                    `#${i + 1}`,
                    formatMsShort(sec.startMs),
                    sec.strain.toFixed(1),
                    String(sec.noteCount),
                ],
                timeMs: sec.startMs,
                noteIds: sec.noteIds,
            })),
        });
    }

    if (rateTableRows) {
        blocks.push({
            type: "table",
            title: "Rate scaling (HT / NM / DT)",
            columns: ["Rate", "Rating", "Avg NPS"],
            rows: rateTableRows,
        });
    }

    return blocks;
}

export const difficultyCalculatorPlugin: HiroPlugin = {
    meta: {
        id: "builtin.difficulty-calculator",
        name: "Difficulty Calculator (SR)",
        version: "1.1.0",
        author: "Hiro",
        description:
            "Computes Star Rating and strain breakdown for osu!mania, Quaver, Sunny's Star Rating and Etterna MinaCalc, supporting custom playback rates.",
        category: "analysis",
        kind: "analysis",
        source: "builtin",
        params: [
            {
                key: "ruleset",
                label: "Calculator",
                type: "select",
                default: "osu-mania",
                options: [
                    ...DIFFICULTY_CALCULATORS.map((c) => ({
                        value: c.id,
                        label: c.supportedKeysLabel
                            ? `${c.name} · ${c.supportedKeysLabel}`
                            : c.name,
                    })),
                    { value: "compare", label: "Compare all calculators" },
                ],
            },
            {
                key: "rateMode",
                label: "Playback rate",
                type: "select",
                default: "editor",
                options: [
                    { value: "editor", label: "Active editor rate" },
                    { value: "1.0", label: "1.00x (Nomod)" },
                    { value: "0.75", label: "0.75x (HT)" },
                    { value: "1.5", label: "1.50x (DT)" },
                    { value: "custom", label: "Custom rate" },
                ],
            },
            {
                key: "customRate",
                label: "Custom rate",
                type: "number",
                default: 1.25,
                min: 0.5,
                max: 2.0,
                step: 0.05,
                unit: "x",
                visibleWhen: { key: "rateMode", equals: "custom" },
            },
            {
                key: "odMode",
                label: "OD (Sunny's SR)",
                type: "select",
                default: "chart",
                options: [
                    {
                        value: "chart",
                        label: `Chart OD (${SUNNY_DEFAULT_OD} if not .osu)`,
                    },
                    { value: "custom", label: "Custom OD" },
                ],
                description:
                    "Sunny's Star Rating depends on the hit window. Non-osu! charts use OD 8 unless overridden.",
                visibleWhen: { key: "ruleset", in: ["sunny", "compare"] },
            },
            {
                key: "customOd",
                label: "Custom OD",
                type: "number",
                default: SUNNY_DEFAULT_OD,
                min: 0,
                max: 10,
                step: 0.1,
                visibleWhen: { key: "odMode", equals: "custom" },
            },
            {
                key: "showRateTable",
                label: "Include HT / DT rate table",
                type: "boolean",
                default: true,
                description:
                    "Adds a quick table showing how difficulty scales across 0.75x, 1.0x, 1.25x, and 1.5x.",
            },
        ],
    },
    async run(ctx, params) {
        const playableCount = ctx.chart.notes.reduce(
            (count, n) => (n.type === "mine" ? count : count + 1),
            0,
        );
        if (playableCount < 2) {
            return {
                type: "analysis",
                summary:
                    "Chart needs at least 2 notes to calculate difficulty.",
                blocks: [
                    {
                        type: "notice",
                        tone: "info",
                        text: "Place at least 2 notes to evaluate Star Rating and strain curves.",
                    },
                ],
            };
        }

        const ruleset =
            typeof params.ruleset === "string" ? params.ruleset : "osu-mania";
        const rateMode = (params.rateMode as RateMode) ?? "editor";
        const customRate =
            typeof params.customRate === "number" ? params.customRate : 1.25;
        const showRateTable = Boolean(params.showRateTable);
        const rate = resolveRate(rateMode, customRate, ctx.playbackRate);
        const odMode = (params.odMode as OdMode) ?? "chart";
        const customOd =
            typeof params.customOd === "number"
                ? params.customOd
                : SUNNY_DEFAULT_OD;

        const baseOptions: Omit<DifficultyCalcOptions, "rate"> = {
            ...(ctx.chart.original
                ? { format: ctx.chart.original.format }
                : {}),
            ...(odMode === "custom" ? { odOverride: customOd } : {}),
        };
        const optionsAt = (r: number): DifficultyCalcOptions => ({
            ...baseOptions,
            rate: r,
        });

        if (ruleset === "compare") {
            const reports = await Promise.all(
                DIFFICULTY_CALCULATORS.map(async (calc) => ({
                    calc,
                    report: await computeDifficulty(
                        calc,
                        ctx.chart,
                        optionsAt(rate),
                    ),
                })),
            );

            const metricItems: AnalysisMetricItem[] = reports.map(
                ({ calc, report }) => ({
                    label: calc.shortName,
                    value: formatRating(calc, report),
                    hint: report.unsupported
                        ? report.unsupported
                        : `${calc.name} at ${rate.toFixed(2)}x`,
                    accent: report.unsupported ? "default" : "accent",
                }),
            );

            const comparisonRows: AnalysisTableRow[] = reports.map(
                ({ calc, report }) => {
                    const topSec = report.hardestSections[0];
                    return {
                        cells: [
                            calc.shortName,
                            report.unsupported
                                ? "Not supported"
                                : formatRating(calc, report, false),
                            report.unsupported
                                ? "—"
                                : report.peakStrain.toFixed(1),
                            topSec ? formatMsShort(topSec.startMs) : "—",
                        ],
                        ...(topSec
                            ? {
                                  timeMs: topSec.startMs,
                                  noteIds: topSec.noteIds,
                              }
                            : {}),
                    };
                },
            );

            const blocks: AnalysisBlock[] = [
                {
                    type: "metrics",
                    title: `All calculators · ${rate.toFixed(2)}x`,
                    items: metricItems,
                },
                {
                    type: "table",
                    title: "Comparison (click row to jump to peak)",
                    columns: ["System", "Rating", "Peak", "Peak @"],
                    rows: comparisonRows,
                },
            ];

            // Show the primary osu!mania strain curve in compare view for quick navigation.
            const primary = reports[0];
            if (primary && primary.report.strainCurve.length > 0) {
                blocks.push({
                    type: "series",
                    title: `${primary.calc.shortName} strain curve (click to seek)`,
                    yLabel: "strain",
                    xMaxMs: Math.max(
                        ctx.maxTime,
                        primary.report.strainMaxTimeMs,
                    ),
                    points: primary.report.strainCurve,
                    threshold: primary.report.avgStrain,
                });
            }

            if (showRateTable) {
                const columns = [
                    "Rate",
                    ...DIFFICULTY_CALCULATORS.map((c) => c.shortName),
                ];
                const rateRows: AnalysisTableRow[] = await Promise.all(
                    QUICK_RATES.map(async (r) => ({
                        cells: [
                            `${r.toFixed(2)}x`,
                            ...(await Promise.all(
                                DIFFICULTY_CALCULATORS.map(async (calc) => {
                                    const rep =
                                        Math.abs(r - rate) < 1e-4
                                            ? reports.find(
                                                  (x) => x.calc === calc,
                                              )!.report
                                            : await computeDifficulty(
                                                  calc,
                                                  ctx.chart,
                                                  optionsAt(r),
                                              );
                                    return rep.unsupported
                                        ? "—"
                                        : formatRating(calc, rep, false);
                                }),
                            )),
                        ],
                    })),
                );
                blocks.push({
                    type: "table",
                    title: "Rate scaling across calculators",
                    columns,
                    rows: rateRows,
                });
            }

            const warnings = reports.flatMap(({ calc, report }) => [
                ...(report.unsupported
                    ? [`${calc.shortName}: ${report.unsupported}`]
                    : []),
                ...(report.warnings ?? []),
            ]);
            const summaryText = reports
                .map(
                    ({ calc, report }) =>
                        `${calc.shortName}: ${formatRating(calc, report, false)}`,
                )
                .join(" · ");

            return {
                type: "analysis",
                summary: `${summaryText} (${rate.toFixed(2)}x)`,
                blocks,
                ...(warnings.length > 0 ? { warnings } : {}),
            };
        }

        const calc =
            getDifficultyCalculator(ruleset) ?? DIFFICULTY_CALCULATORS[0];
        const report = await computeDifficulty(
            calc,
            ctx.chart,
            optionsAt(rate),
        );

        const rateTableRows: AnalysisTableRow[] | null = showRateTable
            ? await Promise.all(
                  QUICK_RATES.map(async (r) => {
                      const rep =
                          Math.abs(r - rate) < 1e-4
                              ? report
                              : await computeDifficulty(
                                    calc,
                                    ctx.chart,
                                    optionsAt(r),
                                );
                      return {
                          cells: [
                              `${r.toFixed(2)}x`,
                              formatRating(calc, rep),
                              rep.unsupported
                                  ? "—"
                                  : `${rep.overallNps.toFixed(1)}/s`,
                          ],
                      };
                  }),
              )
            : null;

        const blocks = buildSingleCalculatorBlocks(
            calc,
            report,
            ctx.maxTime,
            rateTableRows,
        );

        if (report.unsupported) {
            return {
                type: "analysis",
                summary: `${calc.shortName}: not supported for this chart at ${rate.toFixed(2)}x.`,
                blocks,
            };
        }

        return {
            type: "analysis",
            summary: `${calc.shortName}: ${formatRating(calc, report)} at ${rate.toFixed(2)}x (${report.overallNps.toFixed(1)} NPS).`,
            blocks,
            ...(report.warnings && report.warnings.length > 0
                ? { warnings: report.warnings }
                : {}),
        };
    },
};

export {
    etternaCalculator,
    osuManiaCalculator,
    quaverCalculator,
    sunnyCalculator,
};
export type {
    DifficultyCalculator,
    DifficultyCalcOptions,
    DifficultyReport,
} from "./types";
