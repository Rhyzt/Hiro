import { useEffect, useState } from "react";
import {
    activeShortcuts,
    eventToCombo,
    FIXED_SHORTCUTS,
    formatShortcut,
    isModifierCode,
    keyLabel,
    laneShortcutConflicts,
    MAX_KEYMODE,
    MIN_KEYMODE,
    resetLaneKeybinds,
    resetShortcut,
    resolveLaneKeybinds,
    resolveShortcuts,
    sameCombo,
    setAllLaneKeys,
    setLaneKey,
    setShortcut,
    setShortcutDisabled,
    SHORTCUT_DEFINITIONS,
    shortcutLabel,
    shortcutOwner,
    type LaneKeybindMap,
    type ShortcutAction,
    type ShortcutCombo,
    type ShortcutCategory,
    type ShortcutOverrides,
} from "../core/keybinds";
import {
    activeSnapKeybinds,
    defaultSnapKeybinds,
    editorShortcutOwner,
    isDefaultSnapKeybinds,
    isEditorShortcut,
    releaseEditorCombo,
    releaseSnapCombo,
    setSnapKeybindCombo,
    type SnapKeybind,
} from "../core/snapKeybinds";
import { formatSnapDivisor } from "../core/snaps";
import { CloseIcon, ResetIcon } from "./commonIcons";
import { SnapKeybindsSection } from "./SnapKeybindsSection";

interface KeybindsPanelProps {
    initialKeyCount: number;
    laneKeybinds: LaneKeybindMap;
    shortcuts: ShortcutOverrides;
    disabledShortcuts: readonly ShortcutAction[];
    snapKeybinds: readonly SnapKeybind[];
    onChangeLaneKeybinds: (next: LaneKeybindMap) => void;
    onChangeShortcuts: (next: ShortcutOverrides) => void;
    onChangeDisabledShortcuts: (next: ShortcutAction[]) => void;
    onChangeSnapKeybinds: (next: SnapKeybind[]) => void;
    // Lets the host (Options) ignore Escape while a key is being captured
    onCapturingChange: (capturing: boolean) => void;
}

const KEYMODES = Array.from(
    { length: MAX_KEYMODE - MIN_KEYMODE + 1 },
    (_, i) => MIN_KEYMODE + i,
);

const CATEGORY_ORDER: readonly { id: ShortcutCategory; title: string }[] = [
    { id: "file", title: "File & Navigation" },
    { id: "library", title: "Library Explorer" },
    { id: "playback", title: "Playback & Bookmarks" },
    { id: "tools", title: "Tools" },
    { id: "editing", title: "Editing & Selection" },
];

