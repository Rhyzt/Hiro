import type { Metadata } from "./model";

// "Artist - Title", without a loose dash when one of them is missing
export function songLabel(map: Pick<Metadata, "artist" | "title">): string {
    const artist = map.artist.trim();
    const title = map.title.trim();
    if (artist && title) return `${artist} - ${title}`;
    return title || artist || "Untitled map";
}

// Full names of the open map, one per line (tooltip of the cut title)
export function mapTooltip(
    map: Pick<Metadata, "artist" | "title" | "diffName" | "mapper">,
): string {
    const diff = map.diffName.trim();
    const mapper = map.mapper.trim();
    return [
        songLabel(map),
        diff ? `[${diff}]` : "",
        mapper ? `Mapped by ${mapper}` : "",
    ]
        .filter((line) => line !== "")
        .join("\n");
}
