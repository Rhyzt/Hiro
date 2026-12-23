import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Chart } from "../core/model";
import { PlaybackClock } from "./playbackClock";
import {
    usePlayback,
    type UsePlaybackOptions,
    type UsePlaybackResult,
} from "./usePlayback";

const SONG_MS = 129000;

function setup(options: {
    durationMs: number;
    maxTime: number;
    sideMode?: "off" | "playtest";
}) {
    // Same limits as the real player: with no song its duration is 0
    const player = {
        playing: false,
        durationMs: options.durationMs,
        position: 0,
        timeMs() {
            return this.position;
        },
        seek(ms: number) {
            this.position = Math.min(Math.max(ms, 0), this.durationMs);
        },
        pause() {
            this.playing = false;
        },
    };
    const clock = new PlaybackClock(player);
    const runs: number[] = [];
    const chart = {
        keyCount: 4,
        timingPoints: [
            { time: 0, bpm: 120, meter: 4 },
            { time: 150000, bpm: 180, meter: 4 },
        ],
        svPoints: [],
        breaks: [],
        bookmarks: [194000],
        notes: [{ id: 1, type: "ln", lane: 0, time: 128000, release: 194000 }],
    } as unknown as Chart;

    let result: UsePlaybackResult | null = null;
    function Probe() {
        result = usePlayback({
            player,
            clicker: { reset() {} },
            metronome: { reset() {} },
            session: {},
            audioLoading: false,
            chart,
            settings: {},
            setSettings: () => {},
            clock,
            playing: false,
            setPlaying: () => {},
            duration: options.durationMs,
            divisor: 4,
            maxTime: options.maxTime,
            effectiveAudioOffset: 0,
            setSeekVersion: () => {},
            setPlaytestRun: (
                update: (prev: { startTimeMs: number; runId: number }) => {
                    startTimeMs: number;
                },
            ) => {
                runs.push(update({ startTimeMs: 0, runId: 0 }).startTimeMs);
            },
            edit: () => {},
            startPlaytest: () => {},
            showStageToast: () => {},
            refs: {
                sideModeRef: { current: options.sideMode ?? "off" },
                chartRef: { current: chart },
                clicksOnRef: { current: false },
                mapHitsoundsOnRef: { current: false },
                metronomeOnRef: { current: false },
                clickOffsetRef: { current: 0 },
                playtestPauseRef: { current: null },
            },
        } as unknown as UsePlaybackOptions);
        return null;
    }
    renderToString(createElement(Probe));
    return { playback: result!, clock, player, runs };
}

describe("editor position limits", () => {
    const withSong = { durationMs: SONG_MS, maxTime: SONG_MS };

    it("never leaves the song, whatever asks for the position", () => {
        const jumps: ((p: UsePlaybackResult) => void)[] = [
            (p) => p.seek(194000),
            (p) => p.seekAndPause(194000),
            (p) => p.jumpBookmark(1),
            (p) => p.jumpTimingPoint(1),
            (p) => p.seekToEnd(),
        ];
        for (const jump of jumps) {
            const { playback, clock, player } = setup(withSong);
            jump(playback);
            expect(clock.getSnapshot()).toBe(SONG_MS);
            expect(player.position).toBe(SONG_MS);
        }
    });

    it("never goes before the start", () => {
        const { playback, clock } = setup(withSong);
        playback.seek(-500);
        expect(clock.getSnapshot()).toBe(0);
    });

    it("starts a playtest inside the song too", () => {
        const { playback, clock, runs } = setup({
            ...withSong,
            sideMode: "playtest",
        });
        playback.seek(194000);
        playback.seekAndPause(194000);
        expect(runs).toEqual([SONG_MS, SONG_MS]);
        expect(clock.getSnapshot()).toBe(SONG_MS);
    });

    it("still moves over the notes while there is no song", () => {
        const { playback, clock } = setup({ durationMs: 0, maxTime: 199000 });
        playback.seek(194000);
        expect(clock.getSnapshot()).toBe(194000);
        playback.seek(500000);
        expect(clock.getSnapshot()).toBe(199000);
    });
});
