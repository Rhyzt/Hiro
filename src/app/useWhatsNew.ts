import { useEffect, useState } from "react";
import { shouldShowWhatsNew } from "../core/releaseNotes";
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
    // Set for an update's notes: installs it
    onInstall?: () => void;
}

export interface UseWhatsNewResult {
    view: WhatsNewView | null;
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

    useEffect(() => {
        let alive = true;
        void loadAppVersion().then((version) => {
            if (!alive || version === null) return;
            const show = shouldShowWhatsNew({
                lastSeenVersion: loadLastSeenVersion(),
                currentVersion: version,
                hadSettings: hadSettingsAtStart(),
            });
            saveLastSeenVersion(version);
            if (show && BUNDLED_RELEASE_NOTES.trim() !== "") {
                setView({
                    title: `What's new in Hiro v${version}`,
                    notes: BUNDLED_RELEASE_NOTES,
                });
            }
        });
        return () => {
            alive = false;
        };
    }, []);

    return {
        view,
        showUpdateNotes: (version, notes, onInstall) =>
            setView({ title: `What's new in Hiro v${version}`, notes, onInstall }),
        close: () => setView(null),
    };
}
