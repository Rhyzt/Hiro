import { useEffect, useRef, useState } from "react";
import { applyOps, diffChart } from "../core/collab/chartOps";
import {
    applyLocalChange,
    applyLocalUndo,
    canRedo,
    canUndo,
    CHECKPOINT_IDLE_MS,
    checkpointDue,
    createCollabClient,
    receiveBatch,
    receiveIdBlock,
    rejectBatch,
    rejoinCollabClient,
    type CollabClient,
    type LocalChangeResult,
} from "../core/collab/clientState";
import { PingStore } from "../core/collab/pings";
import { takeRateSlot } from "../core/collab/rateLimit";
import type {
    AssetEntry,
    AssetEvent,
    AssetOffer,
} from "../core/collab/assets";
import { LoopbackSequencer } from "../core/collab/loopback";
import { ensureUniqueNoteIds } from "../core/collab/noteIds";
import { PresenceOutbox, PresenceStore } from "../core/collab/presence";
import {
    CHAT_RATE,
    cleanChatText,
    MAX_CHAT_HISTORY,
    PING_RATE,
    type ChatEntry,
    type ClientId,
    type CollabConnection,
    type CollabCursor,
    type CollabPeer,
    type CollabProfile,
    type CollabWelcome,
    type HostSaveState,
    type JoinRequest,
    type MemberRole,
    type ServerMessage,
} from "../core/collab/protocol";
import {
    createRoster,
    memberColor,
    peerLabel,
    rosterJoin,
    rosterLeave,
    rosterPeers,
    rosterUpdate,
    type Roster,
    type RosterEvent,
} from "../core/collab/roster";
import { withForeignSectionsLocked } from "../core/collab/sectionAccess";
import { breakUndoMerge, type OpUndoStack } from "../core/collab/undo";
import type { Chart } from "../core/model";
import {
    answerCollabJoin,
    CollabJoinError,
    hostCollabSession,
    JOIN_CODE_SAME_ID_IN_SESSION,
    joinCollabSession,
    kickCollabMember,
    leaveCollabSession,
    newSessionToken,
    type HostCollabOptions,
} from "../platform/collabTransport";
import { pruneSelectedIds } from "./storage";

// One-way delay of the loopback test mode, so confirmations come back late
// like on a real connection (local edits must still feel instant)
export const LOOPBACK_TEST_LATENCY_MS = 100;

// A guest whose connection dropped rejoins with its invite after each of
// these waits (about 30 s in total), then gives up
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
// A join refused because this mapper's collab ID is still in the session
// (its Hiro crashed and the host has not noticed yet: QUIC's idle timeout
// is 30 s) tries again this often, for this long
export const SAME_ID_RETRY_DELAY_MS = 5000;
export const SAME_ID_RETRY_FOR_MS = 40_000;
const RECONNECT_TOAST_INTERVAL_MS = 2500;
const REFUSED_TOAST_INTERVAL_MS = 2500;
// Profile changes (a color being dragged) go out at most this often
const PROFILE_SEND_INTERVAL_MS = 250;

// Someone in the session as the editor shows them
export interface CollabMember extends CollabPeer {
    // The name, plus "#abcd" when another mapper online has the same name
    label: string;
    color: string;
    isHost: boolean;
    isSelf: boolean;
}

export interface CollabSelf {
    clientId: ClientId;
    uid: string;
    isHost: boolean;
    // A viewer sees everything live but cannot edit
    role: MemberRole;
}

// What sendChat did with a message
export type ChatSendResult = "sent" | "empty" | "tooFast" | "offline";

// A line of the chat as this mapper sees it: a message, or a ping someone
// made (pings are not kept by the sequencer, so only those seen live show)
export type ChatLine =
    | { kind: "message"; key: string; entry: ChatEntry }
    | {
          kind: "ping";
          key: string;
          clientId: ClientId;
          uid: string;
          name: string;
          color: string;
          time: number;
          at: number;
      };

function messageLines(entries: readonly ChatEntry[]): ChatLine[] {
    return entries.map((entry) => ({
        kind: "message",
        key: `m${entry.id}`,
        entry,
    }));
}

function appendLine(lines: readonly ChatLine[], line: ChatLine): ChatLine[] {
    const next = [...lines, line];
    return next.length > MAX_CHAT_HISTORY
        ? next.slice(next.length - MAX_CHAT_HISTORY)
        : next;
}

// loopback: test mode with an in-memory sequencer; host: this Hiro runs the
// sequencer and owns the map file; guest: joined someone else's session
export type CollabRole = "loopback" | "host" | "guest";

// A session start that was abandoned (left, or the map changed) while it was
// still connecting
export class CollabCancelledError extends Error {
    constructor() {
        super("The collab session was cancelled");
        this.name = "CollabCancelledError";
    }
}

export interface CollabCommitOptions {
    mergeKey?: string;
    // Selection the edit asks for (undefined keeps the current one)
    selectedIds?: ReadonlySet<number>;
    // Do nothing when the chart did not change, selection included
    skipUnchanged: boolean;
    breakMerge?: boolean;
    // Chart a precomputed edit was built from (paste, plugin runs): only
    // what it changed is applied, so edits that arrived since are kept
    base?: Chart;
    // Not an Undo step (the map file changed, see LocalChangeOptions)
    skipUndo?: boolean;
    // Name of the Undo step (History panel)
    label?: string;
}

export interface CollabLeft {
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    role: CollabRole;
}

