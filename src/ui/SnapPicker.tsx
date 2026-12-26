import { useEffect, useRef, useState } from "react";
import {
    COMMON_SNAP_DIVISORS,
    cycleCommonSnap,
    formatSnapDivisor,
    initialSnapDraft,
    isCommonSnap,
    isSmExactSnap,
    resolveSnapDraft,
} from "../core/snaps";
import { formatShortcut } from "../core/keybinds";
import { comboForSnap, type SnapKeybind } from "../core/snapKeybinds";
import { ChevronDownIcon, CloseIcon, StarIcon } from "./commonIcons";

interface SnapPickerProps {
    divisor: number;
    customSnaps: readonly number[];
    // The snap keys that work, shown next to their snap
    snapKeybinds: readonly SnapKeybind[];
    // .sm / .ssc chart: snaps StepMania cannot store are marked (choosing one
    // asks to insert a BPM change) and skipped when cycling
    smGrid?: boolean;
    onChange: (divisor: number) => void;
    onAddCustom: (divisor: number) => void;
    onRemoveCustom: (divisor: number) => void;
}

const SM_BPM_SNAP_TIP =
    "StepMania stores 48 rows per beat: this snap needs a BPM change";

function shortKey(key: string): string {
    return key.replace("Shift+", "⇧");
}

export function SnapPicker({
    divisor,
    customSnaps,
    snapKeybinds,
    smGrid = false,
    onChange,
    onAddCustom,
    onRemoveCustom,
}: SnapPickerProps) {
    const needsBpm = (d: number) => smGrid && !isSmExactSnap(d);
    const keyFor = (d: number) => formatShortcut(comboForSnap(snapKeybinds, d));
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState("");
    const anchorRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        setDraft(initialSnapDraft(divisor));

        function onMouseDown(e: MouseEvent) {
            if (!anchorRef.current?.contains(e.target as Node)) {
                setOpen(false);
            }
        }
        // Capture phase + stopPropagation so Esc only closes the popover
        // instead of also leaving the editor
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [open, divisor]);

    const { value: parsedDraft, canSave: canSaveDraft } =
        resolveSnapDraft(draft);
    const isCustomActive = !isCommonSnap(divisor);

    function applyDraft(andSave: boolean) {
        if (parsedDraft === null) return;
        if (andSave && canSaveDraft) {
            onAddCustom(parsedDraft);
        }
        onChange(parsedDraft);
        setOpen(false);
    }

    return (
        <div className="snap-anchor" ref={anchorRef}>
            <div className="transport-group transport-pill">
                <span className="transport-label">Snap</span>
                <button
                    className={`snap-trigger${open ? " open" : ""}${isCustomActive ? " custom" : ""}`}
                    title="Grid snap divisor (Shift + Wheel to cycle common snaps, keys in Options → Controls)"
                    onClick={() => setOpen((o) => !o)}
                    onWheel={(e) => {
                        if (e.altKey || e.ctrlKey || e.metaKey) return;
                        const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
                        if (delta === 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onChange(
                            cycleCommonSnap(
                                divisor,
                                delta < 0 ? 1 : -1,
                                smGrid ? isSmExactSnap : undefined,
                            ),
                        );
                    }}
                >
                    <span>{formatSnapDivisor(divisor)}</span>
                    <ChevronDownIcon size={12} className="snap-caret" />
                </button>
            </div>

            {open && (
                <div className="snap-popover">
                    <div className="snap-pop-section">
                        <span className="section-title">Common snaps</span>
                        <div className="snap-grid">
                            {COMMON_SNAP_DIVISORS.map((d) => {
                                const active = Math.abs(divisor - d) < 1e-4;
                                const key = keyFor(d);
                                const bpm = needsBpm(d);
                                const base = key
                                    ? `1/${d} (${key})`
                                    : `1/${d}`;
                                return (
                                    <button
                                        key={d}
                                        className={`snap-cell${active ? " active" : ""}${bpm ? " sm-bpm" : ""}`}
                                        title={
                                            bpm
                                                ? `${base} — ${SM_BPM_SNAP_TIP}`
                                                : base
                                        }
                                        onClick={() => {
                                            onChange(d);
                                            setOpen(false);
                                        }}
                                    >
                                        <span>1/{d}</span>
                                        {key && <kbd>{shortKey(key)}</kbd>}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className="snap-pop-section">
                        <span className="section-title">Custom divisor</span>
                        <div className="snap-custom-row">
                            <span className="snap-prefix">1 /</span>
                            <input
                                ref={inputRef}
                                type="text"
                                className="snap-custom-input"
                                placeholder="e.g. 5, 7, 1.5"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        applyDraft(false);
                                    }
                                }}
                            />
                            <button
                                className="btn-compact"
                                disabled={parsedDraft === null}
                                title="Use this custom snap"
                                onClick={() => applyDraft(false)}
                            >
                                Set
                            </button>
                            <button
                                className="btn-compact"
                                disabled={!canSaveDraft}
                                title="Save to custom snaps and apply"
                                aria-label="Save to custom snaps and apply"
                                onClick={() => applyDraft(true)}
                            >
                                <StarIcon size={12} className="icon-inline" />
                            </button>
                        </div>

                        {customSnaps.length > 0 && (
                            <div className="snap-chips">
                                {customSnaps.map((d) => {
                                    const active = Math.abs(divisor - d) < 1e-4;
                                    const key = keyFor(d);
                                    const bpm = needsBpm(d);
                                    return (
                                        <div
                                            key={d}
                                            className={`snap-chip${active ? " active" : ""}${bpm ? " sm-bpm" : ""}`}
                                        >
                                            <button
                                                className="snap-chip-btn"
                                                title={
                                                    bpm
                                                        ? SM_BPM_SNAP_TIP
                                                        : undefined
                                                }
                                                onClick={() => {
                                                    onChange(d);
                                                    setOpen(false);
                                                }}
                                            >
                                                <span>{formatSnapDivisor(d)}</span>
                                                {key && (
                                                    <kbd>{shortKey(key)}</kbd>
                                                )}
                                            </button>
                                            <button
                                                className="snap-chip-del"
                                                title={`Remove ${formatSnapDivisor(d)}`}
                                                aria-label={`Remove ${formatSnapDivisor(d)}`}
                                                onClick={() =>
                                                    onRemoveCustom(d)
                                                }
                                            >
                                                <CloseIcon size={12} className="icon-inline" />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    <div className="snap-pop-hint">
                        Shift + Wheel cycles common snaps · Set your own
                        snap keys in Options → Controls
                    </div>
                    {smGrid && (
                        <div className="snap-pop-hint">
                            .sm / .ssc store 48 rows per beat: marked snaps
                            (◆) insert a BPM change so their notes save exactly
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
