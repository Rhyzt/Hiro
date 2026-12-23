import { describe, expect, it } from "vitest";
import { diffChart, validateOp } from "./collab/chartOps";
import { LoopbackSequencer } from "./collab/loopback";
import { TestClient, VirtualClock } from "./collab/testHarness";
import { buildExportPlan, type ExportTarget } from "./exportChart";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseQua, writeQua } from "./formats/qua";
import {
    convertSmChartToSsc,
    mergeChartIntoSsc,
    parseSmCharts,
    writeSm,
    writeSsc,
} from "./formats/sm";
import { commitChart, createEditorHistory, redo, undo } from "./history";
import { describeChartChange } from "./historyLabels";
import {
    applyPreviewToSiblings,
    formatPreviewPoint,
    listSiblingPreviewMaps,
    setChartPreviewLength,
    setChartPreviewTime,
} from "./mapPreview";
import { MemoryFs } from "./memoryFs";
import type { Chart } from "./model";
import { buildSiblingDifficultyChart } from "./newDifficulty";
import { scaleOsuChartForRate } from "./rateChart";
import { renderChartTemplate } from "./templateExport";

function osuText(preview: string | null, audio = "audio.mp3"): string {
    return [
        "osu file format v14",
        "",
        "[General]",
        `AudioFilename: ${audio}`,
        "AudioLeadIn: 0",
        ...(preview !== null ? [preview] : []),
        "Mode: 3",
        "",
        "[Metadata]",
        "Title:Song",
        "Artist:Artist",
        "Creator:Mapper",
        "Version:Hard",
        "Source:",
        "Tags:",
        "",
        "[Difficulty]",
        "CircleSize:4",
        "HPDrainRate:8",
        "OverallDifficulty:8",
        "",
        "[Events]",
        "",
        "[TimingPoints]",
        "0,500,4,1,0,100,1,0",
        "",
        "[HitObjects]",
        "64,192,1000,1,0,0:0:0:0:",
        "",
    ].join("\r\n");
}

function quaText(preview: string | null): string {
    return [
        "AudioFile: audio.mp3",
        ...(preview !== null ? [preview] : []),
        "Mode: Keys4",
        "Title: Song",
        "Artist: Artist",
        "Creator: Mapper",
        "DifficultyName: Hard",
        "TimingPoints:",
        "- StartTime: 0",
        "  Bpm: 120",
        "SliderVelocities: []",
        "HitObjects:",
        "- StartTime: 1000",
        "  Lane: 1",
        "  KeySounds: []",
        "",
    ].join("\n");
}

const SM_NOTES = "1000\n0000\n0000\n0000";

function smText(tags: readonly string[]): string {
    return [
        "#TITLE:Song;",
        "#ARTIST:Artist;",
        "#CREDIT:Mapper;",
        "#MUSIC:audio.mp3;",
        "// kept comment",
        ...tags,
        "#SELECTABLE:YES;",
        "#OFFSET:0.000;",
        "#BPMS:0.000=120.000;",
        "#NOTES:\n     dance-single:\n     :\n     Hard:\n     8:\n     0,0,0,0,0:",
        SM_NOTES,
        ";",
        "",
    ].join("\n");
}

function sscText(tags: readonly string[]): string {
    return [
        "#VERSION:0.83;",
        "#TITLE:Song;",
        "#ARTIST:Artist;",
        "#CREDIT:Mapper;",
        "#MUSIC:audio.mp3;",
        ...tags,
        "#OFFSET:0.000;",
        "#BPMS:0.000=120.000;",
        "#NOTEDATA:;",
        "#STEPSTYPE:dance-single;",
        "#DESCRIPTION:;",
        "#DIFFICULTY:Hard;",
        "#METER:8;",
        "#RADARVALUES:0,0,0,0,0;",
        "#NOTES:",
        SM_NOTES,
        ";",
        "",
    ].join("\n");
}

const parseSm = (text: string): Chart => parseSmCharts(text)[0].chart;

// One reader / writer per format, and a file with a preview (null: none)
const FORMATS = [
    {
        name: "osu",
        read: parseOsu,
        write: (c: Chart) => writeOsu(c),
        file: (ms: number | null) =>
            osuText(ms !== null ? `PreviewTime: ${ms}` : null),
    },
    {
        name: "qua",
        read: (t: string) => parseQua(t),
        write: writeQua,
        file: (ms: number | null) =>
            quaText(ms !== null ? `SongPreviewTime: ${ms}` : null),
    },
    {
        name: "sm",
        read: parseSm,
        write: (c: Chart) => writeSm(c),
        file: (ms: number | null) =>
            smText(ms !== null ? [`#SAMPLESTART:${ms / 1000};`] : []),
    },
    {
        name: "ssc",
        read: parseSm,
        write: (c: Chart) => writeSsc(c),
        file: (ms: number | null) =>
            sscText(ms !== null ? [`#SAMPLESTART:${ms / 1000};`] : []),
    },
] as const;

