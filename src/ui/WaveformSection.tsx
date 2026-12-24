import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Settings } from "../core/settings";
import {
    clampSpecFreqHz,
    clampSpecGainDb,
    clampSpecOpacity,
    clampSpecRangeDb,
    MAX_SPEC_FREQ_HZ,
    MAX_SPEC_GAIN_DB,
    MAX_SPEC_OPACITY,
    MAX_SPEC_RANGE_DB,
    MIN_SPEC_FREQ_HZ,
    MIN_SPEC_GAIN_DB,
    MIN_SPEC_OPACITY,
    MIN_SPEC_RANGE_DB,
    normalizeSpecFreqRange,
    SPECTROGRAM_FREQ_PRESETS,
    SPECTROGRAM_PALETTES,
    type AudioVisualMode,
    type SpectrogramPalette,
} from "../core/spectrogram";
import {
    BUILTIN_WAVEFORM_PRESETS,
    clampFilterFreq,
    clampWaveformGain,
    clampWaveformOpacity,
    clampWaveformThreshold,
    filterQToSlider,
    formatFreqHz,
    formatWaveformPresetSummary,
    matchesWaveformPreset,
    MAX_FILTER_FREQ,
    MAX_WAVEFORM_GAIN,
    MAX_WAVEFORM_OPACITY,
    MAX_WAVEFORM_THRESHOLD,
    MIN_FILTER_FREQ,
    MIN_WAVEFORM_GAIN,
    MIN_WAVEFORM_OPACITY,
    MIN_WAVEFORM_THRESHOLD,
    removeWaveformPreset,
    sliderToFilterQ,
    upsertWaveformPreset,
    type WaveformFilterConfig,
    type WaveformFilterMode,
    type WaveformPreset,
} from "../core/waveform";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon } from "./commonIcons";

interface WaveformSectionProps {
    settings: Settings;
    filter: WaveformFilterConfig;
    auditionFilter: boolean;
    spectrogramLoading?: boolean;
    onChangeSetting: <K extends keyof Settings>(
        key: K,
        value: Settings[K],
    ) => void;
    onChangeFilter: (next: WaveformFilterConfig) => void;
    onToggleAudition: (enabled: boolean) => void;
}

const LOG_MIN = Math.log(MIN_FILTER_FREQ);
const LOG_MAX = Math.log(MAX_FILTER_FREQ);
const SPEC_LOG_MIN = Math.log(MIN_SPEC_FREQ_HZ);
const SPEC_LOG_MAX = Math.log(MAX_SPEC_FREQ_HZ);

function freqToSlider(hz: number): number {
    return (Math.log(clampFilterFreq(hz)) - LOG_MIN) / (LOG_MAX - LOG_MIN);
}

function sliderToFreq(t: number): number {
    return clampFilterFreq(Math.exp(LOG_MIN + t * (LOG_MAX - LOG_MIN)));
}

function specFreqToSlider(hz: number): number {
    return (
        (Math.log(clampSpecFreqHz(hz)) - SPEC_LOG_MIN) /
        (SPEC_LOG_MAX - SPEC_LOG_MIN)
    );
}

function sliderToSpecFreq(t: number): number {
    return clampSpecFreqHz(
        Math.exp(SPEC_LOG_MIN + t * (SPEC_LOG_MAX - SPEC_LOG_MIN)),
    );
}

const FILTER_MODES: readonly { id: WaveformFilterMode; label: string }[] = [
    { id: "off", label: "Off" },
    { id: "lpf", label: "LPF" },
    { id: "bpf", label: "BPF" },
    { id: "hpf", label: "HPF" },
];

const VISUAL_MODES: readonly { id: AudioVisualMode; label: string }[] = [
    { id: "off", label: "Off" },
    { id: "waveform", label: "Waveform" },
    { id: "spectrogram", label: "Spectrogram" },
];

