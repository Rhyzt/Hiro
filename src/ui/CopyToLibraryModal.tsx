import type { CopyScope } from "../core/copyToLibrary";
import type { LibrarySource } from "../core/library";
import { Modal } from "./Modal";
import { SongPackField } from "./SongPackField";

interface CopyToLibraryModalProps {
    title: string;
    // The chart that can be copied on its own
    diffName: string;
    keyCount: number;
    scope: CopyScope;
    libraries: readonly LibrarySource[];
    targetLibraryId: string;
    pack: string | null;
    keepOnlineIds: boolean;
    // .osu / .qua only: StepMania charts have no online ids
    hasOnlineIds: boolean;
    // The map is open in the Editor with changes that are not on disk
    unsavedChanges: boolean;
    copying: boolean;
    onChangeScope: (scope: CopyScope) => void;
    onChangeTargetLibraryId: (id: string) => void;
    onChangePack: (pack: string | null) => void;
    onChangeKeepOnlineIds: (keep: boolean) => void;
    onCancel: () => void;
    onCopy: () => void;
}

export function CopyToLibraryModal({
    title,
    diffName,
    keyCount,
    scope,
    libraries,
    targetLibraryId,
    pack,
    keepOnlineIds,
    hasOnlineIds,
    unsavedChanges,
    copying,
    onChangeScope,
    onChangeTargetLibraryId,
    onChangePack,
    onChangeKeepOnlineIds,
    onCancel,
    onCopy,
}: CopyToLibraryModalProps) {
    const target = libraries.find((l) => l.id === targetLibraryId);
    const needsPack = target?.kind === "stepmania";

    return (
        <Modal
            className="modal-card batch-modal"
            ariaLabel="Copy to library"
            busy={copying}
            onClose={onCancel}
        >
            <h3 className="batch-modal-title">Copy to library</h3>
            <p className="batch-modal-sub">
                <strong>{title}</strong>. The original stays where it is, and
                the copy always gets its own new folder.
            </p>

            <label className="field-row">
                <span className="field-label">Copy</span>
                <select
                    value={scope}
                    disabled={copying}
                    onChange={(e) => onChangeScope(e.target.value as CopyScope)}
                >
                    <option value="set">Whole set (every file)</option>
                    <option value="chart">
                        Only [{diffName}] ({keyCount}K) and the files it uses
                    </option>
                </select>
            </label>

            <label className="field-row">
                <span className="field-label">Destination library</span>
                <select
                    value={targetLibraryId}
                    disabled={copying}
                    onChange={(e) => onChangeTargetLibraryId(e.target.value)}
                >
                    {libraries.map((lib) => (
                        <option key={lib.id} value={lib.id}>
                            {lib.name}
                        </option>
                    ))}
                </select>
            </label>

            {target && needsPack && (
                <SongPackField
                    library={target}
                    pack={pack}
                    disabled={copying}
                    onChange={onChangePack}
                />
            )}

            {hasOnlineIds && (
                <label
                    className="check-row"
                    title="With the same IDs, the game treats the copy as the uploaded map"
                >
                    <input
                        type="checkbox"
                        checked={keepOnlineIds}
                        disabled={copying}
                        onChange={(e) =>
                            onChangeKeepOnlineIds(e.target.checked)
                        }
                    />
                    <span>Keep online IDs</span>
                </label>
            )}

            {unsavedChanges && (
                <p className="panel-hint danger-hint">
                    This map has unsaved changes in the Editor. The last saved
                    version is copied.
                </p>
            )}

            <div className="modal-actions">
                <button disabled={copying} onClick={onCancel}>
                    Cancel
                </button>
                <button
                    className="btn-primary"
                    disabled={
                        copying || !target || (needsPack && pack === null)
                    }
                    onClick={onCopy}
                >
                    {copying ? "Copying…" : "Copy"}
                </button>
            </div>
        </Modal>
    );
}