describe.each(FORMATS)("preview point in .$name", ({ read, write, file }) => {
    it("reads the value, 0 and no preview", () => {
        expect(read(file(12345)).previewTimeMs).toBe(12345);
        expect(read(file(0)).previewTimeMs).toBe(0);
        expect("previewTimeMs" in read(file(null))).toBe(false);
    });

    it("round trips a change, a new value, 0 and the removal", () => {
        const withPreview = read(file(12345));
        const without = read(file(null));
        for (const base of [withPreview, without]) {
            for (const ms of [67890, 0]) {
                const edited = setChartPreviewTime(base, ms);
                expect(read(write(edited)).previewTimeMs).toBe(ms);
            }
        }
        const removed = setChartPreviewTime(withPreview, undefined);
        expect(read(write(removed)).previewTimeMs).toBeUndefined();
    });

    it("changes nothing else in the file", () => {
        const before = write(read(file(12345))).split(/\r?\n/);
        const after = write(
            setChartPreviewTime(read(file(12345)), 67890),
        ).split(/\r?\n/);
        expect(after).toHaveLength(before.length);
        expect(after.filter((line, i) => line !== before[i])).toHaveLength(1);
    });
});

describe("preview point text kept in place", () => {
    it("keeps an untouched PreviewTime line and adds none", () => {
        for (const line of ["PreviewTime:12345", "PreviewTime: -1"]) {
            expect(writeOsu(parseOsu(osuText(line)))).toContain(`${line}\r\n`);
        }
        expect(writeOsu(parseOsu(osuText(null)))).not.toContain("PreviewTime");
    });

    it("writes -1 when the .osu preview is removed", () => {
        const removed = setChartPreviewTime(
            parseOsu(osuText("PreviewTime: 12345")),
            undefined,
        );
        expect(writeOsu(removed)).toContain("PreviewTime: -1\r\n");
    });

    it("keeps StepMania tags that still mean the same", () => {
        const text = smText([
            "#SAMPLESTART:12.345000;",
            "#SAMPLELENGTH:15.500000;",
        ]);
        const chart = parseSm(text);
        expect(chart.previewLengthMs).toBe(15500);
        const saved = writeSm(chart);
        expect(saved).toContain("#SAMPLESTART:12.345000;");
        expect(saved).toContain("#SAMPLELENGTH:15.500000;");

        const unset = smText(["#SAMPLESTART:-1.000;", "#SAMPLELENGTH:0.000;"]);
        const unsetChart = parseSm(unset);
        expect(unsetChart.previewTimeMs).toBeUndefined();
        expect(unsetChart.previewLengthMs).toBeUndefined();
        expect(writeSm(unsetChart)).toContain("#SAMPLESTART:-1.000;");
        expect(writeSm(unsetChart)).toContain("#SAMPLELENGTH:0.000;");
    });

    it("deletes only the tag of the removed StepMania value", () => {
        const chart = parseSm(
            smText(["#SAMPLESTART:12.345;", "#SAMPLELENGTH:15.000;"]),
        );
        const saved = writeSm(setChartPreviewTime(chart, undefined));
        expect(saved).not.toContain("SAMPLESTART");
        expect(saved).toContain("#SAMPLELENGTH:15.000;");
        expect(saved).toContain("// kept comment");
        expect(saved).toContain("#SELECTABLE:YES;");
        expect(writeSm(setChartPreviewLength(chart, 0))).not.toContain(
            "SAMPLELENGTH",
        );
    });
});

describe("setters", () => {
    const chart = parseOsu(osuText("PreviewTime: 12345"));

    it("returns the same chart when nothing changes", () => {
        expect(setChartPreviewTime(chart, 12345.2)).toBe(chart);
        expect(setChartPreviewTime(chart, NaN)).toBe(chart);
        expect(setChartPreviewLength(chart, 0)).toBe(chart);
        const none = setChartPreviewTime(chart, undefined);
        expect(setChartPreviewTime(none, undefined)).toBe(none);
    });

    it("rounds and clamps", () => {
        expect(setChartPreviewTime(chart, -50).previewTimeMs).toBe(0);
        expect(setChartPreviewTime(chart, 99.6).previewTimeMs).toBe(100);
    });

    it("formats the point", () => {
        expect(formatPreviewPoint(83456)).toBe("01:23.456");
    });
});

