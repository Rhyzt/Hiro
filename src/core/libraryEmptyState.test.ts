import { describe, expect, it } from "vitest";
import {
    createLibrarySource,
    ensureHiroLibrary,
    type LibrarySource,
} from "./library";
import { libraryEmptyState } from "./libraryEmptyState";

const workspaceOnly = ensureHiroLibrary([], "C:\\AppData\\hiro\\maps");

function withExternal(): LibrarySource[] {
    const osu = createLibrarySource(
        workspaceOnly,
        "C:\\osu!\\Songs",
        "osu-stable",
    );
    return [...workspaceOnly, osu!];
}

const idle = { chartCount: 0, loaded: true, scanning: false };

describe("libraryEmptyState", () => {
    it("invites to add maps when only Hiro Workspace exists", () => {
        expect(libraryEmptyState({ ...idle, libraries: workspaceOnly })).toBe(
            "workspace-only",
        );
        expect(libraryEmptyState({ ...idle, libraries: [] })).toBe(
            "workspace-only",
        );
    });

    it("suggests a rescan when added folders have no charts", () => {
        expect(libraryEmptyState({ ...idle, libraries: withExternal() })).toBe(
            "external-empty",
        );
    });

    it("shows nothing when there are charts", () => {
        for (const libraries of [workspaceOnly, withExternal()]) {
            expect(
                libraryEmptyState({ ...idle, libraries, chartCount: 1 }),
            ).toBeNull();
        }
    });

    it("waits for the saved index and for scans", () => {
        for (const libraries of [workspaceOnly, withExternal()]) {
            expect(
                libraryEmptyState({ ...idle, libraries, loaded: false }),
            ).toBeNull();
            expect(
                libraryEmptyState({ ...idle, libraries, scanning: true }),
            ).toBeNull();
        }
    });
});
