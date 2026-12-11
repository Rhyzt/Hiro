import { useSyncExternalStore } from "react";
import { formatWorkDuration, type UsageTotals } from "../core/workTimer";

export interface UsageTotalsSource {
    usageSnapshot: () => UsageTotals;
    subscribeUsage: (listener: () => void) => () => void;
}

// "12h 04m in Hiro · 8h 30m editing" (Home footer)
export function UsageTotalsLine({ source }: { source: UsageTotalsSource }) {
    const totals = useSyncExternalStore(
        (listener) => source.subscribeUsage(listener),
        () => source.usageSnapshot(),
    );
    return (
        <span
            className="home-usage"
            title="Time with Hiro focused and in use (any screen) · time editing maps, counted like each difficulty's timer (idle for 5 minutes or unfocused pauses both)"
        >
            <span>{formatWorkDuration(totals.appMs)} in Hiro</span>
            <span className="home-usage-sep">·</span>
            <span>{formatWorkDuration(totals.editingMs)} editing</span>
        </span>
    );
}