export interface UseCollabSessionOptions {
    // Shows a chart and selection in the editor. While a session is active
    // the solo history keeps no steps: Undo / Redo live in the session.
    publish: (chart: Chart, selectedIds: ReadonlySet<number>) => void;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    // The session ended from the other side (host left, connection lost)
    onSessionEnded: (left: CollabLeft & { reason: string }) => void;
    // Map files (see core/collab/assets.ts)
    onAssetsChanged: (entries: AssetEntry[]) => void;
    onAssetEvent: (event: AssetEvent) => void;
    onAssetOffer: (offer: AssetOffer) => void;
    onOfferAnswered: (answer: {
        offerId: number;
        accepted: boolean;
        fileName?: string;
        reason?: string;
    }) => void;
    // A guest got back into the session after its connection dropped
    onReconnected: (welcome: CollabWelcome) => void;
    // What the others see of this mapper (read when joining or rejoining)
    getProfile: () => CollabProfile;
    // A chat message arrived (this mapper's own included)
    onChat?: (entry: ChatEntry, fromSelf: boolean) => void;
    // Host: someone asks to join
    onJoinRequest?: (request: JoinRequest) => void;
    // This mapper's role changed (the host made it a viewer or an editor)
    onRoleChanged?: (role: MemberRole) => void;
}

export interface HostStartResult {
    invite: string;
    // Map files that could not be shared, with the reason
    skipped: string[];
}

export interface JoinResult {
    welcome: CollabWelcome;
    // This guest's folder for the map files
    sessionDir: string;
}

export interface CollabSession {
    active: boolean;
    role: CollabRole | null;
    canUndo: boolean;
    canRedo: boolean;
    // A guest is getting back into the session (edits are paused)
    reconnecting: boolean;
    // Everyone online, the host first (this mapper included)
    members: readonly CollabMember[];
    // This mapper in the session (null when not in one)
    self: CollabSelf | null;
    // Guests: whether the host's map is saved (null until the host says)
    hostSave: HostSaveState | null;
    // Host: mappers waiting to be let in
    joinRequests: readonly JoinRequest[];
    // The session's chat, oldest first (never stored anywhere)
    chat: readonly ChatLine[];
    // A join is waiting for the host to let this mapper in
    waitingForHost: boolean;
    // A join waits for this mapper's previous connection to close (its
    // collab ID is still in the session) and tries again meanwhile
    waitingForOldConnection: boolean;
    // The other mappers' cursors and selections (read every frame)
    presence: PresenceStore;
    // Pings on the map (read every frame while one shows)
    pings: PingStore;
    // Host: makes a guest a viewer or an editor
    setRole: (clientId: ClientId, role: MemberRole) => void;
    sendChat: (text: string) => ChatSendResult;
    // A ping at `time` (x: lane widths; absent: the whole width); false
    // when too many were sent just now
    sendPing: (time: number, x?: number) => boolean;
    // Host: lets a waiting mapper in or not (`always`: whitelist them too)
    answerJoinRequest: (
        request: JoinRequest,
        accept: boolean,
        always: boolean,
    ) => Promise<void>;
    // Host: removes a guest (`block`: for the rest of the session)
    kick: (clientId: ClientId, block: boolean) => Promise<void>;
    // This mapper is a viewer (for event handlers)
    isViewer: () => boolean;
    // Where this mapper's mouse is on the playfield (null: outside it)
    setPointer: (cursor: CollabCursor | null) => void;
    // This mapper is AFK, or back (kept for the sessions that start later)
    setAfk: (afk: boolean) => void;
    // This mapper changed its name, picture or color: the others see it
    // at once (does nothing outside a session)
    setProfile: (profile: CollabProfile) => void;
    // Host: tells the guests whether the map is saved
    setHostSaveState: (state: HostSaveState) => void;
    // The chart the session shows now (null outside a session); unlike the
    // editor state it is up to date right after commit()
    getView: () => Chart | null;
    // For event handlers and async code (does not wait for a render)
    isActive: () => boolean;
    isGuest: () => boolean;
    isHost: () => boolean;
    // A host / join is still connecting
    isStarting: () => boolean;
    startLoopbackTest: (chart: Chart, selectedIds: ReadonlySet<number>) => void;
    // Starts a network session from `chart` and returns its invite.
    // `getLatest` gives the chart once connected, so solo edits made while
    // connecting are sent to the session too.
    startHost: (
        chart: Chart,
        selectedIds: ReadonlySet<number>,
        getLatest: () => Chart,
        hostOptions: HostCollabOptions,
    ) => Promise<HostStartResult>;
    // Joins with an invite; the host's chart is now in the editor
    join: (invite: string) => Promise<JoinResult>;
    // Leaves the session (or cancels a start) and returns what the editor
    // shows, or null when no session was active
    stop: () => CollabLeft | null;
    commit: (change: (c: Chart) => Chart, options: CollabCommitOptions) => void;
    setSelection: (ids: ReadonlySet<number>) => void;
    undo: () => void;
    redo: () => void;
    breakMerge: () => void;
    // Local Undo / Redo steps (History panel); null outside a session
    undoStack: () => OpUndoStack | null;
}

interface CollabStatus {
    role: CollabRole | null;
    canUndo: boolean;
    canRedo: boolean;
    reconnecting: boolean;
    members: readonly CollabMember[];
    self: CollabSelf | null;
    hostSave: HostSaveState | null;
    joinRequests: readonly JoinRequest[];
    chat: readonly ChatLine[];
    waitingForHost: boolean;
    waitingForOldConnection: boolean;
}

