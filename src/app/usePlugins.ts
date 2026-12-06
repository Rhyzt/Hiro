import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { writeOsu } from "../core/formats/osu";
import {
    chartToLibraryEntry,
    type LibraryMapEntry,
    type LibrarySource,
} from "../core/library";
import type { Chart } from "../core/model";
import { buildOsuFileName } from "../core/newChart";
import { BUILTIN_PLUGINS, mergePluginCatalog } from "../core/plugins/registry";
import { runBuiltinPlugin } from "../core/plugins/runner";
import type {
    LoadedUserPlugin,
    PluginCatalogEntry,
    PluginWaveformData,
} from "../core/plugins/types";
import type { Settings } from "../core/settings";
import type { Player } from "../platform/player";
import {
    createSamplePlugin,
    deleteUserPlugin,
    importUserPlugin,
    listUserPlugins,
    openPluginsDir,
} from "../platform/pluginStore";
import { executeUserPlugin, inspectUserPlugin } from "../platform/pluginWorker";
import { createSiblingOsuDifficulty } from "../platform/tauriFs";
import type { PluginsModal } from "../ui/PluginsModal";
import type { PluginRunOutcome, PluginsPanelHandle } from "../ui/PluginsPanel";
import type { Session } from "./storage";

export interface UsePluginsOptions {
    player: Player;
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    libraries: readonly LibrarySource[];
    session: Session | null;
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    playing: boolean;
    time: number;
    divisor: number;
    maxTime: number;
    getPluginWaveformData: () => Promise<PluginWaveformData | undefined>;
    commitPluginChart: (chart: Chart, selectedIds?: readonly number[]) => void;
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

    async function hydrateUserPlugins(): Promise<void> {
        setPluginsLoading(true);
        try {
            const stored = await listUserPlugins();
            const inspected: LoadedUserPlugin[] = await Promise.all(
                stored.map(async (item) => {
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
            setUserPlugins(inspected);
        } catch {
            // Keep existing plugin list on transient read failure
        } finally {
            setPluginsLoading(false);
            setPluginsHydrated(true);
        }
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

    async function handleImportUserPlugin(sourcePath: string) {
        await importUserPlugin(sourcePath);
        await hydrateUserPlugins();
    }

    async function handleCreateSamplePlugin() {
        await createSamplePlugin();
        await hydrateUserPlugins();
    }

    async function handleDeleteUserPlugin(fileName: string) {
        await deleteUserPlugin(fileName);
        await hydrateUserPlugins();
    }

    async function handleRunPlugin(
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
    ): Promise<PluginRunOutcome> {
        const pluginWaveform = await optionsRef.current.getPluginWaveformData();
        const opts = optionsRef.current;

        const input = {
            chart: opts.chart,
            selectedIds: [...opts.selectedIds],
            currentTime: opts.playing ? opts.player.timeMs() : opts.time,
            snapDivisor: opts.divisor,
            maxTime: opts.maxTime,
            playbackRate: opts.settings.playbackRate,
            ...(pluginWaveform ? { waveform: pluginWaveform } : {}),
        };

        const result = entry.builtin
            ? await runBuiltinPlugin(entry.builtin, input, params)
            : entry.user
              ? await executeUserPlugin(
                    entry.user.code,
                    entry.meta,
                    input,
                    params,
                )
              : {
                    type: "error" as const,
                    message: "Plugin implementation is unavailable.",
                };

        if (result.type === "chart") {
            const latest = optionsRef.current;
            latest.commitPluginChart(result.chart, result.selectedIds);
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
        onReloadUserPlugins: hydrateUserPlugins,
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
        pluginCatalog,
        pluginsHydrated,
        handleRunPlugin,
        pluginsModalProps,
    };
}
