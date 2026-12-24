import { describe, expect, it } from "vitest";
import { mapTooltip, songLabel } from "./mapHeading";

describe("songLabel", () => {
    it("joins artist and title", () => {
        expect(songLabel({ artist: "Camellia", title: "Ghost" })).toBe(
            "Camellia - Ghost",
        );
    });

    it("leaves no loose dash when one is missing", () => {
        expect(songLabel({ artist: "", title: "Ghost" })).toBe("Ghost");
        expect(songLabel({ artist: "Camellia", title: "  " })).toBe("Camellia");
        expect(songLabel({ artist: "", title: "" })).toBe("Untitled map");
    });
});

describe("mapTooltip", () => {
    it("has the full artist, title, difficulty and mapper", () => {
        expect(
            mapTooltip({
                artist: "Camellia",
                title: "Ghost",
                diffName: "Extra",
                mapper: "Rhyzt",
            }),
        ).toBe("Camellia - Ghost\n[Extra]\nMapped by Rhyzt");
    });

    it("skips the lines with nothing to show", () => {
        expect(
            mapTooltip({
                artist: "Camellia",
                title: "Ghost",
                diffName: "",
                mapper: " ",
            }),
        ).toBe("Camellia - Ghost");
    });
});
