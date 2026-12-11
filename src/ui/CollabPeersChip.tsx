import { useEffect, useRef, useState } from "react";
import type { CollabMember } from "../app/useCollabSession";
import { shortUid } from "../core/collab/roster";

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

interface CollabPeersChipProps {
    members: readonly CollabMember[];
}

// Who is in the collab session: stacked avatars; a click lists everyone
export function CollabPeersChip({ members }: CollabPeersChipProps) {
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        function onMouseDown(e: MouseEvent) {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        }
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape") setOpen(false);
        }
        window.addEventListener("mousedown", onMouseDown);
        window.addEventListener("keydown", onKeyDown);
        return () => {
            window.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [open]);

    if (members.length === 0) return null;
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
            </button>
            {open && (
                <div className="collab-chip-list" role="dialog">
                    <div className="collab-chip-title">
                        In this session ({members.length})
                    </div>
                    {members.map((m) => (
                        <div key={m.clientId} className="collab-chip-row">
                            <CollabAvatar member={m} size={26} />
                            <span className="collab-chip-name">
                                <span>{m.label}</span>
                                <span className="collab-chip-uid">
                                    #{shortUid(m.uid)}
                                </span>
                            </span>
                            {m.isHost && <span className="pill muted">Host</span>}
                            {m.isSelf && <span className="pill accent">You</span>}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
