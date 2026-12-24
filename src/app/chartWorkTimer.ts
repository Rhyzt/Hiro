import { remapChartIndexKey, shiftChartIndexKeys } from "../core/mapData";
import {
    addUsage,
    addWorkTime,
    copyWorkTimeKey,
    countableWorkMs,
    renameWorkTimeKey,
    resetWorkTimeKey,
    WORK_IDLE_LIMIT_MS,
    type UsageTotals,
    type WorkTimeStore,
} from "../core/workTimer";
import { addMapDataFlushHook } from "../platform/mapDataStore";
import {
    loadSavedUsageTotals,
    loadSavedWorkTimeStore,
    saveUsageTotalsToStorage,
    saveWorkTimeStoreToStorage,
} from "./storage";

const TICK_MS = 1000;
const PERSIST_EVERY_MS = 15000;
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel"];

export interface WorkTimerSnapshot {
    key: string | null;
    totalMs: number;
    sessionMs: number;
    counting: boolean;
    // Editor open on a chart with no input for WORK_IDLE_LIMIT_MS and paused
    // (window focus does not matter, unlike `counting`)
    idle: boolean;
    // No input for WORK_IDLE_LIMIT_MS and paused, on any screen (collab: AFK)
    away: boolean;
}

// Tracks active editing time per difficulty outside React state, so the
// one-second tick never re-renders the whole App; only subscribers update.
export class ChartWorkTimer {
    private store: WorkTimeStore = loadSavedWorkTimeStore();
    private key: string | null = null;
    private active = false;
    private playing = false;
    private lastActivityMs = Date.now();
    private lastTickMs = Date.now();
    private lastPersistMs = Date.now();
    private sessionMs = 0;
    private counting = false;
    private idle = false;
    private away = false;
    private dirty = false;
    private timer: number | null = null;
    private removeFlushHook: (() => void) | null = null;
    private listeners = new Set<() => void>();
    // App-wide totals ("in Hiro" on any screen, and editing), with their own
    // listeners so the per-difficulty pill does not re-render every second
    private usage: UsageTotals = loadSavedUsageTotals();
    private usageDirty = false;
    private usageListeners = new Set<() => void>();

    private readonly onActivity = () => {
        this.lastActivityMs = Date.now();
    };
    private readonly onHide = () => this.flush();

    start(): void {
        if (this.timer !== null) return;
        this.lastTickMs = Date.now();
        this.timer = window.setInterval(() => this.tick(), TICK_MS);
        for (const ev of ACTIVITY_EVENTS) {
            window.addEventListener(ev, this.onActivity, { passive: true });
        }
        window.addEventListener("pagehide", this.onHide);
        window.addEventListener("beforeunload", this.onHide);
        // The map data file is written asynchronously: closing the window
        // flushes it, and this adds the time not persisted yet
        this.removeFlushHook = addMapDataFlushHook(() => {
            this.tick();
            this.flush();
        });
    }

    stop(): void {
        if (this.timer !== null) window.clearInterval(this.timer);
        this.timer = null;
        this.removeFlushHook?.();
        this.removeFlushHook = null;
        for (const ev of ACTIVITY_EVENTS) {
            window.removeEventListener(ev, this.onActivity);
        }
        window.removeEventListener("pagehide", this.onHide);
        window.removeEventListener("beforeunload", this.onHide);
        this.flush();
    }

    // Chart being edited (null when none) and whether the editor is showing
    setTarget(key: string | null, active: boolean): void {
        if (key !== this.key) {
            this.tick();
            this.flush();
            this.key = key;
            this.sessionMs = 0;
            this.lastActivityMs = Date.now();
            this.emit();
        } else if (active !== this.active) {
            this.tick();
            if (!active) this.flush();
        }
        this.active = active;
        if (active) this.lastActivityMs = Date.now();
    }

    setPlaying(playing: boolean): void {
        this.playing = playing;
    }

    renameKey(fromKey: string, toKey: string): void {
        this.store = renameWorkTimeKey(this.store, fromKey, toKey);
        if (this.key === fromKey) this.key = toKey;
        this.dirty = true;
        this.flush();
        this.emit();
    }

    // The chart `toKey` was made from `fromKey`, which keeps its own time
    copyKey(fromKey: string, toKey: string): void {
        this.tick();
        const next = copyWorkTimeKey(this.store, fromKey, toKey);
        if (next === this.store) return;
        this.store = next;
        this.dirty = true;
        this.flush();
        this.emit();
    }

    // Chart `removedIndex` was cut out of the multi-chart file `mapPath`
    shiftAfterChartRemoval(mapPath: string, removedIndex: number): void {
        this.tick();
        const next = shiftChartIndexKeys(this.store, mapPath, removedIndex);
        if (this.key !== null) {
            this.key = remapChartIndexKey(this.key, mapPath, removedIndex);
        }
        if (next === this.store) return;
        this.store = next;
        this.dirty = true;
        this.flush();
        this.emit();
    }

    resetCurrent(): void {
        if (!this.key) return;
        this.store = resetWorkTimeKey(this.store, this.key);
        this.sessionMs = 0;
        this.dirty = true;
        this.flush();
        this.emit();
    }

    snapshot(): WorkTimerSnapshot {
        return {
            key: this.key,
            totalMs: this.key ? (this.store[this.key] ?? 0) : 0,
            sessionMs: this.sessionMs,
            counting: this.counting,
            idle: this.idle,
            away: this.away,
        };
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    // Same object until the totals change
    usageSnapshot(): UsageTotals {
        return this.usage;
    }

    subscribeUsage(listener: () => void): () => void {
        this.usageListeners.add(listener);
        return () => this.usageListeners.delete(listener);
    }

    private tick(): void {
        const now = Date.now();
        const prev = this.lastTickMs;
        this.lastTickMs = now;
        const focused =
            document.visibilityState === "visible" && document.hasFocus();
        const gained =
            this.key === null
                ? 0
                : countableWorkMs(
                      {
                          active: this.active && focused,
                          playing: this.playing,
                          lastActivityMs: this.lastActivityMs,
                      },
                      prev,
                      now,
                  );
        const counting = gained > 0;
        const away =
            !this.playing && now - this.lastActivityMs >= WORK_IDLE_LIMIT_MS;
        const idle = this.key !== null && this.active && away;
        if (gained > 0 && this.key) {
            this.store = addWorkTime(this.store, this.key, gained);
            this.sessionMs += gained;
            this.dirty = true;
        }
        // Time in Hiro: any screen, same focus and idle rules
        const appGained = countableWorkMs(
            {
                active: focused,
                playing: this.playing,
                lastActivityMs: this.lastActivityMs,
            },
            prev,
            now,
        );
        const editingGained = this.key ? gained : 0;
        const nextUsage = addUsage(this.usage, appGained, editingGained);
        if (nextUsage !== this.usage) {
            this.usage = nextUsage;
            this.usageDirty = true;
            for (const listener of this.usageListeners) listener();
        }
        if (now - this.lastPersistMs >= PERSIST_EVERY_MS) this.flush();
        if (
            gained > 0 ||
            counting !== this.counting ||
            idle !== this.idle ||
            away !== this.away
        ) {
            this.counting = counting;
            this.idle = idle;
            this.away = away;
            this.emit();
        }
    }

    private flush(): void {
        this.lastPersistMs = Date.now();
        if (this.usageDirty) {
            this.usageDirty = false;
            saveUsageTotalsToStorage(this.usage);
        }
        if (!this.dirty) return;
        this.dirty = false;
        saveWorkTimeStoreToStorage(this.store);
    }

    private emit(): void {
        for (const listener of this.listeners) listener();
    }
}
