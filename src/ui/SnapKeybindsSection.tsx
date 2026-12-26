import { useState } from "react";
import { formatShortcut } from "../core/keybinds";
import {
    isDefaultSnapKeybinds,
    MAX_SNAP_KEYBINDS,
    type SnapKeybind,
} from "../core/snapKeybinds";
import {
    formatSnapDivisor,
    formatSnapNumber,
    parseSnapInput,
} from "../core/snaps";
import { CloseIcon, DeleteIcon } from "./commonIcons";

interface SnapKeybindsSectionProps {
    snapKeybinds: readonly SnapKeybind[];
    // The same rows, without the keys an editor shortcut uses
    activeKeybinds: readonly SnapKeybind[];
    // Row waiting for its key
    listeningIndex: number | null;
    // Lane keys of the selected keymode, which win over plain keys
    laneKeys: readonly string[];
    keyCount: number;
    onListen: (index: number | null) => void;
    onUnbind: (index: number) => void;
    onChange: (next: SnapKeybind[]) => void;
    onAdd: (divisor: number) => void;
    onReset: () => void;
}

// Divisor of a row: applied with Enter or on leaving the box, and put back
// when it is not a valid one
function DivisorInput({
    divisor,
    onFocus,
    onCommit,
}: {
    divisor: number;
    onFocus: () => void;
    onCommit: (divisor: number) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <input
            type="text"
            aria-label={`Divisor of the ${formatSnapDivisor(divisor)} snap key`}
            value={draft ?? formatSnapNumber(divisor)}
            onFocus={onFocus}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={() => {
                const value = draft === null ? null : parseSnapInput(draft);
                setDraft(null);
                if (value !== null && value !== divisor) onCommit(value);
            }}
        />
    );
}

// Snap keys (Options → Controls → Editor Shortcuts)
export function SnapKeybindsSection({
    snapKeybinds,
    activeKeybinds,
    listeningIndex,
    laneKeys,
    keyCount,
    onListen,
    onUnbind,
    onChange,
    onAdd,
    onReset,
}: SnapKeybindsSectionProps) {
    const [newSnap, setNewSnap] = useState("");
    const newDivisor = parseSnapInput(newSnap);
    const full = snapKeybinds.length >= MAX_SNAP_KEYBINDS;

    function add() {
        if (newDivisor === null || full) return;
        onAdd(newDivisor);
        setNewSnap("");
    }

    return (
        <div className="kb-cat-group">
            <div className="section-header-row">
                <h4 className="section-title">Snaps</h4>
                <button
                    className="btn-compact"
                    disabled={isDefaultSnapKeybinds(snapKeybinds)}
                    title="Restore Shift+1 – Shift+0 for 1/1 – 1/10"
                    onClick={onReset}
                >
                    Reset snaps
                </button>
            </div>
            {snapKeybinds.map((bind, i) => {
                const name = formatSnapDivisor(bind.divisor);
                const combo = activeKeybinds[i]?.combo ?? null;
                const isListening = listeningIndex === i;
                const plain =
                    combo && !combo.ctrl && !combo.shift && !combo.alt;
                const lane = plain ? laneKeys.indexOf(combo.code) : -1;
                return (
                    <div key={i} className="kb-shortcut-row">
                        <label className="kb-snap-divisor">
                            <span className="kb-shortcut-label">Snap 1 /</span>
                            <DivisorInput
                                divisor={bind.divisor}
                                onFocus={() => onListen(null)}
                                onCommit={(divisor) =>
                                    onChange(
                                        snapKeybinds.map((b, j) =>
                                            j === i ? { ...b, divisor } : b,
                                        ),
                                    )
                                }
                            />
                        </label>
                        <div className="kb-shortcut-controls">
                            {lane !== -1 && (
                                <span
                                    className="pill warn-pill"
                                    title={`Lane K${lane + 1} of ${keyCount}K uses this key and takes over while keyboard placement is on`}
                                >
                                    Lane K{lane + 1}
                                </span>
                            )}
                            <button
                                className={`kb-bind-btn${
                                    isListening ? " listening" : ""
                                }${!combo && !isListening ? " unbound" : ""}`}
                                aria-label={`Key of the ${name} snap`}
                                onClick={() => onListen(isListening ? null : i)}
                            >
                                {isListening
                                    ? "Press keys…"
                                    : combo
                                      ? formatShortcut(combo)
                                      : "Unbound"}
                            </button>
                            <button
                                className="btn-step"
                                disabled={combo === null}
                                title="Unbind shortcut"
                                aria-label={`Unbind the ${name} snap`}
                                onClick={() => onUnbind(i)}
                            >
                                <CloseIcon size={12} />
                            </button>
                            <button
                                className="btn-step"
                                title="Remove this snap"
                                aria-label={`Remove the ${name} snap`}
                                onClick={() => {
                                    onListen(null);
                                    onChange(
                                        snapKeybinds.filter((_, j) => j !== i),
                                    );
                                }}
                            >
                                <DeleteIcon size={13} />
                            </button>
                        </div>
                    </div>
                );
            })}
            <div className="snap-color-add">
                <input
                    type="text"
                    aria-label="New snap"
                    placeholder="New snap (e.g. 1/5.5 or 24)"
                    value={newSnap}
                    onFocus={() => onListen(null)}
                    onChange={(e) => setNewSnap(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        add();
                    }}
                />
                <button
                    className="btn-compact"
                    disabled={newDivisor === null || full}
                    title={
                        full
                            ? `Up to ${MAX_SNAP_KEYBINDS} snaps`
                            : "Add this snap, then press its key"
                    }
                    onClick={add}
                >
                    + Add snap
                </button>
            </div>
        </div>
    );
}
