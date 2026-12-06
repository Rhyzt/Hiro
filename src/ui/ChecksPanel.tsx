import { useEffect, useMemo, useState } from "react";
import { isStandardSnapDivisor, type ChartIssue } from "../core/checks";

const MAX_RENDERED_ISSUES = 200;

interface ChecksPanelProps {
    issues: readonly ChartIssue[];
    ignoredIssues: readonly ChartIssue[];
    allowedSnaps: readonly number[];
    autoDetectedSnaps: readonly number[];
    currentDivisor: number;
    disabledAutoSnaps: readonly number[];
    onToggleAutoSnap: (divisor: number) => void;
    onSeek: (ms: number) => void;
    onSelectNotes: (ids: number[]) => void;
    onIgnoreIssue: (ignoreKey: string) => void;
    onRestoreIssue: (ignoreKey: string) => void;
    onRestoreAllIssues: () => void;
    onAddAllowedSnap: (divisor: number) => void;
    onRemoveAllowedSnap: (divisor: number) => void;
}

function formatIssueTime(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const minutes = Math.floor(safe / 60000);
    const seconds = Math.floor((safe % 60000) / 1000);
    const millis = safe % 1000;
    return (
        String(minutes).padStart(2, "0") +
        ":" +
        String(seconds).padStart(2, "0") +
        "." +
        String(millis).padStart(3, "0")
    );
}

function formatSnapLabel(d: number): string {
    return `1/${Number.isInteger(d) ? d : Number(d.toFixed(3))}`;
}

