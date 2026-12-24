import { useEffect, useRef, useState } from "react";
import type { CollabMember } from "../app/useCollabSession";
import { peerColor, shortUid } from "../core/collab/roster";
import type { CollabCursorLabel } from "../core/settings";
import { CollabColorPicker, CursorLabelToggle } from "./CollabColorPicker";

const MAX_STACKED = 4;

interface CollabAvatarProps {
    member: Pick<CollabMember, "name" | "avatar" | "color">;
    size?: number;
}

// A mapper's picture, or the first letter of their name on their color
export function CollabAvatar({ member, size = 22 }: CollabAvatarProps) {
    const style = {
        width: size,
        height: size,
        borderColor: member.color,
    };
    if (member.avatar) {
        return (
            <img
                className="collab-avatar"
                src={member.avatar}
                alt=""
                draggable={false}
                style={style}
            />
        );
    }
    return (
        <span
            className="collab-avatar collab-avatar-letter"
            style={{ ...style, background: member.color, fontSize: size * 0.5 }}
        >
            {Array.from(member.name)[0]?.toUpperCase() ?? "?"}
        </span>
    );
}

// What the session popover lets this mapper change or do
export interface CollabChipControls {
    // collabProfileColor ("" = automatic)
    color: string;
    labelMode: CollabCursorLabel;
    onColorChange: (color: string) => void;
    onLabelModeChange: (mode: CollabCursorLabel) => void;
    // Jump to where another mapper's mouse is (or was last)
    onJumpTo: (member: CollabMember) => void;
    // Chat messages not read yet, and opening the Collab block
    unread: number;
    onOpenPanel: () => void;
}

interface CollabPeersChipProps {
    members: readonly CollabMember[];
    controls?: CollabChipControls;
}

// Who is in the collab session: stacked avatars; a click lists everyone
export function CollabPeersChip({ members, controls }: CollabPeersChipProps) {
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        function onMouseDown(e: MouseEvent) {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        }
        // Capture phase + stopPropagation so Esc only closes the dropdown
        // instead of also leaving the editor
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [open]);

    if (members.length === 0) return null;
    const self = members.find((m) => m.isSelf);
    const stacked = members.slice(0, MAX_STACKED);
    const extra = members.length - stacked.length;

    return (
        <div className="collab-chip-anchor" ref={rootRef}>
            <button
                className="collab-chip"
                title={`${members.length} in the collab session: ${members
                    .map((m) => m.label)
                    .join(", ")}`}
                onClick={(e) => {
                    e.currentTarget.blur();
                    setOpen((o) => !o);
                }}
            >
                <span className="collab-chip-stack">
                    {stacked.map((m) => (
                        <CollabAvatar key={m.clientId} member={m} size={20} />
                    ))}
                </span>
                {extra > 0 && <span className="collab-chip-extra">+{extra}</span>}
                {controls && controls.unread > 0 && (
                    <span
                        className="collab-chip-badge"
                        title={`${controls.unread} unread chat ${controls.unread === 1 ? "message" : "messages"}`}
                    >
                        {controls.unread > 99 ? "99+" : controls.unread}
                    </span>
                )}
            </button>
            {open && (
                <div className="collab-chip-list" role="dialog">
                    <div className="collab-chip-title">
                        In this session ({members.length})
                    </div>
                    {members.map((m) => {
                        const content = (
                            <>
                                <CollabAvatar member={m} size={26} />
                                <span className="collab-chip-name">
                                    <span>{m.label}</span>
                                    <span className="collab-chip-uid">
                                        #{shortUid(m.uid)}
                                    </span>
                                </span>
                                {m.isHost && (
                                    <span className="pill muted">Host</span>
                                )}
                                {m.isSelf && (
                                    <span className="pill accent">You</span>
                                )}
                            </>
                        );
                        if (m.isSelf || !controls) {
                            return (
                                <div key={m.clientId} className="collab-chip-row">
                                    {content}
                                </div>
                            );
                        }
                        return (
                            <button
                                key={m.clientId}
                                className="collab-chip-row"
                                title={`Jump to where ${m.label}'s mouse is`}
                                onClick={() => {
                                    setOpen(false);
                                    controls.onJumpTo(m);
                                }}
                            >
                                {content}
                            </button>
                        );
                    })}
                    {controls && (
                        <button
                            className="full-btn"
                            onClick={() => {
                                setOpen(false);
                                controls.onOpenPanel();
                            }}
                        >
                            {controls.unread > 0
                                ? `Open session & chat (${controls.unread} new)`
                                : "Open session & chat"}
                        </button>
                    )}
                    {controls && self && (
                        <div className="collab-chip-section">
                            <span className="collab-chip-section-label">
                                Your color
                            </span>
                            <CollabColorPicker
                                value={controls.color}
                                autoColor={peerColor(self.uid)}
                                onChange={controls.onColorChange}
                            />
                            <CursorLabelToggle
                                value={controls.labelMode}
                                onChange={controls.onLabelModeChange}
                            />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
