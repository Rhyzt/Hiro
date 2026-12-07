import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import type { Settings } from "../core/settings";
import type { ClickScheduler } from "../platform/clicks";
import {
    importDefaultHitsound,
    readDefaultHitsound,
    readDefaultHitsoundName,
    removeDefaultHitsound,
} from "../platform/defaultHitsound";

export interface DefaultHitsoundControls {
    enabled: boolean;
    fileName: string | null;
    error: string | null;
    busy: boolean;
    onChoose: () => void;
    onReset: () => void;
    onPreview: () => void;
}

interface UseDefaultHitsoundOptions {
    clicker: ClickScheduler;
    enabled: boolean;
    setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

const LOAD_ERROR =
    "Could not load the custom hitsound, so the built-in click is used.";

// Loads the user's default hitsound into the ClickScheduler and exposes the
// Options → Audio controls to choose, preview or reset it.
export function useDefaultHitsound({
    clicker,
    enabled,
    setSetting,
}: UseDefaultHitsoundOptions): DefaultHitsoundControls {
    const [fileName, setFileName] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // Bumped after a new file is imported so the same setting value reloads it
    const [version, setVersion] = useState(0);

    useEffect(() => {
        if (!enabled) {
            clicker.setDefaultSample(null);
            setFileName(null);
            return;
        }
        let cancelled = false;
        void (async () => {
            try {
                const bytes = await readDefaultHitsound();
                if (!bytes) throw new Error("missing");
                const buffer = await clicker.decodeDefaultSample(bytes);
                const name = await readDefaultHitsoundName();
                if (cancelled) return;
                clicker.setDefaultSample(buffer);
                setFileName(name);
                setError(null);
            } catch {
                if (cancelled) return;
                clicker.setDefaultSample(null);
                setFileName(null);
                setError(LOAD_ERROR);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [clicker, enabled, version]);

    async function choose() {
        const picked = await open({
            multiple: false,
            directory: false,
            title: "Choose a default hitsound",
            filters: [{ name: "Audio", extensions: ["wav", "ogg", "mp3"] }],
        });
        if (typeof picked !== "string") return;
        setBusy(true);
        setError(null);
        try {
            await importDefaultHitsound(picked);
            const bytes = await readDefaultHitsound();
            if (!bytes) throw new Error("missing");
            // Validate before switching so a broken file never replaces the click
            await clicker.decodeDefaultSample(bytes);
            setSetting("customDefaultHitsound", true);
            setVersion((v) => v + 1);
        } catch {
            await removeDefaultHitsound();
            setSetting("customDefaultHitsound", false);
            setError("That file could not be decoded as audio.");
        } finally {
            setBusy(false);
        }
    }

    async function reset() {
        setSetting("customDefaultHitsound", false);
        setError(null);
        await removeDefaultHitsound();
    }

    return {
        enabled,
        fileName,
        error,
        busy,
        onChoose: () => void choose(),
        onReset: () => void reset(),
        onPreview: () => clicker.playNow(),
    };
}
