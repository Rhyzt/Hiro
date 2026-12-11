// What the collab panel, the Home screen and the session chip need: the
// session as the UI shows it, plus what the mapper can do with it. Built by
// useChartSession (App adds `host`, which needs the map's audio offset).

import type { PingStore } from "../core/collab/pings";
import type {
    ClientId,
    HostSaveState,
    JoinRequest,
    MemberRole,
} from "../core/collab/protocol";
import type { CollabWhitelistEntry } from "../core/settings";
import type {
    ChatLine,
    ChatSendResult,
    CollabMember,
    CollabRole,
    CollabSelf,
} from "./useCollabSession";

export interface CollabSessionUi {
    role: CollabRole | null;
    self: CollabSelf | null;
    members: readonly CollabMember[];
    // A host or join is connecting (or waiting for the host)
    connecting: boolean;
    waitingForHost: boolean;
    reconnecting: boolean;
    // Host: the invite to share (null when not hosting)
    invite: string | null;
    joinRequests: readonly JoinRequest[];
    // No new mappers get in (this session only)
    roomLocked: boolean;
    // Removed for the rest of the session
    blocked: readonly CollabWhitelistEntry[];
    // Guests: whether the host's map is saved
    hostSave: HostSaveState | null;
    chat: readonly ChatLine[];
    pings: PingStore;
    // An editable map is open and no session is running
    canHost: boolean;
    canSaveCopy: boolean;
    join: (invite: string) => void;
    // Gives up a join that is connecting or waiting for the host
    cancelJoin: () => void;
    leave: () => void;
    copyInvite: () => void;
    newInvite: () => void;
    setRoomLocked: (locked: boolean) => void;
    setRole: (clientId: ClientId, role: MemberRole) => void;
    kick: (member: CollabMember, block: boolean) => void;
    unblock: (uid: string) => void;
    answerJoin: (request: JoinRequest, accept: boolean, always: boolean) => void;
    addToWhitelist: (entry: CollabWhitelistEntry) => void;
    sendChat: (text: string) => ChatSendResult;
    sendPing: (time: number, x?: number) => boolean;
    downloadFiles: () => void;
    downloadVideo: () => void;
    saveCopy: () => void;
}

// The panel adds the host action (App knows the offset to share)
export interface CollabUi extends CollabSessionUi {
    host: () => void;
}
