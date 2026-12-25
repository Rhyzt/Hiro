import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type RefObject,
} from "react";
import type { CollabUi } from "../app/collabUi";
import { formatClockHHMM } from "../app/storage";
import type { ChatLine, CollabMember } from "../app/useCollabSession";
import { splitChatText } from "../core/collab/chatText";
import {
    MAX_CHAT_CHARS,
    MAX_CHAT_LINES,
    type JoinRequest,
} from "../core/collab/protocol";
import { memberColor } from "../core/collab/roster";
import type { ParsedModTimestamp } from "../core/modTimestamp";
import type {
    CollabJoinPolicy,
    CollabMemberRole,
    Settings,
} from "../core/settings";
import { CollabAvatar } from "./CollabPeersChip";

export type CollabPanelTab = "session" | "chat";

interface CollabPanelProps {
    ui: CollabUi;
    settings: Settings;
    onChangeSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    tab: CollabPanelTab;
    onChangeTab: (tab: CollabPanelTab) => void;
    unreadCount: number;
    // The unsent message: outlives the chat, which unmounts behind other tabs
    draftRef: RefObject<string>;
    // The timestamp Ctrl+C copies for the selection ("" without one)
    selectionTimestamp: () => string;
    // Seeks there and selects the notes it lists (like the time readout)
    onOpenTimestamp: (stamp: ParsedModTimestamp) => void;
    onPingCurrentTime: () => void;
}

// The uid shown next to names where people are told apart for good
// (whitelist, blocks, requests)
function longUid(uid: string): string {
    return uid.slice(0, 8);
}

// mm:ss:mmm, like osu! timestamps (so it is clickable in the chat)
function stampTime(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const pad = (v: number, n: number) => String(v).padStart(n, "0");
    return `${pad(Math.floor(safe / 60000), 2)}:${pad(
        Math.floor((safe % 60000) / 1000),
        2,
    )}:${pad(safe % 1000, 3)}`;
}

// The tooltip of a chat timestamp (the link only shows its time)
function stampTitle(label: string, notes: number): string {
    if (notes === 0) return `Go to ${label}`;
    return `Go to ${label} and select ${notes} ${notes === 1 ? "note" : "notes"}`;
}

const POLICY_LABELS: Record<CollabJoinPolicy, string> = {
    open: "Anyone with the invite",
    ask: "Ask me first",
    whitelistOnly: "Whitelist only",
};

// The Collab dock block: hosting / joining, the session's mappers and its
// chat
export function CollabPanel(props: CollabPanelProps) {
    const { ui, tab, onChangeTab, unreadCount } = props;
    return (
        <>
            <section className="panel-section">
                <div className="sub-tabs">
                    <button
                        className={`sub-tab accent${tab === "session" ? " active" : ""}`}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onChangeTab("session");
                        }}
                    >
                        Session
                        {ui.joinRequests.length > 0 && ` (${ui.joinRequests.length})`}
                    </button>
                    <button
                        className={`sub-tab accent${tab === "chat" ? " active" : ""}`}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onChangeTab("chat");
                        }}
                    >
                        Chat{unreadCount > 0 && ` (${unreadCount})`}
                    </button>
                </div>
            </section>
            {tab === "session" ? <SessionTab {...props} /> : <ChatTab {...props} />}
        </>
    );
}