export function ChecksPanel({
    issues,
    ignoredIssues,
    allowedSnaps,
    autoDetectedSnaps,
    currentDivisor,
    disabledAutoSnaps,
    onToggleAutoSnap,
    onSeek,
    onSelectNotes,
    onIgnoreIssue,
    onRestoreIssue,
    onRestoreAllIssues,
    onAddAllowedSnap,
    onRemoveAllowedSnap,
}: ChecksPanelProps) {
    const [filter, setFilter] = useState<
        "all" | "error" | "warning" | "ignored"
    >("all");

    useEffect(() => {
        if (filter === "ignored" && ignoredIssues.length === 0) {
            setFilter("all");
        }
    }, [filter, ignoredIssues.length]);

    const { errorCount, warningCount } = useMemo(() => {
        let errors = 0;
        let warnings = 0;
        for (const item of issues) {
            if (item.severity === "error") errors++;
            else warnings++;
        }
        return { errorCount: errors, warningCount: warnings };
    }, [issues]);

    const filtered = useMemo(() => {
        if (filter === "ignored") return ignoredIssues;
        if (filter === "all") return issues;
        return issues.filter((i) => i.severity === filter);
    }, [issues, ignoredIssues, filter]);

    const visible = filtered.slice(0, MAX_RENDERED_ISSUES);
    const hiddenCount = filtered.length - visible.length;

    const manualOnlySnaps = useMemo(
        () =>
            allowedSnaps.filter(
                (d) => !autoDetectedSnaps.some((a) => Math.abs(a - d) < 1e-6),
            ),
        [allowedSnaps, autoDetectedSnaps],
    );

    const canAllowCurrentSnap =
        !isStandardSnapDivisor(currentDivisor) &&
        !allowedSnaps.some((s) => Math.abs(s - currentDivisor) < 1e-6) &&
        !autoDetectedSnaps.some((a) => Math.abs(a - currentDivisor) < 1e-6);

    const showSnapBox =
        manualOnlySnaps.length > 0 ||
        autoDetectedSnaps.length > 0 ||
        canAllowCurrentSnap;

    return (
        <section className="panel-section">
            <div className="section-header-row">
                <h3 className="section-title">Chart Checker</h3>
                <span className="field-value">
                    {errorCount}E · {warningCount}W
                    {ignoredIssues.length > 0
                        ? ` · ${ignoredIssues.length} ign`
                        : ""}
                </span>
            </div>

            {showSnapBox && (
                <div className="check-snaps-box">
                    <div className="section-header-row">
                        <span className="field-label">Allowed extra snaps</span>
                        {canAllowCurrentSnap && (
                            <button
                                className="btn-compact"
                                title={`Silence off-snap warnings for ${formatSnapLabel(currentDivisor)} in this map`}
                                onClick={() => onAddAllowedSnap(currentDivisor)}
                            >
                                + {formatSnapLabel(currentDivisor)}
                            </button>
                        )}
                    </div>

                    <div className="snap-chips">
                        {manualOnlySnaps.map((d) => (
                            <span
                                key={`u-${d}`}
                                className="snap-chip active"
                                title="Mapped snap allowed for this chart (click × to remove)"
                            >
                                <span className="snap-chip-btn">
                                    {formatSnapLabel(d)}
                                </span>
                                <button
                                    className="snap-chip-del"
                                    title={`Stop allowing ${formatSnapLabel(d)}`}
                                    onClick={() => onRemoveAllowedSnap(d)}
                                >
                                    ✕
                                </button>
                            </span>
                        ))}
                        {autoDetectedSnaps.map((d) => {
                            const isEnabled = !disabledAutoSnaps.some(
                                (s) => Math.abs(s - d) < 1e-6,
                            );
                            return (
                                <button
                                    key={`a-${d}`}
                                    type="button"
                                    className={`snap-toggle-chip${isEnabled ? " active" : " dimmed"}`}
                                    aria-pressed={isEnabled}
                                    title={
                                        isEnabled
                                            ? `Suppressing ${formatSnapLabel(d)} off-snap warnings (click to show them)`
                                            : `Showing ${formatSnapLabel(d)} off-snap warnings (click to suppress again)`
                                    }
                                    onClick={() => onToggleAutoSnap(d)}
                                >
                                    {formatSnapLabel(d)} auto
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            <div
                className={`check-filters${ignoredIssues.length > 0 ? " four" : ""}`}
            >
                <button
                    className={`btn-compact${filter === "all" ? " active-seg" : ""}`}
                    onClick={() => setFilter("all")}
                >
                    All ({issues.length})
                </button>
                <button
                    className={`btn-compact${filter === "error" ? " active-seg" : ""}`}
                    onClick={() => setFilter("error")}
                >
                    Err ({errorCount})
                </button>
                <button
                    className={`btn-compact${filter === "warning" ? " active-seg" : ""}`}
                    onClick={() => setFilter("warning")}
                >
                    Warn ({warningCount})
                </button>
                {ignoredIssues.length > 0 && (
                    <button
                        className={`btn-compact${filter === "ignored" ? " active-seg" : ""}`}
                        onClick={() => setFilter("ignored")}
                    >
                        Ign ({ignoredIssues.length})
                    </button>
                )}
            </div>

            {filter === "ignored" && ignoredIssues.length > 0 && (
                <button className="full-btn" onClick={onRestoreAllIssues}>
                    Restore all ignored ({ignoredIssues.length})
                </button>
            )}

            {filter !== "ignored" && issues.length === 0 ? (
                <div className="panel-hint ok-hint">
                    No active issues found. Timing, snaps, breaks, and metadata
                    look clean.
                </div>
            ) : filtered.length === 0 ? (
                <div className="panel-hint">
                    No {filter === "error" ? "errors" : "warnings"} in this
                    chart.
                </div>
            ) : (
                <div className="check-list">
                    {visible.map((issue) => (
                        <div
                            key={issue.id}
                            className={`check-item ${issue.severity}${
                                filter === "ignored" ? " ignored" : ""
                            }`}
                        >
                            <button
                                className="check-item-main"
                                disabled={issue.time === null && !issue.noteIds}
                                onClick={() => {
                                    if (issue.time !== null) onSeek(issue.time);
                                    if (
                                        issue.noteIds &&
                                        issue.noteIds.length > 0
                                    ) {
                                        onSelectNotes(issue.noteIds);
                                    }
                                }}
                            >
                                <div className="check-item-top">
                                    <span
                                        className={`check-tag ${issue.severity}`}
                                    >
                                        {issue.severity === "error"
                                            ? "ERR"
                                            : "WARN"}
                                    </span>
                                    <span className="timing-time">
                                        {issue.time !== null
                                            ? formatIssueTime(issue.time)
                                            : "Global"}
                                    </span>
                                </div>
                                <span className="check-msg">
                                    {issue.message}
                                </span>
                            </button>

                            {filter === "ignored" ? (
                                <button
                                    className="check-action-btn"
                                    title="Restore this warning"
                                    onClick={() =>
                                        onRestoreIssue(issue.ignoreKey)
                                    }
                                >
                                    Restore
                                </button>
                            ) : (
                                issue.severity === "warning" && (
                                    <button
                                        className="check-action-btn"
                                        title="Ignore this warning for this map"
                                        onClick={() =>
                                            onIgnoreIssue(issue.ignoreKey)
                                        }
                                    >
                                        Ignore
                                    </button>
                                )
                            )}
                        </div>
                    ))}
                    {hiddenCount > 0 && (
                        <div className="panel-hint">
                            Showing first {MAX_RENDERED_ISSUES} issues (
                            {hiddenCount} more hidden).
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
