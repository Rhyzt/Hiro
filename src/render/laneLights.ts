// How long the light of a key takes to go out, as in osu!lazer
export const LANE_LIGHT_FADE_MS = 250;

// How lit each lane is: 1 while its key is held, down to 0 after letting go
export class LaneLights {
    private litAt = new Map<number, number>();
    private levels = new Map<number, number>();

    // Call once per frame; the returned map is reused by the next call
    update(
        heldLanes: ReadonlySet<number>,
        nowMs: number,
    ): ReadonlyMap<number, number> {
        for (const lane of heldLanes) this.litAt.set(lane, nowMs);
        this.levels.clear();
        for (const [lane, at] of this.litAt) {
            const level = 1 - (nowMs - at) / LANE_LIGHT_FADE_MS;
            if (level > 0) this.levels.set(lane, Math.min(1, level));
            else this.litAt.delete(lane);
        }
        return this.levels;
    }
}
