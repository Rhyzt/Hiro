import { useEffect, useRef, useState } from "react";
import type { Chart } from "../core/model";
import { defaultParamValues } from "../core/plugins/runner";
import type {
    PluginCatalogEntry,
    PluginResult,
    ShowcaseFrame,
} from "../core/plugins/types";
import type { ShowcasePluginBox } from "../core/showcase";

export interface ShowcasePluginRun {
    // Last timeline it returned (kept while a new one is on its way)
    frames: readonly ShowcaseFrame[];
    loading: boolean;
    error: string | null;
}

interface RunKey {
    entry: PluginCatalogEntry | undefined;
    chart: Chart;
    rate: number;
    params: string;
}

// Runs the plugins placed on the showcase, each one again only when the map,
// the rate, its settings or the plugin itself changes. Keyed by box id.
export function useShowcasePlugins(
    boxes: readonly ShowcasePluginBox[],
    catalog: readonly PluginCatalogEntry[],
    chart: Chart,
    playbackRate: number,
    runPlugin: (
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
    ) => Promise<PluginResult>,
): Readonly<Record<string, ShowcasePluginRun>> {
    const [runs, setRuns] = useState<Record<string, ShowcasePluginRun>>({});
    const keysRef = useRef(new Map<string, RunKey>());
    const runPluginRef = useRef(runPlugin);
    runPluginRef.current = runPlugin;

    useEffect(() => {
        const keys = keysRef.current;
        for (const id of [...keys.keys()]) {
            if (boxes.some((b) => b.id === id)) continue;
            keys.delete(id);
            setRuns((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
            });
        }
        for (const box of boxes) {
            const key: RunKey = {
                entry: catalog.find((e) => e.meta.id === box.pluginId),
                chart,
                rate: playbackRate,
                params: JSON.stringify(box.params),
            };
            const prevKey = keys.get(box.id);
            if (
                prevKey &&
                prevKey.entry === key.entry &&
                prevKey.chart === key.chart &&
                prevKey.rate === key.rate &&
                prevKey.params === key.params
            ) {
                continue;
            }
            keys.set(box.id, key);
            const finish = (
                frames: readonly ShowcaseFrame[],
                error: string | null,
            ) => {
                // A newer run (or a removed element) makes this one stale
                if (keys.get(box.id) !== key) return;
                setRuns((prev) => ({
                    ...prev,
                    [box.id]: { frames, error, loading: false },
                }));
            };
            const { entry } = key;
            if (!entry) {
                finish([], "This plugin is not installed or is disabled.");
                continue;
            }
            setRuns((prev) => ({
                ...prev,
                [box.id]: {
                    frames: prev[box.id]?.frames ?? [],
                    error: null,
                    loading: true,
                },
            }));
            runPluginRef
                .current(entry, {
                    ...defaultParamValues(entry.meta.params, chart.keyCount),
                    ...box.params,
                })
                .then(
                    (result) => {
                        if (result.type === "showcase") {
                            finish(result.frames, null);
                        } else {
                            finish(
                                [],
                                result.type === "error"
                                    ? result.message
                                    : "The plugin returned no timeline.",
                            );
                        }
                    },
                    (e) => finish([], e instanceof Error ? e.message : String(e)),
                );
        }
    }, [boxes, catalog, chart, playbackRate]);

    // Leaving the showcase: results still on their way are dropped
    useEffect(() => {
        const keys = keysRef.current;
        return () => keys.clear();
    }, []);

    return runs;
}
