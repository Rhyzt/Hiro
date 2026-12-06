import { useEffect, useState } from "react";
import { MAX_DIFF_STAT, MIN_DIFF_STAT } from "../core/mapMeta";
import type { Chart, ChartFormat } from "../core/model";
import {
    MAX_NEW_BPM,
    MIN_NEW_BPM,
    SM_DIFFICULTY_SLOTS,
    supportedKeymodesForFormat,
} from "../core/newChart";
import {
    chartHasSmGimmicks,
    type NewDifficultyOptions,
} from "../core/newDifficulty";
import { NumberField } from "./NumberField";

export interface NewDifficultySubmission extends NewDifficultyOptions {
    openImmediately: boolean;
}

interface NewDifficultyModalProps {
    chart: Chart;
    format: ChartFormat;
    creating: boolean;
    onCancel: () => void;
    onCreate: (submission: NewDifficultySubmission) => void;
}

function suggestDiffName(chart: Chart, format: ChartFormat): string {
    const base = chart.metadata.diffName.trim();
    if (format === "sm" || format === "ssc") return "";
    return base ? `${base} (Copy)` : `${chart.keyCount}K New`;
}

function defaultSmSlot(chart: Chart): string {
    const orig =
        chart.original?.format === "sm" || chart.original?.format === "ssc"
            ? chart.original
            : undefined;
    const current = orig?.difficultySlot ?? "";
    const idx = SM_DIFFICULTY_SLOTS.findIndex(
        (s) => s.toLowerCase() === current.toLowerCase(),
    );
    if (idx === -1) return "Hard";
    // Suggest an adjacent slot when possible
    if (idx > 0) return SM_DIFFICULTY_SLOTS[idx - 1];
    return "Edit";
}

function defaultSmMeter(chart: Chart): number {
    const orig =
        chart.original?.format === "sm" || chart.original?.format === "ssc"
            ? chart.original
            : undefined;
    return orig && orig.meter > 0 ? orig.meter : 10;
}