describe("preview point in the other tools", () => {
    const edited = setChartPreviewTime(
        parseOsu(osuText("PreviewTime: 12345")),
        30000,
    );
    const options = {
        includeAudio: false,
        includeBackground: false,
        includeHitsounds: false,
    };

    it("undoes and redoes", () => {
        const start = parseOsu(osuText("PreviewTime: 12345"));
        let h = createEditorHistory(start);
        h = commitChart(h, setChartPreviewTime(start, undefined));
        expect(h.present.chart.previewTimeMs).toBeUndefined();
        h = undo(h);
        expect(h.present.chart.previewTimeMs).toBe(12345);
        h = redo(h);
        expect(h.present.chart.previewTimeMs).toBeUndefined();
        expect(describeChartChange(start, edited)).toBe("Edit preview point");
    });

    it("scales with a rate, also when it was edited or removed", () => {
        const rate = scaleOsuChartForRate(edited, 1.25, "rate.mp3");
        expect(writeOsu(rate)).toContain("PreviewTime: 24000");
        const removed = setChartPreviewTime(edited, undefined);
        const none = scaleOsuChartForRate(removed, 1.25, "rate.mp3");
        expect(parseOsu(writeOsu(none)).previewTimeMs).toBeUndefined();
    });

    it("goes to every export format and ignores the export offset", () => {
        const sources: Chart[] = FORMATS.map(({ read, file }) =>
            setChartPreviewTime(read(file(12345)), 30000),
        );
        const targets: [ExportTarget, (t: string) => Chart][] = [
            ["osu", parseOsu],
            ["qua", (t) => parseQua(t)],
            ["sm", parseSm],
            ["ssc", parseSm],
        ];
        for (const source of sources) {
            for (const [target, read] of targets) {
                const plan = buildExportPlan([source], {
                    ...options,
                    target,
                    offsetMs: 500,
                });
                expect(read(plan.chartFiles[0].content).previewTimeMs).toBe(
                    30000,
                );
            }
        }
    });

    it("keeps the length in StepMania exports", () => {
        const source = setChartPreviewLength(parseSm(smText([])), 20000);
        for (const target of ["sm", "ssc"] as const) {
            const plan = buildExportPlan([source], { ...options, target });
            expect(plan.chartFiles[0].content).toContain(
                "#SAMPLELENGTH:20.000;",
            );
        }
    });

    it("is copied to a new difficulty of every format", () => {
        for (const { read, file, write } of FORMATS) {
            const sibling = buildSiblingDifficultyChart(
                setChartPreviewTime(read(file(12345)), 30000),
                {
                    diffName: "New",
                    mapper: "Mapper",
                    keyCount: 4,
                    hp: 8,
                    od: 8,
                    smDifficultySlot: "Challenge",
                    smMeter: 10,
                    inheritTiming: false,
                    includeSvs: false,
                    includeNotes: false,
                    initialBpm: 150,
                    initialMeter: 4,
                },
            );
            expect(sibling.previewTimeMs).toBe(30000);
            if (sibling.original?.format !== "sm") {
                expect(write(sibling)).toMatch(/30000|30\.000/);
            }
        }
    });

    it("survives the .sm to .ssc conversion and merge", () => {
        const sm = parseSm(
            smText(["#SAMPLESTART:10.000;", "#SAMPLELENGTH:15.000;"]),
        );
        const converted = convertSmChartToSsc(setChartPreviewTime(sm, 30000));
        const back = parseSm(writeSsc(converted));
        expect(back.previewTimeMs).toBe(30000);
        expect(back.previewLengthMs).toBe(15000);

        const existing = sscText([
            "#SAMPLESTART:50.000;",
            "#SAMPLELENGTH:20.000;",
        ]);
        const merged = parseSm(
            writeSsc(mergeChartIntoSsc(existing, converted).chart),
        );
        expect(merged.previewTimeMs).toBe(30000);
        // A .sm without a preview leaves the one of the .ssc alone
        const plain = convertSmChartToSsc(parseSm(smText([])));
        const kept = writeSsc(mergeChartIntoSsc(existing, plain).chart);
        expect(kept).toContain("#SAMPLESTART:50.000;");
        expect(kept).toContain("#SAMPLELENGTH:20.000;");
    });

    it("fills the template tokens", () => {
        const template =
            "{{#previewTime}}{{previewTime}}|{{previewTimeSec}}{{/previewTime}}{{^previewTime}}none{{/previewTime}}";
        const render = (c: Chart) => renderChartTemplate(c, template, 500).output;
        expect(render(edited)).toBe("30000|30.000");
        expect(render(setChartPreviewTime(edited, 0))).toBe("0|0.000");
        expect(render(setChartPreviewTime(edited, undefined))).toBe("none");
    });
});

