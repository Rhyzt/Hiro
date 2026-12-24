import { useEffect, useState } from "react";
import { splitChatText } from "../core/collab/chatText";
import { CollabAvatar } from "./CollabPeersChip";
import { CloseIcon } from "./commonIcons";

const POPUP_MS = 7000;

export interface ChatPopup {
    id: number;
    name: string;
    color: string;
    avatar?: string;
    text: string;
}

interface ChatPopupsProps {
    popups: readonly ChatPopup[];
    onOpen: () => void;
    onDismiss: (id: number) => void;
}

// New collab chat messages, on every screen while the chat is not visible
export function ChatPopups({ popups, onOpen, onDismiss }: ChatPopupsProps) {
    if (popups.length === 0) return null;
    return (
        <div className="chat-popups">
            {popups.map((p) => (
                <ChatPopupCard
                    key={p.id}
                    popup={p}
                    onOpen={onOpen}
                    onDismiss={onDismiss}
                />
            ))}
        </div>
    );
}

interface ChatPopupCardProps {
    popup: ChatPopup;
    onOpen: () => void;
    onDismiss: (id: number) => void;
}

function ChatPopupCard({ popup, onOpen, onDismiss }: ChatPopupCardProps) {
    const [hovered, setHovered] = useState(false);

    // Stays while the mouse is on it
    useEffect(() => {
        if (hovered) return;
        const timer = window.setTimeout(() => onDismiss(popup.id), POPUP_MS);
        return () => window.clearTimeout(timer);
    }, [hovered, popup.id]);

    return (
        <div
            className="chat-popup"
            style={{ borderLeftColor: popup.color }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            <button className="chat-popup-main" title="Open the chat" onClick={onOpen}>
                <CollabAvatar member={popup} size={26} />
                <span className="chat-popup-body">
                    <span className="collab-chat-name" style={{ color: popup.color }}>
                        {popup.name}
                    </span>
                    <span className="chat-popup-text">
                        {splitChatText(popup.text)
                            .map((part) =>
                                part.kind === "text" ? part.text : part.label,
                            )
                            .join("")}
                    </span>
                </span>
            </button>
            <button
                className="chat-popup-close"
                title="Dismiss"
                aria-label="Dismiss"
                onClick={() => onDismiss(popup.id)}
            >
                <CloseIcon size={12} className="icon-inline" />
            </button>
        </div>
    );
}