function SessionTab({ ui, settings, onChangeSetting }: CollabPanelProps) {
    const [invite, setInvite] = useState("");

    if (ui.role === null) {
        if (ui.connecting || ui.waitingForHost || ui.waitingForOldConnection) {
            return (
                <section className="panel-section">
                    <div className="panel-hint">
                        {ui.waitingForHost
                            ? "Waiting for the host to let you in…"
                            : ui.waitingForOldConnection
                              ? "Waiting for your previous connection to close…"
                              : "Connecting…"}
                    </div>
                    {(ui.waitingForHost ||
                        ui.waitingForOldConnection ||
                        ui.connecting) && (
                        <button className="full-btn" onClick={ui.cancelJoin}>
                            Cancel
                        </button>
                    )}
                </section>
            );
        }
        return (
            <>
                <section className="panel-section">
                    <h3 className="section-title">Host</h3>
                    <button
                        className="full-btn"
                        disabled={!ui.canHost}
                        title={
                            ui.canHost
                                ? "Share this map: the invite is copied to the clipboard"
                                : "Open an editable map first"
                        }
                        onClick={ui.host}
                    >
                        Host this map
                    </button>
                    <PolicyControls settings={settings} onChangeSetting={onChangeSetting} />
                </section>
                <section className="panel-section">
                    <h3 className="section-title">Join</h3>
                    <form
                        className="inline-row"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (invite.trim() !== "") ui.join(invite.trim());
                        }}
                    >
                        <input
                            type="text"
                            style={{ flex: 1, minWidth: 0 }}
                            value={invite}
                            placeholder="Paste an invite (HIRO2-…)"
                            onChange={(e) => setInvite(e.target.value)}
                        />
                        <button
                            type="submit"
                            className="btn-compact"
                            disabled={invite.trim() === ""}
                        >
                            Join
                        </button>
                    </form>
                    {ui.joinError !== null && (
                        <div className="collab-join-error">{ui.joinError}</div>
                    )}
                    {ui.canSaveCopy && (
                        <button className="full-btn" onClick={ui.saveCopy}>
                            Save a copy of the last session
                        </button>
                    )}
                </section>
            </>
        );
    }

    if (ui.role === "guest") return <GuestSession ui={ui} settings={settings} onChangeSetting={onChangeSetting} />;
    return <HostSession ui={ui} settings={settings} onChangeSetting={onChangeSetting} />;
}

interface PolicyControlsProps {
    settings: Settings;
    onChangeSetting: CollabPanelProps["onChangeSetting"];
}

// Who may join and as what (saved settings: they apply to every session)
function PolicyControls({ settings, onChangeSetting }: PolicyControlsProps) {
    return (
        <>
            <label className="field-row">
                <span className="field-label">Who may join</span>
                <select
                    value={settings.collabJoinPolicy}
                    onChange={(e) =>
                        onChangeSetting(
                            "collabJoinPolicy",
                            e.target.value as CollabJoinPolicy,
                        )
                    }
                >
                    {(Object.keys(POLICY_LABELS) as CollabJoinPolicy[]).map((p) => (
                        <option key={p} value={p}>
                            {POLICY_LABELS[p]}
                        </option>
                    ))}
                </select>
            </label>
            <label className="field-row">
                <span className="field-label">New mappers join as</span>
                <select
                    value={settings.collabDefaultRole}
                    onChange={(e) =>
                        onChangeSetting(
                            "collabDefaultRole",
                            e.target.value as CollabMemberRole,
                        )
                    }
                >
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer (view only)</option>
                </select>
            </label>
            <span className="panel-hint">
                Whitelisted mappers ({settings.collabWhitelist.length}) join without
                asking. Manage the list in Options → Collab.
            </span>
        </>
    );
}

interface SessionViewProps {
    ui: CollabUi;
    settings: Settings;
    onChangeSetting: CollabPanelProps["onChangeSetting"];
}