const NO_MEMBERS: readonly CollabMember[] = [];
const NO_REQUESTS: readonly JoinRequest[] = [];
const NO_CHAT: readonly ChatLine[] = [];

const INACTIVE: CollabStatus = {
    role: null,
    canUndo: false,
    canRedo: false,
    reconnecting: false,
    members: NO_MEMBERS,
    self: null,
    hostSave: null,
    joinRequests: NO_REQUESTS,
    chat: NO_CHAT,
    waitingForHost: false,
    waitingForOldConnection: false,
};

function membersOf(roster: Roster): CollabMember[] {
    return rosterPeers(roster).map((peer) => ({
        ...peer,
        label: peerLabel(roster, peer),
        color: memberColor(peer),
        isHost: peer.clientId === roster.hostClientId,
        isSelf: peer.clientId === roster.selfClientId,
    }));
}

function eventText(event: NonNullable<RosterEvent>, label: string): string {
    switch (event.kind) {
        case "joined":
            return `${label} joined the session`;
        case "rejoined":
            return `${label} rejoined the session`;
        case "left":
            return `${label} left the session`;
    }
}

// One session, from the moment it starts connecting. Messages for a session
// that is no longer current are dropped; messages that arrive before its
// client exists (or while a guest rejoins) wait in `early`.
interface LiveSession {
    role: CollabRole;
    early: ServerMessage[];
    // Bumped on every rejoin: messages from an older connection (its last
    // "connection lost" included) are dropped
    generation: number;
    // Guests: what a rejoin needs
    invite?: string;
    sessionDir?: string;
    // The latest join (what leaveCollabSession ends)
    token?: string;
    reconnecting?: boolean;
    // A join waits for the host to let this mapper in
    waitingForHost?: boolean;
    // A join waits for this mapper's previous connection to close
    waitingForOldConnection?: boolean;
}

// Profile changes waiting to be sent (see setProfile)
interface ProfileOutbox {
    // The profile the session knows (compared as profileKey)
    sentKey: string;
    pending: CollabProfile | null;
    lastSentAt: number;
    timer: number | null;
}

