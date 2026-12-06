import { EXTERNAL_LIBRARY_KINDS, libraryKindLabel } from "../core/library";
import type { LibraryKind } from "../core/library";

interface AddLibraryModalProps {
    kind: Exclude<LibraryKind, "hiro">;
    path: string;
    name: string;
    onChangeKind: (kind: Exclude<LibraryKind, "hiro">) => void;
    onChangeName: (name: string) => void;
    onPickFolder: () => void;
    onConfirm: () => void;
    onCancel: () => void;
}

export function AddLibraryModal({
    kind,
    path,
    name,
    onChangeKind,
    onChangeName,
    onPickFolder,
    onConfirm,
    onCancel,
}: AddLibraryModalProps) {
    const selectedLibKindMeta =
        EXTERNAL_LIBRARY_KINDS.find((k) => k.kind === kind) ??
        EXTERNAL_LIBRARY_KINDS[0];

    return (
        <div className="modal-backdrop">
            <div className="modal-card batch-modal">
                <h3 className="batch-modal-title">Add External Library</h3>
                <p className="batch-modal-sub">{selectedLibKindMeta.hint}</p>

                <label className="field-row">
                    <span className="field-label">Game / Format</span>
                    <select
                        value={kind}
                        onChange={(e) =>
                            onChangeKind(
                                e.target.value as Exclude<LibraryKind, "hiro">,
                            )
                        }
                    >
                        {EXTERNAL_LIBRARY_KINDS.map((opt) => (
                            <option key={opt.kind} value={opt.kind}>
                                {opt.label}
                            </option>
                        ))}
                    </select>
                </label>

                <label className="field-row">
                    <span className="field-label">Songs Folder</span>
                    <div className="inline-row">
                        <input
                            type="text"
                            readOnly
                            placeholder="Select a Songs directory…"
                            value={path}
                            style={{ flex: 1, minWidth: 0 }}
                        />
                        <button
                            type="button"
                            className="btn-compact"
                            onClick={onPickFolder}
                        >
                            Browse…
                        </button>
                    </div>
                </label>

                <label className="field-row">
                    <span className="field-label">Display Name (optional)</span>
                    <input
                        type="text"
                        placeholder={libraryKindLabel(kind)}
                        value={name}
                        onChange={(e) => onChangeName(e.target.value)}
                    />
                </label>

                <div className="modal-actions">
                    <button onClick={onCancel}>Cancel</button>
                    <button
                        className="btn-primary"
                        disabled={!path.trim()}
                        onClick={onConfirm}
                    >
                        Add &amp; Scan
                    </button>
                </div>
            </div>
        </div>
    );
}
