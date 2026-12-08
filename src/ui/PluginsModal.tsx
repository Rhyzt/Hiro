import { useState } from "react";
import { ask, open } from "@tauri-apps/plugin-dialog";
import type {
    LoadedUserPlugin,
    PluginCatalogEntry,
} from "../core/plugins/types";

interface PluginsModalProps {
    catalog: readonly PluginCatalogEntry[];
    userPlugins: readonly LoadedUserPlugin[];
    loading: boolean;
    onToggleEnabled: (pluginId: string, enabled: boolean) => void;
    onImportPluginFile: (sourcePath: string) => Promise<void>;
    onCreateSample: () => Promise<void>;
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
    const [status, setStatus] = useState<string | null>(null);

    const brokenUser = userPlugins.filter((u) => Boolean(u.loadError));

    async function runAction(fn: () => Promise<void>, okMsg?: string) {
        setBusy(true);
        setStatus(null);
        try {
            await fn();
            if (okMsg) setStatus(okMsg);
        } catch (e) {
            setStatus(e instanceof Error ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    }

    async function handleBrowseImport() {
        const picked = await open({
            filters: [{ name: "Hiro Plugin (.js)", extensions: ["js"] }],
        });
        if (!picked) return;
        const trusted = await ask(
            "Plugins are code written by other people and run inside Hiro. " +
                "Only import plugins from authors you trust.\n\nImport and load this plugin?",
            {
                title: "Hiro — Import plugin",
                kind: "warning",
                okLabel: "Import",
                cancelLabel: "Cancel",
            },
        );
        if (!trusted) return;
        await runAction(
            () => onImportPluginFile(picked),
            "Plugin imported and loaded.",
        );
    }

    return (
        <div className="modal-backdrop" onMouseDown={onClose}>
            <div
                className="modal-card plugins-modal"
                onMouseDown={(e) => e.stopPropagation()}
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
                                    onCreateSample,
                                    "Sample plugin created in your plugins folder.",
                                )
                            }
                        >
                            Create Sample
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
                    file.
                </p>

                {status && <div className="panel-hint ok-hint">{status}</div>}

                <div className="plugins-modal-list">
                    {catalog.length === 0 && brokenUser.length === 0 ? (
                        <div className="panel-hint">
                            No plugins loaded yet. Click{" "}
                            <strong>Create Sample</strong> to generate a ready
                            to run example plugin.
                        </div>
                    ) : (
                        <>
                            {catalog.map((entry) => (
                                <div
                                    key={entry.meta.id}
                                    className="plugin-mgr-row"
                                >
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
                                                <strong>
                                                    {entry.meta.name}
                                                </strong>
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
                                                    className={`plugin-kind-tag ${entry.meta.kind}`}
                                                >
                                                    {entry.meta.kind}
                                                </span>
                                                <span className="pill muted">
                                                    {entry.meta.source ===
                                                    "builtin"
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
                                    {entry.user && (
                                        <button
                                            className="btn-compact danger-text"
                                            disabled={busy}
                                            onClick={() =>
                                                void runAction(
                                                    () =>
                                                        onDeleteUserPlugin(
                                                            entry.user!
                                                                .fileName,
                                                        ),
                                                    `Deleted ${entry.user!.fileName}.`,
                                                )
                                            }
                                        >
                                            Delete
                                        </button>
                                    )}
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
                                    <button
                                        className="btn-compact danger-text"
                                        disabled={busy}
                                        onClick={() =>
                                            void runAction(() =>
                                                onDeleteUserPlugin(u.fileName),
                                            )
                                        }
                                    >
                                        Delete
                                    </button>
                                </div>
                            ))}
                        </>
                    )}
                </div>

                <div className="plugin-api-box">
                    <button
                        className="btn-compact"
                        onClick={() => setShowApi((v) => !v)}
                    >
                        {showApi ? "▾ Hide Plugin API" : "▸ Quick Plugin API"}
                    </button>
                    {showApi && (
                        <pre className="plugin-api-pre">{`module.exports = {
  id: "user.my-plugin",
  name: "My Plugin",
  version: "1.0.0",
  author: "You",
  description: "What it does",
  category: "custom", // conversion | timing | patterns | analysis | custom
  kind: "transform",  // transform | new-difficulty | analysis
  params: [
    { key: "mode", label: "Mode", type: "select", default: "auto", options: [{ value: "auto", label: "Auto" }, { value: "custom", label: "Custom" }] },
    { key: "value", label: "Custom Value", type: "number", default: 1.5, visibleWhen: { key: "mode", equals: "custom" } },
  ],
  run(ctx, params) {
    // ctx: { chart, selectedIds, currentTime, snapDivisor, maxTime, playbackRate, helpers }
    // helpers: noteEnd, nextNoteId, selectedNotes, notesInRange, notesByLane, groupByTime,
    //   isRangeOccupied, addNote, removeNotes, moveNotes, mirrorNotes, resizeNote,
    //   timingPointAt, snapStep, snapTime, stepSnap, beatGrid, addTimingPoint,
    //   dominantBpm, activeSvAt, roundSv, clampSv, buildSvTrack, svTimeToPos, svPosToTime,
    //   addSvPoint, setSvRange, addBookmark, addBreak, isNoteLocked, isRangeLocked, filterUnlockedNotes
    // Editable chart fields: notes, timingPoints, svPoints, breaks, bookmarks, sections, metadata, difficulty
    return { type: "chart", chart: ctx.chart, summary: "Done!", seekTo: ctx.currentTime };
  },
};`}</pre>
                    )}
                </div>

                <div className="modal-actions">
                    <button className="btn-primary" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}