function HostSession({ ui, settings, onChangeSetting }: SessionViewProps) {
    const whitelisted = new Set(settings.collabWhitelist.map((e) => e.uid));
    return (
        <>
            <section className="panel-section">
                <h3 className="section-title">Invite</h3>
                <code className="collab-invite" title={ui.invite ?? ""}>
                    {ui.invite ?? "…"}
                </code>
                <div className="inline-row">
                    <button
                        className="btn-compact"
                        disabled={ui.invite === null}
                        onClick={ui.copyInvite}
                    >
                        Copy
                    </button>
                    <button
                        className="btn-compact"
                        title="The old invite stops letting new mappers in (those already in may still rejoin)"
                        onClick={ui.newInvite}
                    >
                        New invite
                    </button>
                </div>
                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={!ui.roomLocked}
                        onChange={(e) => ui.setRoomLocked(!e.target.checked)}
                    />
                    <span>Allow new mappers</span>
                </label>
                <PolicyControls settings={settings} onChangeSetting={onChangeSetting} />
            </section>

            {ui.joinRequests.length > 0 && (
                <section className="panel-section">
                    <h3 className="section-title">
                        Waiting to join ({ui.joinRequests.length})
                    </h3>
                    {ui.joinRequests.map((r) => (
                        <JoinRequestRow key={r.requestId} request={r} ui={ui} />
                    ))}
                </section>
            )}

            <section className="panel-section">
                <h3 className="section-title">Mappers ({ui.members.length})</h3>
                {ui.members.map((m) => (
                    <div key={m.clientId} className="collab-member">
                        <div className="collab-chip-row">
                            <CollabAvatar member={m} size={24} />
                            <span className="collab-chip-name">
                                <span>{m.label}</span>
                                <span className="collab-chip-uid">#{longUid(m.uid)}</span>
                            </span>
                            {m.isSelf ? (
                                <span className="pill accent">You · Host</span>
                            ) : (
                                <select
                                    value={m.role}
                                    title="Viewers see everything live but cannot edit"
                                    onChange={(e) =>
                                        ui.setRole(
                                            m.clientId,
                                            e.target.value as CollabMemberRole,
                                        )
                                    }
                                >
                                    <option value="editor">Editor</option>
                                    <option value="viewer">Viewer</option>
                                </select>
                            )}
                        </div>
                        {!m.isSelf && (
                            <MemberActions
                                member={m}
                                ui={ui}
                                whitelisted={whitelisted.has(m.uid)}
                            />
                        )}
                    </div>
                ))}
            </section>

            {ui.blocked.length > 0 && (
                <section className="panel-section">
                    <h3 className="section-title">Blocked this session</h3>
                    {ui.blocked.map((b) => (
                        <div key={b.uid} className="inline-row">
                            <span>
                                {b.name || "Mapper"}{" "}
                                <span className="collab-chip-uid">#{longUid(b.uid)}</span>
                            </span>
                            <button className="btn-compact" onClick={() => ui.unblock(b.uid)}>
                                Unblock
                            </button>
                        </div>
                    ))}
                </section>
            )}

            <section className="panel-section">
                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={settings.collabAutoAcceptUploads}
                        onChange={(e) =>
                            onChangeSetting("collabAutoAcceptUploads", e.target.checked)
                        }
                    />
                    <span>Take guests' backgrounds and hitsounds without asking</span>
                </label>
                <button className="full-btn danger-text" onClick={ui.leave}>
                    End session
                </button>
            </section>
        </>
    );
}

function JoinRequestRow({ request, ui }: { request: JoinRequest; ui: CollabUi }) {
    return (
        <div className="collab-member">
            <div className="collab-chip-row">
                <CollabAvatar
                    member={{
                        name: request.name,
                        avatar: request.avatar,
                        color: memberColor(request),
                    }}
                    size={24}
                />
                <span className="collab-chip-name">
                    <span>{request.name}</span>
                    <span className="collab-chip-uid">#{longUid(request.uid)}</span>
                </span>
            </div>
            <div className="seg-inline">
                <button className="btn-compact" onClick={() => ui.answerJoin(request, true, false)}>
                    Accept
                </button>
                <button
                    className="btn-compact"
                    title="Let them in and add them to your whitelist"
                    onClick={() => ui.answerJoin(request, true, true)}
                >
                    Always allow
                </button>
                <button
                    className="btn-compact danger-text"
                    onClick={() => ui.answerJoin(request, false, false)}
                >
                    Deny
                </button>
            </div>
        </div>
    );
}

interface MemberActionsProps {
    member: CollabMember;
    ui: CollabUi;
    whitelisted: boolean;
}

