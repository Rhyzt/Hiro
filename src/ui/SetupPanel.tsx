import { useId, type ReactNode } from "react";
import { usePlaybackClock } from "../app/playbackTime";
import { MAX_PREVIEW_MS } from "../core/mapPreview";
import { MAX_VIDEO_OFFSET_MS, MIN_VIDEO_OFFSET_MS } from "../core/mapVideo";
import {
    clampAudioOffset,
    MAX_AUDIO_OFFSET,
    MIN_AUDIO_OFFSET,
} from "../core/settings";
import type {
    InspectorAudioProps,
    InspectorEditorContext,
    InspectorViewProps,
} from "./Inspector";
import { NumberField } from "./NumberField";
import { OffsetStepper } from "./OffsetStepper";
import { PreviewTimeField } from "./PreviewTimeField";

export type SetupTab = "map" | "audio" | "assets";

const SETUP_TABS: readonly { id: SetupTab; label: string }[] = [
    { id: "map", label: "Map" },
    { id: "audio", label: "Audio" },
    { id: "assets", label: "Assets" },
];

// Shown instead of the controls while no map is open
const NO_MAP_HINTS: Record<SetupTab, string> = {
    map: "Open a map to edit its metadata and difficulty.",
    audio: "Open a map to set its audio offset and song preview.",
    assets: "Open a map to set its background and video.",
};

interface SetupPanelProps {
    editor: InspectorEditorContext;
    view: InspectorViewProps;
    audio: InspectorAudioProps;
    // The Map tab's content (MapPanel, built by Inspector)
    map: ReactNode;
}

