export const STRETCH_PROCESSOR_NAME = "hiro-wsola-stretch";

// Self-contained AudioWorkletProcessor implementing WSOLA (Waveform Similarity
// Overlap-Add) directly over the decoded PCM buffer. Anchoring every grain to
// AudioWorklet's `currentFrame` guarantees exact seek positions at any speed
// (0.1x to 3.0x) and zero drift against AudioContext.currentTime / clicks.
const PROCESSOR_CODE = `
class WsolaStretchProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.channels = null;
        this.mono = null;
        this.bufferLength = 0;

        this.playing = false;
        this.token = 0;
        this.startFrame = 0;
        this.startBufferSample = 0;
        this.rate = 1;

        // 46 ms Hann window with 50% overlap (two shifted Hann windows sum to 1.0)
        this.winSize = Math.max(256, Math.round(sampleRate * 0.046) & ~1);
        this.hopSize = this.winSize >> 1;
        this.maxSearch = Math.min(Math.round(sampleRate * 0.012), this.hopSize >> 1);
        this.fadeSamples = Math.max(1, Math.round(sampleRate * 0.003));

        this.window = new Float32Array(this.winSize);
        for (let i = 0; i < this.winSize; i++) {
            this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.winSize);
        }

        // Power-of-two ring buffer large enough to hold several overlapping grains
        let ringSize = 1;
        while (ringSize < this.winSize * 4) ringSize <<= 1;
        this.ringSize = ringSize;
        this.ringMask = ringSize - 1;
        this.ring = [new Float32Array(ringSize), new Float32Array(ringSize)];

        this.nextGrainFrame = 0;
        this.hasPrevGrain = false;
        this.prevReadStart = 0;

        this.port.onmessage = (e) => this.onMessage(e.data);
    }

    onMessage(msg) {
        if (!msg) return;

        if (msg.type === "load") {
            this.channels = msg.channels;
            this.bufferLength = this.channels.length > 0 ? this.channels[0].length : 0;
            // Precompute mono mix once so WSOLA correlation works on panned tracks too
            const mono = new Float32Array(this.bufferLength);
            if (this.channels.length === 1) {
                mono.set(this.channels[0]);
            } else if (this.channels.length >= 2) {
                const l = this.channels[0];
                const r = this.channels[1];
                for (let i = 0; i < this.bufferLength; i++) {
                    mono[i] = 0.5 * (l[i] + r[i]);
                }
            }
            this.mono = mono;
            this.stopInternal();
            return;
        }

        if (msg.type === "start") {
            this.stopInternal();
            if (!this.channels || this.bufferLength === 0) return;
            this.token = msg.token;
            this.startFrame = msg.startCtxTime * sampleRate;
            this.startBufferSample = msg.startBufferSample;
            this.rate = msg.rate;
            this.nextGrainFrame = Math.max(currentFrame, Math.floor(this.startFrame));
            this.playing = true;
            return;
        }

        if (msg.type === "sync") {
            if (!this.playing || msg.token !== this.token) return;
            this.startFrame = msg.startCtxTime * sampleRate;
            this.startBufferSample = msg.startBufferSample;
            this.rate = msg.rate;
            return;
        }

        if (msg.type === "stop") {
            this.stopInternal();
        }
    }

    stopInternal() {
        this.playing = false;
        this.hasPrevGrain = false;
        this.ring[0].fill(0);
        this.ring[1].fill(0);
    }

    scoreCandidate(cand, naturalPos, stride) {
        const mono = this.mono;
        const len = this.bufferLength;
        const hop = this.hopSize;
        let dot = 0;
        let energy = 0;

        for (let j = 0; j < hop; j += stride) {
            const ni = naturalPos + j;
            const ci = cand + j;
            if (ni < 0 || ni >= len || ci < 0 || ci >= len) continue;
            const nv = mono[ni];
            const cv = mono[ci];
            dot += nv * cv;
            energy += cv * cv;
        }
        if (energy < 1e-8) return -Infinity;
        return dot >= 0 ? (dot * dot) / energy : -(dot * dot) / energy;
    }

    // Finds the offset near idealStart whose waveform phase best continues naturalPos.
    findBestOffset(idealStart, naturalPos) {
        const len = this.bufferLength;
        if (naturalPos + this.hopSize <= 0 || naturalPos >= len) {
            return idealStart;
        }

        const maxS = this.maxSearch;
        let bestDelta = 0;
        let bestScore = -Infinity;

        // Coarse pass (step 4)
        for (let d = -maxS; d <= maxS; d += 4) {
            const s = this.scoreCandidate(idealStart + d, naturalPos, 4);
            if (s > bestScore) {
                bestScore = s;
                bestDelta = d;
            }
        }
        if (bestScore === -Infinity) return idealStart;

        // Fine pass around the coarse winner (step 1)
        const lo = Math.max(-maxS, bestDelta - 3);
        const hi = Math.min(maxS, bestDelta + 3);
        bestScore = -Infinity;
        for (let d = lo; d <= hi; d++) {
            const s = this.scoreCandidate(idealStart + d, naturalPos, 2);
            if (s > bestScore) {
                bestScore = s;
                bestDelta = d;
            }
        }
        return idealStart + bestDelta;
    }

    synthesizeGrain(grainStartFrame) {
        const centerFrame = grainStartFrame + this.hopSize;
        const centerTarget =
            this.startBufferSample + (centerFrame - this.startFrame) * this.rate;
        const idealReadStart = Math.round(centerTarget - this.hopSize);

        let readStart = idealReadStart;
        if (this.hasPrevGrain) {
            readStart = this.findBestOffset(
                idealReadStart,
                this.prevReadStart + this.hopSize,
            );
        }

        const firstGrain = !this.hasPrevGrain;
        const ch0 = this.channels[0];
        const ch1 = this.channels.length > 1 ? this.channels[1] : ch0;
        const r0 = this.ring[0];
        const r1 = this.ring[1];
        const mask = this.ringMask;
        const len = this.bufferLength;
        const win = this.window;
        const hop = this.hopSize;
        const fade = this.fadeSamples;

        for (let i = 0; i < this.winSize; i++) {
            const srcIdx = readStart + i;
            if (srcIdx < 0 || srcIdx >= len) continue;
            let w = win[i];
            if (firstGrain && i < hop) {
                w = i < fade ? i / fade : 1;
            }
            const dstIdx = (grainStartFrame + i) & mask;
            r0[dstIdx] += ch0[srcIdx] * w;
            r1[dstIdx] += ch1[srcIdx] * w;
        }

        this.prevReadStart = readStart;
        this.hasPrevGrain = true;
    }

    process(_inputs, outputs) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;
        const out0 = output[0];
        const out1 = output.length > 1 ? output[1] : null;
        const blockLen = out0.length;

        if (!this.playing || !this.channels) {
            out0.fill(0);
            if (out1) out1.fill(0);
            return true;
        }

        const endFrame = currentFrame + blockLen;
        while (this.nextGrainFrame < endFrame) {
            this.synthesizeGrain(this.nextGrainFrame);
            this.nextGrainFrame += this.hopSize;
        }

        const r0 = this.ring[0];
        const r1 = this.ring[1];
        const mask = this.ringMask;
        for (let i = 0; i < blockLen; i++) {
            const idx = (currentFrame + i) & mask;
            out0[i] = r0[idx];
            if (out1) out1[i] = r1[idx];
            r0[idx] = 0;
            r1[idx] = 0;
        }

        // Notify the main thread once the playback head passes the end of the buffer
        const targetAtEnd =
            this.startBufferSample + (endFrame - this.startFrame) * this.rate;
        if (targetAtEnd >= this.bufferLength + this.hopSize) {
            const finishedToken = this.token;
            this.stopInternal();
            this.port.postMessage({ type: "ended", token: finishedToken });
        }

        return true;
    }
}

registerProcessor("${STRETCH_PROCESSOR_NAME}", WsolaStretchProcessor);
`;

// Registers the WSOLA AudioWorkletProcessor on `ctx` and returns a ready node.
export async function createStretchWorklet(
    ctx: AudioContext,
): Promise<AudioWorkletNode> {
    const blob = new Blob([PROCESSOR_CODE], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    try {
        await ctx.audioWorklet.addModule(url);
    } finally {
        URL.revokeObjectURL(url);
    }
    return new AudioWorkletNode(ctx, STRETCH_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
    });
}
