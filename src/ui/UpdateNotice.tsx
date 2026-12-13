import type { UpdateState } from "../core/updates";

interface UpdateNoticeProps {
    state: UpdateState;
    onInstall: () => void;
    onDismiss: () => void;
    // Opens the update's release notes (What's new window)
    onShowNotes: (version: string, notes: string) => void;
}

// Corner card for the in-app updater, shown on every screen (Home, Library
// and Editor) while there is something to report
export function UpdateNotice({
    state,
    onInstall,
    onDismiss,
    onShowNotes,
}: UpdateNoticeProps) {
    if (state.status === "idle") return null;

    return (
        <div
            className={`update-notice ${state.status}`}
            role="status"
            aria-live="polite"
        >
            {state.status === "checking" && (
                <div className="update-notice-title">Checking for updates…</div>
            )}

            {state.status === "upToDate" && (
                <>
                    <div className="update-notice-title">
                        Hiro is up to date
                        {state.version ? ` (v${state.version})` : ""}
                    </div>
                    <div className="update-notice-actions">
                        <button className="btn-compact" onClick={onDismiss}>
                            Close
                        </button>
                    </div>
                </>
            )}

            {state.status === "available" && (
                <>
                    <div className="update-notice-title">
                        Hiro v{state.version} is available
                    </div>
                    <div className="update-notice-hint">
                        Hiro will close to install it and open again when it
                        finishes.
                    </div>
                    <div className="update-notice-actions">
                        {state.notes !== null && (
                            <button
                                className="btn-compact update-notice-notes-btn"
                                onClick={() =>
                                    onShowNotes(state.version, state.notes ?? "")
                                }
                            >
                                What's new
                            </button>
                        )}
                        <button className="btn-compact" onClick={onDismiss}>
                            Later
                        </button>
                        <button
                            className="btn-compact btn-primary"
                            onClick={onInstall}
                        >
                            Install &amp; restart
                        </button>
                    </div>
                </>
            )}

            {state.status === "downloading" && (
                <>
                    <div className="update-notice-title">
                        Downloading Hiro v{state.version}
                        {state.percent !== null ? ` — ${state.percent}%` : "…"}
                    </div>
                    <div className="update-notice-progress">
                        <div
                            className={`update-notice-progress-bar${state.percent === null ? " indeterminate" : ""}`}
                            style={
                                state.percent !== null
                                    ? { width: `${state.percent}%` }
                                    : undefined
                            }
                        />
                    </div>
                    <div className="update-notice-hint">
                        Hiro will restart to finish the update.
                    </div>
                </>
            )}

            {state.status === "error" && (
                <>
                    <div className="update-notice-title">{state.title}</div>
                    <div className="update-notice-notes">{state.message}</div>
                    <div className="update-notice-actions">
                        <button className="btn-compact" onClick={onDismiss}>
                            Close
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}
