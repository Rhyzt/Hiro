// Who is in a collab session, as one client sees it. People are told apart
// by uid (their Hiro identity): someone who drops and reconnects gets a new
// clientId but stays the same person, so the roster says "rejoined" and
// never counts them twice.

import type { ClientId, CollabPeer } from "./protocol";

export interface Roster {
    selfClientId: ClientId;
    hostClientId: ClientId;
    // Everyone online, this client included, by clientId
    online: ReadonlyMap<ClientId, CollabPeer>;
    // Every uid seen in this session (to tell a rejoin from a first join)
    seen: ReadonlySet<string>;
}

export type RosterEvent =
    | { kind: "joined" | "rejoined" | "left"; peer: CollabPeer }
    | null;

export function createRoster(
    peers: readonly CollabPeer[],
    selfClientId: ClientId,
    hostClientId: ClientId,
): Roster {
    const online = new Map<ClientId, CollabPeer>();
    for (const p of peers) online.set(p.clientId, p);
    return {
        selfClientId,
        hostClientId,
        online,
        seen: new Set(peers.map((p) => p.uid)),
    };
}

export function rosterJoin(
    roster: Roster,
    peer: CollabPeer,
): { roster: Roster; event: RosterEvent } {
    const online = new Map(roster.online);
    // An older connection of the same person (its peerLeft got lost)
    for (const [id, p] of online) {
        if (p.uid === peer.uid && id !== peer.clientId) online.delete(id);
    }
    online.set(peer.clientId, peer);
    const seen = new Set(roster.seen);
    seen.add(peer.uid);
    const event: RosterEvent =
        peer.clientId === roster.selfClientId
            ? null
            : { kind: roster.seen.has(peer.uid) ? "rejoined" : "joined", peer };
    return { roster: { ...roster, online, seen }, event };
}

// `replaced`: the same person is back on a new connection (no "left")
export function rosterLeave(
    roster: Roster,
    clientId: ClientId,
    replaced = false,
): { roster: Roster; event: RosterEvent } {
    const peer = roster.online.get(clientId);
    if (peer === undefined) return { roster, event: null };
    const online = new Map(roster.online);
    online.delete(clientId);
    return {
        roster: { ...roster, online },
        event: replaced ? null : { kind: "left", peer },
    };
}

// Someone changed its profile (unknown clients are ignored)
export function rosterUpdate(roster: Roster, peer: CollabPeer): Roster {
    const current = roster.online.get(peer.clientId);
    if (current === undefined || current.uid !== peer.uid) return roster;
    const online = new Map(roster.online);
    online.set(peer.clientId, peer);
    return { ...roster, online };
}

// Online people, the host first, then in join order
export function rosterPeers(roster: Roster): CollabPeer[] {
    return [...roster.online.values()].sort((a, b) => {
        if (a.clientId === roster.hostClientId) return -1;
        if (b.clientId === roster.hostClientId) return 1;
        return a.clientId - b.clientId;
    });
}

// A few characters of a uid, to tell people with the same name apart
export function shortUid(uid: string): string {
    return uid.slice(0, 4);
}

// The name, plus "#abcd" when someone else online has the same name
export function peerLabel(roster: Roster, peer: CollabPeer): string {
    const name = peer.name.toLocaleLowerCase();
    const twin = [...roster.online.values()].some(
        (p) => p.uid !== peer.uid && p.name.toLocaleLowerCase() === name,
    );
    return twin ? `${peer.name} #${shortUid(peer.uid)}` : peer.name;
}

// Colors picked automatically from the uid
const PEER_COLORS = [
    "#ff7a90",
    "#5cc8ff",
    "#8ee06f",
    "#ffb347",
    "#c792ff",
    "#4fe0c4",
    "#ffd84d",
    "#ff8ad8",
] as const;

// Quick choices of the color picker (the automatic ones plus a few more)
export const PROFILE_COLOR_CHOICES: readonly string[] = [
    ...PEER_COLORS,
    "#ff5c5c",
    "#3d8bff",
    "#f5f5f5",
    "#a0e8ff",
];

// A stable color per person (the same in every session)
export function peerColor(uid: string): string {
    let hash = 2166136261;
    for (let i = 0; i < uid.length; i++) {
        hash ^= uid.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return PEER_COLORS[(hash >>> 0) % PEER_COLORS.length];
}

// The color someone chose, or the one picked from their uid
export function memberColor(peer: { uid: string; color?: string }): string {
    return peer.color ?? peerColor(peer.uid);
}
