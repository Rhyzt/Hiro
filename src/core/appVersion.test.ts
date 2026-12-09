import { describe, expect, it } from "vitest";
import { formatDisplayVersion } from "./appVersion";

describe("formatDisplayVersion", () => {
    it("joins minor and patch, dropping a zero patch", () => {
        expect(formatDisplayVersion("1.0.0")).toBe("1.0");
        expect(formatDisplayVersion("1.0.5")).toBe("1.05");
        expect(formatDisplayVersion("1.2.3")).toBe("1.23");
        expect(formatDisplayVersion("1.2.0")).toBe("1.2");
        expect(formatDisplayVersion("2.10.0")).toBe("2.10");
    });

    it("keeps a pre-release or build suffix", () => {
        expect(formatDisplayVersion("1.1.0-beta.1")).toBe("1.1-beta.1");
        expect(formatDisplayVersion("1.0.4+build7")).toBe("1.04+build7");
    });

    it("returns anything that is not semver unchanged", () => {
        expect(formatDisplayVersion("1.0")).toBe("1.0");
        expect(formatDisplayVersion("dev")).toBe("dev");
        expect(formatDisplayVersion("")).toBe("");
    });
});
