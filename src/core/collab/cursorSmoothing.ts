// Smooth movement of the other mappers' cursors between presence updates.
//
// Updates arrive about 30 times per second; drawn as they come, a cursor
// moves in visible steps. Each new position starts a straight glide from
// where the cursor is drawn now to the new one, lasting about as long as
// the time since the previous update, so the cursor moves at a steady speed
// and reaches each position when the next one usually arrives (about one
// update of extra delay). It works on chart time and lane units, not
// screen pixels, so this mapper's own scrolling is never smoothed.
//
// A cursor that just appeared, or a jump too large to glide (the other
// mapper scrolled far away), moves at once.

import type { ClientId, CollabCursor } from "./protocol";

// Bounds of one glide
export const SMOOTH_MIN_MS = 20;
export const SMOOTH_MAX_MS = 120;
// Jumps longer than this (in local px) move at once
export const SNAP_DISTANCE_PX = 400;

interface Track {
    fromTime: number;
    fromX: number;
    toTime: number;
    toX: number;
    startAt: number;
    durationMs: number;
    // When the latest target arrived
    targetAt: number;
}

function positionAt(track: Track, now: number): CollabCursor {
    if (track.durationMs <= 0 || now >= track.startAt + track.durationMs) {
        return { time: track.toTime, x: track.toX };
    }
    const k = Math.max(0, (now - track.startAt) / track.durationMs);
    return {
        time: track.fromTime + (track.toTime - track.fromTime) * k,
        x: track.fromX + (track.toX - track.fromX) * k,
    };
}

function snapped(cursor: CollabCursor, now: number): Track {
    return {
        fromTime: cursor.time,
        fromX: cursor.x,
        toTime: cursor.time,
        toX: cursor.x,
        startAt: now,
        durationMs: 0,
        targetAt: now,
    };
}

export class CursorSmoother {
    private readonly tracks = new Map<ClientId, Track>();

    // Where to draw each cursor at `now` (ms). `pxPerMs` and `laneWidth`
    // tell how far a jump is on this mapper's screen. Cursors missing from
    // `cursors` are forgotten (they show again without gliding).
    resolve<T extends CollabCursor & { clientId: ClientId }>(
        cursors: readonly T[],
        now: number,
        pxPerMs: number,
        laneWidth: number,
    ): T[] {
        if (this.tracks.size > 0) {
            for (const id of [...this.tracks.keys()]) {
                if (!cursors.some((c) => c.clientId === id)) {
                    this.tracks.delete(id);
                }
            }
        }
        return cursors.map((cursor) => {
            const track = this.tracks.get(cursor.clientId);
            if (track === undefined) {
                this.tracks.set(cursor.clientId, snapped(cursor, now));
                return cursor;
            }
            if (track.toTime !== cursor.time || track.toX !== cursor.x) {
                const from = positionAt(track, now);
                const dy = (cursor.time - from.time) * pxPerMs;
                const dx = (cursor.x - from.x) * laneWidth;
                if (Math.hypot(dx, dy) > SNAP_DISTANCE_PX) {
                    this.tracks.set(cursor.clientId, snapped(cursor, now));
                    return cursor;
                }
                const sincePrevious = now - track.targetAt;
                this.tracks.set(cursor.clientId, {
                    fromTime: from.time,
                    fromX: from.x,
                    toTime: cursor.time,
                    toX: cursor.x,
                    startAt: now,
                    durationMs: Math.min(
                        SMOOTH_MAX_MS,
                        Math.max(SMOOTH_MIN_MS, sincePrevious),
                    ),
                    targetAt: now,
                });
            }
            const current = this.tracks.get(cursor.clientId) as Track;
            if (now >= current.startAt + current.durationMs) return cursor;
            return { ...cursor, ...positionAt(current, now) };
        });
    }

    // Some cursor is still gliding: keep drawing frames
    isAnimating(now: number): boolean {
        for (const track of this.tracks.values()) {
            if (now < track.startAt + track.durationMs) return true;
        }
        return false;
    }

    clear(): void {
        this.tracks.clear();
    }
}
