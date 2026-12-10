import { useState } from "react";
import { message, open } from "@tauri-apps/plugin-dialog";
import {
    clearNotesHitsound,
    updateNotesHitsound,
    type NoteHitsoundPatch,
} from "../core/hitsounds";
import type { Chart } from "../core/model";
import type { Settings } from "../core/settings";
import type { ClickScheduler } from "../platform/clicks";
import { importMapHitsounds } from "../platform/tauriFs";
import { isCollabGuestSession, type Session } from "./storage";
import type { UseChartSessionResult } from "./useChartSession";

export interface UseHitsoundEditingOptions {
    clicker: ClickScheduler;
    session: Session | null;
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    sections: UseChartSessionResult["sections"];
    settings: Settings;
    edit: UseChartSessionResult["edit"];
    // A collab guest's hitsounds go to the host instead of its folder
    uploadCollabAsset: UseChartSessionResult["uploadCollabAsset"];
}

export interface UseHitsoundEditingResult {
    mapSampleFiles: string[];
    handleUpdateNotesHitsound: (patch: NoteHitsoundPatch) => void;
    handleClearNotesHitsound: () => void;
    handlePreviewSelectedHitsound: () => void;
    handleImportHitsounds: () => Promise<void>;
    // Map lifecycle hooks the chart session calls through the editor bridge
    loadHitsoundsForOpenedMap: (
        mapPath: string,
        openedChart: Chart,
        lazerFileMap?: Readonly<Record<string, string>>,
    ) => void;
    reloadHitsoundsForMap: (mapPath: string, reloaded: Chart) => void;
    resetHitsoundsForClose: () => void;
    // A sample file was copied into the map folder (collab host uploads)
    registerImportedSample: (relPath: string, fullPath: string) => void;
}

export function useHitsoundEditing(
    options: UseHitsoundEditingOptions,
): UseHitsoundEditingResult {
    const {
        clicker,
        session,
        chart,
        selectedIds,
        sections,
        settings,
        edit,
        uploadCollabAsset,
    } = options;

    const [mapSampleFiles, setMapSampleFiles] = useState<string[]>([]);

    function loadHitsoundsForOpenedMap(
        mapPath: string,
        openedChart: Chart,
        lazerFileMap?: Readonly<Record<string, string>>,
    ) {
        setMapSampleFiles([]);
        void clicker
            .loadMapHitsounds(mapPath, openedChart, lazerFileMap)
            .then(() => {
                setMapSampleFiles(
                    clicker.listMapSampleFiles(openedChart.audioFile),
                );
            });
    }

    function reloadHitsoundsForMap(mapPath: string, reloaded: Chart) {
        void clicker.loadMapHitsounds(mapPath, reloaded).then(() => {
            setMapSampleFiles(clicker.listMapSampleFiles(reloaded.audioFile));
        });
    }

    function resetHitsoundsForClose() {
        clicker.clearMapHitsounds();
        setMapSampleFiles([]);
    }

    function handleUpdateNotesHitsound(patch: NoteHitsoundPatch) {
        if (selectedIds.size === 0) return;
        const next = updateNotesHitsound(chart, selectedIds, patch, sections);
        if (next !== chart) {
            edit((c) => updateNotesHitsound(c, selectedIds, patch, sections));
            void clicker.ensureChartHitsounds(next);
        }
        // Instant audible feedback when toggling additions
        if (patch.whistle === true) clicker.previewAddition("whistle");
        else if (patch.finish === true) clicker.previewAddition("finish");
        else if (patch.clap === true) clicker.previewAddition("clap");
    }

    function handleClearNotesHitsound() {
        if (selectedIds.size === 0) return;
        const next = clearNotesHitsound(chart, selectedIds, sections);
        if (next !== chart)
            edit((c) => clearNotesHitsound(c, selectedIds, sections));
    }

    function handlePreviewSelectedHitsound() {
        if (selectedIds.size === 0) return;
        const first = chart.notes.find((n) => selectedIds.has(n.id));
        if (!first) return;
        clicker.playNoteNow(chart, first, settings.mapHitsoundsOn);
    }

    async function handleImportHitsounds() {
        if (!session || session.readOnly) return;
        const picked = await open({
            multiple: true,
            title: "Import Hitsound Audio Files",
            filters: [
                {
                    name: "Audio files",
                    extensions: ["wav", "ogg", "mp3", "flac", "m4a"],
                },
            ],
        });
        if (!picked) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        if (paths.length === 0) return;

        // A collab guest offers them to the host; accepted ones show up in
        // the sample list once they arrive
        if (isCollabGuestSession(session)) {
            for (const path of paths) await uploadCollabAsset("sample", path);
            return;
        }

        try {
            const imported = await importMapHitsounds(session.mapPath, paths);
            for (const item of imported) {
                clicker.registerMapSampleFile(item.relPath, item.fullPath);
            }
            setMapSampleFiles(clicker.listMapSampleFiles(chart.audioFile));

            // If 1 file was imported while notes are selected, assign and preview it directly
            if (imported.length === 1 && selectedIds.size > 0) {
                handleUpdateNotesHitsound({ filename: imported[0].relPath });
                void clicker.previewSampleFile(imported[0].relPath);
            } else if (imported.length > 0) {
                void clicker.previewSampleFile(imported[0].relPath);
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Import Hitsounds",
                kind: "error",
            });
        }
    }

    function registerImportedSample(relPath: string, fullPath: string) {
        clicker.registerMapSampleFile(relPath, fullPath);
        setMapSampleFiles(clicker.listMapSampleFiles(chart.audioFile));
    }

    return {
        mapSampleFiles,
        handleUpdateNotesHitsound,
        handleClearNotesHitsound,
        handlePreviewSelectedHitsound,
        handleImportHitsounds,
        loadHitsoundsForOpenedMap,
        reloadHitsoundsForMap,
        resetHitsoundsForClose,
        registerImportedSample,
    };
}
