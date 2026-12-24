// Exact positions in MP3 files.
//
// The browser seeks in them by estimating where a time falls in the file: with
// a variable bitrate (usual in rates) it lands up to about a second away, while
// `currentTime` still reports the requested time. With a constant one it is
// off by the encoder delay (~25 ms). Every frame lasts the same, so listing
// them gives the exact byte to start playing from.

const BITRATES_V1 = [
    0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const BITRATES_V2 = [
    0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
];
const SAMPLE_RATES_V1 = [44100, 48000, 32000];

// Samples a decoder adds on top of the encoder delay
const DECODER_DELAY = 529;

export interface Mp3FrameIndex {
    // Byte offset of every audio frame
    offsets: number[];
    frameMs: number;
    // Start of the first frame in playback time: 0, or negative by the encoder
    // delay the browser skips when the file states it
    startMs: number;
    durationMs: number;
}

interface FrameHeader {
    // Version, layer and sample rate: the same in every frame of a file
    kind: number;
    mpeg1: boolean;
    mono: boolean;
    sampleRate: number;
    samples: number;
    size: number;
}

function readFrameHeader(b: Uint8Array, at: number): FrameHeader | null {
    if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) {
        return null;
    }
    const version = (b[at + 1] >> 3) & 3; // 3: MPEG 1, 2: MPEG 2, 0: MPEG 2.5
    const layer = (b[at + 1] >> 1) & 3; // 1: layer III
    const bitrateIndex = b[at + 2] >> 4;
    const rateIndex = (b[at + 2] >> 2) & 3;
    if (version === 1 || layer !== 1) return null;
    if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) {
        return null;
    }
    const mpeg1 = version === 3;
    const bitrate = (mpeg1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex];
    const sampleRate =
        SAMPLE_RATES_V1[rateIndex] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const samples = mpeg1 ? 1152 : 576;
    const padding = (b[at + 2] >> 1) & 1;
    return {
        kind: (version << 2) | rateIndex,
        mpeg1,
        mono: b[at + 3] >> 6 === 3,
        sampleRate,
        samples,
        size:
            Math.floor((samples / 8) * ((bitrate * 1000) / sampleRate)) +
            padding,
    };
}

function textAt(b: Uint8Array, at: number, length: number): string {
    return String.fromCharCode(...b.subarray(at, at + length));
}

// Samples skipped at the start according to the info frame that opens the
// file, or null when `at` is a normal audio frame
function readInfoFrame(
    b: Uint8Array,
    at: number,
    header: FrameHeader,
): number | null {
    if (textAt(b, at + 36, 4) === "VBRI") return 0;
    const sideInfo = header.mpeg1
        ? header.mono
            ? 17
            : 32
        : header.mono
          ? 9
          : 17;
    let pos = at + 4 + sideInfo;
    const tag = textAt(b, pos, 4);
    if (tag !== "Xing" && tag !== "Info") return null;
    const flags = b[pos + 7];
    pos += 8;
    if (flags & 1) pos += 4;
    if (flags & 2) pos += 4;
    if (flags & 4) pos += 100;
    if (flags & 8) pos += 4;
    if (!["LAME", "Lavf", "Lavc"].includes(textAt(b, pos, 4))) return 0;
    return ((b[pos + 21] << 4) | (b[pos + 22] >> 4)) + DECODER_DELAY;
}

// Null for anything that does not read as a clean MP3
export function indexMp3(b: Uint8Array): Mp3FrameIndex | null {
    let at = 0;
    if (b.length > 10 && textAt(b, 0, 3) === "ID3") {
        at =
            10 +
            ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) +
            (b[5] & 0x10 ? 10 : 0);
    }

    // A header counts when another of the same kind follows it: the sync bits
    // also appear inside other data
    const isFrame = (pos: number, header: FrameHeader | null) =>
        header !== null &&
        (pos + header.size >= b.length ||
            readFrameHeader(b, pos + header.size)?.kind === header.kind);

    let first: FrameHeader | null = null;
    while (at + 4 < b.length) {
        const header = readFrameHeader(b, at);
        if (isFrame(at, header)) {
            first = header;
            break;
        }
        at++;
    }
    if (!first) return null;

    const skipped = readInfoFrame(b, at, first);
    if (skipped !== null) at += first.size;

    const audioStart = at;
    const offsets: number[] = [];
    let audioBytes = 0;
    // Right after a frame the header is enough: the last one has a tag behind
    let synced = true;
    while (at + 4 < b.length) {
        const header = readFrameHeader(b, at);
        if (
            !header ||
            header.kind !== first.kind ||
            !(synced || isFrame(at, header))
        ) {
            synced = false;
            at++;
            continue;
        }
        synced = true;
        offsets.push(at);
        audioBytes += header.size;
        at += header.size;
    }
    if (offsets.length === 0) return null;
    if (audioBytes < (b.length - audioStart) * 0.9) return null;

    const frameMs = (first.samples / first.sampleRate) * 1000;
    const startMs = skipped ? -(skipped / first.sampleRate) * 1000 : 0;
    return {
        offsets,
        frameMs,
        startMs,
        durationMs: startMs + offsets.length * frameMs,
    };
}

// Frame that plays at `ms`: the byte it starts at and its exact time
export function mp3FrameAt(
    index: Mp3FrameIndex,
    ms: number,
): { offset: number; timeMs: number } {
    const i = Math.min(
        index.offsets.length - 1,
        Math.max(0, Math.floor((ms - index.startMs) / index.frameMs)),
    );
    return {
        offset: index.offsets[i],
        timeMs: index.startMs + i * index.frameMs,
    };
}
