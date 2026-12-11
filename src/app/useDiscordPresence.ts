import { useEffect, useRef, useState } from "react";
import {
    buildDiscordPresence,
    type PresenceCollabInfo,
} from "../core/discordPresence";
import type { ChartFormat, Metadata } from "../core/model";
import { loadAppVersion } from "../platform/appWindow";
import { updateDiscordPresence } from "../platform/discordRpc";
import type { ChartWorkTimer } from "./chartWorkTimer";
import type { AppView, EditorSideMode } from "./storage";

interface UseDiscordPresenceOptions {
    enabled: boolean;
    showMapDetails: boolean;
    view: AppView;
    sideMode: EditorSideMode;
    // Open chart session (null on the demo chart or without a map)
    entryKey: string | null;
    metadata: Metadata;
    keyCount: number;
    format: ChartFormat;
    workTimer: ChartWorkTimer;
    // The collab session this mapper is in (null outside one)
    collab: PresenceCollabInfo | null;
    showCollabUsers: boolean;
}

// Mirrors the current screen and open map to Discord Rich Presence
export function useDiscordPresence({
    enabled,
    showMapDetails,
    view,
    sideMode,
    entryKey,
    metadata,
    keyCount,
    format,
    workTimer,
    collab,
    showCollabUsers,
}: UseDiscordPresenceOptions): void {
    // Compared as text: the caller builds a new object on every render
    const collabKey = collab === null ? "" : JSON.stringify(collab);
    const [appVersion, setAppVersion] = useState<string | null>(null);
    const [idle, setIdle] = useState(() => workTimer.snapshot().idle);
    const appStartMsRef = useRef(Date.now());
    // Elapsed time restarts whenever another chart is opened
    const mapStartRef = useRef<{ key: string; ms: number } | null>(null);

    useEffect(() => {
        let cancelled = false;
        void loadAppVersion().then((v) => {
            if (!cancelled) setAppVersion(v);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        setIdle(workTimer.snapshot().idle);
        return workTimer.subscribe(() => setIdle(workTimer.snapshot().idle));
    }, [workTimer]);

    const { artist, title, diffName } = metadata;
    useEffect(() => {
        if (entryKey === null) {
            mapStartRef.current = null;
        } else if (mapStartRef.current?.key !== entryKey) {
            mapStartRef.current = { key: entryKey, ms: Date.now() };
        }
        const mapStartMs =
            view === "editor" ? (mapStartRef.current?.ms ?? null) : null;
        updateDiscordPresence(
            buildDiscordPresence({
                enabled,
                view,
                sideMode,
                map:
                    mapStartMs !== null
                        ? { artist, title, diffName, keyCount, format }
                        : null,
                idle,
                showMapDetails,
                appVersion,
                startTimestampMs: mapStartMs ?? appStartMsRef.current,
                collab:
                    collabKey === ""
                        ? null
                        : (JSON.parse(collabKey) as PresenceCollabInfo),
                showCollabUsers,
            }),
        );
    }, [
        collabKey,
        showCollabUsers,
        enabled,
        showMapDetails,
        view,
        sideMode,
        entryKey,
        artist,
        title,
        diffName,
        keyCount,
        format,
        idle,
        appVersion,
    ]);
}
