import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { writeOsu } from "../core/formats/osu";
import {
    chartToLibraryEntry,
    type LibraryMapEntry,
    type LibrarySource,
} from "../core/library";
import type { Chart } from "../core/model";
import { buildOsuFileName } from "../core/newChart";
import {
    BUILTIN_PLUGINS,
    mergePluginCatalog,
    splitShowcasePlugins,
} from "../core/plugins/registry";
import { runBuiltinPlugin } from "../core/plugins/runner";
import {
    approvePlugin,
    cachedMetaForDisabled,
    isPluginTrusted,
    prunePluginTrust,
    rememberPluginMeta,
    wasPluginChanged,
    type PluginTrustStore,
} from "../core/plugins/trust";
import type {
    LoadedUserPlugin,
    PluginCatalogEntry,
    PluginResult,
    PluginWaveformData,
} from "../core/plugins/types";
import type { Settings } from "../core/settings";
import {
    createSamplePlugin,
    deleteUserPlugin,
    importUserPlugin,
    listUserPlugins,
    openPluginsDir,
    type SamplePluginKind,
} from "../platform/pluginStore";
import { executeUserPlugin, inspectUserPlugin } from "../platform/pluginWorker";
import { createSiblingOsuDifficulty } from "../platform/tauriFs";
import type { PluginsModal } from "../ui/PluginsModal";
import type { PluginRunOutcome, PluginsPanelHandle } from "../ui/PluginsPanel";
import {
    loadPluginTrustStore,
    savePluginTrustStore,
    type Session,
} from "./storage";
import type { PlaybackClock } from "./playbackClock";

export interface UsePluginsOptions {
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    libraries: readonly LibrarySource[];
    session: Session | null;
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    clock: PlaybackClock;
    divisor: number;
    maxTime: number;
    getPluginWaveformData: () => Promise<PluginWaveformData | undefined>;
    commitPluginChart: (
        chart: Chart,
        selectedIds?: readonly number[],
        label?: string,
    ) => void;
    onAddLibraryEntry: (entry: LibraryMapEntry) => void;
    seek: (ms: number) => void;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
}

