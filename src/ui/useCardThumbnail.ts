import { useEffect, useState } from "react";
import {
    getCachedThumbnail,
    loadCardThumbnail,
    releaseThumbnailUrl,
    retainThumbnailUrl,
    subscribeThumbnailInvalidation,
} from "../platform/thumbnailCache";

export function useCardThumbnail(
    mapPath: string | null,
    libraryRoot: string | undefined,
    beatmapsetId: number | undefined,
): string | null {
    const [url, setUrl] = useState<string | null>(() =>
        mapPath ? (getCachedThumbnail(mapPath, "card") ?? null) : null,
    );
    // Bumped when this map's thumbnail is invalidated (BG changed on disk)
    const [version, setVersion] = useState(0);

    useEffect(() => {
        if (!mapPath) return;
        return subscribeThumbnailInvalidation(mapPath, () =>
            setVersion((v) => v + 1),
        );
    }, [mapPath]);

    useEffect(() => {
        if (!mapPath) {
            setUrl(null);
            return;
        }
        const cached = getCachedThumbnail(mapPath, "card");
        if (cached !== undefined) {
            setUrl(cached);
            return;
        }
        setUrl(null);

        const controller = new AbortController();
        // Small debounce avoids loading thumbnails while flick-scrolling past rows
        const timer = window.setTimeout(() => {
            void loadCardThumbnail(
                mapPath,
                libraryRoot,
                beatmapsetId,
                controller.signal,
            ).then((loaded) => {
                if (!controller.signal.aborted) setUrl(loaded);
            });
        }, 60);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [mapPath, libraryRoot, beatmapsetId, version]);

    useRetainedThumbnail(url);
    return url;
}

// Keeps `url` alive while it is shown: cache eviction then defers revoking it
// until no mounted component displays it anymore
export function useRetainedThumbnail(url: string | null): void {
    useEffect(() => {
        if (!url) return;
        retainThumbnailUrl(url);
        return () => releaseThumbnailUrl(url);
    }, [url]);
}
