import { readDir } from "@tauri-apps/plugin-fs";
import { collectChartSampleKeys, normalizeSampleKey } from "../core/hitsounds";
import type { Chart } from "../core/model";
import { readAudioBytes } from "./media";
import { traceOpenWork, traceOpenWorkAsync } from "./openTrace";

const AUDIO_EXT_PRIORITY: Record<string, number> = {
    wav: 5,
    ogg: 4,
    mp3: 3,
    flac: 2,
    m4a: 1,
};

const MAX_SCAN_DEPTH = 3;
const DECODE_CONCURRENCY = 8;

export type BankSample = AudioBuffer | "silent";

function dirOfPath(filePath: string): string {
    const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
    return idx === -1 ? "" : filePath.slice(0, idx);
}

function splitExt(relPath: string): { stem: string; ext: string } {
    const slash = relPath.lastIndexOf("/");
    const dot = relPath.lastIndexOf(".");
    if (dot <= slash) return { stem: relPath, ext: "" };
    return {
        stem: relPath.slice(0, dot),
        ext: relPath.slice(dot + 1).toLowerCase(),
    };
}

function baseNameOf(relPath: string): string {
    const slash = relPath.lastIndexOf("/");
    return slash === -1 ? relPath : relPath.slice(slash + 1);
}

export class HitsoundBank {
    private mapDir: string | null = null;
    private generation = 0;

    // Lookup tables built once per map folder: normalized key -> full disk path
    private byRelPath = new Map<string, string>();
    private byRelStem = new Map<string, { path: string; prio: number }>();
    private byBasePath = new Map<string, string>();
    private byBaseStem = new Map<string, { path: string; prio: number }>();
    private displayRelPaths = new Map<string, string>();
    // Full disk path -> path relative to the map folder, as on disk
    private relByPath = new Map<string, string>();

    // Decoded cache keyed by normalized full disk path
    private decoded = new Map<string, BankSample>();
    private inflight = new Set<string>();

    // `output`: where sample previews play (the player's output stage)
    constructor(
        private readonly ctx: AudioContext,
        private readonly output: AudioNode = ctx.destination,
    ) {}

    clear(): void {
        this.generation++;
        this.mapDir = null;
        this.byRelPath.clear();
        this.byRelStem.clear();
        this.byBasePath.clear();
        this.byBaseStem.clear();
        this.decoded.clear();
        this.inflight.clear();
        this.displayRelPaths.clear();
        this.relByPath.clear();
    }

    // Resolves a normalized sample key (e.g. "piano_c4.wav" or "soft-hitclap2")
    // to a decoded AudioBuffer, "silent" (exists on disk as silent placeholder),
    // or undefined (not present in the beatmap folder -> use default click).
    get(sampleKey: string): BankSample | undefined {
        const diskPath = this.resolveDiskPath(sampleKey);
        if (!diskPath) return undefined;
        return this.decoded.get(diskPath);
    }

    async loadForMap(
        mapPath: string,
        chart: Chart,
        virtualFileMap?: Readonly<Record<string, string>>,
    ): Promise<void> {
        const dir = dirOfPath(mapPath);
        const gen = ++this.generation;

        this.mapDir = virtualFileMap ? mapPath : dir;
        this.byRelPath.clear();
        this.byRelStem.clear();
        this.byBasePath.clear();
        this.byBaseStem.clear();
        this.decoded.clear();
        this.inflight.clear();
        this.displayRelPaths.clear();
        this.relByPath.clear();

        if (virtualFileMap) {
            for (const [rel, fullPath] of Object.entries(virtualFileMap)) {
                this.indexAudioEntry(rel, fullPath);
            }
        } else {
            if (!dir) return;
            await traceOpenWorkAsync("hitsounds: scan map folder", () =>
                this.scanDir(dir, "", 0, gen),
            );
            if (gen !== this.generation) return;
        }

        const keys = traceOpenWork("hitsounds: collect sample keys", () =>
            collectChartSampleKeys(chart),
        );
        await traceOpenWorkAsync(
            `hitsounds: decode ${keys.length} referenced samples`,
            () => this.decodeKeys(keys, gen),
        );
    }

