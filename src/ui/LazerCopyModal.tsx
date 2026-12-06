import type { LibrarySource } from "../core/library";

interface LazerCopyModalProps {
    mode: "open" | "clone-only";
    title: string;
    diffName: string;
    keyCount: number;
    libraries: readonly LibrarySource[];
    targetLibraryId: string;
    cloning: boolean;
    onChangeTargetLibraryId: (id: string) => void;
    onCancel: () => void;
    onOpenReadOnly: () => void;
    onCopy: () => void;
}

export function LazerCopyModal({
    mode,
    title,
    diffName,
    keyCount,
    libraries,
    targetLibraryId,
    cloning,
    onChangeTargetLibraryId,
    onCancel,
    onOpenReadOnly,
    onCopy,
}: LazerCopyModalProps) {
    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !cloning) {
                    onCancel();
                }
            }}
        >
            <div className="modal-card batch-modal">
                <h3 className="batch-modal-title">
                    {mode === "clone-only"
                        ? "Copy osu!lazer Beatmapset"
                        : "Open osu!lazer Map"}
                </h3>
                <p className="batch-modal-sub">
                    <strong>{title}</strong> [{diffName}] ({keyCount}K). Editing
                    files directly inside osu!lazer&apos;s hash store would
                    corrupt <code>client.realm</code>.
                </p>

                <label className="field-row">
                    <span className="field-label">
                        Copy destination library
                    </span>
                    <select
                        value={targetLibraryId}
                        disabled={cloning}
                        onChange={(e) =>
                            onChangeTargetLibraryId(e.target.value)
                        }
                    >
                        {libraries.map((lib) => (
                            <option key={lib.id} value={lib.id}>
                                {lib.name}
                            </option>
                        ))}
                    </select>
                </label>

                <div className="modal-actions">
                    <button disabled={cloning} onClick={onCancel}>
                        Cancel
                    </button>
                    {mode === "open" && (
                        <button disabled={cloning} onClick={onOpenReadOnly}>
                            Open Read-Only
                        </button>
                    )}
                    <button
                        className="btn-primary"
                        disabled={cloning || libraries.length === 0}
                        onClick={onCopy}
                    >
                        {cloning
                            ? "Copying…"
                            : mode === "open"
                              ? "Copy & Edit"
                              : "Copy Set"}
                    </button>
                </div>
            </div>
        </div>
    );
}
