import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { confirmDialog } from "../app/confirmDialog";
import type {
    LoadedUserPlugin,
    PluginCatalogEntry,
} from "../core/plugins/types";
import { Modal } from "./Modal";
import { ChevronDownIcon, ChevronRightIcon } from "./commonIcons";

interface PluginsModalProps {
    catalog: readonly PluginCatalogEntry[];
    userPlugins: readonly LoadedUserPlugin[];
    loading: boolean;
    onToggleEnabled: (pluginId: string, enabled: boolean) => void;
    onImportPluginFile: (sourcePath: string) => Promise<void>;
    onCreateSample: (kind: "analysis" | "showcase") => Promise<void>;
    onReloadUserPlugins: () => Promise<void>;
    onOpenPluginsFolder: () => Promise<void>;
    onDeleteUserPlugin: (fileName: string) => Promise<void>;
    onClose: () => void;
}

export function PluginsModal({
    catalog,
    userPlugins,
    loading,
    onToggleEnabled,
    onImportPluginFile,
    onCreateSample,
    onReloadUserPlugins,
    onOpenPluginsFolder,
    onDeleteUserPlugin,
    onClose,
}: PluginsModalProps) {
    const [showApi, setShowApi] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<{
        text: string;
        error: boolean;
    } | null>(null);
    // File name waiting for a second click to confirm its deletion
    const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(
        null,
    );

    const brokenUser = userPlugins.filter((u) => Boolean(u.loadError));

    async function runAction(fn: () => Promise<void>, okMsg?: string) {
        setBusy(true);
        setStatus(null);
        try {
            await fn();
            if (okMsg) setStatus({ text: okMsg, error: false });
        } catch (e) {
            setStatus({
                text: e instanceof Error ? e.message : String(e),
                error: true,
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleBrowseImport() {
        const picked = await open({
            filters: [{ name: "Hiro Plugin (.js)", extensions: ["js"] }],
        });
        if (!picked) return;
        const trusted = await confirmDialog(
            "Plugins are code written by other people and run inside Hiro. " +
                "Only import plugins from authors you trust.\n\nImport and load this plugin?",
            {
                title: "Import plugin",
                okLabel: "Import",
            },
        );
        if (!trusted) return;
        await runAction(
            () => onImportPluginFile(picked),
            "Plugin imported and loaded.",
        );
    }

    // First click arms the button, the second one deletes the .js file
    function requestDelete(fileName: string) {
        if (confirmDeleteFile !== fileName) {
            setConfirmDeleteFile(fileName);
            return;
        }
        setConfirmDeleteFile(null);
        void runAction(
            () => onDeleteUserPlugin(fileName),
            `Deleted ${fileName}.`,
        );
    }

    function deleteButton(fileName: string) {
        const armed = confirmDeleteFile === fileName;
        return (
            <button
                className={`btn-compact${armed ? " btn-danger-solid" : " danger-text"}`}
                disabled={busy}
                title={
                    armed
                        ? `Click again to delete ${fileName} from disk`
                        : `Delete ${fileName} from the plugins folder`
                }
                onClick={() => requestDelete(fileName)}
                onBlur={() => {
                    if (armed) setConfirmDeleteFile(null);
                }}
            >
                {armed ? "Confirm delete" : "Delete"}
            </button>
        );
    }

    return (
        <Modal
            className="modal-card plugins-modal"
            ariaLabel="Manage plugins"
            busy={busy}
            onClose={onClose}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">Manage Plugins</h3>
                <div className="skins-header-actions">
                    <button
                        className="btn-compact"
                        disabled={busy || loading}
                        onClick={() => void handleBrowseImport()}
                    >
                        + Import .js…
                    </button>
                    <button
                        className="btn-compact"
                        disabled={busy || loading}
                        onClick={() =>
                            void runAction(
                                () => onCreateSample("analysis"),
                                "Sample plugin created in your plugins folder.",
                            )
                        }
                    >
                        Create Sample
                    </button>
                    <button
                        className="btn-compact"
                        disabled={busy || loading}
                        title="Example element for Showcase mode: the difficulty of each part of the map"
                        onClick={() =>
                            void runAction(
                                () => onCreateSample("showcase"),
                                "Showcase sample created. Add it in Showcase mode: Customize, then right-click.",
                            )
                        }
                    >
                        Create Showcase Sample
                    </button>
                    <button
                        className="btn-compact"
                        disabled={busy || loading}
                        onClick={() =>
                            void runAction(
                                onReloadUserPlugins,
                                "Reloaded user plugins from disk.",
                            )
                        }
                    >
                        Reload
                    </button>
                    <button
                        className="btn-compact"
                        disabled={busy}
                        onClick={() => void runAction(onOpenPluginsFolder)}
                    >
                        Open Folder
                    </button>
                </div>
            </div>

            <p className="batch-modal-sub">
                User plugins are plain <code>.js</code> files stored inside
                Hiro&apos;s plugins folder and run in an isolated Web Worker
                sandbox. Transform plugins respect Undo/Redo and locked
                sections; keymode converters always create a new difficulty
                file. Showcase plugins add elements to Showcase mode
                (Customize, then right-click).
            </p>

            {status && (
                <div
                    className={`panel-hint ${status.error ? "danger-hint" : "ok-hint"}`}
                >
                    {status.text}
                </div>
            )}

            <div className="plugins-modal-list">
                {catalog.length === 0 && brokenUser.length === 0 ? (
                    <div className="panel-hint">
                        No plugins loaded yet. Click{" "}
                        <strong>Create Sample</strong> to generate a ready to
                        run example plugin.
                    </div>
                ) : (
                    <>
                        {catalog.map((entry) => (
                            <div key={entry.meta.id} className="plugin-mgr-row">
                                <label className="plugin-mgr-main">
                                    <input
                                        type="checkbox"
                                        checked={entry.enabled}
                                        onChange={(e) =>
                                            onToggleEnabled(
                                                entry.meta.id,
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <div className="plugin-mgr-info">
                                        <div className="plugin-mgr-top">
                                            <strong>{entry.meta.name}</strong>
                                            {entry.pendingApproval ? (
                                                <span className="pill muted">
                                                    Not approved yet
                                                </span>
                                            ) : (
                                                <span className="pill muted">
                                                    v{entry.meta.version}
                                                </span>
                                            )}
                                            <span
                                                className={`plugin-kind-tag kind-${entry.meta.kind}`}
                                            >
                                                {entry.meta.kind}
                                            </span>
                                            <span className="pill muted">
                                                {entry.meta.source === "builtin"
                                                    ? "Built-in"
                                                    : entry.meta.fileName}
                                            </span>
                                        </div>
                                        {entry.meta.description && (
                                            <span className="plugin-mgr-desc">
                                                {entry.meta.description}
                                            </span>
                                        )}
                                    </div>
                                </label>
                                {entry.user &&
                                    deleteButton(entry.user.fileName)}
                            </div>
                        ))}

                        {brokenUser.map((u) => (
                            <div
                                key={u.fileName}
                                className="plugin-mgr-row broken"
                            >
                                <div className="plugin-mgr-info">
                                    <div className="plugin-mgr-top">
                                        <strong>{u.fileName}</strong>
                                        <span className="pill danger-pill">
                                            Load Error
                                        </span>
                                    </div>
                                    <span className="plugin-mgr-desc">
                                        {u.loadError}
                                    </span>
                                </div>
                                {deleteButton(u.fileName)}
                            </div>
                        ))}
                    </>
                )}
            </div>

            <div className="plugin-api-box">
                <button
                    className="btn-compact btn-with-icon"
                    onClick={() => setShowApi((v) => !v)}
                >
                    {showApi ? (
                        <ChevronDownIcon size={12} />
                    ) : (
                        <ChevronRightIcon size={12} />
                    )}
                    {showApi ? "Hide Plugin API" : "Quick Plugin API"}
                </button>
                {showApi && (
                    <pre className="plugin-api-pre">{`module.exports = {
  id: "user.my-plugin",
  name: "My Plugin",
  version: "1.0.0",
  author: "You",
  description: "What it does",
  category: "custom", // conversion | timing | patterns | analysis | custom
  kind: "transform",  // transform | new-difficulty | analysis | showcase
  params: [
    { key: "mode", label: "Mode", type: "select", default: "auto", options: [{ value: "auto", label: "Auto" }, { value: "custom", label: "Custom" }] },
    { key: "value", label: "Custom Value", type: "number", default: 1.5, visibleWhen: { key: "mode", equals: "custom" } },
  ],
  run(ctx, params) {
    // ctx: { chart, selectedIds, currentTime, snapDivisor, maxTime, playbackRate, helpers, difficulty }
    // helpers: noteEnd, nextNoteId, selectedNotes, notesInRange, notesByLane, groupByTime,
    //   isRangeOccupied, addNote, removeNotes, moveNotes, mirrorNotes, resizeNote,
    //   timingPointAt, snapStep, snapTime, stepSnap, beatGrid, addTimingPoint,
    //   dominantBpm, activeSvAt, roundSv, clampSv, buildSvTrack, svTimeToPos, svPosToTime,
    //   addSvPoint, setSvRange, addBookmark, addBreak, isNoteLocked, isRangeLocked, filterUnlockedNotes
    // Snap lines: snapTime / stepSnap / beatGrid(gridPoints(chart), ...). On StepMania charts gridPoints follows the beats
    //   through stops, delays, warps and BPM changes; on the others it is chart.timingPoints
    // StepMania charts: beatToMs(chart, beat), msToBeat(chart, ms), noteBeats(chart, note) -> { head, tail },
    //   addNoteAtBeat(chart, lane, beat, endBeat?). Notes inside a warp share one time: "smBeat" / "smEndBeat"
    //   on a note say its row, and are kept while they match its time
    // Editable chart fields: notes, timingPoints, svPoints, breaks, bookmarks, sections, metadata, difficulty
    // difficulty (open chart; use "await" in an async run). calculator: "auto" | "osu-mania" | "quaver" | "sunny" | "etterna"
    //   await ctx.difficulty.rating({ calculator, rate })            -> { rating, unit, rate, calculator }
    //   await ctx.difficulty.overTime({ calculator, rate, blockMs, stepSnap?, stepMs? }) -> { blocks: [{ startMs, endMs, value }], unit, ... }
    //     (stepSnap / stepMs: a window of blockMs starts at every 1/stepSnap beat or every stepMs)
    //     (overTime does not support "sunny")
    // kind "showcase" returns a timeline instead; Hiro runs it once and draws it in sync:
    //   { type: "showcase", frames: [{ startMs, endMs, text, label?, color?: "#rrggbb" }] }
    return { type: "chart", chart: ctx.chart, summary: "Done!", seekTo: ctx.currentTime };
  },
};`}</pre>
                )}
            </div>

            <div className="modal-actions">
                <button
                    className="btn-primary"
                    disabled={busy}
                    onClick={onClose}
                >
                    Close
                </button>
            </div>
        </Modal>
    );
}
