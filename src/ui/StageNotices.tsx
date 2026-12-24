import type { StageToastAction } from "../app/storage";
import { CloseIcon } from "./commonIcons";

interface StageNoticesProps {
    audioLoading: boolean;
    // Range select: which of its two points comes next (null: not selecting)
    rangePoint: "first" | "second" | null;
    externalChange: "modified" | "missing" | null;
    toast: {
        text: string;
        kind: "ok" | "warn";
        action?: StageToastAction;
    } | null;
    onReloadMap: () => void;
    onDismissExternal: () => void;
    onHideToast: () => void;
}

// Floating notices of the editor stage. Shown over the playfield, and next to
// the "Show playfield" button while it is hidden
export function StageNotices({
    audioLoading,
    rangePoint,
    externalChange,
    toast,
    onReloadMap,
    onDismissExternal,
    onHideToast,
}: StageNoticesProps) {
    if (
        !audioLoading &&
        rangePoint === null &&
        externalChange === null &&
        toast === null
    ) {
        return null;
    }
    const action = toast?.action;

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
            {toast !== null && (
                <div
                    className={`stage-toast ${toast.kind}${action ? " has-action" : ""}`}
                    role="status"
                >
                    <span className="stage-toast-dot" />
                    <span>{toast.text}</span>
                    {action && (
                        <button
                            className="btn-compact"
                            onClick={() => {
                                onHideToast();
                                action.run();
                            }}
                        >
                            {action.label}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