function MemberActions({ member, ui, whitelisted }: MemberActionsProps) {
    return (
        <div className="seg-inline">
            <button
                className="btn-compact"
                disabled={whitelisted}
                title={
                    whitelisted
                        ? "Already on your whitelist"
                        : "They will join your sessions without asking"
                }
                onClick={() => ui.addToWhitelist({ uid: member.uid, name: member.name })}
            >
                {whitelisted ? "Whitelisted" : "Whitelist"}
            </button>
            <button
                className="btn-compact"
                title="Remove from the session (they may ask to join again)"
                onClick={() => ui.kick(member, false)}
            >
                Kick
            </button>
            <button
                className="btn-compact danger-text"
                title="Remove and keep them out for the rest of this session"
                onClick={() => ui.kick(member, true)}
            >
                Kick & block
            </button>
        </div>
    );
}

function GuestSession({ ui, settings, onChangeSetting }: SessionViewProps) {
    const host = ui.members.find((m) => m.isHost);
    const viewer = ui.self?.role === "viewer";
    return (
        <>
            <section className="panel-section">
                <h3 className="section-title">Session</h3>
                {host && (
                    <div className="collab-chip-row">
                        <CollabAvatar member={host} size={24} />
                        <span className="collab-chip-name">
                            <span>{host.label}</span>
                            <span className="collab-chip-uid">Host</span>
                        </span>
                    </div>
                )}
                <div className="inline-row">
                    <span className="field-label">Your role</span>
                    <span className={`pill ${viewer ? "warn-pill" : "accent"}`}>
                        {viewer ? "View only" : "Editor"}
                    </span>
                </div>
                {ui.hostSave && (
                    <div className="panel-hint">
                        {ui.hostSave.dirty
                            ? "The host has unsaved changes."
                            : ui.hostSave.savedAt !== null
                              ? `The host saved at ${formatClockHHMM(new Date(ui.hostSave.savedAt))}.`
                              : "The host's map is saved."}
                    </div>
                )}
                {ui.reconnecting && (
                    <div className="panel-hint">Reconnecting to the host…</div>
                )}
                <div className="panel-hint">
                    {ui.members.length} {ui.members.length === 1 ? "mapper" : "mappers"} in
                    the session
                </div>
            </section>
            <section className="panel-section">
                <h3 className="section-title">Map files</h3>
                <div className="seg-inline">
                    <button className="btn-compact" onClick={ui.downloadFiles}>
                        Download files
                    </button>
                    <button className="btn-compact" onClick={ui.downloadVideo}>
                        Download video
                    </button>
                </div>
                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={settings.collabAutoDownloadFiles}
                        onChange={(e) =>
                            onChangeSetting("collabAutoDownloadFiles", e.target.checked)
                        }
                    />
                    <span>Download files the host adds automatically</span>
                </label>
                <button className="full-btn" disabled={!ui.canSaveCopy} onClick={ui.saveCopy}>
                    Save a copy to Workspace
                </button>
                <button className="full-btn danger-text" onClick={ui.leave}>
                    Leave session
                </button>
            </section>
        </>
    );
}

