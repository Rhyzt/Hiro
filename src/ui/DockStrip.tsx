import {
    dockBlocksForSide,
    type DockBlockId,
    type DockSide,
} from "../core/dockLayout";

export type DockBadgeTone = "error" | "warn";

interface DockStripProps {
    side: DockSide;
    openIds: ReadonlySet<DockBlockId>;
    badges?: Partial<Record<DockBlockId, DockBadgeTone>>;
    onToggle: (id: DockBlockId) => void;
}

export function DockStrip({ side, openIds, badges, onToggle }: DockStripProps) {
    const blocks = dockBlocksForSide(side);
    return (
        <nav
            className={`dock-strip ${side}`}
            aria-label={side === "left" ? "Editing panels" : "Map panels"}
        >
            {blocks.map((block) => {
                const badge = badges?.[block.id];
                return (
                    <button
                        key={block.id}
                        className={`dock-btn${openIds.has(block.id) ? " active" : ""}`}
                        title={block.title}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onToggle(block.id);
                        }}
                    >
                        <span className="dock-icon" aria-hidden="true">
                            {block.icon}
                        </span>
                        <span className="dock-label">{block.label}</span>
                        {badge && (
                            <span
                                className={`dock-badge ${badge}`}
                                aria-label={
                                    badge === "error"
                                        ? "Has errors"
                                        : "Has warnings"
                                }
                            />
                        )}
                    </button>
                );
            })}
        </nav>
    );
}
