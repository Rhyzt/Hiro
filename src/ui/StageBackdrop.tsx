import type { LoadedImage } from "../platform/media";
import type { Player } from "../platform/player";
import { StageVideo } from "./StageVideo";

interface StageBackdropProps {
    background: LoadedImage | null;
    videoPath: string | null;
    videoEnabled: boolean;
    videoAvailable: boolean;
    videoOffsetMs: number;
    backgroundDim: number;
    playfieldHidden: boolean;
    player: Player;
    time: number;
    playing: boolean;
    playtestActive: boolean;
    playbackRate: number;
    seekVersion: number;
    onVideoAvailabilityChange: (available: boolean) => void;
}

export function StageBackdrop({
    background,
    videoPath,
    videoEnabled,
    videoAvailable,
    videoOffsetMs,
    backgroundDim,
    playfieldHidden,
    player,
    time,
    playing,
    playtestActive,
    playbackRate,
    seekVersion,
    onVideoAvailabilityChange,
}: StageBackdropProps) {
    return (
        <>
            {background && (
                <img
                    className="stage-bg"
                    src={background.image.src}
                    alt=""
                    draggable={false}
                />
            )}
            {videoPath && videoEnabled && (
                <StageVideo
                    videoPath={videoPath}
                    videoOffsetMs={videoOffsetMs}
                    player={player}
                    timeMs={time}
                    playing={playing}
                    playtestActive={playtestActive}
                    playbackRate={playbackRate}
                    seekVersion={seekVersion}
                    onAvailabilityChange={onVideoAvailabilityChange}
                />
            )}
            {(background || (videoPath && videoEnabled && videoAvailable)) &&
                backgroundDim > 0 &&
                !playfieldHidden && (
                    <div
                        className="stage-bg-dim"
                        style={{
                            opacity: Math.min(1, Math.max(0, backgroundDim)),
                        }}
                    />
                )}
        </>
    );
}