export function NewDifficultyModal({
    chart,
    format,
    creating,
    onCancel,
    onCreate,
}: NewDifficultyModalProps) {
    const allowedKeys = supportedKeymodesForFormat(format);
    const isSmFamily = format === "sm" || format === "ssc";
    const isSm = format === "sm";
    const isSsc = format === "ssc";
    const isOsu = format === "osu";

    const [diffName, setDiffName] = useState(() =>
        suggestDiffName(chart, format),
    );
    const [mapper, setMapper] = useState(chart.metadata.mapper);
    const [keyCount, setKeyCount] = useState(() =>
        allowedKeys.includes(chart.keyCount) ? chart.keyCount : allowedKeys[0],
    );
    const [hp, setHp] = useState(chart.difficulty?.hp ?? 8);
    const [od, setOd] = useState(chart.difficulty?.od ?? 8);
    const [smDifficultySlot, setSmDifficultySlot] = useState(() =>
        defaultSmSlot(chart),
    );
    const [smMeter, setSmMeter] = useState(() => defaultSmMeter(chart));

    const [inheritTiming, setInheritTiming] = useState(true);
    const [includeSvs, setIncludeSvs] = useState(
        isSsc ? chartHasSmGimmicks(chart.smTiming) : chart.svPoints.length > 0,
    );
    const [includeNotes, setIncludeNotes] = useState(false);
    const [initialBpm, setInitialBpm] = useState(
        chart.timingPoints[0]?.bpm ?? 120,
    );
    const [initialMeter, setInitialMeter] = useState(
        chart.timingPoints[0]?.meter ?? 4,
    );
    const [openImmediately, setOpenImmediately] = useState(true);

    const sameKeymode = keyCount === chart.keyCount;
    const hasSvsOrGimmicks = isSsc
        ? chartHasSmGimmicks(chart.smTiming)
        : !isSm && chart.svPoints.length > 0;

    useEffect(() => {
        if (!sameKeymode && includeNotes) {
            setIncludeNotes(false);
        }
    }, [sameKeymode, includeNotes]);

    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape" && !creating) {
                e.preventDefault();
                e.stopPropagation();
                onCancel();
            }
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [creating, onCancel]);

    const canSubmit = !creating && (isSmFamily || diffName.trim().length > 0);

    function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (!canSubmit) return;
        onCreate({
            diffName,
            mapper,
            keyCount,
            hp,
            od,
            smDifficultySlot,
            smMeter,
            inheritTiming: isSm ? true : inheritTiming,
            includeSvs: inheritTiming && includeSvs,
            includeNotes: sameKeymode && includeNotes,
            initialBpm,
            initialMeter,
            openImmediately,
        });
    }

    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !creating) onCancel();
            }}
        >
            <form
                className="modal-card new-chart-modal"
                onSubmit={handleSubmit}
            >
                <div className="section-header-row">
                    <h3 className="batch-modal-title">New Difficulty in Set</h3>
                    <span className="pill">.{format}</span>
                </div>

                <p className="batch-modal-sub">
                    {isSmFamily
                        ? `Appends a new difficulty inside this .${format} file, sharing its audio, background, and song metadata.`
                        : `Creates a new .${format} difficulty inside "${chart.metadata.title || "this beatmapset"}", sharing its audio, background, and metadata.`}
                </p>

                <div className="new-chart-grid">
                    {isSmFamily ? (
                        <>
                            <label className="field-row">
                                <span className="field-label">
                                    Difficulty slot
                                </span>
                                <select
                                    value={smDifficultySlot}
                                    disabled={creating}
                                    onChange={(e) =>
                                        setSmDifficultySlot(e.target.value)
                                    }
                                >
                                    {SM_DIFFICULTY_SLOTS.map((slot) => (
                                        <option key={slot} value={slot}>
                                            {slot}
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <label className="field-row">
                                <span className="field-label">
                                    Meter (Level)
                                </span>
                                <NumberField
                                    value={smMeter}
                                    min={1}
                                    max={99}
                                    step={1}
                                    width={96}
                                    onChange={(v) =>
                                        setSmMeter(Math.round(v) || 1)
                                    }
                                />
                            </label>

                            <label className="field-row">
                                <span className="field-label">
                                    Description (optional)
                                </span>
                                <input
                                    type="text"
                                    value={diffName}
                                    disabled={creating}
                                    placeholder="e.g. Chordjack, LN, Stamina…"
                                    autoFocus
                                    onChange={(e) =>
                                        setDiffName(e.target.value)
                                    }
                                />
                            </label>

                            <label className="field-row">
                                <span className="field-label">Keymode</span>
                                <select
                                    value={keyCount}
                                    disabled={creating}
                                    onChange={(e) =>
                                        setKeyCount(Number(e.target.value))
                                    }
                                >
                                    {allowedKeys.map((k) => (
                                        <option key={k} value={k}>
                                            {k}K
                                        </option>
                                    ))}
                                </select>
                            </label>

                            {isSsc && (
                                <label className="field-row span-2">
                                    <span className="field-label">
                                        Credit / Step artist
                                    </span>
                                    <input
                                        type="text"
                                        value={mapper}
                                        disabled={creating}
                                        placeholder="Step artist"
                                        onChange={(e) =>
                                            setMapper(e.target.value)
                                        }
                                    />
                                </label>
                            )}
                        </>
                    ) : (
                        <>
                            <label className="field-row span-2">
                                <span className="field-label">
                                    Difficulty name
                                </span>
                                <input
                                    type="text"
                                    value={diffName}
                                    disabled={creating}
                                    placeholder="e.g. 4K Hard, Insane, Another…"
                                    autoFocus
                                    onChange={(e) =>
                                        setDiffName(e.target.value)
                                    }
                                />
                            </label>

                            <label className="field-row">
                                <span className="field-label">Mapper</span>
                                <input
                                    type="text"
                                    value={mapper}
                                    disabled={creating}
                                    placeholder="Creator"
                                    onChange={(e) => setMapper(e.target.value)}
                                />
                            </label>

                            <label className="field-row">
                                <span className="field-label">Keymode</span>
                                <select
                                    value={keyCount}
                                    disabled={creating}
                                    onChange={(e) =>
                                        setKeyCount(Number(e.target.value))
                                    }
                                >
                                    {allowedKeys.map((k) => (
                                        <option key={k} value={k}>
                                            {k}K
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </>
                    )}
                </div>

                {isOsu && (
                    <div className="new-chart-stats">
                        <div className="field-row">
                            <span className="field-label">HP Drain</span>
                            <NumberField
                                value={hp}
                                min={MIN_DIFF_STAT}
                                max={MAX_DIFF_STAT}
                                step={0.1}
                                width={72}
                                onChange={setHp}
                            />
                        </div>
                        <div className="field-row">
                            <span className="field-label">OD (Accuracy)</span>
                            <NumberField
                                value={od}
                                min={MIN_DIFF_STAT}
                                max={MAX_DIFF_STAT}
                                step={0.1}
                                width={72}
                                onChange={setOd}
                            />
                        </div>
                    </div>
                )}

                <div className="batch-group">
                    <span className="section-title">
                        Inherit from current difficulty
                    </span>

                    <label className="check-row">
                        <input
                            type="checkbox"
                            checked={isSm ? true : inheritTiming}
                            disabled={creating || isSm}
                            onChange={(e) => setInheritTiming(e.target.checked)}
                        />
                        <span>
                            Inherit timing ({chart.timingPoints.length}{" "}
                            {chart.timingPoints.length === 1
                                ? "BPM point"
                                : "BPM points"}
                            )
                        </span>
                    </label>

                    {isSm && (
                        <div className="panel-hint">
                            .sm files share one song-level timing section across
                            all difficulties. Convert to .ssc in the Timing tab
                            if you need independent per-difficulty timing.
                        </div>
                    )}

                    {!isSm && !inheritTiming && (
                        <div className="new-chart-grid">
                            <div className="field-row">
                                <span className="field-label">Initial BPM</span>
                                <NumberField
                                    value={initialBpm}
                                    min={MIN_NEW_BPM}
                                    max={MAX_NEW_BPM}
                                    step={1}
                                    width={96}
                                    onChange={setInitialBpm}
                                />
                            </div>
                            <div className="field-row">
                                <span className="field-label">
                                    Time signature
                                </span>
                                <div className="unit-input">
                                    <NumberField
                                        value={initialMeter}
                                        min={1}
                                        max={16}
                                        step={1}
                                        width={58}
                                        onChange={(v) =>
                                            setInitialMeter(Math.round(v) || 4)
                                        }
                                    />
                                    <span className="unit">/ 4</span>
                                </div>
                            </div>
                        </div>
                    )}

                    {!isSm && inheritTiming && hasSvsOrGimmicks && (
                        <label className="check-row">
                            <input
                                type="checkbox"
                                checked={includeSvs}
                                disabled={creating}
                                onChange={(e) =>
                                    setIncludeSvs(e.target.checked)
                                }
                            />
                            <span>
                                {isSsc
                                    ? "Include gimmicks (stops, delays, warps, scrolls, speeds)"
                                    : `Include SVs (${chart.svPoints.length} green ${chart.svPoints.length === 1 ? "line" : "lines"})`}
                            </span>
                        </label>
                    )}

                    <label className="check-row">
                        <input
                            type="checkbox"
                            checked={sameKeymode && includeNotes}
                            disabled={
                                creating ||
                                !sameKeymode ||
                                chart.notes.length === 0
                            }
                            onChange={(e) => setIncludeNotes(e.target.checked)}
                        />
                        <span>
                            Clone notes from current difficulty (
                            {chart.notes.length}{" "}
                            {chart.notes.length === 1 ? "note" : "notes"})
                        </span>
                    </label>

                    {!sameKeymode && chart.notes.length > 0 && (
                        <div className="panel-hint">
                            Notes can only be cloned when keeping the same
                            keymode ({chart.keyCount}K).
                        </div>
                    )}
                </div>

                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={openImmediately}
                        disabled={creating}
                        onChange={(e) => setOpenImmediately(e.target.checked)}
                    />
                    <span>Open new difficulty immediately</span>
                </label>

                <div className="modal-actions">
                    <button
                        type="button"
                        disabled={creating}
                        onClick={onCancel}
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        className="btn-primary"
                        disabled={!canSubmit}
                    >
                        {creating ? "Creating…" : "Create Difficulty"}
                    </button>
                </div>
            </form>
        </div>
    );
}
