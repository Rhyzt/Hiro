import type { BreakPeriod, Chart } from "./model";
import { noteEnd } from "./model";

// Breaks that contain at least one note (a real error).
export function breakConflicts(chart: Chart): BreakPeriod[] {
    return chart.breaks.filter((b) =>
        chart.notes.some((n) => n.time <= b.end && noteEnd(n) >= b.start),
    );
}
