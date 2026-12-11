import { MAX_COLLAB_WHITELIST, type Settings } from "../core/settings";

interface CollabWhitelistSectionProps {
    settings: Settings;
    onChange: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

// Options → General: mappers who join your sessions without asking. They
// are added from the Collab block ("Whitelist", "Always allow").
export function CollabWhitelistSection({
    settings,
    onChange,
}: CollabWhitelistSectionProps) {
    const list = settings.collabWhitelist;
    return (
        <section className="options-section">
            <h4 className="section-title">
                Collab Whitelist ({list.length}/{MAX_COLLAB_WHITELIST})
            </h4>
            {list.length === 0 ? (
                <div className="panel-hint">
                    Nobody yet. While hosting, use “Whitelist” on a mapper or
                    “Always allow” on a join request.
                </div>
            ) : (
                <>
                    {list.map((entry) => (
                        <div key={entry.uid} className="inline-row">
                            <span title={entry.uid}>
                                {entry.name || "Mapper"}{" "}
                                <span className="collab-chip-uid">
                                    #{entry.uid.slice(0, 8)}
                                </span>
                            </span>
                            <button
                                className="btn-compact"
                                onClick={() =>
                                    onChange(
                                        "collabWhitelist",
                                        list.filter((e) => e.uid !== entry.uid),
                                    )
                                }
                            >
                                Remove
                            </button>
                        </div>
                    ))}
                    <div className="panel-hint">
                        They join without asking, and are the only ones who can
                        join with the “Whitelist only” policy.
                    </div>
                </>
            )}
        </section>
    );
}
