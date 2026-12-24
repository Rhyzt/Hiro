import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useId, useMemo, useState } from "react";
import {
    buildExportPlan,
    DEFAULT_CONVERTED_OSU_DIFFICULTY,
    defaultPackageTargetForFormat,
    EXPORT_TARGETS,
    getExportTargetOption,
    needsOsuDifficulty,
    type ExportTarget,
} from "../core/exportChart";
import { folderBaseName } from "../core/library";
import { clampDiffStat, MAX_DIFF_STAT, MIN_DIFF_STAT } from "../core/mapMeta";
import { chartFormat, type Chart, type Difficulty } from "../core/model";
import {
    BUILTIN_EXPORT_TEMPLATES,
    buildTemplateExportPlan,
    TEMPLATE_GUIDE_SECTIONS,
} from "../core/templateExport";
import {
    exportChartPackage,
    openInFileManager,
    readTextTemplate,
    writeExportFile,
} from "../platform/tauriFs";
import { Modal } from "./Modal";
import { NumberField } from "./NumberField";

const CUSTOM_TEMPLATE_STORAGE_KEY = "hiro.exportTemplate";
const CUSTOM_TEMPLATE_EXT_KEY = "hiro.exportTemplateExt";
const PREVIEW_MAX_LINES = 40;

function loadSavedTemplate(): string {
    try {
        const stored = localStorage.getItem(CUSTOM_TEMPLATE_STORAGE_KEY);
        if (stored && stored.trim() !== "") return stored;
    } catch {
        // Ignore storage errors
    }
    return BUILTIN_EXPORT_TEMPLATES[0].template;
}

function loadSavedTemplateExt(): string {
    try {
        const stored = localStorage.getItem(CUSTOM_TEMPLATE_EXT_KEY);
        if (stored && stored.trim() !== "") return stored;
    } catch {
        // Ignore storage errors
    }
    return BUILTIN_EXPORT_TEMPLATES[0].extension;
}

interface OsuDifficultyFieldsProps {
    value: Difficulty;
    disabled: boolean;
    onChange: (patch: Partial<Difficulty>) => void;
}

// HP Drain + OD inputs for a chart exported to .osu
function OsuDifficultyFields({
    value,
    disabled,
    onChange,
}: OsuDifficultyFieldsProps) {
    const labelId = useId();
    return (
        <fieldset className="plain-fieldset" disabled={disabled}>
            <div className="inline-row">
                <span id={`${labelId}-hp`}>HP</span>
                <NumberField
                    ariaLabelledBy={`${labelId}-hp`}
                    value={value.hp}
                    min={MIN_DIFF_STAT}
                    max={MAX_DIFF_STAT}
                    step={0.1}
                    width={58}
                    onChange={(hp) => onChange({ hp })}
                />
                <span id={`${labelId}-od`}>OD</span>
                <NumberField
                    ariaLabelledBy={`${labelId}-od`}
                    value={value.od}
                    min={MIN_DIFF_STAT}
                    max={MAX_DIFF_STAT}
                    step={0.1}
                    width={58}
                    onChange={(od) => onChange({ od })}
                />
            </div>
        </fieldset>
    );
}

export interface ExportModalProps {
    setTitle: string;
    sourceDir: string;
    charts: readonly Chart[];
    activeIndex: number;
    loading: boolean;
    loadError: string | null;
    onClose: () => void;
    onExported?: (summary: string) => void;
}

