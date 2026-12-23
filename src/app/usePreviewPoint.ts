import type { RefObject } from "react";
import { message } from "@tauri-apps/plugin-dialog";
import type { LibrarySource } from "../core/library";
import {
    applyPreviewToSiblings,
    formatPreviewPoint,
    listSiblingPreviewMaps,
    setChartPreviewLength,
    setChartPreviewTime,
} from "../core/mapPreview";
import type { Chart } from "../core/model";
import { relativePathInside } from "../core/openMap";
import { backupDirFor, tauriFs } from "../platform/tauriFs";
import { confirmDialog } from "./confirmDialog";
import type { PlaybackClock } from "./playbackClock";
import { isCollabGuestSession, type Session } from "./storage";
import type { UseChartSessionResult } from "./useChartSession";

export interface UsePreviewPointOptions {
    libraries: readonly LibrarySource[];
    clock: PlaybackClock;
    edit: UseChartSessionResult["edit"];
    seek: (ms: number) => void;
    playFrom: (ms: number) => void;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    refs: {
        sessionRef: RefObject<Session | null>;
        chartRef: RefObject<Chart>;
    };
}

export interface UsePreviewPointResult {
    handleSetPreviewTime: (timeMs: number) => void;
    // At the current playback position
    handleSetPreviewHere: () => void;
    handleRemovePreview: () => void;
    // 0 or less: the game's default length
    handleSetPreviewLength: (lengthMs: number) => void;
    handleGoToPreview: () => void;
    handlePlayPreview: () => void;
    handleApplyPreviewToSiblings: () => Promise<void>;
}

// Song preview point of the open map (chart.previewTimeMs)
export function usePreviewPoint(
    options: UsePreviewPointOptions,
): UsePreviewPointResult {
    const { libraries, clock, edit, seek, playFrom, showStageToast } = options;
    const { sessionRef, chartRef } = options.refs;

    function handleSetPreviewTime(timeMs: number) {
        if (!sessionRef.current) return;
        edit((c) => setChartPreviewTime(c, timeMs));
    }

    function handleSetPreviewHere() {
        handleSetPreviewTime(clock.getNow());
    }

    function handleRemovePreview() {
        if (!sessionRef.current) return;
        edit((c) => setChartPreviewTime(c, undefined));
    }

    function handleSetPreviewLength(lengthMs: number) {
        if (!sessionRef.current) return;
        edit((c) => setChartPreviewLength(c, lengthMs), "preview-length");
    }

    function handleGoToPreview() {
        const timeMs = chartRef.current.previewTimeMs;
        if (timeMs !== undefined) seek(timeMs);
    }

    function handlePlayPreview() {
        const timeMs = chartRef.current.previewTimeMs;
        if (timeMs !== undefined) playFrom(timeMs);
    }

    async function handleApplyPreviewToSiblings() {
        const activeSession = sessionRef.current;
        if (!activeSession || activeSession.readOnly) return;
        if (isCollabGuestSession(activeSession)) {
            showStageToast(
                "Only the host can change the other difficulties",
                "warn",
            );
            return;
        }
        if (activeSession.format !== "osu" && activeSession.format !== "qua") {
            return;
        }
        const library = libraries.find((l) => l.id === activeSession.libraryId);
        if (!library) return;

        const { audioFile, previewTimeMs } = chartRef.current;
        const siblingPaths = await listSiblingPreviewMaps(
            tauriFs,
            activeSession.mapPath,
            activeSession.format,
            audioFile,
        );
        if (siblingPaths.length === 0) {
            showStageToast(
                "No sibling difficulties with the same audio in this folder",
                "ok",
            );
            return;
        }

        const count = `${siblingPaths.length} sibling ${siblingPaths.length === 1 ? "difficulty" : "difficulties"}`;
        const confirmed = await confirmDialog(
            previewTimeMs !== undefined
                ? `Set the preview point to ${formatPreviewPoint(previewTimeMs)} in ${count} with the same audio file? A backup of each one is kept.`
                : `Remove the preview point from ${count} with the same audio file? A backup of each one is kept.`,
            {
                title: "Apply Preview to Set",
                okLabel: previewTimeMs !== undefined ? "Apply" : "Remove",
            },
        );
        if (!confirmed) return;

        const targets = [];
        for (const p of siblingPaths) {
            const rel = relativePathInside(library.rootPath, p);
            if (rel === null) continue;
            const backupDir = await backupDirFor(library.id, rel);
            targets.push({ mapPath: p, backupDir });
        }

        const summary = await applyPreviewToSiblings(
            tauriFs,
            targets,
            previewTimeMs,
            new Date(),
        );
        if (summary.errors.length > 0) {
            await message(summary.errors.join("\n"), {
                title: "Hiro — Apply Preview",
                kind: "warning",
            });
        }
        if (summary.updatedPaths.length > 0) {
            showStageToast(
                `Updated the preview point on ${summary.updatedPaths.length} sibling ${summary.updatedPaths.length === 1 ? "difficulty" : "difficulties"}`,
                "ok",
            );
        } else if (summary.errors.length === 0) {
            showStageToast("All sibling difficulties already match", "ok");
        }
    }

    return {
        handleSetPreviewTime,
        handleSetPreviewHere,
        handleRemovePreview,
        handleSetPreviewLength,
        handleGoToPreview,
        handlePlayPreview,
        handleApplyPreviewToSiblings,
    };
}
