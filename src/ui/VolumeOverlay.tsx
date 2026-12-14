import { useRef, type CSSProperties, type PointerEvent } from "react";
import { ACCENT } from "./theme";
import { MAX_CLICK_VOLUME } from "../core/settings";

export type VolumeChannel = "master" | "music" | "clicks" | "metronome";

// Channel of the dial an event happened on (its data-volume-channel), or
// null outside the dials. Does not depend on hover events, which can stop
// arriving after the window loses focus (Alt+Tab).
export function volumeChannelAt(target: EventTarget | null): VolumeChannel | null {
    if (!(target instanceof Element)) return null;
    const dial = target.closest<HTMLElement>("[data-volume-channel]");
    const channel = dial?.dataset.volumeChannel;
    return channel === "master" ||
        channel === "music" ||
        channel === "clicks" ||
        channel === "metronome"
        ? channel
        : null;
}

interface VolumeOverlayProps {
    visible: boolean;
    activeChannel: VolumeChannel;
    masterVolume: number;
    masterMuted: boolean;
    musicVolume: number;
    musicMuted: boolean;
    clickVolume: number;
    clicksOn: boolean;
    metronomeVolume: number;
    metronomeOn: boolean;
    onHoverHud: (hovered: boolean) => void;
    onHoverChannel: (channel: VolumeChannel | null) => void;
    onDragStateChange: (dragging: boolean) => void;
    onToggleMute: (channel: VolumeChannel) => void;
    onSetChannel: (channel: VolumeChannel, value: number) => void;
    onStepChannel: (
        channel: VolumeChannel,
        direction: 1 | -1,
        fine?: boolean,
    ) => void;
}

const DIAL_RADIUS = 40;
const DIAL_CIRCUMFERENCE = 2 * Math.PI * DIAL_RADIUS;
const DIAL_ARC_LEN = DIAL_CIRCUMFERENCE * 0.75; // 270-degree sweep
const DRAG_THRESHOLD_PX = 5;

function dialValueFromPoint(
    rect: DOMRect,
    clientX: number,
    clientY: number,
): number | null {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    if (Math.hypot(dx, dy) < 4) return null;

    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    // Map 135 deg (bottom-left) clockwise to 45 deg (bottom-right) -> [0, 270]
    const shifted = (deg - 135 + 360) % 360;
    let ratio: number;
    if (shifted <= 270) {
        ratio = shifted / 270;
    } else {
        // Bottom 90 deg deadzone clamps cleanly to nearest endpoint
        ratio = shifted <= 315 ? 1 : 0;
    }
    return Math.round(ratio * 100) / 100;
}

interface VolumeDialProps {
    channel: VolumeChannel;
    label: string;
    value: number;
    // Value at the end of the ring (1 = 100%)
    max?: number;
    muted: boolean;
    silencedByMaster: boolean;
    active: boolean;
    large?: boolean;
    accent: string;
    onHover: (channel: VolumeChannel | null) => void;
    onDragStateChange: (dragging: boolean) => void;
    onToggleMute: () => void;
    onSetValue: (value: number) => void;
    onStep: (direction: 1 | -1, fine: boolean) => void;
}

