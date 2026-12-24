import { useId } from "react";
import type {
    NoteHitsoundPatch,
    SelectedHitsoundSummary,
    TriState,
} from "../core/hitsounds";
import type { ChartFormat } from "../core/model";
import { PlayIcon } from "./commonIcons";
import { NumberField } from "./NumberField";

interface HitsoundsSectionProps {
    chartFormat: ChartFormat;
    canImport: boolean;
    summary: SelectedHitsoundSummary;
    sampleFiles: readonly string[];
    onUpdate: (patch: NoteHitsoundPatch) => void;
    onClear: () => void;
    onPreviewFile: (sampleKey: string) => void;
    onPreviewSelected: () => void;
    onImportFiles: () => void;
}

function additionBtnClass(state: TriState): string {
    if (state === "on") return "btn-compact active-seg";
    return "btn-compact";
}

function additionLabel(name: string, state: TriState): string {
    return state === "mixed" ? `${name} ·` : name;
}

export function HitsoundsSection({
    chartFormat,
    canImport,
    summary,
    sampleFiles,
    onUpdate,
    onClear,
    onPreviewFile,
    onPreviewSelected,
    onImportFiles,
}: HitsoundsSectionProps) {
    const labelId = useId();
    const disabled = summary.count === 0;
    const isSm = chartFormat === "sm" || chartFormat === "ssc";

    const currentFilename =
        summary.filename === "mixed" ? "" : summary.filename;
    const filenameNotInList =
        currentFilename !== "" && !sampleFiles.includes(currentFilename);

    const toggleAddition = (
        key: "whistle" | "finish" | "clap",
        current: TriState,
    ) => {
        onUpdate({ [key]: current !== "on" });
    };

    return (
        <>
            {isSm && (
                <div className="panel-hint">
                    StepMania files (.sm/.ssc) do not store hitsounds, so they
                    cannot be edited here. Use .osu or .qua to map hitsounds.
                </div>
            )}

            {/* Nothing here is saved in StepMania files */}
            <fieldset className="plain-fieldset" disabled={isSm}>
                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">Additions</h3>
                        <div style={{ display: "flex", gap: 4 }}>
                            <button
                                className="btn-compact btn-with-icon"
                                disabled={disabled}
                                title="Audition hitsound on the first selected note"
                                onClick={onPreviewSelected}
                            >
                                <PlayIcon size={12} />
                                Test
                            </button>
                            <button
                                className="btn-compact danger-text"
                                disabled={disabled}
                                title="Reset all additions, sample sets, volume, and custom keysound on selected notes"
                                onClick={onClear}
                            >
                                Clear
                            </button>
                        </div>
                    </div>

                    <div className="pattern-grid">
                        <button
                            className={additionBtnClass(summary.whistle)}
                            disabled={disabled}
                            title="Toggle Whistle addition (bit 2)"
                            onClick={() =>
                                toggleAddition("whistle", summary.whistle)
                            }
                        >
                            {additionLabel("Whistle", summary.whistle)}
                        </button>
                        <button
                            className={additionBtnClass(summary.finish)}
                            disabled={disabled}
                            title="Toggle Finish addition (bit 4)"
                            onClick={() => toggleAddition("finish", summary.finish)}
                        >
                            {additionLabel("Finish", summary.finish)}
                        </button>
                        <button
                            className={additionBtnClass(summary.clap)}
                            disabled={disabled}
                            title="Toggle Clap addition (bit 8)"
                            onClick={() => toggleAddition("clap", summary.clap)}
                        >
                            {additionLabel("Clap", summary.clap)}
                        </button>
                    </div>
                </section>

                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">
                            Custom Keysound ({sampleFiles.length})
                        </h3>
                        <button
                            className="btn-compact"
                            disabled={!canImport}
                            title={
                                canImport
                                    ? "Copy .wav / .ogg / .mp3 hitsound files into this beatmap folder"
                                    : "Open an editable beatmap folder to import audio samples"
                            }
                            onClick={onImportFiles}
                        >
                            + Import…
                        </button>
                    </div>

                    <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                        <select
                            style={{ flex: 1, minWidth: 0 }}
                            disabled={disabled}
                            value={
                                summary.filename === "mixed"
                                    ? "__mixed__"
                                    : summary.filename
                            }
                            onChange={(e) => {
                                const val = e.target.value;
                                if (val === "__mixed__") return;
                                onUpdate({ filename: val });
                                if (val) onPreviewFile(val);
                            }}
                        >
                            {summary.filename === "mixed" && (
                                <option value="__mixed__">— Mixed —</option>
                            )}
                            <option value="">None (use timing sample set)</option>
                            {filenameNotInList && (
                                <option value={currentFilename}>
                                    {currentFilename} (missing)
                                </option>
                            )}
                            {sampleFiles.map((file) => (
                                <option key={file} value={file}>
                                    {file}
                                </option>
                            ))}
                        </select>
                        <button
                            className="btn-compact"
                            disabled={disabled || !currentFilename}
                            title="Preview selected audio file"
                            aria-label="Preview selected audio file"
                            onClick={() => {
                                if (currentFilename) onPreviewFile(currentFilename);
                            }}
                        >
                            <PlayIcon size={12} className="icon-inline" />
                        </button>
                    </div>
                </section>

                <section className="panel-section">
                    <h3 className="section-title">Note Overrides (osu!)</h3>

                    <div className="inline-row">
                        <span>Normal set</span>
                        <select
                            disabled={disabled}
                            value={
                                summary.normalSet === "mixed"
                                    ? "__mixed__"
                                    : String(summary.normalSet)
                            }
                            onChange={(e) => {
                                if (e.target.value === "__mixed__") return;
                                onUpdate({ normalSet: Number(e.target.value) });
                            }}
                        >
                            {summary.normalSet === "mixed" && (
                                <option value="__mixed__">— Mixed —</option>
                            )}
                            <option value="0">Inherit line</option>
                            <option value="1">Normal</option>
                            <option value="2">Soft</option>
                            <option value="3">Drum</option>
                        </select>
                    </div>

                    <div className="inline-row">
                        <span>Addition set</span>
                        <select
                            disabled={disabled}
                            value={
                                summary.additionSet === "mixed"
                                    ? "__mixed__"
                                    : String(summary.additionSet)
                            }
                            onChange={(e) => {
                                if (e.target.value === "__mixed__") return;
                                onUpdate({ additionSet: Number(e.target.value) });
                            }}
                        >
                            {summary.additionSet === "mixed" && (
                                <option value="__mixed__">— Mixed —</option>
                            )}
                            <option value="0">Same as normal</option>
                            <option value="1">Normal</option>
                            <option value="2">Soft</option>
                            <option value="3">Drum</option>
                        </select>
                    </div>

                    <div className="inline-row">
                        <span
                            id={`${labelId}-index`}
                            title="0 inherits the active red/green line custom index"
                        >
                            Custom index
                        </span>
                        <NumberField
                            ariaLabelledBy={`${labelId}-index`}
                            value={summary.index === "mixed" ? 0 : summary.index}
                            min={0}
                            max={9999}
                            step={1}
                            width={68}
                            onChange={(v) => {
                                if (!disabled) onUpdate({ index: v });
                            }}
                        />
                    </div>

                    <div className="inline-row">
                        <span
                            id={`${labelId}-volume`}
                            title="0 inherits the active red/green line volume (1–100 overrides)"
                        >
                            Volume
                        </span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-volume`}
                                unit={summary.volume === 0 ? "auto" : "%"}
                                value={
                                    summary.volume === "mixed" ? 0 : summary.volume
                                }
                                min={0}
                                max={100}
                                step={5}
                                width={68}
                                onChange={(v) => {
                                    if (!disabled) onUpdate({ volume: v });
                                }}
                            />
                            <span className="unit">
                                {summary.volume === 0 ? "auto" : "%"}
                            </span>
                        </div>
                    </div>
                </section>
            </fieldset>
        </>
    );
}
