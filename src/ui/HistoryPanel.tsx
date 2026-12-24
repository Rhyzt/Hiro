import { useEffect, useRef } from "react";
import type { HistoryPanelView } from "../core/historyLabels";
import { FlagIcon } from "./commonIcons";

// Steps shown around the present; older / later ones are summarized
const MAX_SHOWN = 200;

interface HistoryPanelProps {
    // Read while the panel is shown, so step names (described from the
    // edit when it had none) are only worked out when someone looks
    getView: () => HistoryPanelView;
    collab: boolean;
    undoShortcut?: string;
    redoShortcut?: string;
    onJump: (index: number) => void;
}

// The Undo / Redo stack as a list: the present step is highlighted, steps
// after it can be redone, clicking any step undoes or redoes up to it
export function HistoryPanel({
    getView,
    collab,
    undoShortcut,
    redoShortcut,
    onJump,
}: HistoryPanelProps) {
    const currentRef = useRef<HTMLButtonElement>(null);
    const view = getView();
    const { count, current } = view;

    useEffect(() => {
        currentRef.current?.scrollIntoView({ block: "nearest" });
    }, [current, count]);

    const from = Math.max(
        0,
        Math.min(current - MAX_SHOWN / 2, count - MAX_SHOWN),
    );
    const to = Math.min(count, from + MAX_SHOWN);
    const shown = Array.from({ length: to - from }, (_, k) =>
        view.entry(from + k),
    );

    return (
        <section className="panel-section history-panel">
            <div className="section-header-row">
                <h3 className="section-title">
                    History ({current}/{count - 1})
                </h3>
            </div>
            <p className="panel-hint">
                Click a step to go back (or forward) to it
                {undoShortcut || redoShortcut
                    ? ` · Undo ${undoShortcut ?? "—"} · Redo ${redoShortcut ?? "—"}`
                    : ""}
                {collab
                    ? ". Collab: only your own edits are listed; parts other mappers changed since are kept."
                    : ""}
            </p>
            <div className="history-list" role="listbox" aria-label="Undo history">
                {from > 0 && (
                    <div className="history-more">{from} older steps…</div>
                )}
                {shown.map((entry, offset) => {
                    const index = from + offset;
                    const state =
                        index === current
                            ? "current"
                            : index > current
                              ? "future"
                              : "past";
                    return (
                        <button
                            key={index}
                            ref={index === current ? currentRef : undefined}
                            type="button"
                            role="option"
                            aria-selected={index === current}
                            className={`history-row ${state}`}
                            title={
                                index === current
                                    ? "Current state"
                                    : index < current
                                      ? `Undo ${current - index} ${current - index === 1 ? "step" : "steps"}`
                                      : `Redo ${index - current} ${index - current === 1 ? "step" : "steps"}`
                            }
                            onClick={(e) => {
                                e.currentTarget.blur();
                                if (index !== current) onJump(index);
                            }}
                        >
                            <span className="history-index">{index}</span>
                            <span className="history-label">
                                {entry.label}
                            </span>
                            {entry.skipped && (
                                <span
                                    className="history-skipped"
                                    role="img"
                                    aria-label="Partly changed by another mapper"
                                    title="Another mapper changed part of this step since: that part stays as they left it"
                                >
                                    <FlagIcon size={12} className="icon-inline" />
                                </span>
                            )}
                        </button>
                    );
                })}
                {to < count && (
                    <div className="history-more">
                        {count - to} later steps…
                    </div>
                )}
            </div>
        </section>
    );
}