function VolumeDial({
    channel,
    label,
    value,
    max = 1,
    muted,
    silencedByMaster,
    active,
    large = false,
    accent,
    onHover,
    onDragStateChange,
    onToggleMute,
    onSetValue,
    onStep,
}: VolumeDialProps) {
    const dialRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        dragged: boolean;
    } | null>(null);

    const safeMax = max > 0 ? max : 1;
    const clamped = Math.min(safeMax, Math.max(0, value));
    const ratio = clamped / safeMax;
    const pct = Math.round(clamped * 100);
    const fillLen = DIAL_ARC_LEN * ratio;
    const tipAngleRad = ((135 + 270 * ratio) * Math.PI) / 180;
    const tipX = 50 + DIAL_RADIUS * Math.cos(tipAngleRad);
    const tipY = 50 + DIAL_RADIUS * Math.sin(tipAngleRad);
    const visuallyDimmed = muted || silencedByMaster;

    function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            dragged: false,
        };
        onHover(channel);
        onDragStateChange(true);
    }

    function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (!drag.dragged) {
            const dist = Math.hypot(
                e.clientX - drag.startX,
                e.clientY - drag.startY,
            );
            if (dist < DRAG_THRESHOLD_PX) return;
            drag.dragged = true;
        }
        const rect = dialRef.current?.getBoundingClientRect();
        if (!rect) return;
        const next = dialValueFromPoint(rect, e.clientX, e.clientY);
        if (next !== null) onSetValue(Math.round(next * safeMax * 100) / 100);
    }

    function finishPointer(
        e: PointerEvent<HTMLDivElement>,
        cancelled: boolean,
    ) {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        // Cleared first, so the lostpointercapture of this release is ignored
        dragRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        onDragStateChange(false);
        if (!cancelled && !drag.dragged) {
            onToggleMute();
        }
    }

    return (
        <div
            ref={dialRef}
            className={`volume-dial${large ? " master" : " sub"}${
                active ? " active" : ""
            }${muted ? " muted" : ""}${
                silencedByMaster ? " master-silenced" : ""
            }`}
            style={{ "--dial-accent": accent } as CSSProperties}
            data-volume-channel={channel}
            role="slider"
            aria-label={`${label} volume`}
            aria-valuemin={0}
            aria-valuemax={Math.round(safeMax * 100)}
            aria-valuenow={muted ? 0 : pct}
            title={`${label}: ${pct}%${muted ? " (Muted)" : ""} — Click to mute, drag around the ring, or scroll`}
            onMouseEnter={() => onHover(channel)}
            onMouseLeave={() => {
                if (!dragRef.current) onHover(null);
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => finishPointer(e, false)}
            onPointerCancel={(e) => finishPointer(e, true)}
            // Capture taken away without a pointerup (e.g. Alt+Tab mid-drag)
            onLostPointerCapture={(e) => finishPointer(e, true)}
            onWheel={(e) => {
                if (e.altKey) return;
                const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
                if (delta === 0) return;
                e.preventDefault();
                e.stopPropagation();
                onStep(delta < 0 ? 1 : -1, e.shiftKey);
            }}
        >
            <svg
                className="volume-dial-svg"
                viewBox="0 0 100 100"
                aria-hidden="true"
            >
                <circle className="volume-dial-bg" cx={50} cy={50} r={46} />
                <circle
                    className="volume-dial-track"
                    cx={50}
                    cy={50}
                    r={DIAL_RADIUS}
                    strokeWidth={large ? 7.2 : 8.2}
                    strokeDasharray={`${DIAL_ARC_LEN} ${DIAL_CIRCUMFERENCE}`}
                    strokeLinecap="round"
                    transform="rotate(135 50 50)"
                />
                {ratio > 0 && (
                    <circle
                        className="volume-dial-fill"
                        cx={50}
                        cy={50}
                        r={DIAL_RADIUS}
                        strokeWidth={large ? 7.2 : 8.2}
                        strokeDasharray={`${fillLen} ${DIAL_CIRCUMFERENCE}`}
                        strokeLinecap="round"
                        transform="rotate(135 50 50)"
                    />
                )}
                {!visuallyDimmed && (
                    <circle
                        className="volume-dial-knob"
                        cx={tipX}
                        cy={tipY}
                        r={active ? 4.4 : 3.4}
                    />
                )}
            </svg>

            <div className="volume-dial-center">
                <span className="volume-dial-pct">
                    {muted ? "OFF" : `${pct}%`}
                </span>
                <span className="volume-dial-label">{label}</span>
            </div>

            {muted && <span className="volume-dial-subpct">{pct}%</span>}
        </div>
    );
}

export function VolumeOverlay({
    visible,
    activeChannel,
    masterVolume,
    masterMuted,
    musicVolume,
    musicMuted,
    clickVolume,
    clicksOn,
    metronomeVolume,
    metronomeOn,
    onHoverHud,
    onHoverChannel,
    onDragStateChange,
    onToggleMute,
    onSetChannel,
    onStepChannel,
}: VolumeOverlayProps) {
    if (!visible) return null;

    return (
        <div
            className="volume-hud"
            onMouseEnter={() => onHoverHud(true)}
            onMouseLeave={() => {
                onHoverHud(false);
                onHoverChannel(null);
            }}
        >
            <div className="volume-dials-row">
                <div className="volume-sub-dials">
                    <VolumeDial
                        channel="music"
                        label="Music"
                        value={musicVolume}
                        muted={musicMuted}
                        silencedByMaster={masterMuted}
                        active={activeChannel === "music"}
                        accent="#6ec4ff"
                        onHover={onHoverChannel}
                        onDragStateChange={onDragStateChange}
                        onToggleMute={() => onToggleMute("music")}
                        onSetValue={(v) => onSetChannel("music", v)}
                        onStep={(dir, fine) =>
                            onStepChannel("music", dir, fine)
                        }
                    />
                    <VolumeDial
                        channel="clicks"
                        label="Hitsound"
                        value={clickVolume}
                        max={MAX_CLICK_VOLUME}
                        muted={!clicksOn}
                        silencedByMaster={masterMuted}
                        active={activeChannel === "clicks"}
                        accent="#ffd166"
                        onHover={onHoverChannel}
                        onDragStateChange={onDragStateChange}
                        onToggleMute={() => onToggleMute("clicks")}
                        onSetValue={(v) => onSetChannel("clicks", v)}
                        onStep={(dir, fine) =>
                            onStepChannel("clicks", dir, fine)
                        }
                    />
                    <VolumeDial
                        channel="metronome"
                        label="Beats"
                        value={metronomeVolume}
                        muted={!metronomeOn}
                        silencedByMaster={masterMuted}
                        active={activeChannel === "metronome"}
                        accent="#7be88c"
                        onHover={onHoverChannel}
                        onDragStateChange={onDragStateChange}
                        onToggleMute={() => onToggleMute("metronome")}
                        onSetValue={(v) => onSetChannel("metronome", v)}
                        onStep={(dir, fine) =>
                            onStepChannel("metronome", dir, fine)
                        }
                    />
                </div>

                <VolumeDial
                    channel="master"
                    label="Master"
                    value={masterVolume}
                    muted={masterMuted}
                    silencedByMaster={false}
                    active={activeChannel === "master"}
                    large
                    accent={ACCENT}
                    onHover={onHoverChannel}
                    onDragStateChange={onDragStateChange}
                    onToggleMute={() => onToggleMute("master")}
                    onSetValue={(v) => onSetChannel("master", v)}
                    onStep={(dir, fine) => onStepChannel("master", dir, fine)}
                />
            </div>
        </div>
    );
}
