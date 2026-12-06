import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import {
    folderBaseName,
    HIRO_LIBRARY_ID,
    type LibrarySource,
} from "../core/library";
import { clampDiffStat, MAX_DIFF_STAT, MIN_DIFF_STAT } from "../core/mapMeta";
import type { ChartFormat } from "../core/model";
import {
    clampNewBpm,
    DEFAULT_NEW_HP,
    DEFAULT_NEW_OD,
    defaultFormatForLibraryKind,
    MAX_NEW_BPM,
    MIN_NEW_BPM,
    SM_DIFFICULTY_SLOTS,
    supportedKeymodesForFormat,
    titleFromAudioFile,
} from "../core/newChart";
import { readAudioMetadata } from "../platform/tauriFs";
import { NumberField } from "./NumberField";

export interface NewChartSubmission {
    format: ChartFormat;
    title: string;
    artist: string;
    mapper: string;
    diffName: string;
    keyCount: number;
    bpm: number;
    meter: number;
    hp: number;
    od: number;
    smDifficultySlot?: string;
    smMeter?: number;
    audioPath: string;
    backgroundPath?: string;
    targetLibraryId: string;
    setAsDefault: boolean;
}

interface NewChartModalProps {
    libraries: readonly LibrarySource[];
    defaultTargetLibraryId: string | null;
    creating: boolean;
    droppedFiles?: DroppedMediaPayload | null;
    onCancel: () => void;
    onCreate: (submission: NewChartSubmission) => void;
}

export interface DroppedMediaPayload {
    id: number;
    audioPath?: string;
    backgroundPath?: string;
}

