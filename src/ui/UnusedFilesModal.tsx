import { useState } from "react";
import { formatBytes } from "../core/collab/assets";
import {
    assetsToTrash,
    initialAssetSelection,
    totalAssetBytes,
    type AssetToTrash,
    type SetAssetScan,
    type UnusedAsset,
} from "../core/unusedAssets";
import { Modal } from "./Modal";

interface UnusedFilesModalProps {
    title: string;
    // null while the set is being checked
    scan: SetAssetScan | null;
    // Why nothing can be offered for deletion
    blocked: string | null;
    deleting: boolean;
    onDelete: (files: AssetToTrash[]) => void;
    onClose: () => void;
}

export function UnusedFilesModal({
    title,
    scan,
    blocked,
    deleting,
    onDelete,
    onClose,
}: UnusedFilesModalProps) {
    return (
        <Modal
            className="modal-card batch-modal unused-files-modal"
            ariaLabel="Remove unused files"
            busy={deleting}
            onClose={onClose}
        >
            <h3 className="batch-modal-title">Remove unused files</h3>
            {blocked !== null || scan === null || scan.unused.length === 0 ? (
                <>
                    <p className="batch-modal-sub">
                        <strong>{title}</strong>
                    </p>
                    {blocked !== null ? (
                        <p className="panel-hint danger-hint">
                            Nothing can be removed from this set. {blocked}
                        </p>
                    ) : (
                        <p className="panel-hint">
                            {scan === null
                                ? "Checking which files the charts use…"
                                : `All ${scan.totalFiles} files of this set are in use.`}
                        </p>
                    )}
                    <div className="modal-actions">
                        <button onClick={onClose}>Close</button>
                    </div>
                </>
            ) : (
                <UnusedFileList
                    title={title}
                    scan={scan}
                    deleting={deleting}
                    onDelete={onDelete}
                    onClose={onClose}
                />
            )}
        </Modal>
    );
}

function UnusedFileList({
    title,
    scan,
    deleting,
    onDelete,
    onClose,
}: Pick<UnusedFilesModalProps, "title" | "deleting" | "onDelete" | "onClose"> & {
    scan: SetAssetScan;
}) {
    const [selected, setSelected] = useState(() =>
        initialAssetSelection(scan.unused),
    );
    const unused = scan.unused.filter((f) => f.doubt === null);
    const doubtful = scan.unused.filter((f) => f.doubt !== null);
    const chosen = assetsToTrash(scan.unused, selected);

    function toggle(relPath: string) {
        setSelected((prev) => {
            const next = new Set(prev);
            if (!next.delete(relPath)) next.add(relPath);
            return next;
        });
    }

    const group = (label: string, files: readonly UnusedAsset[]) =>
        files.length > 0 && (
            <div className="batch-group">
                <span className="field-label">
                    {label} ({files.length})
                </span>
                <div className="batch-list">
                    {files.map((file) => (
                        <label key={file.relPath} className="check-row">
                            <input
                                type="checkbox"
                                checked={selected.has(file.relPath)}
                                disabled={deleting}
                                onChange={() => toggle(file.relPath)}
                            />
                            <span className="unused-file-name">
                                {file.relPath}
                                {file.doubt !== null && (
                                    <small>{file.doubt}</small>
                                )}
                            </span>
                            <span className="unused-file-size">
                                {formatBytes(file.size)}
                            </span>
                        </label>
                    ))}
                </div>
            </div>
        );

    return (
        <>
            <p className="batch-modal-sub">
                <strong>{title}</strong>. Checked files go to the Recycle Bin.
            </p>
            {group("No chart uses these", unused)}
            {group("May still be needed", doubtful)}
            <div className="modal-actions">
                <button disabled={deleting} onClick={onClose}>
                    Cancel
                </button>
                <button
                    className="btn-danger-solid"
                    disabled={deleting || chosen.length === 0}
                    onClick={() => onDelete(chosen)}
                >
                    {deleting
                        ? "Removing…"
                        : `Remove ${chosen.length} ${chosen.length === 1 ? "file" : "files"} (${formatBytes(totalAssetBytes(chosen))})`}
                </button>
            </div>
        </>
    );
}
