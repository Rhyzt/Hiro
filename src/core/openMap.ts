import { parseOsu } from "./formats/osu";
import type { Chart } from "./model";
import type { DiskState, FileOps } from "./saveMap";

export interface OpenedMap {
    chart: Chart;
    known: DiskState; // what the file contained when we read it
    audioPath: string;
    backgroundPath: string | undefined; // undefined: show a black background
}

// Thrown when the audio file is not next to the map. The UI can offer to
// locate the file by hand.
export class MissingAudioError extends Error {
    fileName: string;

    constructor(fileName: string) {
        super(
            `The audio file "${fileName}" was not found next to the map. ` +
                "A map cannot be edited without its audio.",
        );
        this.fileName = fileName;
    }
}

// Folder of a path; works with both / and \ separators.
function dirName(path: string): string {
    return path.replace(/[\\/][^\\/]*$/, "");
}

function joinPath(dir: string, name: string): string {
    return `${dir}/${name}`;
}

export async function openMap(ops: FileOps, mapPath: string): Promise<OpenedMap> {
    const text = await ops.readText(mapPath);
    const chart = parseOsu(text); // throws if the map is not osu!mania
    const dir = dirName(mapPath);

    // The audio is required: there is no point in mapping without it
    const audioPath = joinPath(dir, chart.audioFile);
    if (chart.audioFile === "" || !(await ops.exists(audioPath))) {
        throw new MissingAudioError(chart.audioFile);
    }

    // A missing background is not a problem: the UI shows black
    let backgroundPath: string | undefined;
    if (chart.backgroundFile) {
        const candidate = joinPath(dir, chart.backgroundFile);
        if (await ops.exists(candidate)) backgroundPath = candidate;
    }

    return { chart, known: { text }, audioPath, backgroundPath };
}