function profileKey(profile: CollabProfile): string {
    return JSON.stringify([
        profile.name,
        profile.avatar ?? "",
        profile.color ?? "",
    ]);
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function sameIds(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
    if (a === b) return true;
    if (a.size !== b.size) return false;
    for (const id of a) if (!b.has(id)) return false;
    return true;
}

// Collaborative editing of the open chart. Every edit runs here instead of
// the snapshot history: it becomes ops, applies to the view at once and goes
// to the sequencer (in memory for the loopback test mode, in Rust for a
// network session).
//
// The session state lives in refs and every step runs outside React state
// updaters: StrictMode calls updaters twice, and sending ops or recording
// Undo must happen once.
export function useCollabSession(
    options: UseCollabSessionOptions,
): CollabSession {
    const publishRef = useRef(options.publish);
    publishRef.current = options.publish;
    const toastRef = useRef(options.showStageToast);
    toastRef.current = options.showStageToast;
    const endedRef = useRef(options.onSessionEnded);
    endedRef.current = options.onSessionEnded;
    const optionsRef = useRef(options);
    optionsRef.current = options;

    const liveRef = useRef<LiveSession | null>(null);
    const clientRef = useRef<CollabClient | null>(null);
    const connectionRef = useRef<CollabConnection | null>(null);
    const selectionRef = useRef<ReadonlySet<number>>(new Set());
    const pausedToastAtRef = useRef(0);
    const refusedToastAtRef = useRef(0);
    const rosterRef = useRef<Roster | null>(null);
    const membersRef = useRef<readonly CollabMember[]>(NO_MEMBERS);
    const outboxRef = useRef<PresenceOutbox | null>(null);
    const afkRef = useRef(false);
    const profileOutRef = useRef<ProfileOutbox>({
        sentKey: "",
        pending: null,
        lastSentAt: -Infinity,
        timer: null,
    });
    // Guests: the host's save state; host: the one sent last (as a key)
    const hostSaveRef = useRef<HostSaveState | null>(null);
    const sentHostSaveRef = useRef("");
    // Host: sequence number of the last checkpoint, and the idle timer
    const checkpointSeqRef = useRef(0);
    const checkpointTimerRef = useRef<number | null>(null);
    const presenceRef = useRef<PresenceStore | null>(null);
    presenceRef.current ??= new PresenceStore();
    const presence = presenceRef.current;
    const pingsRef = useRef<PingStore | null>(null);
    pingsRef.current ??= new PingStore();
    const pings = pingsRef.current;
    // Host: waiting join requests; everyone: the chat and this mapper's
    // recent sends (rate limits, checked before the sequencer drops them)
    const joinRequestsRef = useRef<readonly JoinRequest[]>(NO_REQUESTS);
    const chatRef = useRef<readonly ChatLine[]>(NO_CHAT);
    const chatTimesRef = useRef<number[]>([]);
    const pingTimesRef = useRef<number[]>([]);
    const [status, setStatus] = useState<CollabStatus>(INACTIVE);

    function selfOf(client: CollabClient): CollabSelf {
        const { clientId, hostId, uid } = client.state;
        const role =
            membersRef.current.find((m) => m.clientId === clientId)?.role ??
            "editor";
        return { clientId, uid, isHost: clientId === hostId, role };
    }

    function syncStatus(client: CollabClient | null) {
        const live = liveRef.current;
        const role = live?.role ?? null;
        const next: CollabStatus =
            client === null || role === null
                ? live?.waitingForHost === true
                    ? { ...INACTIVE, waitingForHost: true }
                    : live?.waitingForOldConnection === true
                      ? { ...INACTIVE, waitingForOldConnection: true }
                      : INACTIVE
                : {
                      role,
                      canUndo: canUndo(client),
                      canRedo: canRedo(client),
                      reconnecting: live?.reconnecting === true,
                      members: membersRef.current,
                      self: selfOf(client),
                      hostSave: hostSaveRef.current,
                      joinRequests: joinRequestsRef.current,
                      chat: chatRef.current,
                      waitingForHost: false,
                      waitingForOldConnection: false,
                  };
        setStatus((prev) =>
            prev.role === next.role &&
            prev.canUndo === next.canUndo &&
            prev.canRedo === next.canRedo &&
            prev.reconnecting === next.reconnecting &&
            prev.members === next.members &&
            prev.hostSave === next.hostSave &&
            prev.joinRequests === next.joinRequests &&
            prev.chat === next.chat &&
            prev.waitingForHost === next.waitingForHost &&
            prev.waitingForOldConnection === next.waitingForOldConnection &&
            prev.self?.clientId === next.self?.clientId &&
            prev.self?.uid === next.self?.uid &&
            prev.self?.isHost === next.self?.isHost &&
            prev.self?.role === next.self?.role
                ? prev
                : next,
        );
    }

    // The roster changed: members for the UI, peers for the presence store
    function setRoster(roster: Roster | null) {
        rosterRef.current = roster;
        if (roster === null) {
            membersRef.current = NO_MEMBERS;
            presence.clear();
            return;
        }
        const members = membersOf(roster);
        membersRef.current = members;
        presence.setPeers(
            members
                .filter((m) => !m.isSelf)
                .map((m) => ({
                    clientId: m.clientId,
                    color: m.color,
                    label: m.label,
                    ...(m.avatar !== undefined ? { avatar: m.avatar } : {}),
                })),
        );
    }

    function rosterEvent(roster: Roster, event: RosterEvent) {
        if (event === null) return;
        const label = peerLabel(roster, event.peer);
        toastRef.current(eventText(event, label), "ok");
    }

    // Parts of an edit fell inside sections this mapper may not edit
    function toastRefused() {
        const now = performance.now();
        if (now - refusedToastAtRef.current < REFUSED_TOAST_INTERVAL_MS) return;
        refusedToastAtRef.current = now;
        toastRef.current(
            "Not applied inside locked sections or sections assigned to other mappers",
            "warn",
        );
    }

    // Edits made while a guest rejoins would be lost: refuse them
    function pausedForReconnect(): boolean {
        if (liveRef.current?.reconnecting !== true) return false;
        const now = performance.now();
        if (now - pausedToastAtRef.current > RECONNECT_TOAST_INTERVAL_MS) {
            pausedToastAtRef.current = now;
            toastRef.current(
                "Reconnecting to the session — edits are paused",
                "warn",
            );
        }
        return true;
    }

    function dropJoinRequest(requestId: number) {
        joinRequestsRef.current = joinRequestsRef.current.filter(
            (r) => r.requestId !== requestId,
        );
    }

    function show(client: CollabClient, selection: ReadonlySet<number>) {
        const view = client.state.view;
        const pruned = pruneSelectedIds(view, selection);
        selectionRef.current = pruned;
        outboxRef.current?.setSelection(pruned);
        publishRef.current(view, pruned);
    }

    function receive(msg: ServerMessage) {
        const client = clientRef.current;
        if (client === null) return;
        switch (msg.type) {
            case "batch":
            case "idBlock": {
                const next =
                    msg.type === "batch"
                        ? receiveBatch(client, msg.batch)
                        : receiveIdBlock(client, msg.block);
                clientRef.current = next;
                if (next.state.view !== client.state.view) {
                    show(next, selectionRef.current);
                }
                syncStatus(next);
                if (msg.type === "batch") scheduleCheckpoint(next);
                return;
            }
            case "hostSaveState": {
                const { type: _type, ...state } = msg;
                hostSaveRef.current = state;
                syncStatus(client);
                return;
            }
            case "peerJoined": {
                const roster = rosterRef.current;
                if (roster === null) return;
                const { type: _type, ...peer } = msg;
                const joined = rosterJoin(roster, peer);
                setRoster(joined.roster);
                rosterEvent(joined.roster, joined.event);
                // The newcomer has not seen this mapper's cursor yet
                outboxRef.current?.resendAll();
                syncStatus(client);
                return;
            }
            case "peerLeft": {
                const roster = rosterRef.current;
                if (roster === null) return;
                const left = rosterLeave(roster, msg.clientId, msg.replaced);
                setRoster(left.roster);
                rosterEvent(roster, left.event);
                syncStatus(client);
                return;
            }
            case "peerUpdated": {
                const roster = rosterRef.current;
                if (roster === null) return;
                const { type: _type, ...peer } = msg;
                const before = roster.online.get(peer.clientId)?.role;
                const updated = rosterUpdate(roster, peer);
                if (updated === roster) return;
                setRoster(updated);
                syncStatus(client);
                if (
                    peer.clientId === client.state.clientId &&
                    before !== undefined &&
                    before !== peer.role
                ) {
                    optionsRef.current.onRoleChanged?.(peer.role);
                }
                return;
            }
            case "batchRejected": {
                // This mapper is a viewer: its edit never reached the chart
                const next = rejectBatch(client, msg.batchId);
                if (next === client) return;
                clientRef.current = next;
                show(next, selectionRef.current);
                syncStatus(next);
                return;
            }
            case "chat": {
                chatRef.current = appendLine(chatRef.current, {
                    kind: "message",
                    key: `m${msg.entry.id}`,
                    entry: msg.entry,
                });
                syncStatus(client);
                optionsRef.current.onChat?.(
                    msg.entry,
                    msg.entry.clientId === client.state.clientId,
                );
                return;
            }
            case "ping": {
                const { type: _type, ...ping } = msg;
                const sender = membersRef.current.find(
                    (m) => m.clientId === ping.clientId,
                );
                if (sender === undefined) return;
                pings.add(
                    ping,
                    {
                        color: sender.color,
                        label: sender.label,
                        ...(sender.avatar !== undefined
                            ? { avatar: sender.avatar }
                            : {}),
                    },
                    performance.now(),
                );
                chatRef.current = appendLine(chatRef.current, {
                    kind: "ping",
                    key: `p${ping.clientId}:${ping.at}:${ping.time}`,
                    clientId: ping.clientId,
                    uid: sender.uid,
                    name: sender.label,
                    color: sender.color,
                    time: ping.time,
                    at: ping.at,
                });
                syncStatus(client);
                return;
            }
            case "joinRequest": {
                const { type: _type, ...request } = msg;
                joinRequestsRef.current = [
                    ...joinRequestsRef.current.filter(
                        (r) => r.requestId !== request.requestId,
                    ),
                    request,
                ];
                syncStatus(client);
                optionsRef.current.onJoinRequest?.(request);
                return;
            }
            case "joinRequestClosed":
                dropJoinRequest(msg.requestId);
                syncStatus(client);
                return;
            case "presence": {
                const { type: _type, clientId, ...update } = msg;
                presence.apply(clientId, update);
                return;
            }
            case "assetsChanged":
                optionsRef.current.onAssetsChanged(msg.entries);
                return;
            case "assetOffer": {
                const { type: _type, ...offer } = msg;
                optionsRef.current.onAssetOffer(offer);
                return;
            }
            case "offerAnswered": {
                const { type: _type, ...answer } = msg;
                optionsRef.current.onOfferAnswered(answer);
                return;
            }
            case "sessionClosed": {
                const live = liveRef.current;
                if (
                    msg.retry === true &&
                    live !== null &&
                    live.role === "guest" &&
                    live.invite !== undefined
                ) {
                    void reconnect(live, msg.reason);
                    return;
                }
                const left = stop();
                if (left !== null)
                    endedRef.current({ ...left, reason: msg.reason });
                return;
            }
        }
    }

    // The listener of one session's connection
    function deliverTo(live: LiveSession) {
        const generation = live.generation;
        return (msg: ServerMessage) => {
            if (liveRef.current !== live || live.generation !== generation) {
                return;
            }
            if (clientRef.current === null || live.reconnecting === true) {
                live.early.push(msg);
            } else receive(msg);
        };
    }

    // Files finished by an older connection are still in the session
    // folder, so their events stay valid across a rejoin
    function deliverAssetTo(live: LiveSession) {
        return (event: AssetEvent) => {
            if (liveRef.current === live) optionsRef.current.onAssetEvent(event);
        };
    }

    // Rejoins with the same invite and session folder. The view keeps the
    // last chart meanwhile. On success Undo is kept and the edits the host
    // never received are sent again (rejoinCollabClient); when that cannot
    // be told (a checkpoint passed them), the view is replaced by the
    // host's chart, Undo starts over and those edits are lost.
    async function reconnect(live: LiveSession, reason: string) {
        if (live.reconnecting === true || live.invite === undefined) return;
        live.reconnecting = true;
        live.generation++;
        live.early = [];
        connectionRef.current = null;
        syncStatus(clientRef.current);
        toastRef.current(`${reason} — reconnecting…`, "warn");
        if (live.token !== undefined) await leaveCollabSession(live.token);
        for (const delay of RECONNECT_DELAYS_MS) {
            await wait(delay);
            if (liveRef.current !== live) return;
            const token = newSessionToken();
            live.token = token;
            try {
                const joined = await joinCollabSession(
                    token,
                    live.invite,
                    optionsRef.current.getProfile(),
                    deliverTo(live),
                    deliverAssetTo(live),
                    live.sessionDir,
                );
                if (liveRef.current !== live) {
                    joined.connection.close();
                    return;
                }
                live.sessionDir = joined.sessionDir;
                live.reconnecting = false;
                const old = clientRef.current;
                const kept =
                    old === null
                        ? null
                        : rejoinCollabClient(old, joined.connection.welcome);
                begin(live, joined.connection, selectionRef.current, kept?.client);
                for (const batch of kept?.resend ?? []) {
                    joined.connection.send({
                        type: "submit",
                        batchId: batch.batchId,
                        ops: [...batch.ops],
                    });
                }
                optionsRef.current.onReconnected(joined.connection.welcome);
                if (kept === null) {
                    toastRef.current(
                        "Reconnected — Undo was reset; edits the host had not received were lost",
                        "ok",
                    );
                } else {
                    const resent = kept.resend.length;
                    toastRef.current(
                        resent > 0
                            ? `Reconnected — ${resent} ${resent === 1 ? "edit" : "edits"} the host had missed were sent again`
                            : "Reconnected",
                        "ok",
                    );
                }
                return;
            } catch (e) {
                if (liveRef.current !== live) return;
                console.warn("[collab] rejoin failed", e);
                await leaveCollabSession(token);
            }
        }
        if (liveRef.current !== live) return;
        live.reconnecting = false;
        const left = stop();
        if (left !== null) {
            endedRef.current({
                ...left,
                reason: "Could not reconnect to the host",
            });
        }
    }

    // `kept`: a rejoining guest's client (rejoinCollabClient); otherwise a
    // new one is made from the welcome
    function begin(
        live: LiveSession,
        connection: CollabConnection,
        selectedIds: ReadonlySet<number>,
        kept?: CollabClient,
    ) {
        const welcome = connection.welcome;
        const client = kept ?? createCollabClient(welcome);
        connectionRef.current = connection;
        clientRef.current = client;
        hostSaveRef.current = welcome.hostSaveState;
        sentHostSaveRef.current = "";
        live.waitingForHost = false;
        // A rejoin gets the chat again (what it missed included)
        chatRef.current = messageLines(welcome.chat);
        clearCheckpointTimer();
        checkpointSeqRef.current = welcome.baseSeq;
        // The session knows the profile this mapper joined with
        const own = welcome.peers.find((p) => p.clientId === welcome.clientId);
        resetProfileOutbox(own !== undefined ? profileKey(own) : "");
        setRoster(createRoster(welcome.peers, welcome.clientId, welcome.hostId));
        outboxRef.current?.stop();
        outboxRef.current = new PresenceOutbox(
            (update) => {
                if (connectionRef.current === connection) {
                    connection.send({ type: "presence", ...update });
                }
            },
            {
                now: () => performance.now(),
                schedule: (run, delayMs) => {
                    window.setTimeout(run, delayMs);
                },
            },
        );
        outboxRef.current.setAfk(afkRef.current);
        show(client, selectedIds);
        syncStatus(client);
        const early = live.early.splice(0);
        for (const msg of early) {
            if (liveRef.current !== live) break;
            receive(msg);
        }
    }

    function handle(result: LocalChangeResult | null) {
        if (result === null) return;
        const previous = clientRef.current;
        const connection = connectionRef.current;
        clientRef.current = result.client;
        if (connection !== null) {
            if (result.batch !== null) {
                connection.send({
                    type: "submit",
                    batchId: result.batch.batchId,
                    ops: [...result.batch.ops],
                });
            }
            if (result.requestIdBlock) {
                connection.send({ type: "requestIdBlock" });
            }
        }
        if (result.outOfIds) {
            toastRef.current(
                "Edit not applied — waiting for note ids from the session",
                "warn",
            );
        }
        if (result.tooLarge) {
            toastRef.current(
                "Edit not applied — too large to share in the collab session. Try it on fewer notes at a time.",
                "warn",
            );
        }
        if ((result.refused ?? 0) > 0) toastRefused();
        if (
            result.client.state.view !== previous?.state.view ||
            !sameIds(result.selection, selectionRef.current)
        ) {
            show(result.client, result.selection);
        }
        syncStatus(result.client);
    }

    function startLoopbackTest(chart: Chart, selectedIds: ReadonlySet<number>) {
        if (liveRef.current !== null) return;
        const live: LiveSession = { role: "loopback", early: [], generation: 0 };
        liveRef.current = live;
        const sequencer = new LoopbackSequencer(ensureUniqueNoteIds(chart), {
            latencyMs: LOOPBACK_TEST_LATENCY_MS,
        });
        const profile = optionsRef.current.getProfile();
        begin(
            live,
            sequencer.connect(deliverTo(live), { uid: "loopback", ...profile }),
            selectedIds,
        );
    }

    async function startHost(
        chart: Chart,
        selectedIds: ReadonlySet<number>,
        getLatest: () => Chart,
        hostOptions: HostCollabOptions,
    ): Promise<HostStartResult> {
        if (liveRef.current !== null) {
            throw new Error("A collab session is already active");
        }
        const live: LiveSession = { role: "host", early: [], generation: 0 };
        liveRef.current = live;
        try {
            const snapshot = ensureUniqueNoteIds(chart);
            const hosted = await hostCollabSession(
                snapshot,
                hostOptions,
                deliverTo(live),
            );
            if (liveRef.current !== live) {
                hosted.connection.close();
                throw new CollabCancelledError();
            }
            begin(live, hosted.connection, selectedIds);
            // Solo edits made while the session was starting
            const latest = getLatest();
            if (latest !== chart) commit(() => latest, { skipUnchanged: true });
            return { invite: hosted.invite, skipped: hosted.skipped };
        } catch (e) {
            if (liveRef.current === live) liveRef.current = null;
            throw e;
        }
    }

    async function join(invite: string): Promise<JoinResult> {
        if (liveRef.current !== null) {
            throw new Error("A collab session is already active");
        }
        const live: LiveSession = { role: "guest", early: [], generation: 0, invite };
        liveRef.current = live;
        try {
            const attempt = () => {
                live.token = newSessionToken();
                return joinCollabSession(
                    live.token,
                    invite,
                    optionsRef.current.getProfile(),
                    deliverTo(live),
                    deliverAssetTo(live),
                    undefined,
                    () => {
                        if (liveRef.current !== live) return;
                        live.waitingForOldConnection = false;
                        live.waitingForHost = true;
                        syncStatus(null);
                    },
                );
            };
            // Refused while this mapper's previous connection is still in
            // the session (e.g. Hiro crashed and was opened again): it goes
            // once the host notices, so try again for a while
            const giveUpAt = Date.now() + SAME_ID_RETRY_FOR_MS;
            let joined: Awaited<ReturnType<typeof attempt>>;
            for (;;) {
                try {
                    joined = await attempt();
                    break;
                } catch (e) {
                    if (liveRef.current !== live) throw new CollabCancelledError();
                    const again =
                        e instanceof CollabJoinError &&
                        e.code === JOIN_CODE_SAME_ID_IN_SESSION &&
                        Date.now() + SAME_ID_RETRY_DELAY_MS <= giveUpAt;
                    if (!again) throw e;
                    live.waitingForHost = false;
                    live.waitingForOldConnection = true;
                    syncStatus(null);
                    await wait(SAME_ID_RETRY_DELAY_MS);
                    if (liveRef.current !== live) throw new CollabCancelledError();
                }
            }
            live.waitingForOldConnection = false;
            if (liveRef.current !== live) {
                joined.connection.close();
                throw new CollabCancelledError();
            }
            live.sessionDir = joined.sessionDir;
            begin(live, joined.connection, new Set());
            return {
                welcome: joined.connection.welcome,
                sessionDir: joined.sessionDir,
            };
        } catch (e) {
            if (liveRef.current === live) {
                liveRef.current = null;
                syncStatus(null);
            }
            throw e;
        }
    }

    function stop(): CollabLeft | null {
        const live = liveRef.current;
        const client = clientRef.current;
        liveRef.current = null;
        // A join or rejoin still connecting (or waiting for the host) gives up
        if (live?.token !== undefined && connectionRef.current === null) {
            void leaveCollabSession(live.token);
        }
        connectionRef.current?.close();
        connectionRef.current = null;
        clientRef.current = null;
        outboxRef.current?.stop();
        outboxRef.current = null;
        resetProfileOutbox("");
        clearCheckpointTimer();
        hostSaveRef.current = null;
        joinRequestsRef.current = NO_REQUESTS;
        chatRef.current = NO_CHAT;
        chatTimesRef.current = [];
        pingTimesRef.current = [];
        pings.clear();
        setRoster(null);
        syncStatus(null);
        if (live === null || client === null) return null;
        return {
            chart: client.state.view,
            selectedIds: selectionRef.current,
            role: live.role,
        };
    }

    function commit(change: (c: Chart) => Chart, opts: CollabCommitOptions) {
        const client = clientRef.current;
        if (client === null || pausedForReconnect()) return;
        const base = opts.base;
        const rebased =
            base === undefined
                ? change
                : (view: Chart) => {
                      const next = change(base);
                      if (next === base) return view;
                      if (view === base) return next;
                      return applyOps(view, diffChart(base, next));
                  };
        // The tools see sections assigned to other mappers as locked
        const guarded = withForeignSectionsLocked(rebased, selfOf(client));
        handle(
            applyLocalChange(client, guarded, selectionRef.current, {
                skipUnchanged: opts.skipUnchanged,
                ...(opts.mergeKey !== undefined
                    ? { mergeKey: opts.mergeKey }
                    : {}),
                ...(opts.selectedIds !== undefined
                    ? { nextSelection: opts.selectedIds }
                    : {}),
                ...(opts.breakMerge ? { breakMerge: true } : {}),
                ...(opts.skipUndo ? { skipUndo: true } : {}),
                ...(opts.label !== undefined ? { label: opts.label } : {}),
            }),
        );
    }

    function setSelection(ids: ReadonlySet<number>) {
        const client = clientRef.current;
        if (client === null || sameIds(ids, selectionRef.current)) return;
        show(client, ids);
    }

    function runUndo(side: "undo" | "redo") {
        const client = clientRef.current;
        if (client === null || pausedForReconnect()) return;
        handle(applyLocalUndo(client, side, selectionRef.current));
    }

    function breakMerge() {
        const client = clientRef.current;
        if (client === null) return;
        clientRef.current = { ...client, undo: breakUndoMerge(client.undo) };
    }

    function setPointer(cursor: CollabCursor | null) {
        if (liveRef.current?.reconnecting === true) return;
        outboxRef.current?.setCursor(cursor);
    }

    function setAfk(afk: boolean) {
        afkRef.current = afk;
        if (liveRef.current?.reconnecting === true) return;
        outboxRef.current?.setAfk(afk);
    }

    function resetProfileOutbox(sentKey: string) {
        const out = profileOutRef.current;
        if (out.timer !== null) window.clearTimeout(out.timer);
        profileOutRef.current = {
            sentKey,
            pending: null,
            lastSentAt: -Infinity,
            timer: null,
        };
    }

    // Sends the latest profile, at most one per PROFILE_SEND_INTERVAL_MS.
    // While a guest rejoins nothing is sent: the rejoin carries the latest
    // profile anyway (getProfile).
    function flushProfile() {
        const out = profileOutRef.current;
        if (out.timer !== null) return;
        const connection = connectionRef.current;
        const profile = out.pending;
        if (connection === null || profile === null) return;
        if (liveRef.current?.reconnecting === true) {
            out.pending = null;
            return;
        }
        const delay =
            out.lastSentAt + PROFILE_SEND_INTERVAL_MS - performance.now();
        if (delay > 0) {
            out.timer = window.setTimeout(() => {
                if (profileOutRef.current !== out) return;
                out.timer = null;
                flushProfile();
            }, delay);
            return;
        }
        out.pending = null;
        const key = profileKey(profile);
        if (key === out.sentKey) return;
        out.sentKey = key;
        out.lastSentAt = performance.now();
        connection.send({ type: "updateProfile", ...profile });
    }

    function setProfile(profile: CollabProfile) {
        if (connectionRef.current === null) return;
        profileOutRef.current.pending = profile;
        flushProfile();
    }

    function setHostSaveState(state: HostSaveState) {
        const connection = connectionRef.current;
        const client = clientRef.current;
        if (connection === null || client === null || !selfOf(client).isHost) {
            return;
        }
        const key = `${state.dirty}:${state.savedAt ?? ""}`;
        if (key === sentHostSaveRef.current) return;
        sentHostSaveRef.current = key;
        connection.send({ type: "hostSaveState", ...state });
    }

    function isViewer(): boolean {
        const client = clientRef.current;
        return client !== null && selfOf(client).role === "viewer";
    }

    function setRole(clientId: ClientId, role: MemberRole) {
        const connection = connectionRef.current;
        const client = clientRef.current;
        if (connection === null || client === null || !selfOf(client).isHost) return;
        connection.send({ type: "setRole", clientId, role });
    }

    function sendChat(raw: string): ChatSendResult {
        const connection = connectionRef.current;
        if (connection === null || liveRef.current?.reconnecting === true) {
            return "offline";
        }
        const text = cleanChatText(raw);
        if (text === "") return "empty";
        if (!takeRateSlot(chatTimesRef.current, Date.now(), CHAT_RATE)) {
            return "tooFast";
        }
        connection.send({ type: "chat", text });
        return "sent";
    }

    function sendPing(time: number, x?: number): boolean {
        const connection = connectionRef.current;
        if (connection === null || liveRef.current?.reconnecting === true) {
            return false;
        }
        if (!takeRateSlot(pingTimesRef.current, Date.now(), PING_RATE)) {
            return false;
        }
        connection.send({
            type: "ping",
            time: Math.round(time),
            ...(x !== undefined ? { x: Math.round(x * 100) / 100 } : {}),
        });
        return true;
    }

    async function answerJoinRequest(
        request: JoinRequest,
        accept: boolean,
        always: boolean,
    ): Promise<void> {
        dropJoinRequest(request.requestId);
        syncStatus(clientRef.current);
        await answerCollabJoin(request.requestId, accept, always);
    }

    async function kick(clientId: ClientId, block: boolean): Promise<void> {
        await kickCollabMember(clientId, block);
    }

    function clearCheckpointTimer() {
        if (checkpointTimerRef.current !== null) {
            window.clearTimeout(checkpointTimerRef.current);
            checkpointTimerRef.current = null;
        }
    }

    // Host: the confirmed chart becomes the sequencer's snapshot, so a
    // guest joining or rejoining later does not replay every batch
    function checkpointNow() {
        clearCheckpointTimer();
        const client = clientRef.current;
        const connection = connectionRef.current;
        if (client === null || connection?.checkpoint === undefined) return;
        const seq = client.state.confirmedSeq;
        if (seq <= checkpointSeqRef.current) return;
        checkpointSeqRef.current = seq;
        connection.checkpoint(seq, client.state.confirmed);
    }

    // After each batch: checkpoint now, or once no batch came for a while
    function scheduleCheckpoint(client: CollabClient) {
        if (connectionRef.current?.checkpoint === undefined) return;
        const due = checkpointDue(
            client.state.confirmedSeq,
            checkpointSeqRef.current,
        );
        if (due === "now") {
            checkpointNow();
        } else if (due === "whenIdle") {
            clearCheckpointTimer();
            checkpointTimerRef.current = window.setTimeout(
                checkpointNow,
                CHECKPOINT_IDLE_MS,
            );
        }
    }

    useEffect(
        () => () => {
            resetProfileOutbox("");
            clearCheckpointTimer();
            outboxRef.current?.stop();
            connectionRef.current?.close();
            connectionRef.current = null;
        },
        [],
    );

    return {
        ...status,
        presence,
        pings,
        setPointer,
        setAfk,
        setProfile,
        setHostSaveState,
        setRole,
        sendChat,
        sendPing,
        answerJoinRequest,
        kick,
        isViewer,
        getView: () => clientRef.current?.state.view ?? null,
        active: status.role !== null,
        isActive: () => clientRef.current !== null,
        isGuest: () =>
            clientRef.current !== null && liveRef.current?.role === "guest",
        isHost: () =>
            clientRef.current !== null && liveRef.current?.role === "host",
        isStarting: () =>
            liveRef.current !== null && clientRef.current === null,
        startLoopbackTest,
        startHost,
        join,
        stop,
        commit,
        setSelection,
        undo: () => runUndo("undo"),
        redo: () => runUndo("redo"),
        breakMerge,
        undoStack: () => clientRef.current?.undo ?? null,
    };
}
