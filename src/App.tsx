import { useEffect, useRef, useState } from "react";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Field } from "./ui/Field";
import { demoChart } from "./demo";
import type { Chart } from "./core/model";
import { noteEnd } from "./core/model";
import { addNote, noteAt, removeNote } from "./core/edit";
import { commit, createHistory, redo, undo } from "./core/history";
import { ensureOriginal, saveMap } from "./core/saveMap";
import type { DiskState } from "./core/saveMap";
import { openMap } from "./core/openMap";
import { stepSnap } from "./core/timing";
import { ClickScheduler } from "./platform/clicks";
import { readAudioBytes } from "./platform/media";
import { Player } from "./platform/player";
import { backupDirFor, tauriFs } from "./platform/tauriFs";

const LIBRARY_KEY = "libraryRoot";
const LIBRARY_NAME = "osu-stable"; // only one library for now

// Positive = clicks sound earlier. Tune by ear if they feel late or early.
const CLICK_OFFSET_MS = 0;

// What we must remember about the open map in order to save it
interface Session {
    mapPath: string;
    backupDir: string;
    known: DiskState;
}

export default function App() {
    const [time, setTime] = useState(0); // ms
    const [divisor, setDivisor] = useState(4);
    const [history, setHistory] = useState(() => createHistory(demoChart));
    const [session, setSession] = useState<Session | null>(null);
    // The chart as it is on disk. Charts are immutable, so comparing
    // references tells us if anything changed (undo back to it = no changes).
    const [savedChart, setSavedChart] = useState<Chart>(demoChart);
    // Action waiting for the user to decide what to do with unsaved changes
    const [pending, setPending] = useState<(() => void) | null>(null);

    // Sound: the player is the master clock; the editor follows its time
    const [player] = useState(() => new Player());
    const [clicker] = useState(() => new ClickScheduler(player));
    const [playing, setPlaying] = useState(false);
    const [duration, setDuration] = useState(0); // ms, 0 = unknown
    const [clicksOn, setClicksOn] = useState(true);
    const [musicVolume, setMusicVolume] = useState(1); // 0 to 1
    const [clickVolume, setClickVolume] = useState(0.6); // 0 to 1

    const chart = history.present;
    const dirty = session !== null && chart !== savedChart;

    // Event handlers registered once would see old values; these refs keep
    // them pointing at the latest ones.
    const saveRef = useRef<() => Promise<boolean>>(async () => false);
    const togglePlayRef = useRef<() => void>(() => {});
    const dirtyRef = useRef(false);
    dirtyRef.current = dirty;
    const clicksOnRef = useRef(true);
    clicksOnRef.current = clicksOn;
    const notesRef = useRef(chart.notes);
    notesRef.current = chart.notes;
    const timeRef = useRef(0);
    timeRef.current = time;

    // The slider covers the song (or the notes, while there is no audio)
    const lastTime = chart.notes.reduce((max, n) => Math.max(max, noteEnd(n)), 0);
    const maxTime = duration > 0 ? duration : Math.ceil(lastTime) + 5000;

    // Applies an edit to the current chart and records it in the history
    function edit(change: (c: Chart) => Chart) {
        setHistory((h) => commit(h, change(h.present)));
    }

    // Returns true if the map is safely on disk
    async function save(): Promise<boolean> {
        if (session === null) {
            await message("Open a map from your library first.", {
                title: "Hiro",
                kind: "info",
            });
            return false;
        }
        const toSave = history.present;
        const { mapPath, backupDir, known } = session;
        try {
            const first = await saveMap(tauriFs, mapPath, backupDir, toSave, new Date(), known);
            if (first === "conflict") {
                const overwrite = await ask(
                    "This map was changed outside Hiro since you opened it. " +
                        "Overwrite it? The other version will be kept in your backups.",
                    { title: "Hiro", kind: "warning" },
                );
                if (!overwrite) return false;
                await saveMap(tauriFs, mapPath, backupDir, toSave, new Date(), known, true);
            }
            setSavedChart(toSave);
            return true;
        } catch (e) {
            await message((e as Error).message, { title: "Hiro", kind: "error" });
            return false;
        }
    }
    saveRef.current = save;

    function togglePlay() {
        if (session === null) return; // no map, no audio
        if (playing) {
            player.pause();
            setTime(player.timeMs());
            setPlaying(false);
        } else {
            // At the very end, play again from the start
            const from = duration > 0 && time >= duration - 50 ? 0 : time;
            player.play(from);
            clicker.reset(from);
            setTime(from);
            setPlaying(true);
        }
    }
    togglePlayRef.current = togglePlay;

    // Moves the editor and the sound to the same moment
    function seek(ms: number) {
        timeRef.current = ms;
        setTime(ms);
        player.seek(ms);
        clicker.reset(ms); // clicks already scheduled belong to the old position
    }

    // One wheel notch moves to the previous / next snap line
    function scrollStep(direction: 1 | -1) {
        const target = stepSnap(chart.timingPoints, timeRef.current, divisor, direction);
        seek(Math.min(Math.max(target, 0), maxTime));
    }

    // Runs `action` now, or after asking what to do with unsaved changes
    function guardUnsaved(action: () => void) {
        if (!dirty) action();
        else setPending(() => action);
    }

    // The song reached its end
    useEffect(() => {
        player.onEnded = () => {
            setPlaying(false);
            setTime(player.durationMs);
        };
    }, [player]);

    // Keep the sound objects in sync with the volume sliders
    useEffect(() => {
        player.setVolume(musicVolume);
    }, [player, musicVolume]);

    useEffect(() => {
        clicker.setVolume(clickVolume);
    }, [clicker, clickVolume]);

    // While playing, copy the player's time to the editor on every screen frame
    // and schedule the clicks that are coming up
    useEffect(() => {
        if (!playing) return;
        let frame = 0;
        function tick() {
            setTime(player.timeMs());
            if (clicksOnRef.current) clicker.tick(notesRef.current, CLICK_OFFSET_MS);
            if (player.playing) frame = requestAnimationFrame(tick);
        }
        frame = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(frame);
            clicker.reset(0); // cancels the clicks already scheduled
        };
    }, [playing, player, clicker]);

    // Space = play/pause, Ctrl+Z = undo, Ctrl+Y or Ctrl+Shift+Z = redo, Ctrl+S = save
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.code === "Space") {
                const target = e.target as HTMLElement;
                if (target.tagName === "SELECT") return; // Space opens the list
                e.preventDefault();
                target.blur(); // so Space does not also press a focused button
                togglePlayRef.current();
                return;
            }
            if (!(e.ctrlKey || e.metaKey)) return;
            const key = e.key.toLowerCase();
            if (key === "z" && !e.shiftKey) {
                e.preventDefault();
                setHistory((h) => undo(h));
            } else if (key === "y" || (key === "z" && e.shiftKey)) {
                e.preventDefault();
                setHistory((h) => redo(h));
            } else if (key === "s") {
                e.preventDefault();
                void saveRef.current();
            }
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    // Closing the window with unsaved changes asks first
    useEffect(() => {
        const win = getCurrentWindow();
        const unlisten = win.onCloseRequested((event) => {
            if (dirtyRef.current) {
                event.preventDefault();
                setPending(() => () => {
                    void win.destroy();
                });
            }
        });
        return () => {
            void unlisten.then((stop) => stop());
        };
    }, []);

    // The user picks the folder with their maps; the permission is remembered
    async function chooseLibrary() {
        const folder = await open({ directory: true, recursive: true });
        if (folder === null) return; // the user cancelled
        localStorage.setItem(LIBRARY_KEY, folder);
    }

    async function openFromLibrary() {
        const root = localStorage.getItem(LIBRARY_KEY);
        if (root === null) {
            await message("Choose your library folder first.", {
                title: "Hiro",
                kind: "info",
            });
            return;
        }

        const path = await open({
            defaultPath: root,
            filters: [{ name: "osu! beatmap", extensions: ["osu"] }],
        });
        if (path === null) return; // the user cancelled
        if (!path.startsWith(root)) {
            await message("That file is outside your library folder.", {
                title: "Hiro",
                kind: "error",
            });
            return;
        }
        const relative = path.slice(root.length).replace(/^[\\/]+/, "");

        try {
            const opened = await openMap(tauriFs, path);
            const backupDir = await backupDirFor(LIBRARY_NAME, relative);
            await ensureOriginal(tauriFs, path, backupDir, opened.chart);

            const bytes = await readAudioBytes(opened.audioPath);
            try {
                await player.load(bytes); // decodes the whole song
            } catch {
                throw new Error("The audio could not be decoded. The format may not be supported.");
            }

            // Everything worked: now replace what was open
            clicker.reset(0);
            setPlaying(false);
            setDuration(player.durationMs);
            setSession({ mapPath: path, backupDir, known: opened.known });
            setHistory(createHistory(opened.chart));
            setSavedChart(opened.chart);
            setTime(0);
        } catch (e) {
            await message((e as Error).message, { title: "Hiro", kind: "error" });
        }
    }

    // Closes the dialog and runs the action that was waiting
    function continuePending() {
        const action = pending;
        setPending(null);
        if (action !== null) action();
    }

    return (
        <main>
            <button onClick={chooseLibrary}>Set library folder</button>
            <button onClick={() => guardUnsaved(() => void openFromLibrary())}>Open map</button>
            <button disabled={!dirty} onClick={() => void save()}>
                Save
            </button>
            <button disabled={session === null} onClick={togglePlay}>
                {playing ? "Pause" : "Play"}
            </button>
            <label>
                <input
                    type="checkbox"
                    checked={clicksOn}
                    onChange={(e) => {
                        setClicksOn(e.target.checked);
                        clicker.reset(player.timeMs());
                    }}
                />
                Note clicks
            </label>
            <label>
                Music
                <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={musicVolume}
                    onChange={(e) => setMusicVolume(Number(e.target.value))}
                />
            </label>
            <label>
                Clicks
                <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={clickVolume}
                    onChange={(e) => setClickVolume(Number(e.target.value))}
                />
            </label>
            <p>
                {dirty ? "* " : ""}
                {chart.metadata.mapper} - {chart.metadata.title} [{chart.metadata.diffName}] (
                {chart.keyCount}K, {chart.notes.length} notes)
            </p>
            <input
                type="range"
                min={0}
                max={maxTime}
                value={time}
                onChange={(e) => seek(Number(e.target.value))}
            />
            <span> {Math.round(time)} ms </span>
            <select value={divisor} onChange={(e) => setDivisor(Number(e.target.value))}>
                {[1, 2, 3, 4, 6, 8, 12, 16].map((d) => (
                    <option key={d} value={d}>
                        1/{d}
                    </option>
                ))}
            </select>
            <button
                disabled={history.past.length === 0}
                onClick={() => setHistory((h) => undo(h))}
            >
                Undo
            </button>
            <button
                disabled={history.future.length === 0}
                onClick={() => setHistory((h) => redo(h))}
            >
                Redo
            </button>
            <Field
                chart={chart}
                currentTime={time}
                snapDivisor={divisor}
                onPlace={(lane, start, end) => edit((c) => addNote(c, lane, start, end))}
                onRemove={(lane, t, halfMs) =>
                    edit((c) => {
                        const note = noteAt(c.notes, lane, t, halfMs);
                        return note ? removeNote(c, note.id) : c;
                    })
                }
                onScroll={scrollStep}
            />

            {pending !== null && (
                <div
                    style={{
                        position: "fixed",
                        inset: 0,
                        background: "rgba(0, 0, 0, 0.6)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                    }}
                >
                    <div style={{ background: "#1b1b22", color: "#fff", padding: 24, borderRadius: 8 }}>
                        <p>You have unsaved changes.</p>
                        <button
                            onClick={async () => {
                                if (await save()) continuePending();
                            }}
                        >
                            Save
                        </button>
                        <button onClick={continuePending}>Discard</button>
                        <button onClick={() => setPending(null)}>Cancel</button>
                    </div>
                </div>
            )}
        </main>
    );
}