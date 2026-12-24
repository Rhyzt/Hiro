import { useEffect, useRef, useState } from "react";
import { shouldShowWhatsNew, splitNotesByVersion } from "../core/releaseNotes";
import { loadAppVersion } from "../platform/appWindow";
import BUNDLED_RELEASE_NOTES from "../releaseNotes.md?raw";
import {
    hadSettingsAtStart,
    loadLastSeenVersion,
    saveLastSeenVersion,
} from "./storage";

// What the What's new window shows
export interface WhatsNewView {
    title: string;
    notes: string;
    // The last version whose notes were seen (null: none)
    seenVersion: string | null;
    // Set for an update's notes: installs it
    onInstall?: () => void;
}

export interface UseWhatsNewResult {
    view: WhatsNewView | null;
    // The installed version's notes again (Settings menu, Command Palette)
    showInstalled: () => void;
    // The notes of an available update (update notice)
    showUpdateNotes: (version: string, notes: string, onInstall: () => void) => void;
    close: () => void;
}

// The What's new window: opens by itself with the installed version's notes
// (src/releaseNotes.md) on the first start after an update, including one
// from Hiro 1.0.x (see shouldShowWhatsNew), and with an update's notes from
// the update notice
export function useWhatsNew(): UseWhatsNewResult {
    const [view, setView] = useState<WhatsNewView | null>(null);
    // The installed version (null until known, and outside Tauri)
    const versionRef = useRef<string | null>(null);

    function showInstalled(version: string | null, seenVersion: string | null) {
        setView({
            title: version === null ? "What's new" : `What's new in Hiro v${version}`,
            notes: BUNDLED_RELEASE_NOTES,
            seenVersion,
        });
    }

    useEffect(() => {
        let alive = true;
        void loadAppVersion().then((version) => {
            if (!alive || version === null) return;
            versionRef.current = version;
            const lastSeenVersion = loadLastSeenVersion();
            const show = shouldShowWhatsNew({
                lastSeenVersion,
                currentVersion: version,
                hadSettings: hadSettingsAtStart(),
            });
            saveLastSeenVersion(version);
            if (show && BUNDLED_RELEASE_NOTES.trim() !== "") {
                showInstalled(version, lastSeenVersion);
            }
        });
        return () => {
            alive = false;
        };
    }, []);

    return {
        view,
        // Opened by hand: only the first version starts unfolded
        showInstalled: () =>
            showInstalled(
                versionRef.current,
                splitNotesByVersion(BUNDLED_RELEASE_NOTES).versions[0]?.version ??
                    null,
            ),
        showUpdateNotes: (version, notes, onInstall) =>
            setView({
                title: `What's new in Hiro v${version}`,
                notes,
                seenVersion: versionRef.current,
                onInstall,
            }),
        close: () => setView(null),
    };
}