function ChatTab({
    ui,
    draftRef,
    selectionTimestamp,
    onOpenTimestamp,
    onPingCurrentTime,
}: CollabPanelProps) {
    const [draft, setDraft] = useState(draftRef.current);
    const [notice, setNotice] = useState<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const inSession = ui.role !== null;

    useEffect(() => {
        draftRef.current = draft;
    }, [draft, draftRef]);

    // New lines scroll into view
    useEffect(() => {
        const list = listRef.current;
        if (list) list.scrollTop = list.scrollHeight;
    }, [ui.chat]);

    // The box grows with its lines (up to its max-height)
    useLayoutEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        input.style.height = "auto";
        input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
    }, [draft, inSession]);

    function send() {
        const result = ui.sendChat(draft);
        if (result === "sent") {
            setDraft("");
            setNotice(null);
        } else if (result === "tooFast") {
            setNotice("Slow down — a few messages per 5 seconds at most.");
        } else if (result === "offline") {
            setNotice("Not connected to the session right now.");
        }
    }

    function insertSelection() {
        const stamp = selectionTimestamp();
        if (stamp === "") {
            setNotice("Select some notes first.");
            return;
        }
        setNotice(null);
        setDraft((d) => (d === "" || /\s$/.test(d) ? `${d}${stamp}` : `${d} ${stamp}`));
        inputRef.current?.focus();
    }

    if (!inSession) {
        return (
            <section className="panel-section">
                <div className="panel-hint">Host or join a session to chat.</div>
            </section>
        );
    }

    return (
        <section className="panel-section collab-chat">
            <div className="collab-chat-list" ref={listRef}>
                {ui.chat.length === 0 ? (
                    <div className="panel-hint">
                        No messages yet. Timestamps (Ctrl+C on a selection) become links.
                    </div>
                ) : (
                    ui.chat.map((line) => (
                        <ChatLineView
                            key={line.key}
                            line={line}
                            ui={ui}
                            onOpenTimestamp={onOpenTimestamp}
                        />
                    ))
                )}
            </div>
            {notice !== null && <div className="panel-hint">{notice}</div>}
            <form
                className="inline-row collab-chat-form"
                onSubmit={(e) => {
                    e.preventDefault();
                    send();
                }}
            >
                <textarea
                    ref={inputRef}
                    rows={1}
                    value={draft}
                    maxLength={MAX_CHAT_CHARS}
                    placeholder="Message"
                    title="Enter sends, Shift+Enter starts a new line"
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                        if (!e.shiftKey) {
                            e.preventDefault();
                            if (draft.trim() !== "") send();
                        } else if (draft.split("\n").length >= MAX_CHAT_LINES) {
                            e.preventDefault();
                        }
                    }}
                />
                <button type="submit" className="btn-compact" disabled={draft.trim() === ""}>
                    Send
                </button>
            </form>
            <div className="seg-inline">
                <button
                    className="btn-compact"
                    title="Add the timestamp of the selected notes (like Ctrl+C)"
                    onClick={insertSelection}
                >
                    Insert selection
                </button>
                <button
                    className="btn-compact"
                    title="Point everyone at the current time"
                    onClick={onPingCurrentTime}
                >
                    Ping current time
                </button>
            </div>
        </section>
    );
}

interface ChatLineViewProps {
    line: ChatLine;
    ui: CollabUi;
    onOpenTimestamp: (stamp: ParsedModTimestamp) => void;
}

function ChatLineView({ line, ui, onOpenTimestamp }: ChatLineViewProps) {
    const time = formatClockHHMM(new Date(line.kind === "message" ? line.entry.at : line.at));
    if (line.kind === "ping") {
        return (
            <div className="collab-chat-line ping">
                <span className="collab-chat-time">{time}</span>
                <span style={{ color: line.color }}>{line.name}</span>
                <span> pinged </span>
                <button
                    className="collab-chat-stamp"
                    onClick={() => onOpenTimestamp({ timeMs: line.time, notes: [] })}
                >
                    {stampTime(line.time)}
                </button>
            </div>
        );
    }
    const { entry } = line;
    const member = ui.members.find((m) => m.uid === entry.uid);
    const color = member?.color ?? memberColor(entry);
    return (
        <div className="collab-chat-line">
            <CollabAvatar
                member={{ name: entry.name, avatar: member?.avatar, color }}
                size={18}
            />
            <div className="collab-chat-body">
                <div>
                    <span className="collab-chat-name" style={{ color }}>
                        {member?.label ?? entry.name}
                    </span>
                    <span className="collab-chat-time">{time}</span>
                </div>
                <div className="collab-chat-text">
                    {splitChatText(entry.text).map((part, i) =>
                        part.kind === "text" ? (
                            <span key={i}>{part.text}</span>
                        ) : (
                            <button
                                key={i}
                                className="collab-chat-stamp"
                                title={stampTitle(part.label, part.stamp.notes.length)}
                                onClick={() => onOpenTimestamp(part.stamp)}
                            >
                                {part.label}
                            </button>
                        ),
                    )}
                </div>
            </div>
        </div>
    );
}