    // Lazily decodes any newly referenced sample keys after edits (e.g. pasting
    // notes or changing a timing point's sample index) without rescanning disk.
    async ensureChartSamples(chart: Chart): Promise<void> {
        if (!this.mapDir || this.byRelPath.size === 0) return;
        const gen = this.generation;
        await this.decodeKeys(collectChartSampleKeys(chart), gen);
    }

    // Returns sorted relative paths of all audio files inside the beatmap folder.
    listSampleFiles(excludeAudioFile?: string): string[] {
        const excluded = excludeAudioFile
            ? normalizeSampleKey(excludeAudioFile)
            : "";
        const out: string[] = [];
        for (const [normKey, display] of this.displayRelPaths) {
            if (excluded && normKey === excluded) continue;
            out.push(display);
        }
        out.sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "base" }),
        );
        return out;
    }

    // Indexes a newly imported audio file in memory without rescanning the folder.
    registerFile(relPath: string, fullPath: string): void {
        this.indexAudioEntry(relPath, fullPath);
    }

    // Files of the map folder (relative paths, as on disk) the chart's notes
    // play, default sample overrides included. Only meaningful for a map
    // loaded from a real folder (not a virtual osu!lazer file map).
    referencedSampleFiles(chart: Chart): string[] {
        const out = new Set<string>();
        for (const key of collectChartSampleKeys(chart)) {
            const diskPath = this.resolveDiskPath(key);
            if (!diskPath) continue;
            const rel = this.relByPath.get(diskPath);
            if (rel) out.add(rel);
        }
        return [...out];
    }

    // Decodes (if needed) and plays a one-shot preview of a sample file in the map folder.
    async previewSample(
        sampleKey: string,
        volume: number = 0.8,
    ): Promise<boolean> {
        const diskPath = this.resolveDiskPath(sampleKey);
        if (!diskPath) return false;

        if (!this.decoded.has(diskPath)) {
            await this.decodeKeys([sampleKey], this.generation);
        }

        const sample = this.decoded.get(diskPath);
        if (!sample || sample === "silent") return false;

        if (this.ctx.state === "suspended") {
            try {
                await this.ctx.resume();
            } catch {
                // ignore
            }
        }

        const src = this.ctx.createBufferSource();
        const gain = this.ctx.createGain();
        src.buffer = sample;
        gain.gain.value = Math.min(1, Math.max(0, volume));
        src.connect(gain);
        gain.connect(this.output);
        src.start();
        return true;
    }

    private resolveDiskPath(rawKey: string): string | undefined {
        const key = normalizeSampleKey(rawKey);
        if (!key) return undefined;

        const exactRel = this.byRelPath.get(key);
        if (exactRel) return exactRel;

        const stemRel = this.byRelStem.get(key);
        if (stemRel) return stemRel.path;

        // If the .osu references "foo.wav" but the folder has "foo.ogg", match by stem.
        const { stem, ext } = splitExt(key);
        if (ext !== "") {
            const altStem = this.byRelStem.get(stem);
            if (altStem) return altStem.path;
        }

        const base = baseNameOf(key);
        const exactBase = this.byBasePath.get(base);
        if (exactBase) return exactBase;

        const baseStemKey = ext !== "" ? baseNameOf(stem) : base;
        return this.byBaseStem.get(baseStemKey)?.path;
    }

    private indexAudioEntry(rel: string, fullPath: string): void {
        const normRel = normalizeSampleKey(rel);
        const { stem, ext } = splitExt(normRel);
        const prio = AUDIO_EXT_PRIORITY[ext] ?? 0;
        if (prio === 0) return;

        const cleanRel = rel.trim().replace(/\\/g, "/").replace(/^\.\//, "");
        if (!this.displayRelPaths.has(normRel)) {
            this.displayRelPaths.set(normRel, cleanRel);
        }
        this.relByPath.set(fullPath, cleanRel);

        this.byRelPath.set(normRel, fullPath);
        const prevStem = this.byRelStem.get(stem);
        if (!prevStem || prio > prevStem.prio) {
            this.byRelStem.set(stem, { path: fullPath, prio });
        }

        const base = baseNameOf(normRel);
        if (!this.byBasePath.has(base)) {
            this.byBasePath.set(base, fullPath);
        }
        const bStem = baseNameOf(stem);
        const prevBaseStem = this.byBaseStem.get(bStem);
        if (!prevBaseStem || prio > prevBaseStem.prio) {
            this.byBaseStem.set(bStem, { path: fullPath, prio });
        }
    }

    private async scanDir(
        absDir: string,
        relPrefix: string,
        depth: number,
        gen: number,
    ): Promise<void> {
        if (depth > MAX_SCAN_DEPTH || gen !== this.generation) return;

        let entries;
        try {
            entries = await readDir(absDir);
        } catch {
            return;
        }
        if (gen !== this.generation) return;

        const subDirs: { abs: string; rel: string }[] = [];
        // Local join: one path IPC per folder entry was a serial bottleneck
        const sep = absDir.includes("\\") ? "\\" : "/";
        const base = /[\\/]$/.test(absDir) ? absDir : absDir + sep;

        for (const entry of entries) {
            if (!entry.name) continue;
            const fullPath = base + entry.name;
            const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

            if (entry.isDirectory) {
                if (depth < MAX_SCAN_DEPTH) {
                    subDirs.push({ abs: fullPath, rel });
                }
                continue;
            }

            if (!entry.isFile) continue;
            this.indexAudioEntry(rel, fullPath);
        }

        for (const sub of subDirs) {
            if (gen !== this.generation) return;
            await this.scanDir(sub.abs, sub.rel, depth + 1, gen);
        }
    }

    private async decodeKeys(
        keys: readonly string[],
        gen: number,
    ): Promise<void> {
        const pendingPaths: string[] = [];
        const queued = new Set<string>();

        for (const key of keys) {
            const diskPath = this.resolveDiskPath(key);
            if (!diskPath) continue;
            if (
                this.decoded.has(diskPath) ||
                this.inflight.has(diskPath) ||
                queued.has(diskPath)
            ) {
                continue;
            }
            queued.add(diskPath);
            pendingPaths.push(diskPath);
        }

        if (pendingPaths.length === 0) return;

        let cursor = 0;
        const worker = async () => {
            while (cursor < pendingPaths.length) {
                if (gen !== this.generation) return;
                const diskPath = pendingPaths[cursor++];
                this.inflight.add(diskPath);
                try {
                    const bytes = await readAudioBytes(diskPath);
                    if (gen !== this.generation) return;
                    if (bytes.byteLength < 64) {
                        // 0-byte or empty 44-byte WAV header: intentional silence in osu!
                        this.decoded.set(diskPath, "silent");
                        continue;
                    }
                    try {
                        const buffer = await this.ctx.decodeAudioData(bytes);
                        if (gen !== this.generation) return;
                        this.decoded.set(
                            diskPath,
                            buffer.length > 0 ? buffer : "silent",
                        );
                    } catch {
                        // Treat corrupt / empty placeholder samples as silent
                        if (gen === this.generation) {
                            this.decoded.set(diskPath, "silent");
                        }
                    }
                } catch {
                    // Ignore transient disk read errors
                } finally {
                    this.inflight.delete(diskPath);
                }
            }
        };

        const workers = Array.from(
            { length: Math.min(DECODE_CONCURRENCY, pendingPaths.length) },
            () => worker(),
        );
        await Promise.all(workers);
    }
}
