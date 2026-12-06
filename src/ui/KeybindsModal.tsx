import { useEffect, useState } from "react";
import {
    eventToCombo,
    formatShortcut,
    isModifierCode,
    keyLabel,
    MAX_KEYMODE,
    MIN_KEYMODE,
    resetLaneKeybinds,
    resetShortcut,
    resolveLaneKeybinds,
    resolveShortcuts,
    setAllLaneKeys,
    setLaneKey,
    setShortcut,
    SHORTCUT_DEFINITIONS,
    type LaneKeybindMap,
    type ShortcutAction,
    type ShortcutCategory,
    type ShortcutOverrides,
} from "../core/keybinds";

interface KeybindsModalProps {
    initialKeyCount: number;
    laneKeybinds: LaneKeybindMap;
    shortcuts: ShortcutOverrides;
    onChangeLaneKeybinds: (next: LaneKeybindMap) => void;
    onChangeShortcuts: (next: ShortcutOverrides) => void;
    onClose: () => void;
}

const KEYMODES = Array.from(
    { length: MAX_KEYMODE - MIN_KEYMODE + 1 },
    (_, i) => MIN_KEYMODE + i,
);

const CATEGORY_ORDER: readonly { id: ShortcutCategory; title: string }[] = [
    { id: "file", title: "File & Navigation" },
    { id: "playback", title: "Playback & Bookmarks" },
    { id: "tools", title: "Tools" },
    { id: "editing", title: "Editing & Selection" },
];

export function KeybindsModal({
    initialKeyCount,
    laneKeybinds,
    shortcuts,
    onChangeLaneKeybinds,
    onChangeShortcuts,
    onClose,
}: KeybindsModalProps) {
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

    const activeLanes = resolveLaneKeybinds(laneKeybinds, selectedKeyCount);
    const displayLanes = sweep ? sweep.keys : activeLanes;
    const isKeymodeCustom = selectedKeyCount in laneKeybinds;
    const resolvedShortcuts = resolveShortcuts(shortcuts);
    const hasCustomShortcuts = Object.keys(shortcuts).length > 0;

    function cancelCaptures() {
        setCapturingLane(null);
        setSweep(null);
        setCapturingAction(null);
    }

    // Capture keyboard input while binding a lane, sweeping L->R, or binding a shortcut
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            const isCapturing =
                capturingLane !== null ||
                sweep !== null ||
                capturingAction !== null;

            if (!isCapturing) {
                if (e.code === "Escape") {
                    e.preventDefault();
                    onClose();
                }
                return;
            }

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
                onChangeShortcuts(
                    setShortcut(shortcuts, capturingAction, combo),
                );
                setCapturingAction(null);
            }
        }

        window.addEventListener("keydown", onKeyDown, { capture: true });
        return () =>
            window.removeEventListener("keydown", onKeyDown, { capture: true });
    }, [
        capturingLane,
        sweep,
        capturingAction,
        selectedKeyCount,
        laneKeybinds,
        shortcuts,
        onChangeLaneKeybinds,
        onChangeShortcuts,
        onClose,
    ]);

    const laneGridCols =
        selectedKeyCount <= 10
            ? selectedKeyCount
            : Math.ceil(selectedKeyCount / 2);

    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                    cancelCaptures();
                    onClose();
                }
            }}
        >
            <div className="modal-card keybinds-modal">
                <div className="section-header-row">
                    <h3 className="batch-modal-title">
                        Keybinds &amp; Shortcuts
                    </h3>
                    <button
                        className="btn-compact"
                        onClick={() => {
                            cancelCaptures();
                            onClose();
                        }}
                    >
                        Close
                    </button>
                </div>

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
                                    {sweep
                                        ? "Cancel rebind"
                                        : "Rebind all (L → R)"}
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
                                sweep || capturingLane !== null
                                    ? " listening"
                                    : ""
                            }`}
                        >
                            {sweep ? (
                                <>
                                    <span>
                                        Press key for{" "}
                                        <strong>
                                            K{sweep.step + 1} /{" "}
                                            {selectedKeyCount}
                                        </strong>{" "}
                                        (Esc to cancel)
                                    </span>
                                </>
                            ) : capturingLane !== null ? (
                                <>
                                    <span>
                                        Press any key for{" "}
                                        <strong>K{capturingLane + 1}</strong>{" "}
                                        (Esc to cancel)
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
                                            onClick={() =>
                                                setCapturingLane(null)
                                            }
                                        >
                                            Cancel
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <span>
                                    Click a lane to rebind it individually, or
                                    use <strong>Rebind all (L → R)</strong>.
                                    Reusing a key unbinds its previous lane.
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
                                return (
                                    <button
                                        key={i}
                                        className={`kb-lane-card${
                                            isListening ? " listening" : ""
                                        }${unbound ? " unbound" : ""}${
                                            isDoneInSweep ? " done" : ""
                                        }`}
                                        title={
                                            code
                                                ? `K${i + 1}: ${code} — click to rebind`
                                                : `K${i + 1}: Unbound — click to bind`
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
                    </div>
                ) : (
                    <div className="kb-body">
                        <div className="section-header-row">
                            <span className="field-label">
                                Click a shortcut and press the new key
                                combination (Esc to cancel).
                            </span>
                            <button
                                className="btn-compact"
                                disabled={!hasCustomShortcuts}
                                onClick={() => {
                                    cancelCaptures();
                                    onChangeShortcuts({});
                                }}
                            >
                                Reset all
                            </button>
                        </div>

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
                                            return (
                                                <div
                                                    key={def.action}
                                                    className="kb-shortcut-row"
                                                >
                                                    <span className="kb-shortcut-label">
                                                        {def.label}
                                                    </span>
                                                    <div className="kb-shortcut-controls">
                                                        <button
                                                            className={`kb-bind-btn${
                                                                isListening
                                                                    ? " listening"
                                                                    : ""
                                                            }${
                                                                combo ===
                                                                    null &&
                                                                !isListening
                                                                    ? " unbound"
                                                                    : ""
                                                            }`}
                                                            onClick={() =>
                                                                setCapturingAction(
                                                                    (prev) =>
                                                                        prev ===
                                                                        def.action
                                                                            ? null
                                                                            : def.action,
                                                                )
                                                            }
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
                                                            onClick={() => {
                                                                setCapturingAction(
                                                                    null,
                                                                );
                                                                onChangeShortcuts(
                                                                    setShortcut(
                                                                        shortcuts,
                                                                        def.action,
                                                                        null,
                                                                    ),
                                                                );
                                                            }}
                                                        >
                                                            ✕
                                                        </button>
                                                        <button
                                                            className="btn-step"
                                                            disabled={!isCustom}
                                                            title={`Reset to default (${formatShortcut(def.defaultCombo)})`}
                                                            onClick={() => {
                                                                setCapturingAction(
                                                                    null,
                                                                );
                                                                onChangeShortcuts(
                                                                    resetShortcut(
                                                                        shortcuts,
                                                                        def.action,
                                                                    ),
                                                                );
                                                            }}
                                                        >
                                                            ↺
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