describe("preview point in collab", () => {
    it("syncs a guest's change and removal, and undoes it", () => {
        const clock = new VirtualClock();
        const sequencer = new LoopbackSequencer(
            parseSm(smText(["#SAMPLESTART:10.000;"])),
            { latencyMs: 20, schedule: clock.schedule },
        );
        const host = new TestClient(sequencer);
        const guest = new TestClient(sequencer);

        guest.edit((c) =>
            setChartPreviewLength(setChartPreviewTime(c, 30000), 20000),
        );
        clock.flush();
        expect(host.view.previewTimeMs).toBe(30000);
        expect(host.view.previewLengthMs).toBe(20000);
        // The host owns the file: what it saves has the guest's value
        expect(writeSm(host.view)).toContain("#SAMPLESTART:30.000;");

        guest.edit((c) => setChartPreviewTime(c, undefined));
        clock.flush();
        expect(host.view.previewTimeMs).toBeUndefined();
        expect(writeSm(host.view)).not.toContain("SAMPLESTART");

        guest.undo();
        clock.flush();
        expect(host.view.previewTimeMs).toBe(30000);
        expect(guest.view.previewTimeMs).toBe(30000);
    });

    it("sends one field op and rejects bad values", () => {
        const base = parseOsu(osuText("PreviewTime: 12345"));
        expect(diffChart(base, setChartPreviewTime(base, 5))).toEqual([
            { kind: "setField", key: "previewTimeMs", value: 5 },
        ]);
        const guest = { fromHost: false };
        const op = (key: string, value: unknown) =>
            validateOp({ kind: "setField", key, value }, guest);
        expect(op("previewTimeMs", 0)).toBe(true);
        expect(op("previewTimeMs", undefined)).toBe(true);
        expect(op("previewTimeMs", -1)).toBe(false);
        expect(op("previewTimeMs", "5")).toBe(false);
        expect(op("previewLengthMs", 0)).toBe(false);
        expect(op("previewLengthMs", 12000)).toBe(true);
    });
});

describe("apply preview to siblings", () => {
    const now = new Date(2026, 11, 23, 12, 0, 0);

    function setFs(): MemoryFs {
        const fs = new MemoryFs();
        fs.files.set("/set/open.osu", osuText("PreviewTime: 30000"));
        fs.files.set("/set/old.osu", osuText("PreviewTime: 100"));
        fs.files.set("/set/same.osu", osuText("PreviewTime: 30000"));
        fs.files.set(
            "/set/rate.osu",
            osuText("PreviewTime: 100", "audio_1.1x.mp3"),
        );
        fs.files.set(
            "/set/std.osu",
            osuText("PreviewTime: 100").replace("Mode: 3", "Mode: 0"),
        );
        return fs;
    }

    const target = (name: string) => ({
        mapPath: `/set/${name}`,
        backupDir: `/backups/${name}`,
    });

    it("lists only the mania difficulties with the same audio file", async () => {
        const siblings = await listSiblingPreviewMaps(
            setFs(),
            "/set/open.osu",
            "osu",
            "Audio.mp3",
        );
        expect(siblings).toEqual(["/set/old.osu", "/set/same.osu"]);
    });

    it("updates what differs and keeps a backup", async () => {
        const fs = setFs();
        const before = fs.files.get("/set/old.osu");
        const res = await applyPreviewToSiblings(
            fs,
            [target("old.osu"), target("same.osu")],
            30000,
            now,
        );
        expect(res).toEqual({
            updatedPaths: ["/set/old.osu"],
            unchangedCount: 1,
            errors: [],
        });
        expect(fs.files.get("/set/old.osu")).toContain("PreviewTime: 30000");
        const backups = [...fs.files].filter(([p]) =>
            p.startsWith("/backups/old.osu/"),
        );
        expect(backups.length).toBeGreaterThan(0);
        expect(backups.every(([, text]) => text === before)).toBe(true);
    });

    it("removes the preview when the open map has none", async () => {
        const fs = setFs();
        await applyPreviewToSiblings(fs, [target("old.osu")], undefined, now);
        expect(fs.files.get("/set/old.osu")).toContain("PreviewTime: -1");
    });
});
