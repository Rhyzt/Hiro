import {
    useEffect,
    useRef,
    useState,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import {
    applyBackgroundToSiblings,
    listSiblingBackgroundMaps,
    setChartBackground,
} from "../core/mapBackground";
import type { Chart } from "../core/model";
import { dirName, joinPath, relativePathInside } from "../core/openMap";
import type { LibrarySource } from "../core/library";
import { loadBackgroundImage, type LoadedImage } from "../platform/media";
import { invalidateThumbnails } from "../platform/thumbnailCache";
import {
    backupDirFor,
    copyBackgroundIntoMapDir,
    tauriFs,
} from "../platform/tauriFs";
import { isCollabGuestSession, type Session } from "./storage";
import type { UseChartSessionResult } from "./useChartSession";

export interface UseStageMediaOptions {
    session: Session | null;
    chart: Chart;
    libraries: readonly LibrarySource[];
    edit: UseChartSessionResult["edit"];
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    // Changes when a collab guest's background file arrives (reload it)
    mediaRefreshKey: number;
    // A collab guest's background goes to the host instead of its folder
    uploadCollabAsset: UseChartSessionResult["uploadCollabAsset"];
    refs: {
        sessionRef: RefObject<Session | null>;
        chartRef: RefObject<Chart>;
    };
}

export interface UseStageMediaResult {
    background: LoadedImage | null;
    videoPath: string | null;
    videoAvailable: boolean;
    setVideoAvailable: Dispatch<SetStateAction<boolean>>;
    // A collab guest's video arrived (or went away)
    setStageVideoPath: (path: string | null) => void;
    handleAssignBackgroundFromPath: (sourceBgPath: string) => Promise<void>;
    handlePickBackground: () => Promise<void>;
    handleRemoveBackground: () => void;
    handleApplyBackgroundToSiblings: () => Promise<void>;
    // Stage resets the chart session triggers on open and close
    resetStageMediaForOpen: (info: {
        loadedBg: LoadedImage | null;
        backgroundPath: string | undefined;
        videoPath: string | undefined;
    }) => void;
    resetStageMediaForClose: () => void;
}

export function useStageMedia(
    options: UseStageMediaOptions,
): UseStageMediaResult {
    const {
        session,
        chart,
        libraries,
        edit,
        showStageToast,
        mediaRefreshKey,
        uploadCollabAsset,
    } = options;
    const { sessionRef, chartRef } = options.refs;

    const [background, setBackground] = useState<LoadedImage | null>(null);
    const loadedBgPathRef = useRef<string | null>(null);
    const loadedBgKeyRef = useRef(mediaRefreshKey);
    const [videoPath, setVideoPath] = useState<string | null>(null);
    const [videoAvailable, setVideoAvailable] = useState(false);

    function resetStageMediaForOpen(info: {
        loadedBg: LoadedImage | null;
        backgroundPath: string | undefined;
        videoPath: string | undefined;
    }) {
        const { loadedBg, backgroundPath, videoPath } = info;
        setBackground(loadedBg);
        loadedBgPathRef.current = loadedBg ? (backgroundPath ?? null) : null;
        setVideoPath(videoPath ?? null);
        setVideoAvailable(false);
    }

    function resetStageMediaForClose() {
        setBackground(null);
        loadedBgPathRef.current = null;
        setVideoPath(null);
        setVideoAvailable(false);
    }

    // Release the previous background's object URL when replaced or unmounted
    useEffect(() => {
        return () => background?.dispose();
    }, [background]);

    // Keep rendered background synced with chart.backgroundFile (edits, Undo/Redo, restore)
    useEffect(() => {
        if (!session || session.libraryKind === "osu-lazer") return;
        const rawBg = chart.backgroundFile?.trim() ?? "";
        const targetPath = rawBg
            ? joinPath(dirName(session.mapPath), rawBg)
            : null;
        if (
            targetPath === loadedBgPathRef.current &&
            mediaRefreshKey === loadedBgKeyRef.current
        ) {
            return;
        }
        loadedBgKeyRef.current = mediaRefreshKey;

        if (!targetPath) {
            loadedBgPathRef.current = null;
            setBackground(null);
            return;
        }

        let cancelled = false;
        void loadBackgroundImage(targetPath)
            .then((loaded) => {
                if (cancelled) {
                    loaded.dispose();
                    return;
                }
                loadedBgPathRef.current = targetPath;
                setBackground(loaded);
            })
            .catch(() => {
                if (cancelled) return;
                loadedBgPathRef.current = targetPath;
                setBackground(null);
            });
        return () => {
            cancelled = true;
        };
    }, [
        session?.mapPath,
        session?.libraryKind,
        chart.backgroundFile,
        mediaRefreshKey,
    ]);

    async function handleAssignBackgroundFromPath(sourceBgPath: string) {
        const activeSession = sessionRef.current;
        if (!activeSession) return;
        if (isCollabGuestSession(activeSession)) {
            await uploadCollabAsset("background", sourceBgPath);
            return;
        }
        if (activeSession.readOnly) {
            showStageToast(
                "Read-only map — copy to an editable library to change background",
                "warn",
            );
            return;
        }
        try {
            const res = await copyBackgroundIntoMapDir(
                activeSession.mapPath,
                sourceBgPath,
            );
            edit((c) => setChartBackground(c, res.fileName));
            showStageToast(
                res.copied
                    ? `Background set: ${res.fileName} (copied to map folder)`
                    : `Background set: ${res.fileName}`,
                "ok",
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Background",
                kind: "error",
            });
        }
    }
    async function handlePickBackground() {
        const activeSession = sessionRef.current;
        if (!activeSession || activeSession.readOnly) return;
        const picked = await open({
            title: "Select Background Image",
            defaultPath: dirName(activeSession.mapPath),
            filters: [
                {
                    name: "Images",
                    extensions: ["jpg", "jpeg", "png", "webp", "bmp"],
                },
            ],
        });
        if (!picked || Array.isArray(picked)) return;
        await handleAssignBackgroundFromPath(picked);
    }

    function handleRemoveBackground() {
        const activeSession = sessionRef.current;
        if (!activeSession || activeSession.readOnly) return;
        if (!chartRef.current.backgroundFile) return;
        edit((c) => setChartBackground(c, undefined));
        showStageToast("Background removed — Ctrl+Z to undo", "ok");
    }

    async function handleApplyBackgroundToSiblings() {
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

        const siblingPaths = await listSiblingBackgroundMaps(
            tauriFs,
            activeSession.mapPath,
            activeSession.format,
        );
        if (siblingPaths.length === 0) {
            showStageToast(
                "No sibling difficulties found in this folder",
                "ok",
            );
            return;
        }

        const currentBg = chartRef.current.backgroundFile?.trim() || undefined;
        const confirmed = await ask(
            currentBg
                ? `Set "${currentBg}" as the background for ${siblingPaths.length} sibling ${siblingPaths.length === 1 ? "difficulty" : "difficulties"} in this folder?`
                : `Remove the background from ${siblingPaths.length} sibling ${siblingPaths.length === 1 ? "difficulty" : "difficulties"} in this folder? (Image files on disk will not be deleted.)`,
            { title: "Hiro — Apply Background to Set", kind: "info" },
        );
        if (!confirmed) return;

        const targets = [];
        for (const p of siblingPaths) {
            const rel = relativePathInside(library.rootPath, p);
            if (rel === null) continue;
            const backupDir = await backupDirFor(library.id, rel);
            targets.push({ mapPath: p, backupDir });
        }

        const summary = await applyBackgroundToSiblings(
            tauriFs,
            targets,
            currentBg,
            new Date(),
        );
        invalidateThumbnails(summary.updatedPaths);
        if (summary.errors.length > 0) {
            await message(summary.errors.join("\n"), {
                title: "Hiro — Apply Background",
                kind: "warning",
            });
        }
        showStageToast(
            summary.updatedPaths.length > 0
                ? `Updated background on ${summary.updatedPaths.length} sibling ${summary.updatedPaths.length === 1 ? "difficulty" : "difficulties"}`
                : "All sibling difficulties already match",
            "ok",
        );
    }

    return {
        background,
        videoPath,
        videoAvailable,
        setVideoAvailable,
        setStageVideoPath: (path) => {
            setVideoPath(path);
            setVideoAvailable(false);
        },
        handleAssignBackgroundFromPath,
        handlePickBackground,
        handleRemoveBackground,
        handleApplyBackgroundToSiblings,
        resetStageMediaForOpen,
        resetStageMediaForClose,
    };
}
