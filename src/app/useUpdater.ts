import { useEffect, useRef, useState } from "react";
import { formatDisplayVersion } from "../core/appVersion";
import {
    downloadPercent,
    STARTUP_UPDATE_CHECK_DELAY_MS,
    summarizeReleaseNotes,
    UP_TO_DATE_NOTICE_MS,
    type UpdateState,
} from "../core/updates";
import { loadAppVersion } from "../platform/appWindow";
import { flushLibraryCache } from "../platform/libraryScanner";
import { flushMapData } from "../platform/mapDataStore";
import { checkForUpdate, type Update } from "../platform/updater";
import { IS_COLLAB_TEST_BUILD } from "./collabBuild";
import { flushSettingsSave } from "./storage";

interface UseUpdaterOptions {
    checkOnStartup: boolean;
    // Runs the action now, or after asking what to do with unsaved changes
    guardUnsaved: (action: () => void, reason?: string) => void;
}

export interface UseUpdaterResult {
    state: UpdateState;
    // Manual check: reports "up to date" and errors, unlike the startup one
    checkNow: () => void;
    install: () => void;
    dismiss: () => void;
}

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

// Finds, downloads and installs new Hiro releases. On Windows installing
// closes Hiro and the installer starts the new version when it finishes.
export function useUpdater({
    checkOnStartup,
    guardUnsaved,
}: UseUpdaterOptions): UseUpdaterResult {
    const [state, setState] = useState<UpdateState>({ status: "idle" });
    // The update found by the last check (a resource held by Rust)
    const updateRef = useRef<Update | null>(null);
    // A check or a download is running
    const busyRef = useRef(false);
    const guardUnsavedRef = useRef(guardUnsaved);
    guardUnsavedRef.current = guardUnsaved;

    function releaseUpdate(next: Update | null = null) {
        const previous = updateRef.current;
        updateRef.current = next;
        if (previous && previous !== next) {
            void previous.close().catch(() => {});
        }
    }

    async function runCheck(manual: boolean) {
        if (busyRef.current) return;
        busyRef.current = true;
        if (manual) setState({ status: "checking" });
        try {
            const update = await checkForUpdate();
            releaseUpdate(update);
            if (update) {
                setState({
                    status: "available",
                    version: formatDisplayVersion(update.version),
                    notes: summarizeReleaseNotes(update.body),
                });
                return;
            }
            if (manual) {
                setState({
                    status: "upToDate",
                    version: await loadAppVersion(),
                });
            } else {
                setState({ status: "idle" });
            }
        } catch (e) {
            console.error("[hiro] update check failed", e);
            setState(
                manual
                    ? {
                          status: "error",
                          title: "Could not check for updates",
                          message: errorText(e),
                      }
                    : { status: "idle" },
            );
        } finally {
            busyRef.current = false;
        }
    }

    async function runInstall(update: Update) {
        if (busyRef.current) return;
        busyRef.current = true;
        const version = formatDisplayVersion(update.version);
        setState({ status: "downloading", version, percent: null });
        try {
            // Installing closes Hiro: write pending settings, per-map data and
            // the library cache first
            flushSettingsSave();
            await Promise.all([flushMapData(), flushLibraryCache()]);

            let totalBytes: number | null = null;
            let downloadedBytes = 0;
            let shownPercent: number | null = null;
            await update.downloadAndInstall((event) => {
                if (event.event === "Started") {
                    totalBytes = event.data.contentLength ?? null;
                    return;
                }
                if (event.event !== "Progress") return;
                downloadedBytes += event.data.chunkLength;
                const percent = downloadPercent(downloadedBytes, totalBytes);
                // One render per whole percent, not one per chunk
                if (percent !== shownPercent) {
                    shownPercent = percent;
                    setState({ status: "downloading", version, percent });
                }
            });
            // Windows never gets here: the installer takes over and exits Hiro
        } catch (e) {
            console.error("[hiro] update install failed", e);
            setState({
                status: "error",
                title: "Update failed",
                message: `The update could not be installed: ${errorText(e)}`,
            });
        } finally {
            busyRef.current = false;
        }
    }

    // Startup check (skipped in dev builds, which are never released, and in
    // collab test builds, which would be offered the stable release)
    const checkOnStartupRef = useRef(checkOnStartup);
    useEffect(() => {
        if (
            !checkOnStartupRef.current ||
            import.meta.env.DEV ||
            IS_COLLAB_TEST_BUILD
        ) {
            return;
        }
        const timer = window.setTimeout(() => {
            void runCheck(false);
        }, STARTUP_UPDATE_CHECK_DELAY_MS);
        return () => window.clearTimeout(timer);
        // Runs once per app start
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The "up to date" notice is informative only: it closes by itself
    useEffect(() => {
        if (state.status !== "upToDate") return;
        const timer = window.setTimeout(() => {
            setState((s) => (s.status === "upToDate" ? { status: "idle" } : s));
        }, UP_TO_DATE_NOTICE_MS);
        return () => window.clearTimeout(timer);
    }, [state]);

    // Free the Rust-side update resource when the app unmounts
    useEffect(() => () => releaseUpdate(), []);

    return {
        state,
        checkNow: () => void runCheck(true),
        install: () => {
            const update = updateRef.current;
            if (!update || busyRef.current) return;
            guardUnsavedRef.current(
                () => void runInstall(update),
                "installing the update",
            );
        },
        dismiss: () => {
            if (busyRef.current) return;
            releaseUpdate();
            setState({ status: "idle" });
        },
    };
}