export function WaveformSection({
    settings,
    filter,
    auditionFilter,
    spectrogramLoading = false,
    onChangeSetting,
    onChangeFilter,
    onToggleAudition,
}: WaveformSectionProps) {
    const labelId = useId();
    const [presetsOpen, setPresetsOpen] = useState(false);
    const [draftName, setDraftName] = useState("");
    const [includeVisuals, setIncludeVisuals] = useState(true);
    const anchorRef = useRef<HTMLDivElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);

    const visualMode = settings.audioVisualMode;

    function selectVisualMode(next: AudioVisualMode) {
        onChangeSetting("audioVisualMode", next);
        onChangeSetting("waveformOn", next === "waveform");
    }

    useEffect(() => {
        if (!presetsOpen) return;
        function onMouseDown(e: MouseEvent) {
            if (!anchorRef.current?.contains(e.target as Node)) {
                setPresetsOpen(false);
            }
        }
        function onKeyDown(e: KeyboardEvent) {
            if (e.code === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setPresetsOpen(false);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [presetsOpen]);

    const userPresets = settings.waveformPresets;

    // The panel scrolls down to show the whole list (again when saving a
    // preset makes it longer), but never past the button that opened it
    useEffect(() => {
        const popover = popoverRef.current;
        const panel = popover?.closest(".plugin-float-body");
        if (!presetsOpen || !popover || !panel || !anchorRef.current) return;
        const view = panel.getBoundingClientRect();
        const hidden = popover.getBoundingClientRect().bottom + 8 - view.bottom;
        const room = anchorRef.current.getBoundingClientRect().top - 8 - view.top;
        const top = Math.min(hidden, room);
        if (top > 0) panel.scrollBy({ top, behavior: "smooth" });
    }, [presetsOpen, userPresets.length]);

    const activePreset = useMemo(() => {
        const userMatch = userPresets.find((p) =>
            matchesWaveformPreset(
                p,
                filter,
                settings.waveformGain,
                settings.waveformThreshold,
            ),
        );
        if (userMatch) return userMatch;
        return BUILTIN_WAVEFORM_PRESETS.find((p) =>
            matchesWaveformPreset(
                p,
                filter,
                settings.waveformGain,
                settings.waveformThreshold,
            ),
        );
    }, [
        userPresets,
        filter,
        settings.waveformGain,
        settings.waveformThreshold,
    ]);

    function applyPreset(preset: WaveformPreset) {
        onChangeFilter({ ...preset.filter });
        if (preset.gain !== undefined) {
            onChangeSetting("waveformGain", preset.gain);
        }
        if (preset.threshold !== undefined) {
            onChangeSetting("waveformThreshold", preset.threshold);
        }
        setPresetsOpen(false);
    }

    function handleSavePreset() {
        const clean = draftName.trim();
        if (!clean) return;
        const next = upsertWaveformPreset(userPresets, {
            name: clean,
            filter,
            ...(includeVisuals
                ? {
                      gain: settings.waveformGain,
                      threshold: settings.waveformThreshold,
                  }
                : {}),
        });
        onChangeSetting("waveformPresets", next);
        setDraftName("");
    }

    function handleDeletePreset(id: string) {
        onChangeSetting(
            "waveformPresets",
            removeWaveformPreset(userPresets, id),
        );
    }

    const nameExists =
        draftName.trim() !== "" &&
        userPresets.some(
            (p) => p.name.toLowerCase() === draftName.trim().toLowerCase(),
        );

    return (
        <section className="panel-section">
            <div className="section-header-row">
                <h3 className="section-title">Audio Visual</h3>
                {visualMode === "waveform" && filter.mode === "off" && (
                    <div className="seg-inline">
                        <button
                            className={`btn-compact${
                                settings.waveformColorMode === "rgb"
                                    ? " active-seg"
                                    : ""
                            }`}
                            title="Color by frequency (Red = bass, Green = mids, Blue = treble)"
                            onClick={() =>
                                onChangeSetting("waveformColorMode", "rgb")
                            }
                        >
                            RGB
                        </button>
                        <button
                            className={`btn-compact${
                                settings.waveformColorMode === "solid"
                                    ? " active-seg"
                                    : ""
                            }`}
                            title="Single solid color"
                            onClick={() =>
                                onChangeSetting("waveformColorMode", "solid")
                            }
                        >
                            Solid
                        </button>
                    </div>
                )}
                {visualMode === "spectrogram" && (
                    <div className="seg-inline">
                        <button
                            className={`btn-compact${
                                settings.spectrogramScale === "log"
                                    ? " active-seg"
                                    : ""
                            }`}
                            title="Logarithmic frequency scale (musical octaves)"
                            onClick={() =>
                                onChangeSetting("spectrogramScale", "log")
                            }
                        >
                            Log
                        </button>
                        <button
                            className={`btn-compact${
                                settings.spectrogramScale === "linear"
                                    ? " active-seg"
                                    : ""
                            }`}
                            title="Linear frequency scale (Hz)"
                            onClick={() =>
                                onChangeSetting("spectrogramScale", "linear")
                            }
                        >
                            Lin
                        </button>
                    </div>
                )}
            </div>

            <div className="sub-tabs three">
                {VISUAL_MODES.map((m) => (
                    <button
                        key={m.id}
                        type="button"
                        className={`sub-tab accent${
                            visualMode === m.id ? " active" : ""
                        }`}
                        onClick={() => selectVisualMode(m.id)}
                    >
                        {m.label}
                    </button>
                ))}
            </div>

            {visualMode === "waveform" && (
                <>
                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-waveform-opacity`}>
                                Opacity
                            </span>
                            <span className="field-value">
                                {Math.round(settings.waveformOpacity * 100)}%
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-waveform-opacity`}
                            aria-valuetext={`${Math.round(settings.waveformOpacity * 100)}%`}
                            min={MIN_WAVEFORM_OPACITY}
                            max={MAX_WAVEFORM_OPACITY}
                            step={0.05}
                            value={settings.waveformOpacity}
                            onChange={(e) =>
                                onChangeSetting(
                                    "waveformOpacity",
                                    clampWaveformOpacity(
                                        Number(e.target.value),
                                    ),
                                )
                            }
                        />
                    </div>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-waveform-gain`}>
                                Gain (zoom)
                            </span>
                            <span className="field-value">
                                {settings.waveformGain.toFixed(1)}x
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-waveform-gain`}
                            aria-valuetext={`${settings.waveformGain.toFixed(1)}x`}
                            title="Amplify quiet passages"
                            min={MIN_WAVEFORM_GAIN}
                            max={MAX_WAVEFORM_GAIN}
                            step={0.1}
                            value={settings.waveformGain}
                            onChange={(e) =>
                                onChangeSetting(
                                    "waveformGain",
                                    clampWaveformGain(Number(e.target.value)),
                                )
                            }
                        />
                    </div>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-threshold`}>Threshold</span>
                            <span className="field-value">
                                {Math.round(settings.waveformThreshold * 100)}%
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-threshold`}
                            aria-valuetext={`${Math.round(settings.waveformThreshold * 100)}%`}
                            title="Hide quiet background floor below this level"
                            min={MIN_WAVEFORM_THRESHOLD}
                            max={MAX_WAVEFORM_THRESHOLD}
                            step={0.02}
                            value={settings.waveformThreshold}
                            onChange={(e) =>
                                onChangeSetting(
                                    "waveformThreshold",
                                    clampWaveformThreshold(
                                        Number(e.target.value),
                                    ),
                                )
                            }
                        />
                    </div>

                    <div className="filter-modes">
                        {FILTER_MODES.map((m) => (
                            <button
                                key={m.id}
                                className={`btn-compact${
                                    filter.mode === m.id ? " active-seg" : ""
                                }`}
                                onClick={() =>
                                    onChangeFilter({ ...filter, mode: m.id })
                                }
                            >
                                {m.label}
                            </button>
                        ))}
                    </div>

                    <div className="wf-preset-anchor" ref={anchorRef}>
                        <button
                            type="button"
                            className={`wf-preset-trigger${presetsOpen ? " open" : ""}`}
                            title="Select or create waveform filter presets"
                            onClick={(e) => {
                                e.currentTarget.blur();
                                setPresetsOpen((o) => !o);
                            }}
                        >
                            <span className="wf-preset-trigger-label">
                                Preset:{" "}
                                <strong>
                                    {activePreset
                                        ? activePreset.name
                                        : "Custom"}
                                </strong>
                            </span>
                            {presetsOpen ? (
                                <ChevronUpIcon size={12} className="snap-caret" />
                            ) : (
                                <ChevronDownIcon size={12} className="snap-caret" />
                            )}
                        </button>

                        {presetsOpen && (
                            <div
                                ref={popoverRef}
                                className="wf-preset-popover"
                                role="dialog"
                                aria-label="Waveform presets"
                            >
                                <div className="wf-preset-group">
                                    <span className="section-title">
                                        Built-in
                                    </span>
                                    <div className="wf-preset-list">
                                        {BUILTIN_WAVEFORM_PRESETS.map((p) => (
                                            <button
                                                key={p.id}
                                                type="button"
                                                className={`wf-preset-item${
                                                    activePreset?.id === p.id
                                                        ? " active"
                                                        : ""
                                                }`}
                                                onClick={() => applyPreset(p)}
                                            >
                                                <span className="wf-preset-name">
                                                    {p.name}
                                                </span>
                                                <span className="wf-preset-meta">
                                                    {formatWaveformPresetSummary(
                                                        p,
                                                    )}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {userPresets.length > 0 && (
                                    <div className="wf-preset-group">
                                        <span className="section-title">
                                            Custom ({userPresets.length})
                                        </span>
                                        <div className="wf-preset-list">
                                            {userPresets.map((p) => (
                                                <div
                                                    key={p.id}
                                                    className={`wf-preset-row${
                                                        activePreset?.id ===
                                                        p.id
                                                            ? " active"
                                                            : ""
                                                    }`}
                                                >
                                                    <button
                                                        type="button"
                                                        className="wf-preset-item"
                                                        onClick={() =>
                                                            applyPreset(p)
                                                        }
                                                    >
                                                        <span className="wf-preset-name">
                                                            {p.name}
                                                        </span>
                                                        <span className="wf-preset-meta">
                                                            {formatWaveformPresetSummary(
                                                                p,
                                                            )}
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="wf-preset-del"
                                                        title={`Delete preset "${p.name}"`}
                                                        aria-label={`Delete preset "${p.name}"`}
                                                        onClick={() =>
                                                            handleDeletePreset(
                                                                p.id,
                                                            )
                                                        }
                                                    >
                                                        <CloseIcon size={12} className="icon-inline" />
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                <div className="wf-preset-create">
                                    <span className="section-title">
                                        Save current
                                    </span>
                                    <div className="wf-preset-create-row">
                                        <input
                                            type="text"
                                            aria-label="Preset name"
                                            value={draftName}
                                            maxLength={40}
                                            placeholder="Preset name…"
                                            onChange={(e) =>
                                                setDraftName(e.target.value)
                                            }
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                    e.preventDefault();
                                                    handleSavePreset();
                                                }
                                            }}
                                        />
                                        <button
                                            type="button"
                                            className="btn-compact btn-primary"
                                            disabled={!draftName.trim()}
                                            onClick={handleSavePreset}
                                        >
                                            {nameExists ? "Update" : "Save"}
                                        </button>
                                    </div>
                                    <label
                                        className="check-row"
                                        title="Also store current Gain and Threshold with this preset"
                                    >
                                        <input
                                            type="checkbox"
                                            checked={includeVisuals}
                                            onChange={(e) =>
                                                setIncludeVisuals(
                                                    e.target.checked,
                                                )
                                            }
                                        />
                                        <span className="field-label">
                                            Include gain &amp; threshold
                                        </span>
                                    </label>
                                </div>
                            </div>
                        )}
                    </div>

                    {filter.mode !== "off" && (
                        <>
                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-cutoff`}>Cutoff</span>
                                    <span className="field-value">
                                        {formatFreqHz(filter.freqHz)}
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-cutoff`}
                                    aria-valuetext={formatFreqHz(filter.freqHz)}
                                    min={0}
                                    max={1}
                                    step={0.005}
                                    value={freqToSlider(filter.freqHz)}
                                    onChange={(e) =>
                                        onChangeFilter({
                                            ...filter,
                                            freqHz: sliderToFreq(
                                                Number(e.target.value),
                                            ),
                                        })
                                    }
                                />
                            </div>

                            {filter.mode === "bpf" && (
                                <div className="field-row">
                                    <div className="field-header">
                                        <span id={`${labelId}-bandwidth`}>
                                            Bandwidth (Q)
                                        </span>
                                        <span className="field-value">
                                            {filter.q.toFixed(
                                                filter.q < 2 ? 2 : 1,
                                            )}
                                        </span>
                                    </div>
                                    <input
                                        type="range"
                                        aria-labelledby={`${labelId}-bandwidth`}
                                        aria-valuetext={filter.q.toFixed(filter.q < 2 ? 2 : 1)}
                                        title="Higher Q = narrower frequency band"
                                        min={0}
                                        max={1}
                                        step={0.01}
                                        value={filterQToSlider(filter.q)}
                                        onChange={(e) =>
                                            onChangeFilter({
                                                ...filter,
                                                q: sliderToFilterQ(
                                                    Number(e.target.value),
                                                ),
                                            })
                                        }
                                    />
                                </div>
                            )}

                            <label
                                className="check-row"
                                title="Apply this filter to live music playback (clicks & metronome stay clean)"
                            >
                                <input
                                    type="checkbox"
                                    checked={auditionFilter}
                                    onChange={(e) =>
                                        onToggleAudition(e.target.checked)
                                    }
                                />
                                <span>Audition filter (audio)</span>
                            </label>
                        </>
                    )}
                </>
            )}

            {visualMode === "spectrogram" && (
                <>
                    {spectrogramLoading && (
                        <div className="panel-hint active">
                            Computing spectrogram…
                        </div>
                    )}

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-spectrogram-opacity`}>
                                Opacity
                            </span>
                            <span className="field-value">
                                {Math.round(settings.spectrogramOpacity * 100)}%
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-spectrogram-opacity`}
                            aria-valuetext={`${Math.round(settings.spectrogramOpacity * 100)}%`}
                            min={MIN_SPEC_OPACITY}
                            max={MAX_SPEC_OPACITY}
                            step={0.05}
                            value={settings.spectrogramOpacity}
                            onChange={(e) =>
                                onChangeSetting(
                                    "spectrogramOpacity",
                                    clampSpecOpacity(Number(e.target.value)),
                                )
                            }
                        />
                    </div>

                    <div className="inline-row">
                        <span id={`${labelId}-palette`}>Palette</span>
                        <select
                            aria-labelledby={`${labelId}-palette`}
                            value={settings.spectrogramPalette}
                            onChange={(e) =>
                                onChangeSetting(
                                    "spectrogramPalette",
                                    e.target.value as SpectrogramPalette,
                                )
                            }
                        >
                            {SPECTROGRAM_PALETTES.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.label}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="filter-modes">
                        {SPECTROGRAM_FREQ_PRESETS.map((preset) => {
                            const active =
                                Math.abs(
                                    settings.spectrogramMinHz - preset.minHz,
                                ) <= 5 &&
                                Math.abs(
                                    settings.spectrogramMaxHz - preset.maxHz,
                                ) <= 50;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    className={`btn-compact${active ? " active-seg" : ""}`}
                                    title={`${formatFreqHz(preset.minHz)} – ${formatFreqHz(preset.maxHz)} (Left = low, Right = high)`}
                                    onClick={() => {
                                        onChangeSetting(
                                            "spectrogramMinHz",
                                            preset.minHz,
                                        );
                                        onChangeSetting(
                                            "spectrogramMaxHz",
                                            preset.maxHz,
                                        );
                                    }}
                                >
                                    {preset.label}
                                </button>
                            );
                        })}
                    </div>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-min-freq`}>
                                Min freq (left)
                            </span>
                            <span className="field-value">
                                {formatFreqHz(settings.spectrogramMinHz)}
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-min-freq`}
                            aria-valuetext={formatFreqHz(settings.spectrogramMinHz)}
                            min={0}
                            max={1}
                            step={0.005}
                            value={specFreqToSlider(settings.spectrogramMinHz)}
                            onChange={(e) => {
                                const rawMin = sliderToSpecFreq(
                                    Number(e.target.value),
                                );
                                const { minHz, maxHz } = normalizeSpecFreqRange(
                                    rawMin,
                                    settings.spectrogramMaxHz,
                                );
                                onChangeSetting("spectrogramMinHz", minHz);
                                if (maxHz !== settings.spectrogramMaxHz) {
                                    onChangeSetting("spectrogramMaxHz", maxHz);
                                }
                            }}
                        />
                    </div>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-max-freq`}>
                                Max freq (right)
                            </span>
                            <span className="field-value">
                                {formatFreqHz(settings.spectrogramMaxHz)}
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-max-freq`}
                            aria-valuetext={formatFreqHz(settings.spectrogramMaxHz)}
                            min={0}
                            max={1}
                            step={0.005}
                            value={specFreqToSlider(settings.spectrogramMaxHz)}
                            onChange={(e) => {
                                const rawMax = sliderToSpecFreq(
                                    Number(e.target.value),
                                );
                                const minHz = Math.min(
                                    settings.spectrogramMinHz,
                                    Math.max(MIN_SPEC_FREQ_HZ, rawMax - 40),
                                );
                                const { minHz: lo, maxHz: hi } =
                                    normalizeSpecFreqRange(minHz, rawMax);
                                if (lo !== settings.spectrogramMinHz) {
                                    onChangeSetting("spectrogramMinHz", lo);
                                }
                                onChangeSetting("spectrogramMaxHz", hi);
                            }}
                        />
                    </div>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-spectrogram-gain`}>
                                Gain (brightness)
                            </span>
                            <span className="field-value">
                                {settings.spectrogramGainDb >= 0
                                    ? `+${settings.spectrogramGainDb}`
                                    : settings.spectrogramGainDb}{" "}
                                dB
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-spectrogram-gain`}
                            aria-valuetext={`${settings.spectrogramGainDb >= 0 ? "+" : ""}${settings.spectrogramGainDb} dB`}
                            title="Shift spectrogram brightness up or down (dB)"
                            min={MIN_SPEC_GAIN_DB}
                            max={MAX_SPEC_GAIN_DB}
                            step={1}
                            value={settings.spectrogramGainDb}
                            onChange={(e) =>
                                onChangeSetting(
                                    "spectrogramGainDb",
                                    clampSpecGainDb(Number(e.target.value)),
                                )
                            }
                        />
                    </div>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-contrast`}>
                                Contrast (range)
                            </span>
                            <span className="field-value">
                                {settings.spectrogramRangeDb} dB
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-contrast`}
                            aria-valuetext={`${settings.spectrogramRangeDb} dB`}
                            title="Lower dB range = higher contrast (hides quiet background)"
                            min={MIN_SPEC_RANGE_DB}
                            max={MAX_SPEC_RANGE_DB}
                            step={1}
                            value={settings.spectrogramRangeDb}
                            onChange={(e) =>
                                onChangeSetting(
                                    "spectrogramRangeDb",
                                    clampSpecRangeDb(Number(e.target.value)),
                                )
                            }
                        />
                    </div>
                </>
            )}
        </section>
    );
}