export function usePlugins(options: UsePluginsOptions) {
    const optionsRef = useRef(options);
    optionsRef.current = options;

    const pluginsPanelRef = useRef<PluginsPanelHandle | null>(null);
    // Plugins catalog window, restored from settings.dockLayout
    const [pluginsOpen, setPluginsOpen] = useState(
        () => options.settings.dockLayout.plugins.open,
    );
    const [pluginsModalOpen, setPluginsModalOpen] = useState(false);
    const pluginsModalOpenRef = useRef(pluginsModalOpen);
    pluginsModalOpenRef.current = pluginsModalOpen;

    const [userPlugins, setUserPlugins] = useState<LoadedUserPlugin[]>([]);
    const [pluginsLoading, setPluginsLoading] = useState(false);
    // True once user plugins were listed at least once (saved plugin windows
    // are only pruned after that, so user plugin windows survive startup)
    const [pluginsHydrated, setPluginsHydrated] = useState(false);

    const pluginCatalog = useMemo(
        () =>
            mergePluginCatalog(
                BUILTIN_PLUGINS,
                userPlugins,
                options.settings.disabledPluginIds,
            ),
        [userPlugins, options.settings.disabledPluginIds],
    );

    const { editor: editorPlugins, showcase: showcasePlugins } = useMemo(
        () => splitShowcasePlugins(pluginCatalog),
        [pluginCatalog],
    );

    // Which plugin file versions the user approved (see core/plugins/trust.ts)
    const trustRef = useRef<PluginTrustStore>(loadPluginTrustStore());

    function commitTrust(next: PluginTrustStore) {
        if (next === trustRef.current) return;
        trustRef.current = next;
        savePluginTrustStore(next);
    }

    // Lists the plugins folder. Only approved plugins run (to read their
    // metadata); unapproved ones are listed as placeholders, and disabled ones
    // reuse the metadata saved when they last ran.
    async function hydrateUserPlugins(): Promise<LoadedUserPlugin[] | null> {
        setPluginsLoading(true);
        try {
            const stored = await listUserPlugins();
            const trust = prunePluginTrust(
                trustRef.current,
                stored.map((s) => s.fileName),
            );
            const disabledIds = optionsRef.current.settings.disabledPluginIds;
            const inspected: LoadedUserPlugin[] = await Promise.all(
                stored.map(async (item): Promise<LoadedUserPlugin> => {
                    if (!isPluginTrusted(trust, item.fileName, item)) {
                        return { ...item, pendingApproval: true };
                    }
                    const cached = cachedMetaForDisabled(
                        trust,
                        item,
                        disabledIds,
                    );
                    if (cached) return { ...item, meta: cached };
                    try {
                        const meta = await inspectUserPlugin(
                            item.fileName,
                            item.code,
                        );
                        return { ...item, meta };
                    } catch (e) {
                        return {
                            ...item,
                            loadError:
                                e instanceof Error ? e.message : String(e),
                        };
                    }
                }),
            );
            let nextTrust = trust;
            for (const p of inspected) {
                if (p.meta) {
                    nextTrust = rememberPluginMeta(
                        nextTrust,
                        p.fileName,
                        p,
                        p.meta,
                    );
                }
            }
            commitTrust(nextTrust);
            setUserPlugins(inspected);
            return inspected;
        } catch {
            // Keep existing plugin list on transient read failure
            return null;
        } finally {
            setPluginsLoading(false);
            setPluginsHydrated(true);
        }
    }

    // First use of a plugin Hiro has not run before (or that changed since it
    // was approved): asks once, then loads it. Returns its catalog id.
    async function handleApproveUserPlugin(
        entry: PluginCatalogEntry,
    ): Promise<string | null> {
        const item = entry.user;
        if (!item) return null;
        const changed = wasPluginChanged(trustRef.current, item.fileName, item);
        const ok = await ask(
            `${changed ? `"${item.fileName}" changed since you approved it.` : `Hiro has not run "${item.fileName}" before.`}\n\n` +
                "Plugins are code written by other people and run inside Hiro. " +
                "Only load plugins from authors you trust.\n\nLoad this plugin?",
            {
                title: "Hiro — Plugin trust",
                kind: "warning",
                okLabel: "Load plugin",
                cancelLabel: "Cancel",
            },
        );
        if (!ok) return null;
        commitTrust(approvePlugin(trustRef.current, item.fileName, item));
        const list = await hydrateUserPlugins();
        const loaded = list?.find((p) => p.fileName === item.fileName);
        if (!loaded || loaded.loadError || !loaded.meta) {
            optionsRef.current.showStageToast(
                `Could not load ${item.fileName}${loaded?.loadError ? `: ${loaded.loadError}` : ""}`,
                "warn",
            );
            return null;
        }
        if (loaded.meta.kind === "showcase") {
            optionsRef.current.showStageToast(
                `${loaded.meta.name} loaded. Add it in Showcase mode: Customize, then right-click.`,
                "ok",
            );
            return null;
        }
        const catalogEntry = mergePluginCatalog(
            BUILTIN_PLUGINS,
            list ?? [],
            optionsRef.current.settings.disabledPluginIds,
        ).find((e) => e.user?.fileName === item.fileName);
        return catalogEntry?.meta.id ?? null;
    }

    useEffect(() => {
        void hydrateUserPlugins();
    }, []);

    useEffect(() => {
        optionsRef.current.setSettings((prev) =>
            prev.dockLayout.plugins.open === pluginsOpen
                ? prev
                : {
                      ...prev,
                      dockLayout: {
                          ...prev.dockLayout,
                          plugins: {
                              ...prev.dockLayout.plugins,
                              open: pluginsOpen,
                          },
                      },
                  },
        );
    }, [pluginsOpen]);

    function handleTogglePluginEnabled(pluginId: string, enabled: boolean) {
        optionsRef.current.setSettings((prev) => {
            const set = new Set(prev.disabledPluginIds);
            if (enabled) set.delete(pluginId);
            else set.add(pluginId);
            return { ...prev, disabledPluginIds: [...set] };
        });
    }

    // The user confirmed the trust warning before picking the file
    async function handleImportUserPlugin(sourcePath: string) {
        const stored = await importUserPlugin(sourcePath);
        commitTrust(approvePlugin(trustRef.current, stored.fileName, stored));
        await hydrateUserPlugins();
    }

    // The sample is Hiro's own code, so it is trusted right away
    async function handleCreateSamplePlugin(kind: SamplePluginKind) {
        const stored = await createSamplePlugin(kind);
        commitTrust(approvePlugin(trustRef.current, stored.fileName, stored));
        await hydrateUserPlugins();
    }

    async function handleDeleteUserPlugin(fileName: string) {
        await deleteUserPlugin(fileName);
        await hydrateUserPlugins();
    }

    // Everything a run gets from the editor, as it is now
    function pluginInput(pluginWaveform: PluginWaveformData | undefined) {
        const opts = optionsRef.current;
        return {
            chart: opts.chart,
            selectedIds: [...opts.selectedIds],
            currentTime: opts.clock.getNow(),
            snapDivisor: opts.divisor,
            maxTime: opts.maxTime,
            playbackRate: opts.settings.playbackRate,
            ...(pluginWaveform ? { waveform: pluginWaveform } : {}),
        };
    }

    async function executePlugin(
        entry: PluginCatalogEntry,
        input: ReturnType<typeof pluginInput>,
        params: Record<string, unknown>,
        cancelKey?: string,
    ): Promise<PluginResult> {
        return entry.builtin
            ? await runBuiltinPlugin(entry.builtin, input, params, cancelKey)
            : entry.user
              ? await executeUserPlugin(
                    entry.user.code,
                    entry.meta,
                    input,
                    params,
                    cancelKey,
                )
              : {
                    type: "error" as const,
                    message: "Plugin implementation is unavailable.",
                };
    }

    // Timeline of a Showcase element. The waveform is only built for the
    // plugins that ask for it. `cancelKey`: the element's MinaCalc channel.
    async function runShowcasePlugin(
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
        cancelKey?: string,
    ): Promise<PluginResult> {
        const waveform = entry.meta.requiresWaveform
            ? await optionsRef.current.getPluginWaveformData()
            : undefined;
        return executePlugin(entry, pluginInput(waveform), params, cancelKey);
    }

    async function handleRunPlugin(
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
    ): Promise<PluginRunOutcome> {
        if (entry.pendingApproval) {
            return {
                result: {
                    type: "error",
                    message: "Approve this plugin before running it.",
                },
            };
        }
        const pluginWaveform = await optionsRef.current.getPluginWaveformData();
        const input = pluginInput(pluginWaveform);
        const result = await executePlugin(entry, input, params);

        if (result.type === "chart") {
            const latest = optionsRef.current;
            // The result was built from the chart as it was when the run
            // started: applying it now would silently undo edits made while
            // the plugin was running
            if (latest.chart !== input.chart) {
                return {
                    result: {
                        type: "error",
                        message:
                            "The chart changed while the plugin was running, so nothing was applied. Run it again.",
                    },
                };
            }
            latest.commitPluginChart(
                result.chart,
                result.selectedIds,
                `Plugin: ${entry.meta.name}`,
            );
            if (result.seekTo !== undefined) {
                latest.seek(
                    Math.min(Math.max(result.seekTo, 0), latest.maxTime),
                );
            }
            latest.showStageToast(result.summary, "ok");
            return { result };
        }

        if (result.type === "new-difficulty") {
            const latest = optionsRef.current;
            const activeSession = latest.session;
            if (!activeSession) {
                return {
                    result: {
                        type: "error",
                        message:
                            "Open a saved map first to create a new difficulty in its folder.",
                    },
                };
            }
            if (activeSession.format !== "osu") {
                return {
                    result: {
                        type: "error",
                        message:
                            "Creating a new difficulty from a plugin is currently only supported for .osu maps.",
                    },
                };
            }
            const library = latest.libraries.find(
                (l) => l.id === activeSession.libraryId,
            );
            try {
                const osuFileName = buildOsuFileName(
                    result.chart.metadata.artist,
                    result.chart.metadata.title,
                    result.chart.metadata.mapper,
                    result.suggestedDiffName,
                );
                const osuContent = writeOsu(result.chart);
                const created = await createSiblingOsuDifficulty({
                    currentMapPath: activeSession.mapPath,
                    osuFileName,
                    osuContent,
                });
                if (library) {
                    const mapEntry = chartToLibraryEntry(
                        library,
                        created.mapPath,
                        created.folderName,
                        result.chart,
                    );
                    optionsRef.current.onAddLibraryEntry(mapEntry);
                }
                optionsRef.current.showStageToast(
                    `Created [${result.suggestedDiffName}]`,
                    "ok",
                );
                return {
                    result,
                    createdMapPath: created.mapPath,
                    createdDiffName: result.suggestedDiffName,
                };
            } catch (e) {
                return {
                    result: {
                        type: "error",
                        message: e instanceof Error ? e.message : String(e),
                    },
                };
            }
        }

        return { result };
    }

    const pluginsModalProps: ComponentProps<typeof PluginsModal> = {
        catalog: pluginCatalog,
        userPlugins,
        loading: pluginsLoading,
        onToggleEnabled: handleTogglePluginEnabled,
        onImportPluginFile: handleImportUserPlugin,
        onCreateSample: handleCreateSamplePlugin,
        onReloadUserPlugins: async () => {
            await hydrateUserPlugins();
        },
        onOpenPluginsFolder: openPluginsDir,
        onDeleteUserPlugin: handleDeleteUserPlugin,
        onClose: () => setPluginsModalOpen(false),
    };

    return {
        pluginsPanelRef,
        pluginsOpen,
        setPluginsOpen,
        pluginsModalOpen,
        setPluginsModalOpen,
        isPluginsModalOpen: () => pluginsModalOpenRef.current,
        editorPlugins,
        showcasePlugins,
        pluginsHydrated,
        handleRunPlugin,
        runShowcasePlugin,
        handleApproveUserPlugin,
        pluginsModalProps,
    };
}
