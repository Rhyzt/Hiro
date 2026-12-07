import { useEffect, useState } from "react";
import {
    isAudioOutputSelectionSupported,
    listAudioOutputDevices,
    requestAudioDeviceLabels,
    subscribeAudioDeviceChanges,
    type AudioOutputDevice,
} from "../platform/audioOutput";

interface AudioOutputSectionProps {
    deviceId: string;
    onChange: (deviceId: string) => void;
}

// Options → Audio → Output Device picker
export function AudioOutputSection({
    deviceId,
    onChange,
}: AudioOutputSectionProps) {
    const [devices, setDevices] = useState<AudioOutputDevice[]>([]);
    const [permissionDenied, setPermissionDenied] = useState(false);
    const supported = isAudioOutputSelectionSupported();

    useEffect(() => {
        if (!supported) return;
        let cancelled = false;
        const refresh = () => {
            void listAudioOutputDevices()
                .then((list) => {
                    if (!cancelled) setDevices(list);
                })
                .catch(() => {});
        };
        refresh();
        const unsubscribe = subscribeAudioDeviceChanges(refresh);
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [supported]);

    async function handleShowNames() {
        const granted = await requestAudioDeviceLabels();
        setPermissionDenied(!granted);
        setDevices(await listAudioOutputDevices());
    }

    const missingLabels = devices.some((d) => !d.label);
    const savedMissing =
        deviceId !== "" && !devices.some((d) => d.deviceId === deviceId);

    return (
        <section className="options-section">
            <h4 className="section-title">Output Device</h4>
            {!supported ? (
                <p className="batch-modal-sub">
                    Choosing an output device is not supported by this system
                    WebView. Sound uses the system default device.
                </p>
            ) : (
                <>
                    <label className="field-row">
                        <span className="field-label">
                            Device for music, hitsounds and previews
                        </span>
                        <select
                            value={deviceId}
                            onChange={(e) => onChange(e.target.value)}
                        >
                            <option value="">System default</option>
                            {devices.map((d, i) => (
                                <option key={d.deviceId} value={d.deviceId}>
                                    {d.label || `Output device ${i + 1}`}
                                </option>
                            ))}
                            {savedMissing && (
                                <option value={deviceId}>
                                    Saved device (not connected)
                                </option>
                            )}
                        </select>
                    </label>
                    {missingLabels && (
                        <div className="inline-row">
                            <button
                                type="button"
                                className="btn-compact"
                                title="Device names are hidden until microphone access is allowed once. Nothing is recorded."
                                onClick={() => void handleShowNames()}
                            >
                                Show device names
                            </button>
                            {permissionDenied && (
                                <span className="batch-modal-sub">
                                    Permission was denied, so device names stay
                                    hidden.
                                </span>
                            )}
                        </div>
                    )}
                    {savedMissing && (
                        <p className="batch-modal-sub">
                            The saved device is not connected. Sound plays on
                            the system default until it is plugged back in.
                        </p>
                    )}
                </>
            )}
        </section>
    );
}