// Options → Controls tab content
export function KeybindsPanel({
    initialKeyCount,
    laneKeybinds,
    shortcuts,
    disabledShortcuts,
    snapKeybinds,
    onChangeLaneKeybinds,
    onChangeShortcuts,
    onChangeDisabledShortcuts,
    onChangeSnapKeybinds,
    onCapturingChange,
}: KeybindsPanelProps) {
    const [tab, setTab] = useState<"lanes" | "shortcuts">("lanes");
    const [selectedKeyCount, setSelectedKeyCount] = useState(() =>
        Math.min(MAX_KEYMODE, Math.max(MIN_KEYMODE, initialKeyCount)),
    );
    const [capturingLane, setCapturingLane] = useState<number | null>(null);
    const [sweep, setSweep] = useState<{
        step: number;
        keys: string[];
    } | null>(null);
    const [capturingAction, setCapturingAction] =
        useState<ShortcutAction | null>(null);
    // Row of snapKeybinds waiting for its key
    const [capturingSnap, setCapturingSnap] = useState<number | null>(null);
    // Shown after a rebind took the combo from another action or snap
    const [rebindNotice, setRebindNotice] = useState<{
        text: string;
        previous: ShortcutOverrides;
        previousSnaps: readonly SnapKeybind[];
    } | null>(null);

    const activeLanes = resolveLaneKeybinds(laneKeybinds, selectedKeyCount);
    const displayLanes = sweep ? sweep.keys : activeLanes;
    const isKeymodeCustom = selectedKeyCount in laneKeybinds;
    const resolvedShortcuts = resolveShortcuts(shortcuts);
    const hasCustomShortcuts =
        Object.keys(shortcuts).length > 0 ||
        disabledShortcuts.length > 0 ||
        !isDefaultSnapKeybinds(snapKeybinds);
    const activeSnaps = activeSnapKeybinds(
        snapKeybinds,
        activeShortcuts(shortcuts, disabledShortcuts),
    );

    const isCapturing =
        capturingLane !== null ||
        sweep !== null ||
        capturingAction !== null ||
        capturingSnap !== null;

    // Plain shortcuts that lane keys of the selected keymode override
    // while keyboard placement is on
    const laneConflicts = laneShortcutConflicts(
        activeLanes,
        activeShortcuts(shortcuts, disabledShortcuts),
    );

    function cancelCaptures() {
        setCapturingLane(null);
        setSweep(null);
        setCapturingAction(null);
        setCapturingSnap(null);
    }

    function snapWithCombo(combo: ShortcutCombo, except = -1): string | null {
        const taken = activeSnaps.find(
            (b, i) => i !== except && sameCombo(b.combo, combo),
        );
        return taken ? `Snap ${formatSnapDivisor(taken.divisor)}` : null;
    }

    function noticeTaken(combo: ShortcutCombo, owner: string | null) {
        setRebindNotice(
            owner
                ? {
                      text: `${formatShortcut(combo)} was bound to "${owner}", which is now unbound.`,
                      previous: shortcuts,
                      previousSnaps: snapKeybinds,
                  }
                : null,
        );
    }

    // Applies a shortcut change; when it unbinds another action or a snap,
    // offers Undo
    function changeShortcuts(
        next: ShortcutOverrides,
        takenCombo?: { combo: ShortcutCombo; by: ShortcutAction },
    ) {
        if (takenCombo) {
            const { combo, by } = takenCombo;
            const owner = shortcutOwner(shortcuts, combo, by);
            const inEditor = isEditorShortcut(by);
            noticeTaken(
                combo,
                owner
                    ? shortcutLabel(owner)
                    : inEditor
                      ? snapWithCombo(combo)
                      : null,
            );
            if (inEditor) {
                onChangeSnapKeybinds(releaseSnapCombo(snapKeybinds, combo));
            }
        } else {
            setRebindNotice(null);
        }
        onChangeShortcuts(next);
    }

    function changeSnaps(next: SnapKeybind[]) {
        setRebindNotice(null);
        onChangeSnapKeybinds(next);
    }

    // Gives a snap its key; the action or snap that had it is unbound
    function bindSnap(index: number, combo: ShortcutCombo) {
        const owner = editorShortcutOwner(shortcuts, combo);
        noticeTaken(
            combo,
            owner ? shortcutLabel(owner) : snapWithCombo(combo, index),
        );
        if (owner) onChangeShortcuts(releaseEditorCombo(shortcuts, combo));
        onChangeSnapKeybinds(setSnapKeybindCombo(snapKeybinds, index, combo));
    }

    useEffect(() => {
        onCapturingChange(isCapturing);
    }, [isCapturing, onCapturingChange]);

    useEffect(() => () => onCapturingChange(false), [onCapturingChange]);

    // Capture keyboard input while binding a lane, sweeping L->R, or binding a shortcut
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (!isCapturing) return;

            e.preventDefault();
            e.stopPropagation();

            // Plain Escape cancels the active capture without closing the modal
            if (
                e.code === "Escape" &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                !e.shiftKey
            ) {
                cancelCaptures();
                return;
            }

            if (isModifierCode(e.code)) return;

            if (sweep !== null) {
                const nextKeys = [...sweep.keys];
                for (let i = 0; i < nextKeys.length; i++) {
                    if (nextKeys[i] === e.code) nextKeys[i] = "";
                }
                nextKeys[sweep.step] = e.code;

                if (sweep.step + 1 < selectedKeyCount) {
                    setSweep({ step: sweep.step + 1, keys: nextKeys });
                } else {
                    onChangeLaneKeybinds(
                        setAllLaneKeys(
                            laneKeybinds,
                            selectedKeyCount,
                            nextKeys,
                        ),
                    );
                    setSweep(null);
                }
                return;
            }

            if (capturingLane !== null) {
                onChangeLaneKeybinds(
                    setLaneKey(
                        laneKeybinds,
                        selectedKeyCount,
                        capturingLane,
                        e.code,
                    ),
                );
                setCapturingLane(null);
                return;
            }

            if (capturingAction !== null) {
                const combo = eventToCombo(e);
                if (!combo) return;
                changeShortcuts(
                    setShortcut(shortcuts, capturingAction, combo),
                    {
                        combo,
                        by: capturingAction,
                    },
                );
                setCapturingAction(null);
                return;
            }

            if (capturingSnap !== null) {
                const combo = eventToCombo(e);
                // "+ Add snap" with Enter starts here: held, it is not the key
                if (!combo || e.repeat) return;
                bindSnap(capturingSnap, combo);
                setCapturingSnap(null);
            }
        }

        window.addEventListener("keydown", onKeyDown, { capture: true });
        return () =>
            window.removeEventListener("keydown", onKeyDown, { capture: true });
    }, [
        isCapturing,
        capturingLane,
        sweep,
        capturingAction,
        capturingSnap,
        selectedKeyCount,
        laneKeybinds,
        shortcuts,
        disabledShortcuts,
        snapKeybinds,
        onChangeLaneKeybinds,
        onChangeShortcuts,
        onChangeSnapKeybinds,
    ]);

    const laneGridCols =
        selectedKeyCount <= 10
            ? selectedKeyCount
            : Math.ceil(selectedKeyCount / 2);

    return (
        <div className="keybinds-panel">
            <div className="sub-tabs">
                <button
                    className={`sub-tab accent${tab === "lanes" ? " active" : ""}`}
                    onClick={() => {
                        cancelCaptures();
                        setTab("lanes");
                    }}
                >
                    Lane Keys (1K–18K)
                </button>
                <button
                    className={`sub-tab accent${tab === "shortcuts" ? " active" : ""}`}
                    onClick={() => {
                        cancelCaptures();
                        setTab("shortcuts");
                    }}
                >
                    Editor Shortcuts
                </button>
            </div>

            {tab === "lanes" ? (
                <div className="kb-body">
                    <div className="kb-keymode-grid">
                        {KEYMODES.map((k) => {
                            const isActive = k === selectedKeyCount;
                            const hasCustom = k in laneKeybinds;
                            return (
                                <button
                                    key={k}
                                    className={`kb-mode-btn${
                                        isActive ? " active" : ""
                                    }${hasCustom ? " custom" : ""}`}
                                    onClick={() => {
                                        cancelCaptures();
                                        setSelectedKeyCount(k);
                                    }}
                                >
                                    {k}K
                                </button>
                            );
                        })}
                    </div>

                    <div className="section-header-row">
                        <span className="section-title">
                            {selectedKeyCount}K Layout
                            {selectedKeyCount === initialKeyCount
                                ? " (Active chart)"
                                : ""}
                        </span>
                        <div className="seg-inline">
                            <button
                                className={`btn-compact${
                                    sweep ? " active-seg" : ""
                                }`}
                                title="Rebind every lane sequentially from left to right"
                                onClick={() => {
                                    if (sweep) {
                                        setSweep(null);
                                    } else {
                                        setCapturingLane(null);
                                        setSweep({
                                            step: 0,
                                            keys: new Array(
                                                selectedKeyCount,
                                            ).fill(""),
                                        });
                                    }
                                }}
                            >
                                {sweep ? "Cancel rebind" : "Rebind all (L → R)"}
                            </button>
                            <button
                                className="btn-compact"
                                disabled={!isKeymodeCustom}
                                title={`Restore default ${selectedKeyCount}K layout`}
                                onClick={() => {
                                    cancelCaptures();
                                    onChangeLaneKeybinds(
                                        resetLaneKeybinds(
                                            laneKeybinds,
                                            selectedKeyCount,
                                        ),
                                    );
                                }}
                            >
                                Reset {selectedKeyCount}K
                            </button>
                        </div>
                    </div>

                    <div
                        className={`kb-status${
                            sweep || capturingLane !== null ? " listening" : ""
                        }`}
                    >
                        {sweep ? (
                            <>
                                <span>
                                    Press key for{" "}
                                    <strong>
                                        K{sweep.step + 1} / {selectedKeyCount}
                                    </strong>{" "}
                                    (Esc to cancel)
                                </span>
                            </>
                        ) : capturingLane !== null ? (
                            <>
                                <span>
                                    Press any key for{" "}
                                    <strong>K{capturingLane + 1}</strong> (Esc
                                    to cancel)
                                </span>
                                <div className="seg-inline">
                                    <button
                                        className="btn-compact"
                                        onClick={() => {
                                            onChangeLaneKeybinds(
                                                setLaneKey(
                                                    laneKeybinds,
                                                    selectedKeyCount,
                                                    capturingLane,
                                                    "",
                                                ),
                                            );
                                            setCapturingLane(null);
                                        }}
                                    >
                                        Unbind
                                    </button>
                                    <button
                                        className="btn-compact"
                                        onClick={() => setCapturingLane(null)}
                                    >
                                        Cancel
                                    </button>
                                </div>
                            </>
                        ) : (
                            <span>
                                Click a lane to rebind it individually, or use{" "}
                                <strong>Rebind all (L → R)</strong>. Reusing a
                                key unbinds its previous lane.
                            </span>
                        )}
                    </div>

                    <div
                        className="kb-lane-grid"
                        style={{
                            gridTemplateColumns: `repeat(${laneGridCols}, minmax(0, 1fr))`,
                        }}
                    >
                        {displayLanes.map((code, i) => {
                            const isListening =
                                capturingLane === i ||
                                (sweep !== null && sweep.step === i);
                            const isDoneInSweep =
                                sweep !== null && i < sweep.step;
                            const unbound = !code && !isListening;
                            const overrides = sweep
                                ? []
                                : laneConflicts.filter((c) => c.lane === i);
                            return (
                                <button
                                    key={i}
                                    className={`kb-lane-card${
                                        isListening ? " listening" : ""
                                    }${unbound ? " unbound" : ""}${
                                        isDoneInSweep ? " done" : ""
                                    }${overrides.length > 0 ? " conflict" : ""}`}
                                    title={
                                        (code
                                            ? `K${i + 1}: ${code} — click to rebind`
                                            : `K${i + 1}: Unbound — click to bind`) +
                                        (overrides.length > 0
                                            ? `\nOverrides in keyboard placement: ${overrides
                                                  .map((c) =>
                                                      shortcutLabel(c.action),
                                                  )
                                                  .join(", ")}`
                                            : "")
                                    }
                                    onClick={() => {
                                        setSweep(null);
                                        setCapturingLane((prev) =>
                                            prev === i ? null : i,
                                        );
                                    }}
                                >
                                    <span className="kb-lane-idx">
                                        K{i + 1}
                                    </span>
                                    <span className="kb-lane-key">
                                        {isListening
                                            ? "…"
                                            : code
                                              ? keyLabel(code)
                                              : "—"}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    {!sweep && laneConflicts.length > 0 && (
                        <div className="panel-hint">
                            While keyboard placement is on, these lane keys take
                            over their shortcut:{" "}
                            {laneConflicts
                                .map(
                                    (c) =>
                                        `K${c.lane + 1} (${keyLabel(activeLanes[c.lane])}) → ${shortcutLabel(c.action)}`,
                                )
                                .join(" · ")}
                        </div>
                    )}
                </div>
            ) : (
                <div className="kb-body">
                    <div className="section-header-row">
                        <span className="field-label">
                            Click a shortcut and press the new key combination
                            (Esc to cancel). Untick a shortcut to turn it off
                            without losing its key.
                        </span>
                        <button
                            className="btn-compact"
                            disabled={!hasCustomShortcuts}
                            onClick={() => {
                                cancelCaptures();
                                changeShortcuts({});
                                onChangeDisabledShortcuts([]);
                                onChangeSnapKeybinds(defaultSnapKeybinds());
                            }}
                        >
                            Reset all
                        </button>
                    </div>

                    {rebindNotice && (
                        <div className="kb-status listening">
                            <span>{rebindNotice.text}</span>
                            <button
                                className="btn-compact"
                                onClick={() => {
                                    onChangeShortcuts(rebindNotice.previous);
                                    onChangeSnapKeybinds([
                                        ...rebindNotice.previousSnaps,
                                    ]);
                                    setRebindNotice(null);
                                }}
                            >
                                Undo
                            </button>
                        </div>
                    )}

                    <div className="kb-shortcuts-scroll">
                        {CATEGORY_ORDER.map((cat) => {
                            const defs = SHORTCUT_DEFINITIONS.filter(
                                (d) => d.category === cat.id,
                            );
                            return (
                                <div key={cat.id} className="kb-cat-group">
                                    <h4 className="section-title">
                                        {cat.title}
                                    </h4>
                                    {defs.map((def) => {
                                        const combo =
                                            resolvedShortcuts[def.action];
                                        const isListening =
                                            capturingAction === def.action;
                                        const isCustom =
                                            def.action in shortcuts;
                                        const isOff =
                                            disabledShortcuts.includes(
                                                def.action,
                                            );
                                        const laneHit = laneConflicts.find(
                                            (c) => c.action === def.action,
                                        );
                                        return (
                                            <div
                                                key={def.action}
                                                className={`kb-shortcut-row${
                                                    isOff ? " off" : ""
                                                }`}
                                            >
                                                <label
                                                    className="check-row"
                                                    title={
                                                        isOff
                                                            ? "Off — tick to use this shortcut again"
                                                            : "On — untick to turn this shortcut off and keep its key"
                                                    }
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={!isOff}
                                                        onChange={(e) =>
                                                            onChangeDisabledShortcuts(
                                                                setShortcutDisabled(
                                                                    disabledShortcuts,
                                                                    def.action,
                                                                    !e.target
                                                                        .checked,
                                                                ),
                                                            )
                                                        }
                                                    />
                                                    <span className="kb-shortcut-label">
                                                        {def.label}
                                                    </span>
                                                </label>
                                                <div className="kb-shortcut-controls">
                                                    {laneHit && (
                                                        <span
                                                            className="pill warn-pill"
                                                            title={`Lane K${laneHit.lane + 1} of ${selectedKeyCount}K uses this key and takes over while keyboard placement is on`}
                                                        >
                                                            Lane K
                                                            {laneHit.lane + 1}
                                                        </span>
                                                    )}
                                                    <button
                                                        className={`kb-bind-btn${
                                                            isListening
                                                                ? " listening"
                                                                : ""
                                                        }${
                                                            combo === null &&
                                                            !isListening
                                                                ? " unbound"
                                                                : ""
                                                        }`}
                                                        onClick={() => {
                                                            setCapturingSnap(
                                                                null,
                                                            );
                                                            setCapturingAction(
                                                                (prev) =>
                                                                    prev ===
                                                                    def.action
                                                                        ? null
                                                                        : def.action,
                                                            );
                                                        }}
                                                    >
                                                        {isListening
                                                            ? "Press keys…"
                                                            : combo
                                                              ? formatShortcut(
                                                                    combo,
                                                                )
                                                              : "Unbound"}
                                                    </button>
                                                    <button
                                                        className="btn-step"
                                                        disabled={
                                                            combo === null
                                                        }
                                                        title="Unbind shortcut"
                                                        aria-label={`Unbind ${def.label}`}
                                                        onClick={() => {
                                                            setCapturingAction(
                                                                null,
                                                            );
                                                            changeShortcuts(
                                                                setShortcut(
                                                                    shortcuts,
                                                                    def.action,
                                                                    null,
                                                                ),
                                                            );
                                                        }}
                                                    >
                                                        <CloseIcon size={12} />
                                                    </button>
                                                    <button
                                                        className="btn-step"
                                                        disabled={!isCustom}
                                                        title={`Reset to default (${def.defaultCombo ? formatShortcut(def.defaultCombo) : "no key"})`}
                                                        aria-label={`Reset ${def.label} to default`}
                                                        onClick={() => {
                                                            setCapturingAction(
                                                                null,
                                                            );
                                                            changeShortcuts(
                                                                resetShortcut(
                                                                    shortcuts,
                                                                    def.action,
                                                                ),
                                                                def.defaultCombo
                                                                    ? {
                                                                          combo: def.defaultCombo,
                                                                          by: def.action,
                                                                      }
                                                                    : undefined,
                                                            );
                                                        }}
                                                    >
                                                        <ResetIcon size={13} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            );
                        })}

                        <SnapKeybindsSection
                            snapKeybinds={snapKeybinds}
                            activeKeybinds={activeSnaps}
                            listeningIndex={capturingSnap}
                            laneKeys={activeLanes}
                            keyCount={selectedKeyCount}
                            onListen={(index) => {
                                cancelCaptures();
                                setCapturingSnap(index);
                            }}
                            onUnbind={(index) => {
                                cancelCaptures();
                                changeSnaps(
                                    setSnapKeybindCombo(
                                        snapKeybinds,
                                        index,
                                        null,
                                    ),
                                );
                            }}
                            onChange={changeSnaps}
                            onAdd={(divisor) => {
                                changeSnaps([
                                    ...snapKeybinds,
                                    { divisor, combo: null },
                                ]);
                                cancelCaptures();
                                setCapturingSnap(snapKeybinds.length);
                            }}
                            onReset={() => {
                                cancelCaptures();
                                changeSnaps(defaultSnapKeybinds());
                            }}
                        />

                        <div className="kb-cat-group">
                            <h4 className="section-title">Fixed shortcuts</h4>
                            {FIXED_SHORTCUTS.map((fixed) => (
                                <div
                                    key={fixed.label}
                                    className="kb-shortcut-row"
                                >
                                    <span className="kb-shortcut-label">
                                        {fixed.label}
                                    </span>
                                    <kbd className="kb-fixed-key">
                                        {fixed.keys}
                                    </kbd>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