// The Setup dock block: the map's metadata, its audio and its files
export function SetupPanel({ editor, view, audio, map }: SetupPanelProps) {
    const labelId = useId();
    const tab = view.setupTab;
    const { chart } = editor;
    const backgroundFile = chart.backgroundFile;
    const videoFile = chart.videoFile;
    const videoIsOsu = editor.chartFormat === "osu";
    // .qua has no video; StepMania only shows the one it has
    const showVideo =
        videoIsOsu ||
        (Boolean(videoFile) &&
            (editor.chartFormat === "sm" || editor.chartFormat === "ssc"));
    const previewTimeMs = chart.previewTimeMs;
    const isStepMania =
        editor.chartFormat === "sm" || editor.chartFormat === "ssc";
    const playbackClock = usePlaybackClock();

    function renderSongPreview() {
        return (
            <section className="panel-section">
                <h3 className="section-title">Song preview</h3>
                <fieldset
                    className="plain-fieldset"
                    disabled={!view.canEditPreview}
                >
                    <div className="field-row">
                        <div className="inline-row">
                            <span title="Where the game starts playing the song in its song list">
                                Starts at
                            </span>
                            <div className="unit-input">
                                <PreviewTimeField
                                    timeMs={previewTimeMs}
                                    onChange={view.onChangePreviewTime}
                                />
                                <button
                                    type="button"
                                    className="btn-compact"
                                    title="Set the preview point at the current playback time"
                                    onClick={view.onSetPreviewHere}
                                >
                                    Here
                                </button>
                                <button
                                    type="button"
                                    className="btn-compact"
                                    disabled={previewTimeMs === undefined}
                                    title={
                                        editor.chartFormat === "qua"
                                            ? "Remove the preview point (Quaver then plays the song from 0:00)"
                                            : "Remove the preview point (the game picks one)"
                                    }
                                    onClick={view.onRemovePreview}
                                >
                                    Remove
                                </button>
                            </div>
                        </div>
                        {isStepMania && (
                            <div
                                className="inline-row"
                                title="#SAMPLELENGTH. 0 uses the game's default. A preview that would end after the song makes the game pick its own start."
                            >
                                <span id={`${labelId}-preview-length`}>
                                    Length
                                </span>
                                <div className="unit-input">
                                    <NumberField
                                        ariaLabelledBy={`${labelId}-preview-length`}
                                        unit="s"
                                        value={
                                            (chart.previewLengthMs ?? 0) / 1000
                                        }
                                        min={0}
                                        max={MAX_PREVIEW_MS / 1000}
                                        step={1}
                                        width={76}
                                        onChange={(sec) =>
                                            view.onChangePreviewLength(
                                                sec * 1000,
                                            )
                                        }
                                    />
                                    <span className="unit">s</span>
                                </div>
                            </div>
                        )}
                    </div>
                </fieldset>
                <div className="inline-row">
                    <button
                        type="button"
                        className="btn-compact"
                        style={{ flex: 1 }}
                        disabled={previewTimeMs === undefined}
                        title="Move to the preview point"
                        onClick={view.onGoToPreview}
                    >
                        Go to
                    </button>
                    <button
                        type="button"
                        className="btn-compact"
                        style={{ flex: 1 }}
                        disabled={
                            previewTimeMs === undefined || !view.canPlayPreview
                        }
                        title="Play the song from the preview point"
                        onClick={view.onPlayPreview}
                    >
                        Play
                    </button>
                </div>
                {!isStepMania ? (
                    <button
                        type="button"
                        className="btn-compact"
                        disabled={!view.canEditPreview}
                        title="Apply the current preview point (or its removal) to the sibling difficulties that use the same audio file"
                        onClick={view.onApplyPreviewToSiblings}
                    >
                        Apply preview to all diffs
                    </button>
                ) : (
                    <div className="panel-hint">
                        Shared by every difficulty of this file.
                    </div>
                )}
                {!view.canEditPreview && (
                    <div className="panel-hint">
                        Read-only map — copy it to an editable library to change
                        the preview.
                    </div>
                )}
            </section>
        );
    }

    function renderAudioSync() {
        return (
            <section className="panel-section">
                <h3 className="section-title">Audio sync</h3>
                <div
                    className="inline-row"
                    title={
                        audio.mapAudioOffsetOverridden
                            ? `Custom offset for this map (library default: ${audio.libraryDefaultAudioOffset} ms)`
                            : `Using library default (${audio.libraryDefaultAudioOffset} ms). Edit to set a custom offset for this map.`
                    }
                >
                    <span id={`${labelId}-map-offset`}>
                        Map offset
                        {audio.mapAudioOffsetOverridden ? " *" : ""}
                    </span>
                    <div className="unit-input">
                        {audio.mapAudioOffsetOverridden && (
                            <button
                                type="button"
                                className="btn-compact"
                                title={`Reset to library default (${audio.libraryDefaultAudioOffset} ms)`}
                                onClick={audio.onResetMapAudioOffset}
                            >
                                Reset
                            </button>
                        )}
                        <NumberField
                            ariaLabelledBy={`${labelId}-map-offset`}
                            unit="ms"
                            value={audio.effectiveAudioOffset}
                            min={MIN_AUDIO_OFFSET}
                            max={MAX_AUDIO_OFFSET}
                            step={1}
                            width={68}
                            onChange={(v) =>
                                audio.onChangeMapAudioOffset(
                                    clampAudioOffset(v),
                                )
                            }
                        />
                        <span className="unit">ms</span>
                    </div>
                </div>

                {audio.autoAudioOffsetMs !== null && (
                    <div
                        className="inline-row"
                        title={`Automatic MP3 compensation. StepMania skips or keeps different parts of the MP3 start than this app, so Hiro measures the difference from the file header (Info/Xing/VBRI). ${
                            audio.autoAudioOffsetInDecoder
                                ? "Already applied by the Rust decoder."
                                : "Added on top of the map offset."
                        } Read-only.`}
                    >
                        <span>Auto MP3 comp.</span>
                        <div className="unit-input">
                            <span className="field-value">
                                {audio.autoAudioOffsetMs > 0 ? "+" : ""}
                                {audio.autoAudioOffsetMs}
                            </span>
                            <span className="unit">ms</span>
                        </div>
                    </div>
                )}
            </section>
        );
    }

    function renderAssets() {
        return (
            <section className="panel-section">
                <div className="field-row">
                    <div className="field-header">
                        <span>Background</span>
                        <span
                            className="field-value"
                            title={
                                backgroundFile ||
                                "No background image assigned"
                            }
                            style={{
                                maxWidth: 150,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                            }}
                        >
                            {backgroundFile || "None"}
                        </span>
                    </div>
                    <div className="inline-row">
                        <button
                            type="button"
                            className="btn-compact"
                            style={{ flex: 1 }}
                            disabled={!view.canEditBackground}
                            title={
                                view.canEditBackground
                                    ? "Choose an image file (or drag & drop one onto the editor)"
                                    : "Read-only map — copy to an editable library first"
                            }
                            onClick={view.onPickBackground}
                        >
                            Change…
                        </button>
                        <button
                            type="button"
                            className="btn-compact"
                            disabled={
                                !view.canEditBackground ||
                                !backgroundFile
                            }
                            title="Unlink background from this map (keeps the image file on disk)"
                            onClick={view.onRemoveBackground}
                        >
                            Remove
                        </button>
                    </div>
                    {view.canBatchBackground && (
                        <button
                            type="button"
                            className="btn-compact"
                            disabled={!view.canEditBackground}
                            title="Apply the current background (or removal) to all sibling difficulties in this folder"
                            onClick={view.onApplyBackgroundToSiblings}
                        >
                            Apply BG to all diffs
                        </button>
                    )}
                </div>

                {showVideo && (
                    <div className="field-row">
                        <div className="field-header">
                            <span>Video</span>
                            <span
                                className="field-value"
                                title={
                                    videoFile ||
                                    "No background video assigned"
                                }
                                style={{
                                    maxWidth: 150,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                }}
                            >
                                {videoFile || "None"}
                            </span>
                        </div>
                        {videoFile && (
                            <fieldset
                                className="plain-fieldset"
                                disabled={!view.canEditVideo}
                            >
                                <div className="inline-row">
                                    <span
                                        id={`${labelId}-video-offset`}
                                        title="Song time at which the video starts"
                                    >
                                        Offset
                                    </span>
                                    <div className="unit-input">
                                        <OffsetStepper
                                            ariaLabelledBy={`${labelId}-video-offset`}
                                            unit="ms"
                                            value={chart.videoOffsetMs ?? 0}
                                            min={MIN_VIDEO_OFFSET_MS}
                                            max={MAX_VIDEO_OFFSET_MS}
                                            coarseStep={10}
                                            fineStep={1}
                                            onChange={view.onChangeVideoOffset}
                                        />
                                        <span className="unit">ms</span>
                                        <button
                                            type="button"
                                            className="btn-compact"
                                            title="Start the video at the current playback time"
                                            onClick={() =>
                                                view.onChangeVideoOffset(
                                                    playbackClock.getSnapshot(),
                                                )
                                            }
                                        >
                                            Here
                                        </button>
                                    </div>
                                </div>
                            </fieldset>
                        )}
                        {videoIsOsu ? (
                            <div className="inline-row">
                                <button
                                    type="button"
                                    className="btn-compact"
                                    style={{ flex: 1 }}
                                    disabled={!view.canEditVideo}
                                    title={
                                        view.canEditVideo
                                            ? "Choose a video file for this difficulty"
                                            : "Read-only map — copy to an editable library first"
                                    }
                                    onClick={view.onPickVideo}
                                >
                                    Change…
                                </button>
                                <button
                                    type="button"
                                    className="btn-compact"
                                    disabled={
                                        !view.canEditVideo || !videoFile
                                    }
                                    title="Unlink the video from this difficulty (keeps the file on disk)"
                                    onClick={view.onRemoveVideo}
                                >
                                    Remove
                                </button>
                            </div>
                        ) : (
                            <div className="panel-hint">
                                StepMania stores the video offset as a
                                beat in #BGCHANGES: Hiro only edits it in
                                .osu maps.
                            </div>
                        )}
                    </div>
                )}
            </section>
        );
    }

    function renderTab() {
        if (!editor.hasSession) {
            return <div className="panel-hint">{NO_MAP_HINTS[tab]}</div>;
        }
        switch (tab) {
            case "map":
                return map;
            case "audio":
                return (
                    <>
                        {renderAudioSync()}
                        {renderSongPreview()}
                    </>
                );
            case "assets":
                return renderAssets();
        }
    }

    return (
        <>
            <div className="sub-tabs three">
                {SETUP_TABS.map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        className={`sub-tab accent${tab === t.id ? " active" : ""}`}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            view.onChangeSetupTab(t.id);
                        }}
                    >
                        {t.label}
                    </button>
                ))}
            </div>
            {renderTab()}
        </>
    );
}
