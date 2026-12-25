import { CloseIcon } from "./commonIcons";

interface StageNoticesProps {
    audioLoading: boolean;
    // Range select: which of its two points comes next (null: not selecting)
    rangePoint: "first" | "second" | null;
    externalChange: "modified" | "missing" | null;
    onReloadMap: () => void;
    onDismissExternal: () => void;
}

// Lasting notices of the editor stage (short ones: ToastHost). Shown over the
// playfield, and next to the "Show playfield" button while it is hidden
export function StageNotices({
    audioLoading,
    rangePoint,
    externalChange,
    onReloadMap,
    onDismissExternal,
}: StageNoticesProps) {
    if (!audioLoading && rangePoint === null && externalChange === null) {
        return null;
    }

    return (
        <div className="stage-notices">
            {audioLoading && (
                <div className="stage-toast" role="status">
                    <span className="stage-toast-dot" />
                    <span>
                        Loading audio… Playback starts when it is ready
                    </span>
                </div>
            )}
            {rangePoint !== null && (
                <div className="stage-toast range-hint" role="status">
                    <span className="stage-toast-dot" />
                    <span>
                        {rangePoint === "first"
                            ? "Range select: click the first point · Esc to cancel"
                            : "Range select: click the second point · Esc to cancel"}
                    </span>
                </div>
            )}
            {externalChange !== null && (
                <div className="stage-alert" role="status">
                    <span className="stage-alert-dot" />
                    <span>
                        {externalChange === "missing"
                            ? "Map file was removed on disk"
                            : "Map file changed outside Hiro"}
                    </span>
                    {externalChange === "modified" && (
                        <button className="btn-compact" onClick={onReloadMap}>
                            Reload
                        </button>
                    )}
                    <button
                        className="btn-step"
                        title="Dismiss notice"
                        aria-label="Dismiss notice"
                        onClick={onDismissExternal}
                    >
                        <CloseIcon size={12} className="icon-inline" />
                    </button>
                </div>
            )}
        </div>
    );
}
