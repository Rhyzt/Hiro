import { describe, expect, it } from "vitest";
import type { CollabPeer } from "./protocol";
import {
    createRoster,
    memberColor,
    peerColor,
    peerLabel,
    rosterJoin,
    rosterLeave,
    rosterPeers,
    rosterUpdate,
} from "./roster";

function peer(clientId: number, uid: string, name = uid): CollabPeer {
    return { clientId, uid, name, role: "editor" };
}

describe("roster", () => {
    it("tells a rejoin from a first join and never counts anyone twice", () => {
        let roster = createRoster([peer(1, "host"), peer(2, "me")], 2, 1);
        let step = rosterJoin(roster, peer(3, "ana"));
        expect(step.event?.kind).toBe("joined");
        roster = step.roster;

        // Ana drops: her new connection replaces the old one
        step = rosterLeave(roster, 3, true);
        expect(step.event).toBeNull();
        roster = step.roster;
        step = rosterJoin(roster, peer(4, "ana"));
        expect(step.event?.kind).toBe("rejoined");
        roster = step.roster;
        expect(rosterPeers(roster).map((p) => p.uid)).toEqual([
            "host",
            "me",
            "ana",
        ]);

        // The new connection arrives before the old one is dropped
        step = rosterJoin(roster, peer(5, "ana"));
        expect(rosterPeers(step.roster)).toHaveLength(3);
        roster = step.roster;

        step = rosterLeave(roster, 5);
        expect(step.event).toEqual({ kind: "left", peer: peer(5, "ana") });
        expect(rosterPeers(step.roster)).toHaveLength(2);
        // Leaving twice changes nothing
        expect(rosterLeave(step.roster, 5).event).toBeNull();
    });

    it("lists the host first and labels people with the same name", () => {
        const roster = createRoster(
            [peer(3, "b1", "Andre"), peer(1, "host"), peer(2, "a1", "andre")],
            3,
            1,
        );
        const peers = rosterPeers(roster);
        expect(peers.map((p) => p.clientId)).toEqual([1, 2, 3]);
        expect(peerLabel(roster, peers[1])).toBe("andre #a1");
        expect(peerLabel(roster, peers[0])).toBe("host");
    });

    it("gives each uid a stable color unless they chose one", () => {
        expect(peerColor("abc")).toBe(peerColor("abc"));
        expect(peerColor("abc")).toMatch(/^#[0-9a-f]{6}$/);
        expect(memberColor({ uid: "abc" })).toBe(peerColor("abc"));
        expect(memberColor({ uid: "abc", color: "#123456" })).toBe("#123456");
    });

    it("updates the profile of someone online", () => {
        const roster = createRoster([peer(1, "host"), peer(2, "ana")], 1, 1);
        const renamed = rosterUpdate(roster, {
            ...peer(2, "ana", "Ana B"),
            color: "#00ff00",
        });
        expect(renamed.online.get(2)).toMatchObject({
            name: "Ana B",
            color: "#00ff00",
        });
        // Unknown clients, or another person on that client id, are ignored
        expect(rosterUpdate(roster, peer(9, "bo"))).toBe(roster);
        expect(rosterUpdate(roster, peer(2, "bo"))).toBe(roster);
    });
});
