// Audio output device routing for every sound source in the app
// (AudioContext.setSinkId / HTMLMediaElement.setSinkId).

export interface AudioOutputDevice {
    deviceId: string;
    label: string;
}

interface SinkCapable {
    setSinkId?: (sinkId: string) => Promise<void>;
}

const targets = new Set<SinkCapable>();
let preferredId = "";
let deviceChangeHooked = false;

async function applySink(target: SinkCapable, deviceId: string): Promise<void> {
    const setSinkId = target.setSinkId;
    if (typeof setSinkId !== "function") return;
    try {
        await setSinkId.call(target, deviceId);
    } catch {
        // Missing or unplugged device: fall back to the system default but
        // keep the preference so it is picked again once reconnected
        if (deviceId) {
            try {
                await setSinkId.call(target, "");
            } catch {
                // Sink switching unsupported for this target
            }
        }
    }
}

function hookDeviceChanges(): void {
    if (deviceChangeHooked || !navigator.mediaDevices) return;
    deviceChangeHooked = true;
    navigator.mediaDevices.addEventListener("devicechange", () => {
        for (const target of targets) void applySink(target, preferredId);
    });
}

// Routes a context or media element to the preferred device for as long as
// it is registered. Returns the unregister function.
export function registerAudioSink(
    target: AudioContext | HTMLMediaElement,
): () => void {
    const sink = target as unknown as SinkCapable;
    targets.add(sink);
    if (preferredId) void applySink(sink, preferredId);
    return () => {
        targets.delete(sink);
    };
}

export async function setPreferredAudioOutput(deviceId: string): Promise<void> {
    hookDeviceChanges();
    if (deviceId === preferredId) return;
    preferredId = deviceId;
    await Promise.all([...targets].map((t) => applySink(t, deviceId)));
}

export function isAudioOutputSelectionSupported(): boolean {
    return (
        typeof (AudioContext.prototype as unknown as SinkCapable).setSinkId ===
        "function"
    );
}

// Lists output devices. Labels stay empty until a media permission is granted
// (see requestAudioDeviceLabels).
export async function listAudioOutputDevices(): Promise<AudioOutputDevice[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
        .filter(
            (d) =>
                d.kind === "audiooutput" &&
                d.deviceId !== "default" &&
                d.deviceId !== "communications",
        )
        .map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

// Chromium only reveals device names after a microphone permission grant.
// The stream is stopped immediately; nothing is recorded.
export async function requestAudioDeviceLabels(): Promise<boolean> {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
        });
        for (const track of stream.getTracks()) track.stop();
        return true;
    } catch {
        return false;
    }
}

export function subscribeAudioDeviceChanges(onChange: () => void): () => void {
    if (!navigator.mediaDevices) return () => {};
    navigator.mediaDevices.addEventListener("devicechange", onChange);
    return () =>
        navigator.mediaDevices.removeEventListener("devicechange", onChange);
}
