import { useEffect, useRef, useState} from "react";
import type { Chart } from "../core/model";
import { drawField, type FieldView } from "../render/field";
import { fieldLeft, xToLane, yToTime } from "../core/view";
import { snapTime } from "../core/timing";

const WIDTH = 600;
const HEIGHT = 700;
const LAYOUT = { pxPerMs: 0.5, laneWidth: 70, hitY: 600, noteHeight: 20 };

type Ghost = FieldView["ghost"];
type MouseEv = React.MouseEvent<HTMLCanvasElement>;

interface FieldProps {
    chart: Chart;
    currentTime: number;
    snapDivisor: number;
    onPlace: (lane: number, start: number, end: number) => void;
    onRemove: (lane: number, time: number, halfMs: number) => void;
    onScroll: (direction: 1 | -1) => void;
}

// Ghost covering the range between two snapped times, in any order.
// If both are the same time, it is a plain single-note ghost.
function rangeGhost(lane: number, a: number, b: number): Ghost {
    const time = Math.min(a, b);
    const release = Math.max(a, b);
    return { lane, time, release: release === time ? undefined : release };
}

export function Field({
    chart,
    currentTime,
    snapDivisor,
    onPlace,
    onRemove,
    onScroll,
}: FieldProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    // Where the left button was pressed (null when not dragging)
    const dragRef = useRef<{ lane: number; time: number } | null>(null);
    const [ghost, setGhost] = useState<Ghost>(undefined);

    useEffect(() => {
        const ctx = canvasRef.current?.getContext("2d");
        if (!ctx) return;
        drawField(
            ctx,
            chart,
            { ...LAYOUT, currentTime, ghost, snapDivisor },
            WIDTH,
            HEIGHT,
        );
    }, [chart, currentTime, ghost, snapDivisor]);

        // The wheel moves one snap step per notch. It needs a native listener
    // (not React's onWheel) so that we can stop the page from scrolling.
    const scrollRef = useRef(onScroll);
    scrollRef.current = onScroll;
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let accumulated = 0;
        function onWheel(e: WheelEvent) {
            e.preventDefault();
            accumulated += e.deltaY;
            // A mouse notch is about 100; a trackpad sends many small values
            while (Math.abs(accumulated) >= 100) {
                // wheel up (negative deltaY) = forward in time
                scrollRef.current(accumulated < 0 ? 1 : -1);
                accumulated -= Math.sign(accumulated) * 100;
            }
        }
        canvas.addEventListener("wheel", onWheel, { passive: false });
        return () => canvas.removeEventListener("wheel", onWheel);
    }, []);

    // Unsnapped time under the mouse (ms)
    function timeAt(e: MouseEv): number {
        const rect = e.currentTarget.getBoundingClientRect();
        return yToTime(
            e.clientY - rect.top,
            currentTime,
            LAYOUT.pxPerMs,
            LAYOUT.hitY,
        );
    }

    function snappedTimeAt(e: MouseEv): number {
        return snapTime(chart.timingPoints, timeAt(e), snapDivisor);
    }

    // Lane under the mouse, or -1 if outside the field
    function laneAt(e: MouseEv): number {
        const rect = e.currentTarget.getBoundingClientRect();
        const x0 = fieldLeft(WIDTH, chart.keyCount, LAYOUT.laneWidth);
        return xToLane(
            e.clientX - rect.left,
            x0,
            LAYOUT.laneWidth,
            chart.keyCount,
        );
    }

    function handleMouseDown(e: MouseEv) {
        if (e.button !== 0) return; // left button only
        const lane = laneAt(e);
        if (lane === -1) return;
        dragRef.current = { lane, time: snappedTimeAt(e) };
    }

    function handleMouseMove(e: MouseEv) {
        const drag = dragRef.current;
        if (drag) {
            // Dragging: the lane stays fixed, only the end time follows the mouse
            setGhost(rangeGhost(drag.lane, drag.time, snappedTimeAt(e)));
            return;
        }
        const lane = laneAt(e);
        setGhost(lane === -1 ? undefined : { lane, time: snappedTimeAt(e) });
    }

    function handleMouseUp(e: MouseEv) {
        if (e.button !== 0) return;
        const drag = dragRef.current;
        dragRef.current = null;
        if (!drag) return;

        const t = snappedTimeAt(e);
        // Dragging down or up gives the same result: earliest time first
        onPlace(drag.lane, Math.min(drag.time, t), Math.max(drag.time, t));
        setGhost({ lane: drag.lane, time: t });
    }

    function handleContextMenu(e: MouseEv) {
        e.preventDefault(); // hide the browser's own right-click menu
        const lane = laneAt(e);
        if (lane === -1) return;
        const halfMs = LAYOUT.noteHeight / 2 / LAYOUT.pxPerMs;
        onRemove(lane, timeAt(e), halfMs);
    }

    return (
        <canvas
            ref={canvasRef}
            width={WIDTH}
            height={HEIGHT}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => {
                dragRef.current = null; // cancel an unfinished drag
                setGhost(undefined);
            }}
            onContextMenu={handleContextMenu}
        />
    );
}