export function NewChartModal({
    libraries,
    defaultTargetLibraryId,
    creating,
    droppedFiles,
    onCancel,
    onCreate,
}: NewChartModalProps) {
    const defaultLib = defaultTargetLibraryId
        ? libraries.find((l) => l.id === defaultTargetLibraryId)
        : undefined;
    const initialTargetId =
        defaultLib?.id ??
        libraries.find((l) => l.id === HIRO_LIBRARY_ID)?.id ??
        libraries[0]?.id ??
        HIRO_LIBRARY_ID;

    const [audioPath, setAudioPath] = useState<string>("");
    const [backgroundPath, setBackgroundPath] = useState<string>("");
    const [title, setTitle] = useState("");
    const [artist, setArtist] = useState("");
    const [mapper, setMapper] = useState("");
    const [diffName, setDiffName] = useState("Normal");
    const [keyCount, setKeyCount] = useState(4);
    const [bpm, setBpm] = useState(120);
    const [meter, setMeter] = useState(4);
    const [hp, setHp] = useState(DEFAULT_NEW_HP);
    const [od, setOd] = useState(DEFAULT_NEW_OD);
    const [targetLibraryId, setTargetLibraryId] = useState(initialTargetId);
    const initialTargetLib = libraries.find((l) => l.id === initialTargetId);
    const [format, setFormat] = useState<ChartFormat>(() =>
        defaultFormatForLibraryKind(initialTargetLib?.kind),
    );
    const formatManualRef = useRef(false);
    const [smDifficultySlot, setSmDifficultySlot] =
        useState<string>("Challenge");
    const [smMeter, setSmMeter] = useState<number>(10);

    const keymodes = supportedKeymodesForFormat(format);

    function applyFormat(next: ChartFormat, manual: boolean) {
        if (manual) formatManualRef.current = true;
        setFormat(next);
        const allowed = supportedKeymodesForFormat(next);
        setKeyCount((prev) =>
            allowed.includes(prev)
                ? prev
                : allowed.includes(4)
                  ? 4
                  : allowed[0],
        );
    }

    function handleTargetLibraryChange(nextId: string) {
        setTargetLibraryId(nextId);
        if (!formatManualRef.current) {
            const lib = libraries.find((l) => l.id === nextId);
            applyFormat(defaultFormatForLibraryKind(lib?.kind), false);
        }
    }
    const [showTargetPicker, setShowTargetPicker] = useState(!defaultLib);
    const [setAsDefault, setSetAsDefault] = useState(false);

    const metaReqIdRef = useRef(0);

    async function applyAudioFile(pickedPath: string) {
        setAudioPath(pickedPath);
        const reqId = ++metaReqIdRef.current;
        const meta = await readAudioMetadata(pickedPath);
        if (reqId !== metaReqIdRef.current) return;

        const tagTitle = meta.title?.trim() ?? "";
        const tagArtist = meta.artist?.trim() ?? "";
        const fallbackTitle = titleFromAudioFile(folderBaseName(pickedPath));

        setTitle((prev) =>
            prev.trim() !== "" ? prev : tagTitle || fallbackTitle,
        );
        if (tagArtist !== "") {
            setArtist((prev) => (prev.trim() !== "" ? prev : tagArtist));
        }
    }

    // Apply audio and/or background files dropped onto the app or modal
    useEffect(() => {
        if (!droppedFiles) return;
        if (droppedFiles.audioPath) {
            void applyAudioFile(droppedFiles.audioPath);
        }
        if (droppedFiles.backgroundPath) {
            setBackgroundPath(droppedFiles.backgroundPath);
        }
    }, [droppedFiles]);

    async function pickAudio() {
        const picked = await open({
            filters: [
                {
                    name: "Audio files",
                    extensions: ["mp3", "ogg", "wav", "flac", "m4a"],
                },
            ],
        });
        if (!picked) return;
        void applyAudioFile(picked);
    }

    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape" && !creating) onCancel();
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [creating, onCancel]);

    async function pickBackground() {
        const picked = await open({
            filters: [
                {
                    name: "Image files",
                    extensions: ["jpg", "jpeg", "png", "webp", "bmp"],
                },
            ],
        });
        if (!picked) return;
        setBackgroundPath(picked);
    }

    const canSubmit =
        !creating && audioPath.trim() !== "" && targetLibraryId !== "";

    function handleSubmit() {
        if (!canSubmit) return;
        onCreate({
            format,
            title,
            artist,
            mapper,
            diffName,
            keyCount,
            bpm,
            meter,
            hp,
            od,
            ...(format === "sm" || format === "ssc"
                ? { smDifficultySlot, smMeter }
                : {}),
            audioPath,
            backgroundPath: backgroundPath || undefined,
            targetLibraryId,
            setAsDefault,
        });
    }

    const activeTarget = libraries.find((l) => l.id === targetLibraryId);

    return (
        <div className="modal-backdrop">
            <div className="modal-card new-chart-modal">
                <h3 className="batch-modal-title">Create new chart</h3>
                <p className="batch-modal-sub">
                    Choose or drag &amp; drop an audio file and optional
                    background image to create a new chart in any supported
                    format.
                </p>

                <div className="new-chart-grid">
                    <label className="field-row span-2">
                        <span className="field-label">Format</span>
                        <select
                            value={format}
                            disabled={creating}
                            onChange={(e) =>
                                applyFormat(e.target.value as ChartFormat, true)
                            }
                        >
                            <option value="osu">osu!mania (.osu)</option>
                            <option value="qua">Quaver (.qua)</option>
                            <option value="ssc">
                                StepMania 5 / Etterna (.ssc — all gimmicks)
                            </option>
                            <option value="sm">StepMania Classic (.sm)</option>
                        </select>
                    </label>

                    <div className="field-row span-2">
                        <span className="field-label">Audio file *</span>
                        <div className="file-pick-row">
                            <div
                                className={`import-file-pill${!audioPath ? " placeholder" : ""}`}
                                title={audioPath || undefined}
                            >
                                {audioPath
                                    ? folderBaseName(audioPath)
                                    : "No audio selected"}
                            </div>
                            <button
                                disabled={creating}
                                onClick={() => void pickAudio()}
                            >
                                Browse…
                            </button>
                        </div>
                    </div>

                    <div className="field-row span-2">
                        <span className="field-label">
                            Background image (optional)
                        </span>
                        <div className="file-pick-row">
                            <div
                                className={`import-file-pill${!backgroundPath ? " placeholder" : ""}`}
                                title={backgroundPath || undefined}
                            >
                                {backgroundPath
                                    ? folderBaseName(backgroundPath)
                                    : "None (black background)"}
                            </div>
                            <button
                                disabled={creating}
                                onClick={() => void pickBackground()}
                            >
                                Browse…
                            </button>
                            {backgroundPath && (
                                <button
                                    disabled={creating}
                                    onClick={() => setBackgroundPath("")}
                                >
                                    Clear
                                </button>
                            )}
                        </div>
                    </div>

                    <label className="field-row">
                        <span className="field-label">Title</span>
                        <input
                            type="text"
                            value={title}
                            placeholder="Song title"
                            onChange={(e) => setTitle(e.target.value)}
                        />
                    </label>

                    <label className="field-row">
                        <span className="field-label">Artist</span>
                        <input
                            type="text"
                            value={artist}
                            placeholder="Song artist"
                            onChange={(e) => setArtist(e.target.value)}
                        />
                    </label>

                    <label className="field-row">
                        <span className="field-label">Mapper</span>
                        <input
                            type="text"
                            value={mapper}
                            placeholder="Your name"
                            onChange={(e) => setMapper(e.target.value)}
                        />
                    </label>

                    <label className="field-row">
                        <span className="field-label">
                            {format === "sm" || format === "ssc"
                                ? "Description (optional)"
                                : "Difficulty"}
                        </span>
                        <input
                            type="text"
                            value={diffName}
                            placeholder={
                                format === "sm" || format === "ssc"
                                    ? "Chart subtitle"
                                    : "Normal"
                            }
                            onChange={(e) => setDiffName(e.target.value)}
                        />
                    </label>

                    <label className="field-row">
                        <span className="field-label">Keymode</span>
                        <select
                            value={keyCount}
                            onChange={(e) =>
                                setKeyCount(Number(e.target.value))
                            }
                        >
                            {keymodes.map((k) => (
                                <option key={k} value={k}>
                                    {k}K
                                </option>
                            ))}
                        </select>
                    </label>

                    <div className="field-row">
                        <span className="field-label">Initial BPM</span>
                        <NumberField
                            value={bpm}
                            min={MIN_NEW_BPM}
                            max={MAX_NEW_BPM}
                            step={1}
                            width={100}
                            onChange={(v) => setBpm(clampNewBpm(v))}
                        />
                    </div>

                    <div className="new-chart-stats span-2">
                        <div className="field-row">
                            <span className="field-label">Meter</span>
                            <select
                                value={meter}
                                onChange={(e) =>
                                    setMeter(Number(e.target.value))
                                }
                            >
                                {[3, 4, 5, 6, 7, 8].map((m) => (
                                    <option key={m} value={m}>
                                        {m}/4
                                    </option>
                                ))}
                            </select>
                        </div>

                        {format === "osu" && (
                            <>
                                <div className="field-row">
                                    <span className="field-label">
                                        HP Drain
                                    </span>
                                    <NumberField
                                        value={hp}
                                        min={MIN_DIFF_STAT}
                                        max={MAX_DIFF_STAT}
                                        step={0.5}
                                        width={76}
                                        onChange={(v) =>
                                            setHp(clampDiffStat(v))
                                        }
                                    />
                                </div>

                                <div className="field-row">
                                    <span className="field-label">OD</span>
                                    <NumberField
                                        value={od}
                                        min={MIN_DIFF_STAT}
                                        max={MAX_DIFF_STAT}
                                        step={0.5}
                                        width={76}
                                        onChange={(v) =>
                                            setOd(clampDiffStat(v))
                                        }
                                    />
                                </div>
                            </>
                        )}

                        {(format === "sm" || format === "ssc") && (
                            <>
                                <div className="field-row">
                                    <span className="field-label">Slot</span>
                                    <select
                                        value={smDifficultySlot}
                                        onChange={(e) =>
                                            setSmDifficultySlot(e.target.value)
                                        }
                                    >
                                        {SM_DIFFICULTY_SLOTS.map((slot) => (
                                            <option key={slot} value={slot}>
                                                {slot}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="field-row">
                                    <span className="field-label">Level</span>
                                    <NumberField
                                        value={smMeter}
                                        min={1}
                                        max={99}
                                        step={1}
                                        width={76}
                                        onChange={(v) =>
                                            setSmMeter(
                                                Math.min(
                                                    99,
                                                    Math.max(1, Math.round(v)),
                                                ),
                                            )
                                        }
                                    />
                                </div>
                            </>
                        )}
                    </div>

                    {!showTargetPicker && activeTarget ? (
                        <div className="inline-row span-2 new-chart-default-bar">
                            <span className="field-label">
                                Destination:{" "}
                                <strong>{activeTarget.name}</strong> (default)
                            </span>
                            <button
                                className="btn-compact"
                                disabled={creating}
                                onClick={() => setShowTargetPicker(true)}
                            >
                                Change
                            </button>
                        </div>
                    ) : (
                        <div className="field-row span-2">
                            <span className="field-label">
                                Destination library
                            </span>
                            <select
                                value={targetLibraryId}
                                onChange={(e) =>
                                    handleTargetLibraryChange(e.target.value)
                                }
                            >
                                {libraries.map((lib) => (
                                    <option key={lib.id} value={lib.id}>
                                        {lib.name}
                                    </option>
                                ))}
                            </select>
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={setAsDefault}
                                    onChange={(e) =>
                                        setSetAsDefault(e.target.checked)
                                    }
                                />
                                <span>
                                    Set as default destination (don&apos;t ask
                                    next time)
                                </span>
                            </label>
                        </div>
                    )}
                </div>

                <div className="modal-actions">
                    <button disabled={creating} onClick={onCancel}>
                        Cancel
                    </button>
                    <button
                        className="btn-primary"
                        disabled={!canSubmit}
                        onClick={handleSubmit}
                    >
                        {creating ? "Creating…" : "Create & Open"}
                    </button>
                </div>
            </div>
        </div>
    );
}
