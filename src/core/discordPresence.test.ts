import { describe, expect, it } from "vitest";
import {
    buildDiscordPresence,
    fitPresenceText,
    type DiscordPresenceInput,
    type PresenceMapInfo,
} from "./discordPresence";

const MAP: PresenceMapInfo = {
    artist: "Camellia",
    title: "Exit This Earth's Atomosphere",
    diffName: "Insane",
    keyCount: 7,
    format: "osu",
};

function input(
    patch: Partial<DiscordPresenceInput> = {},
): DiscordPresenceInput {
    return {
        enabled: true,
        view: "editor",
        sideMode: "none",
        map: MAP,
        idle: false,
        showMapDetails: true,
        appVersion: "0.1.0",
        startTimestampMs: 1_765_000_000_000,
        ...patch,
    };
}

describe("buildDiscordPresence in a collab session", () => {
    const collab = {
        partyId: "p1",
        size: 6,
        maxSize: 10,
        others: ["Ana", "Bo", "Cy", "Di", "Ed"],
    };

    it("shows the party and only says Collab by default", () => {
        const payload = buildDiscordPresence(input({ collab }));
        expect(payload?.state).toBe("[Insane] · 7K · osu!mania · Collab");
        expect(payload?.partyId).toBe("p1");
        expect(payload?.partySize).toEqual([6, 10]);
        // Private mode keeps names out too
        expect(
            buildDiscordPresence(input({ collab, showMapDetails: false }))?.state,
        ).toBe("7K · osu!mania · Collab");
    });

    it("names the other mappers when allowed", () => {
        expect(
            buildDiscordPresence(input({ collab, showCollabUsers: true }))?.state,
        ).toBe("[Insane] · 7K · osu!mania · Collab with Ana, Bo, Cy +2");
    });

    it("keeps the party outside the editor", () => {
        const home = buildDiscordPresence(input({ collab, view: "home" }));
        expect(home?.state).toBeUndefined();
        expect(home?.partySize).toEqual([6, 10]);
    });
});

describe("buildDiscordPresence", () => {
    it("returns null when disabled", () => {
        expect(buildDiscordPresence(input({ enabled: false }))).toBeNull();
    });

    it("describes the home and library screens", () => {
        expect(buildDiscordPresence(input({ view: "home" }))).toEqual({
            details: "In Home Screen",
            largeText: "Hiro v0.1.0",
            startTimestampMs: 1_765_000_000_000,
        });
        expect(
            buildDiscordPresence(input({ view: "library", map: null }))
                ?.details,
        ).toBe("Browsing the library");
    });

    it("shows the map, difficulty, keymode and format while editing", () => {
        expect(buildDiscordPresence(input())).toMatchObject({
            details: "Editing: Camellia - Exit This Earth's Atomosphere",
            state: "[Insane] · 7K · osu!mania",
        });
        expect(
            buildDiscordPresence(
                input({ map: { ...MAP, format: "ssc", keyCount: 4 } }),
            )?.state,
        ).toBe("[Insane] · 4K · StepMania");
    });

    it("shows playtesting without the format", () => {
        expect(
            buildDiscordPresence(input({ sideMode: "playtest" })),
        ).toMatchObject({
            details: "Playtesting: Camellia - Exit This Earth's Atomosphere",
            state: "[Insane] · 7K",
        });
    });

    it("hides the title and difficulty in private mode", () => {
        expect(
            buildDiscordPresence(
                input({
                    showMapDetails: false,
                    map: { ...MAP, format: "qua" },
                }),
            ),
        ).toMatchObject({
            details: "Editing a map",
            state: "7K · Quaver",
        });
    });

    it("tags idle editing but keeps the map", () => {
        expect(buildDiscordPresence(input({ idle: true }))).toMatchObject({
            details: "Editing: Camellia - Exit This Earth's Atomosphere",
            state: "Idle · [Insane] · 7K · osu!mania",
        });
        expect(
            buildDiscordPresence(input({ idle: true, showMapDetails: false }))
                ?.state,
        ).toBe("Idle · 7K · osu!mania");
        expect(
            buildDiscordPresence(input({ idle: true, sideMode: "playtest" }))
                ?.state,
        ).toBe("[Insane] · 7K");
    });

    it("handles empty metadata and a missing session", () => {
        expect(
            buildDiscordPresence(
                input({
                    map: { ...MAP, artist: " ", title: "", diffName: "" },
                }),
            ),
        ).toMatchObject({
            details: "Editing: Untitled map",
            state: "7K · osu!mania",
        });
        expect(buildDiscordPresence(input({ map: null }))?.details).toBe(
            "In the editor",
        );
    });

    it("omits the timestamp and version when unknown", () => {
        const payload = buildDiscordPresence(
            input({ startTimestampMs: null, appVersion: null }),
        );
        expect(payload?.largeText).toBe("Hiro");
        expect(payload).not.toHaveProperty("startTimestampMs");
    });
});

describe("fitPresenceText", () => {
    it("collapses whitespace and pads too short text with the fallback", () => {
        expect(fitPresenceText("  a \n  b ", "x")).toBe("a b");
        expect(fitPresenceText("a", "Fallback")).toBe("Fallback");
    });

    it("truncates to 128 UTF-16 units without splitting emoji", () => {
        const long = "🎵".repeat(100);
        const out = fitPresenceText(long, "x");
        expect(out.length).toBeLessThanOrEqual(128);
        expect(out.endsWith("…")).toBe(true);
        // Every emoji kept whole: no lone surrogates
        expect(out.slice(0, -1)).toBe("🎵".repeat((out.length - 1) / 2));
    });

    it("keeps Japanese titles within the limit", () => {
        const out = fitPresenceText("夜".repeat(200), "x");
        expect(out.length).toBe(128);
        expect(out.endsWith("…")).toBe(true);
    });
});