export function ExportModal({
    setTitle,
    sourceDir,
    charts,
    activeIndex,
    loading,
    loadError,
    onClose,
    onExported,
}: ExportModalProps) {
    const labelId = useId();
    const safeActiveIdx =
        charts.length > 0
            ? Math.min(Math.max(0, activeIndex), charts.length - 1)
            : 0;
    const initialFormat =
        charts[safeActiveIdx] !== undefined
            ? chartFormat(charts[safeActiveIdx])
            : "osu";

    const [tab, setTab] = useState<"standard" | "template">("standard");
    const [target, setTarget] = useState<ExportTarget>(() =>
        defaultPackageTargetForFormat(initialFormat),
    );
    const [selectedIndices, setSelectedIndices] = useState<Set<number>>(
        () => new Set(charts.map((_, i) => i)),
    );
    const [templateChartIdx, setTemplateChartIdx] = useState(safeActiveIdx);
    const [templatePresetId, setTemplatePresetId] = useState<string>("custom");
    const [templateText, setTemplateText] = useState<string>(loadSavedTemplate);
    const [templateExt, setTemplateExt] =
        useState<string>(loadSavedTemplateExt);
    const [templatePackZip, setTemplatePackZip] = useState(false);
    const [templateWrapFolder, setTemplateWrapFolder] = useState(true);
    const [showGuide, setShowGuide] = useState(false);

    const [includeAudio, setIncludeAudio] = useState(true);
    const [includeBackground, setIncludeBackground] = useState(true);
    const [includeHitsounds, setIncludeHitsounds] = useState(true);
    const [includeVideo, setIncludeVideo] = useState(true);
    const [offsetMs, setOffsetMs] = useState(0);
    // HP / OD of charts converted to .osu: one pair for all of them, or
    // (optionally) one per difficulty, keyed by index in `charts`
    const [osuDifficulty, setOsuDifficulty] = useState<Difficulty>(
        DEFAULT_CONVERTED_OSU_DIFFICULTY,
    );
    const [osuPerDifficulty, setOsuPerDifficulty] = useState(false);
    const [osuDifficultyByIndex, setOsuDifficultyByIndex] = useState<
        ReadonlyMap<number, Difficulty>
    >(new Map());
    const [exporting, setExporting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<{
        outputPath: string;
        filesWritten: number;
        missingAssets: string[];
    } | null>(null);

    useEffect(() => {
        if (charts.length === 0) return;
        setSelectedIndices(new Set(charts.map((_, i) => i)));
        setTemplateChartIdx(safeActiveIdx);
        setTarget(
            defaultPackageTargetForFormat(
                chartFormat(charts[safeActiveIdx] ?? charts[0]),
            ),
        );
    }, [charts, safeActiveIdx]);

    useEffect(() => {
        try {
            localStorage.setItem(CUSTOM_TEMPLATE_STORAGE_KEY, templateText);
            localStorage.setItem(CUSTOM_TEMPLATE_EXT_KEY, templateExt);
        } catch {
            // Ignore storage errors
        }
    }, [templateText, templateExt]);

    const targetOpt = getExportTargetOption(target);
    const singleChartOnly =
        !targetOpt.isPackage &&
        (targetOpt.format === "osu" || targetOpt.format === "qua");

    const chosenCharts = useMemo(() => {
        if (charts.length === 0) return [];
        if (singleChartOnly) {
            const firstSelected = charts.findIndex((_, i) =>
                selectedIndices.has(i),
            );
            const idx = firstSelected >= 0 ? firstSelected : safeActiveIdx;
            return [charts[idx]];
        }
        return charts.filter((_, i) => selectedIndices.has(i));
    }, [charts, selectedIndices, singleChartOnly, safeActiveIdx]);
    const hasVideo = chosenCharts.some((c) => Boolean(c.videoFile));

    // Chosen charts that become .osu from another format (index in `charts`)
    const convertedToOsu = useMemo(
        () =>
            chosenCharts
                .filter((c) => needsOsuDifficulty(c, target))
                .map((c) => ({ chart: c, index: charts.indexOf(c) })),
        [chosenCharts, charts, target],
    );
    const osuDifficultyFor = (index: number): Difficulty =>
        (osuPerDifficulty ? osuDifficultyByIndex.get(index) : undefined) ??
        osuDifficulty;

    const standardPlan = useMemo(() => {
        if (tab !== "standard" || chosenCharts.length === 0) return null;
        return buildExportPlan(chosenCharts, {
            target,
            offsetMs,
            includeAudio,
            includeBackground,
            includeHitsounds,
            includeVideo,
            osuDifficulty,
            ...(osuPerDifficulty
                ? {
                      osuDifficulties: chosenCharts.map((c) =>
                          osuDifficultyByIndex.get(charts.indexOf(c)),
                      ),
                  }
                : {}),
        });
    }, [
        tab,
        chosenCharts,
        charts,
        target,
        offsetMs,
        includeAudio,
        includeBackground,
        includeHitsounds,
        includeVideo,
        osuDifficulty,
        osuPerDifficulty,
        osuDifficultyByIndex,
    ]);

    function setOsuStat(index: number | null, patch: Partial<Difficulty>) {
        const clamped: Partial<Difficulty> = {
            ...(patch.hp !== undefined ? { hp: clampDiffStat(patch.hp) } : {}),
            ...(patch.od !== undefined ? { od: clampDiffStat(patch.od) } : {}),
        };
        setDone(null);
        if (index === null) {
            setOsuDifficulty((d) => ({ ...d, ...clamped }));
            return;
        }
        setOsuDifficultyByIndex((prev) => {
            const next = new Map(prev);
            next.set(index, { ...osuDifficultyFor(index), ...clamped });
            return next;
        });
    }

    const templateChart = charts[templateChartIdx] ?? charts[safeActiveIdx];
    const templatePlan = useMemo(() => {
        if (tab !== "template" || !templateChart) return null;
        return buildTemplateExportPlan(templateChart, {
            template: templateText,
            extension: templateExt,
            packZip: templatePackZip,
            wrapInFolder: templateWrapFolder,
            offsetMs,
            includeAudio,
            includeBackground,
            includeHitsounds,
        });
    }, [
        tab,
        templateChart,
        templateText,
        templateExt,
        templatePackZip,
        templateWrapFolder,
        offsetMs,
        includeAudio,
        includeBackground,
        includeHitsounds,
    ]);

    const previewInfo = useMemo(() => {
        if (!templatePlan) return { text: "", truncated: false, totalLines: 0 };
        const lines = templatePlan.chartFile.content.split(/\r?\n/);
        const truncated = lines.length > PREVIEW_MAX_LINES;
        return {
            text: lines.slice(0, PREVIEW_MAX_LINES).join("\n"),
            truncated,
            totalLines: lines.length,
        };
    }, [templatePlan]);

    function toggleIndex(idx: number) {
        setDone(null);
        setSelectedIndices((prev) => {
            const next = new Set(prev);
            if (singleChartOnly) {
                return new Set([idx]);
            }
            if (next.has(idx)) {
                if (next.size > 1) next.delete(idx);
            } else {
                next.add(idx);
            }
            return next;
        });
    }

    function applyPreset(presetId: string) {
        const preset = BUILTIN_EXPORT_TEMPLATES.find((t) => t.id === presetId);
        if (!preset) return;
        setTemplatePresetId(preset.id);
        setTemplateText(preset.template);
        setTemplateExt(preset.extension);
        setDone(null);
    }

    async function handleLoadTemplateFile() {
        const picked = await open({
            filters: [
                {
                    name: "Template files",
                    extensions: ["txt", "tmpl", "json", "csv"],
                },
            ],
        });
        if (!picked) return;
        try {
            const text = await readTextTemplate(picked);
            setTemplatePresetId("custom");
            setTemplateText(text);
            setError(null);
            setDone(null);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    }

    async function handleSaveTemplateFile() {
        const picked = await save({
            defaultPath: "hiro-template.txt",
            filters: [{ name: "Text template", extensions: ["txt"] }],
        });
        if (!picked) return;
        try {
            await writeExportFile(picked, templateText);
            onExported?.(`Saved template ${folderBaseName(picked)}`);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    }

    async function handleExport() {
        if (exporting) return;
        setError(null);
        setDone(null);

        if (tab === "standard") {
            if (!standardPlan) return;
            const picked = await save({
                defaultPath: standardPlan.suggestedFileName,
                filters: [
                    {
                        name: targetOpt.label,
                        extensions: [standardPlan.extension],
                    },
                ],
            });
            if (!picked) return;

            setExporting(true);
            try {
                if (standardPlan.isPackage) {
                    const res = await exportChartPackage({
                        destPath: picked,
                        sourceDir,
                        wrapperFolder: standardPlan.wrapperFolder,
                        chartFiles: standardPlan.chartFiles,
                        assetFiles: standardPlan.assetFiles,
                    });
                    setDone(res);
                    onExported?.(
                        `Exported ${folderBaseName(res.outputPath)} (${res.filesWritten} files)`,
                    );
                } else {
                    const outPath = await writeExportFile(
                        picked,
                        standardPlan.chartFiles[0].content,
                    );
                    setDone({
                        outputPath: outPath,
                        filesWritten: 1,
                        missingAssets: [],
                    });
                    onExported?.(`Exported ${folderBaseName(outPath)}`);
                }
            } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
            } finally {
                setExporting(false);
            }
            return;
        }

        // Custom template export
        if (!templatePlan) return;
        const picked = await save({
            defaultPath: templatePlan.suggestedFileName,
            filters: [
                {
                    name: templatePlan.isPackage
                        ? "Template Export Package (.zip)"
                        : `Exported file (.${templatePlan.extension})`,
                    extensions: [templatePlan.extension],
                },
            ],
        });
        if (!picked) return;

        setExporting(true);
        try {
            if (templatePlan.isPackage) {
                const res = await exportChartPackage({
                    destPath: picked,
                    sourceDir,
                    wrapperFolder: templatePlan.wrapperFolder,
                    chartFiles: [templatePlan.chartFile],
                    assetFiles: templatePlan.assetFiles,
                });
                setDone(res);
                onExported?.(
                    `Exported ${folderBaseName(res.outputPath)} (${res.filesWritten} files)`,
                );
            } else {
                const outPath = await writeExportFile(
                    picked,
                    templatePlan.chartFile.content,
                );
                setDone({
                    outputPath: outPath,
                    filesWritten: 1,
                    missingAssets: [],
                });
                onExported?.(`Exported ${folderBaseName(outPath)}`);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setExporting(false);
        }
    }

    const canExport =
        !loading &&
        !exporting &&
        (tab === "standard"
            ? standardPlan !== null
            : templatePlan !== null && templatePlan.errors.length === 0);

    return (
        <Modal
            className={`modal-card batch-modal export-modal${tab === "template" ? " wide" : ""}`}
            ariaLabel="Export beatmap"
            busy={exporting}
            onClose={onClose}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">Export beatmap</h3>
                <div className="export-tabs">
                    <button
                        type="button"
                        className={`btn-compact${tab === "standard" ? " active-seg" : ""}`}
                        disabled={exporting}
                        onClick={() => {
                            setTab("standard");
                            setDone(null);
                            setError(null);
                        }}
                    >
                        Formats &amp; Packages
                    </button>
                    <button
                        type="button"
                        className={`btn-compact${tab === "template" ? " active-seg" : ""}`}
                        disabled={exporting}
                        onClick={() => {
                            setTab("template");
                            setDone(null);
                            setError(null);
                        }}
                    >
                        Custom Template (.txt)
                    </button>
                </div>
            </div>

            <p className="batch-modal-sub">
                {setTitle || "Untitled"} —{" "}
                {tab === "standard"
                    ? "convert and package charts for osu!mania, Quaver, or StepMania / Etterna."
                    : "render chart data using your own .txt template with optional audio & background .zip packaging."}
            </p>

            {loading ? (
                <div className="panel-hint">Loading difficulties…</div>
            ) : loadError ? (
                <div className="export-warnings">{loadError}</div>
            ) : tab === "standard" ? (
                <>
                    <label className="field-row">
                        <span className="field-label">Export format</span>
                        <select
                            value={target}
                            disabled={exporting}
                            onChange={(e) => {
                                setTarget(e.target.value as ExportTarget);
                                setDone(null);
                            }}
                        >
                            <optgroup label="Complete Packages">
                                {EXPORT_TARGETS.filter((t) => t.isPackage).map(
                                    (opt) => (
                                        <option key={opt.id} value={opt.id}>
                                            {opt.label}
                                        </option>
                                    ),
                                )}
                            </optgroup>
                            <optgroup label="Chart File Only">
                                {EXPORT_TARGETS.filter((t) => !t.isPackage).map(
                                    (opt) => (
                                        <option key={opt.id} value={opt.id}>
                                            {opt.label}
                                        </option>
                                    ),
                                )}
                            </optgroup>
                        </select>
                        <span className="export-desc">
                            {targetOpt.description}
                        </span>
                    </label>

                    {charts.length > 1 && (
                        <div className="field-row">
                            <div className="section-header-row">
                                <span className="field-label">
                                    {singleChartOnly
                                        ? "Difficulty to export"
                                        : `Difficulties (${chosenCharts.length}/${charts.length})`}
                                </span>
                                {!singleChartOnly && (
                                    <div style={{ display: "flex", gap: 4 }}>
                                        <button
                                            type="button"
                                            className="btn-compact"
                                            disabled={exporting}
                                            onClick={() =>
                                                setSelectedIndices(
                                                    new Set(
                                                        charts.map((_, i) => i),
                                                    ),
                                                )
                                            }
                                        >
                                            All
                                        </button>
                                        <button
                                            type="button"
                                            className="btn-compact"
                                            disabled={exporting}
                                            onClick={() =>
                                                setSelectedIndices(
                                                    new Set([safeActiveIdx]),
                                                )
                                            }
                                        >
                                            Active only
                                        </button>
                                    </div>
                                )}
                            </div>

                            <div className="export-diff-list">
                                {charts.map((c, idx) => {
                                    const checked = singleChartOnly
                                        ? chosenCharts[0] === c
                                        : selectedIndices.has(idx);
                                    return (
                                        <label
                                            key={`${c.metadata.diffName}-${idx}`}
                                            className="check-row"
                                        >
                                            <input
                                                type={
                                                    singleChartOnly
                                                        ? "radio"
                                                        : "checkbox"
                                                }
                                                name="export-single-diff"
                                                checked={checked}
                                                disabled={exporting}
                                                onChange={() =>
                                                    toggleIndex(idx)
                                                }
                                            />
                                            <span className="export-diff-name">
                                                [{c.metadata.diffName}]
                                            </span>
                                            <span className="pill">
                                                {c.keyCount}K
                                            </span>
                                            <span className="pill muted">
                                                {c.notes.length} notes
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {targetOpt.isPackage && (
                        <div className="field-row">
                            <span className="field-label">Media assets</span>
                            <div className="export-assets-row">
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={includeAudio}
                                        disabled={exporting}
                                        onChange={(e) => {
                                            setIncludeAudio(e.target.checked);
                                            setDone(null);
                                        }}
                                    />
                                    <span>Audio</span>
                                </label>
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={includeBackground}
                                        disabled={exporting}
                                        onChange={(e) => {
                                            setIncludeBackground(
                                                e.target.checked,
                                            );
                                            setDone(null);
                                        }}
                                    />
                                    <span>Background</span>
                                </label>
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={includeHitsounds}
                                        disabled={exporting}
                                        onChange={(e) => {
                                            setIncludeHitsounds(
                                                e.target.checked,
                                            );
                                            setDone(null);
                                        }}
                                    />
                                    <span>Hitsounds</span>
                                </label>
                                {hasVideo && (
                                    <label
                                        className="check-row"
                                        title="Only formats that store a video get it (.osz from a .osu, .sm, .ssc)"
                                    >
                                        <input
                                            type="checkbox"
                                            checked={includeVideo}
                                            disabled={exporting}
                                            onChange={(e) => {
                                                setIncludeVideo(
                                                    e.target.checked,
                                                );
                                                setDone(null);
                                            }}
                                        />
                                        <span>Video</span>
                                    </label>
                                )}
                            </div>
                        </div>
                    )}

                    {convertedToOsu.length > 0 && (
                        <div className="field-row">
                            <span
                                className="field-label"
                                title="Only .osu stores HP Drain and OD: they are written into the charts converted from other formats"
                            >
                                osu! difficulty
                                {convertedToOsu.length > 1
                                    ? ` (${convertedToOsu.length} converted charts)`
                                    : ""}
                            </span>
                            <OsuDifficultyFields
                                value={osuDifficulty}
                                disabled={exporting}
                                onChange={(patch) => setOsuStat(null, patch)}
                            />
                            {convertedToOsu.length > 1 && (
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={osuPerDifficulty}
                                        disabled={exporting}
                                        onChange={(e) => {
                                            setOsuPerDifficulty(e.target.checked);
                                            setDone(null);
                                        }}
                                    />
                                    <span>Set per difficulty</span>
                                </label>
                            )}
                            {osuPerDifficulty &&
                                convertedToOsu.length > 1 &&
                                convertedToOsu.map(({ chart, index }) => (
                                    <div
                                        key={`${chart.metadata.diffName}-${index}`}
                                        className="inline-row"
                                    >
                                        <span className="export-diff-name">
                                            [{chart.metadata.diffName}]
                                        </span>
                                        <OsuDifficultyFields
                                            value={osuDifficultyFor(index)}
                                            disabled={exporting}
                                            onChange={(patch) =>
                                                setOsuStat(index, patch)
                                            }
                                        />
                                    </div>
                                ))}
                        </div>
                    )}

                    <div className="inline-row">
                        <span
                            id={`${labelId}-offset`}
                            className="field-label"
                            title="Optional timestamp shift baked only into the exported copy"
                        >
                            Export offset shift
                        </span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-offset`}
                                unit="ms"
                                value={offsetMs}
                                min={-10000}
                                max={10000}
                                step={1}
                                width={76}
                                onChange={(v) => {
                                    setOffsetMs(Math.round(v));
                                    setDone(null);
                                }}
                            />
                            <span className="unit">ms</span>
                            {offsetMs !== 0 && (
                                <button
                                    type="button"
                                    className="btn-compact"
                                    onClick={() => setOffsetMs(0)}
                                >
                                    0
                                </button>
                            )}
                        </div>
                    </div>

                    {standardPlan && (
                        <div className="export-summary">
                            <span>
                                Output:{" "}
                                <strong>
                                    {standardPlan.suggestedFileName}
                                </strong>
                            </span>
                            <span>
                                {standardPlan.chartFiles.length}{" "}
                                {standardPlan.chartFiles.length === 1
                                    ? "chart file"
                                    : "chart files"}
                                {standardPlan.isPackage
                                    ? ` · ${standardPlan.assetFiles.length} ${standardPlan.assetFiles.length === 1 ? "asset" : "assets"}`
                                    : ""}
                                {standardPlan.wrapperFolder
                                    ? ` · folder "${standardPlan.wrapperFolder}/"`
                                    : ""}
                            </span>
                        </div>
                    )}

                    {standardPlan &&
                        standardPlan.compatibility.warnings.length > 0 && (
                            <div className="export-warnings">
                                <strong>Compatibility notes:</strong>
                                <ul>
                                    {standardPlan.compatibility.warnings.map(
                                        (w, i) => (
                                            <li key={i}>{w}</li>
                                        ),
                                    )}
                                </ul>
                            </div>
                        )}
                </>
            ) : (
                <>
                    <div className="template-toolbar">
                        <div className="template-toolbar-left">
                            {charts.length > 1 && (
                                <select
                                    value={templateChartIdx}
                                    disabled={exporting}
                                    title="Difficulty to render"
                                    onChange={(e) => {
                                        setTemplateChartIdx(
                                            Number(e.target.value),
                                        );
                                        setDone(null);
                                    }}
                                >
                                    {charts.map((c, idx) => (
                                        <option
                                            key={`${c.metadata.diffName}-${idx}`}
                                            value={idx}
                                        >
                                            [{c.metadata.diffName}] (
                                            {c.keyCount}K)
                                        </option>
                                    ))}
                                </select>
                            )}
                            <select
                                value={templatePresetId}
                                disabled={exporting}
                                title="Built-in template preset"
                                onChange={(e) => {
                                    if (e.target.value !== "custom") {
                                        applyPreset(e.target.value);
                                    }
                                }}
                            >
                                <option value="custom">Custom template</option>
                                {BUILTIN_EXPORT_TEMPLATES.map((p) => (
                                    <option key={p.id} value={p.id}>
                                        Preset: {p.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="template-toolbar-right">
                            <button
                                type="button"
                                className="btn-compact"
                                disabled={exporting}
                                onClick={() => void handleLoadTemplateFile()}
                            >
                                Load .txt…
                            </button>
                            <button
                                type="button"
                                className="btn-compact"
                                disabled={exporting}
                                onClick={() => void handleSaveTemplateFile()}
                            >
                                Save .txt…
                            </button>
                            <button
                                type="button"
                                className={`btn-compact${showGuide ? " active-seg" : ""}`}
                                onClick={() => setShowGuide((g) => !g)}
                            >
                                {showGuide ? "Hide tags" : "Tags ?"}
                            </button>
                        </div>
                    </div>

                    {showGuide && (
                        <div className="template-guide">
                            {TEMPLATE_GUIDE_SECTIONS.map((sec) => (
                                <div key={sec.title}>
                                    <strong>{sec.title}</strong>
                                    <ul>
                                        {sec.items.map((item) => (
                                            <li key={item.token}>
                                                <code>{item.token}</code> —{" "}
                                                {item.hint}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="template-split">
                        <div className="field-row">
                            <span className="field-label">Template (.txt)</span>
                            <textarea
                                className="template-textarea"
                                spellCheck={false}
                                value={templateText}
                                disabled={exporting}
                                onChange={(e) => {
                                    setTemplatePresetId("custom");
                                    setTemplateText(e.target.value);
                                    setDone(null);
                                }}
                            />
                        </div>

                        <div className="field-row">
                            <span className="field-label">
                                Live preview (
                                {previewInfo.truncated
                                    ? `first ${PREVIEW_MAX_LINES} of ${previewInfo.totalLines} lines`
                                    : `${previewInfo.totalLines} lines`}
                                )
                            </span>
                            <pre className="template-preview">
                                {previewInfo.text || "(empty output)"}
                            </pre>
                        </div>
                    </div>

                    <div className="template-options-row">
                        <div className="unit-input">
                            <span className="field-label">Ext</span>
                            <input
                                type="text"
                                value={templateExt}
                                disabled={exporting}
                                style={{ width: 64 }}
                                placeholder="txt"
                                onChange={(e) => {
                                    setTemplateExt(e.target.value);
                                    setDone(null);
                                }}
                            />
                        </div>

                        <div className="unit-input">
                            <span id={`${labelId}-template-offset`} className="field-label">
                                Offset
                            </span>
                            <NumberField
                                ariaLabelledBy={`${labelId}-template-offset`}
                                unit="ms"
                                value={offsetMs}
                                min={-10000}
                                max={10000}
                                step={1}
                                width={68}
                                onChange={(v) => {
                                    setOffsetMs(Math.round(v));
                                    setDone(null);
                                }}
                            />
                            <span className="unit">ms</span>
                        </div>

                        <label className="check-row">
                            <input
                                type="checkbox"
                                checked={templatePackZip}
                                disabled={exporting}
                                onChange={(e) => {
                                    setTemplatePackZip(e.target.checked);
                                    setDone(null);
                                }}
                            />
                            <span>Pack with media (.zip)</span>
                        </label>
                    </div>

                    {templatePackZip && (
                        <div className="export-assets-row">
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={includeAudio}
                                    disabled={exporting}
                                    onChange={(e) =>
                                        setIncludeAudio(e.target.checked)
                                    }
                                />
                                <span>Audio</span>
                            </label>
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={includeBackground}
                                    disabled={exporting}
                                    onChange={(e) =>
                                        setIncludeBackground(e.target.checked)
                                    }
                                />
                                <span>Background</span>
                            </label>
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={includeHitsounds}
                                    disabled={exporting}
                                    onChange={(e) =>
                                        setIncludeHitsounds(e.target.checked)
                                    }
                                />
                                <span>Hitsounds</span>
                            </label>
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={templateWrapFolder}
                                    disabled={exporting}
                                    onChange={(e) =>
                                        setTemplateWrapFolder(e.target.checked)
                                    }
                                />
                                <span>Song folder</span>
                            </label>
                        </div>
                    )}

                    {templatePlan && templatePlan.errors.length > 0 && (
                        <div className="export-warnings">
                            <strong>Template syntax error:</strong>
                            <ul>
                                {templatePlan.errors.map((err, i) => (
                                    <li key={i}>{err}</li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {templatePlan && templatePlan.errors.length === 0 && (
                        <div className="export-summary">
                            <span>
                                Output:{" "}
                                <strong>
                                    {templatePlan.suggestedFileName}
                                </strong>
                            </span>
                            <span>
                                Chart file:{" "}
                                <code>{templatePlan.chartFile.fileName}</code>
                                {templatePlan.isPackage
                                    ? ` · ${templatePlan.assetFiles.length} ${templatePlan.assetFiles.length === 1 ? "asset" : "assets"}`
                                    : ""}
                            </span>
                        </div>
                    )}
                </>
            )}

            {error && <div className="export-warnings">{error}</div>}

            {done && (
                <div className="export-success">
                    <div>
                        <strong>Export complete!</strong> Saved{" "}
                        <code>{folderBaseName(done.outputPath)}</code> (
                        {done.filesWritten}{" "}
                        {done.filesWritten === 1 ? "file" : "files"}).
                        {done.missingAssets.length > 0 && (
                            <div className="export-missing-note">
                                Skipped missing assets:{" "}
                                {done.missingAssets.join(", ")}
                            </div>
                        )}
                    </div>
                    <button
                        type="button"
                        className="btn-compact"
                        onClick={() => void openInFileManager(done.outputPath)}
                    >
                        Show in folder
                    </button>
                </div>
            )}

            <div className="modal-actions">
                <button disabled={exporting} onClick={onClose}>
                    {done ? "Close" : "Cancel"}
                </button>
                <button
                    className="btn-primary"
                    disabled={!canExport}
                    onClick={() => void handleExport()}
                >
                    {exporting
                        ? "Exporting…"
                        : done
                          ? "Export again…"
                          : "Export…"}
                </button>
            </div>
        </Modal>
    );
}
