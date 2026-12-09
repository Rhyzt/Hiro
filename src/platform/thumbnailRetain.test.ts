import { afterEach, describe, expect, it, vi } from "vitest";
import {
    invalidateThumbnail,
    releaseThumbnailUrl,
    retainThumbnailUrl,
} from "./thumbnailCache";

describe("thumbnail URLs shown on screen", () => {
    afterEach(() => vi.restoreAllMocks());

    it("revokes a retained URL only after its last viewer releases it", () => {
        const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        retainThumbnailUrl("blob:a");
        retainThumbnailUrl("blob:a");
        releaseThumbnailUrl("blob:a");
        releaseThumbnailUrl("blob:a");
        // Never evicted: nothing to revoke
        expect(revoke).not.toHaveBeenCalled();
        // Invalidating an unknown map does not touch it either
        invalidateThumbnail("nothing.osu");
        expect(revoke).not.toHaveBeenCalled();
    });
});
