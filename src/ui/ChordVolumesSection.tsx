import { useId, useState } from "react";
import {
    CHORD_VOLUME_LABELS,
    CHORD_VOLUME_SLOTS,
    MAX_CHORD_VOLUME,
    setChordVolume,
    type ChordVolumeMap,
} from "../core/hitsounds";

interface ChordVolumesSectionProps {
    value: ChordVolumeMap;
    // Keymode shown first (the open chart's)
    initialKeyCount: number;
    // "Same volume for chords" is on: these volumes do not apply
    equalChords: boolean;
    onChange: (next: ChordVolumeMap) => void;
}

const KEYMODES = Array.from({ length: 18 }, (_, i) => i + 1);

// Default hitsound volume per chord size, per keymode (editor playback)
export function ChordVolumesSection({
    value,
    initialKeyCount,
    equalChords,
    onChange,
}: ChordVolumesSectionProps) {
    const labelId = useId();
    const [keyCount, setKeyCount] = useState(() =>
        initialKeyCount >= 1 && initialKeyCount <= 18 ? initialKeyCount : 4,
    );
    const values = Array.from(
        { length: CHORD_VOLUME_SLOTS },
        (_, i) => value[keyCount]?.[i] ?? 1,
    );
    const customized = value[keyCount] !== undefined;
    const maxSlot = Math.min(CHORD_VOLUME_SLOTS, keyCount);

    return (
        <section className="options-section">
            <div className="section-header-row">
                <h4 className="section-title">Chord Hitsound Volumes</h4>
                <div className="inline-row">
                    <select
                        value={keyCount}
                        aria-label="Keymode"
                        onChange={(e) => setKeyCount(Number(e.target.value))}
                    >
                        {KEYMODES.map((k) => (
                            <option key={k} value={k}>
                                {k}K{value[k] ? " •" : ""}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        className="btn-compact"
                        disabled={!customized}
                        title={`Reset ${keyCount}K to 100%`}
                        onClick={() => {
                            const next = { ...value };
                            delete next[keyCount];
                            onChange(next);
                        }}
                    >
                        Reset
                    </button>
                </div>
            </div>
            <p className="batch-modal-sub">
                Volume of the default hitsound for each chord size during
                editor playback, on top of the built-in curve (a single note
                is already quieter than a quad). Playtest is not affected.
                {equalChords &&
                    " Not applied while “Same volume for chords” is on."}
            </p>
            <div className="options-grid-2">
                {values.slice(0, maxSlot).map((v, slot) => (
                    <div key={slot} className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-chord-${slot}`}>
                                {CHORD_VOLUME_LABELS[slot]}
                            </span>
                            <span className="field-value">
                                {Math.round(v * 100)}%
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-chord-${slot}`}
                            aria-valuetext={`${Math.round(v * 100)}%`}
                            min={0}
                            max={MAX_CHORD_VOLUME}
                            step={0.05}
                            value={v}
                            disabled={equalChords}
                            onChange={(e) =>
                                onChange(
                                    setChordVolume(
                                        value,
                                        keyCount,
                                        slot,
                                        Number(e.target.value),
                                    ),
                                )
                            }
                            onDoubleClick={() =>
                                onChange(setChordVolume(value, keyCount, slot, 1))
                            }
                        />
                    </div>
                ))}
            </div>
        </section>
    );
}
