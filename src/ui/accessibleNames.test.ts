import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "../core/settings";
import { MapPanel } from "./MapPanel";
import { NumberField } from "./NumberField";
import { OptionsModal, type OptionsTab } from "./OptionsModal";
import { WaveformSection } from "./WaveformSection";

interface Field {
    tag: string;
    name: string;
    valueText: string | undefined;
}

function attr(tag: string, name: string): string | undefined {
    return tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
}

// Sliders and number fields of the markup with the name a screen reader
// gets. Fails on a repeated id or on a name that points to a missing one.
function namedFields(element: ReactElement): Field[] {
    const html = renderToString(element);
    const ids = [...html.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);

    const textOf = (id: string): string => {
        const text = html.match(
            new RegExp(`<span[^>]* id="${id}"[^>]*>(.*?)</span>`),
        )?.[1];
        expect(text, `no text with id ${id}`).toBeDefined();
        return (text ?? "").replace(/<!-- -->/g, "");
    };
    for (const m of html.matchAll(/ aria-labelledby="([^"]*)"/g)) {
        for (const id of m[1].split(" ")) expect(textOf(id)).not.toBe("");
    }

    return [...html.matchAll(/<input[^>]*type="(?:range|number)"[^>]*>/g)].map(
        ([tag]) => ({
            tag,
            name:
                attr(tag, "aria-labelledby")?.split(" ").map(textOf).join(" ") ??
                attr(tag, "aria-label") ??
                "",
            valueText: attr(tag, "aria-valuetext"),
        }),
    );
}

const noop = () => {};

function options(initialTab: OptionsTab, settings: Partial<Settings> = {}) {
    const props: ComponentProps<typeof OptionsModal> = {
        settings: { ...DEFAULT_SETTINGS, ...settings },
        libraries: [],
        libraryMaps: [],
        editableLibraries: [],
        defaultTargetLibraryId: null,
        skins: [],
        scanning: false,
        scanProgress: null,
        scanError: null,
        refreshNotice: null,
        initialTab,
        activeKeyCount: 7,
        defaultHitsound: {
            enabled: false,
            fileName: null,
            busy: false,
            error: null,
            onChoose: noop,
            onPreview: noop,
            onReset: noop,
        } as ComponentProps<typeof OptionsModal>["defaultHitsound"],
        collabActive: false,
        riceOnLnSupported: true,
        onChange: noop,
        onToggleClicks: noop,
        onToggleMetronome: noop,
        onChangeLibraryAudioOffset: noop,
        onToggleHideLazerStableLinks: noop,
        onChangeDefaultTargetLibrary: noop,
        onAddLibrary: noop,
        onRescanLibraries: noop,
        onRescanLibrary: noop,
        onRemoveLibrary: noop,
        onOpenLibraryFolder: noop,
        onOpenSkins: noop,
        onCheckForUpdates: noop,
        onClose: noop,
    };
    return createElement(OptionsModal, props);
}

function waveform(
    settings: Partial<Settings>,
    filter: ComponentProps<typeof WaveformSection>["filter"],
) {
    return createElement(WaveformSection, {
        settings: { ...DEFAULT_SETTINGS, ...settings },
        filter,
        auditionFilter: false,
        onChangeSetting: noop,
        onChangeFilter: noop,
        onToggleAudition: noop,
    });
}

const unnamed = (fields: Field[]) =>
    fields.filter((f) => f.name.trim() === "").map((f) => f.tag);

describe("names of sliders and number fields", () => {
    // Options → Audio asks the WebView whether it can choose an output device
    beforeAll(() => vi.stubGlobal("AudioContext", class {}));
    afterAll(() => vi.unstubAllGlobals());

    it.each<OptionsTab>([
        "general",
        "collab",
        "library",
        "audio",
        "editor",
        "appearance",
        "controls",
    ])("names every field of Options → %s", (tab) => {
        const fields = namedFields(options(tab, { fastScrollOnPlay: true }));
        expect(unnamed(fields)).toEqual([]);
    });

    it("reads the volumes of Options → Audio as percentages", () => {
        const fields = namedFields(options("audio", { masterVolume: 0.5 }));
        const master = fields.find((f) => f.name === "Master volume");
        expect(master?.valueText).toBe("50%");
        const offset = fields.find((f) => f.name === "Click offset");
        expect(offset?.valueText).toMatch(/ ms$/);
    });

    it("reads frequencies, not slider positions, in Audio Visual", () => {
        const wave = namedFields(
            waveform(
                { audioVisualMode: "waveform" },
                { mode: "bpf", freqHz: 200, q: 1 },
            ),
        );
        expect(unnamed(wave)).toEqual([]);
        expect(wave.find((f) => f.name === "Cutoff")?.valueText).toMatch(/Hz$/);

        const spec = namedFields(
            waveform(
                { audioVisualMode: "spectrogram" },
                { mode: "off", freqHz: 200, q: 1 },
            ),
        );
        expect(unnamed(spec)).toEqual([]);
        expect(spec).toHaveLength(5);
        expect(
            spec.find((f) => f.name === "Min freq (left)")?.valueText,
        ).toMatch(/Hz$/);
    });

    it("names HP and OD in the Map panel", () => {
        const props = {
            view: "meta",
            metadata: {
                title: "",
                artist: "",
                mapper: "",
                diffName: "",
                source: "",
                tags: [],
            },
            difficulty: { hp: 8, od: 8 },
            keyCount: 7,
            chartFormat: "osu",
            breaks: [],
            breakConflictIndices: new Set<number>(),
            sections: [],
        } as unknown as ComponentProps<typeof MapPanel>;
        const fields = namedFields(createElement(MapPanel, props));
        expect(fields.map((f) => f.name)).toEqual([
            "HP Drain",
            "HP Drain",
            "OD (Accuracy)",
            "OD (Accuracy)",
        ]);
    });

    it("adds the unit to a number field only when it has one", () => {
        const base = { value: 12, min: 0, max: 99, step: 1, onChange: noop };
        const [ms] = namedFields(
            createElement(NumberField, { ...base, ariaLabel: "Shift", unit: "ms" }),
        );
        expect(ms).toMatchObject({ name: "Shift", valueText: "12 ms" });
        const [plain] = namedFields(
            createElement(NumberField, { ...base, ariaLabel: "Level" }),
        );
        expect(plain.valueText).toBeUndefined();
    });
});
