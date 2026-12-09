import { Modal } from "./Modal";

interface UnsavedChangesModalProps {
    // e.g. "Artist - Title [Hard]"
    mapName: string;
    // What is waiting for an answer, e.g. "closing the map"
    reason: string;
    onCancel: () => void;
    onDiscard: () => void;
    onSave: () => void | Promise<void>;
}

// Esc cancels; the backdrop does not close it so a stray click never decides
export function UnsavedChangesModal({
    mapName,
    reason,
    onCancel,
    onDiscard,
    onSave,
}: UnsavedChangesModalProps) {
    return (
        <Modal
            ariaLabel="Unsaved changes"
            closeOnBackdrop={false}
            onClose={onCancel}
        >
            <h3 className="batch-modal-title">Unsaved changes</h3>
            <p>
                Save changes to <strong>{mapName}</strong> before {reason}?
            </p>
            <div className="modal-actions">
                <button onClick={onCancel}>Cancel</button>
                <button onClick={onDiscard}>Discard</button>
                <button className="btn-primary" data-autofocus onClick={onSave}>
                    Save
                </button>
            </div>
        </Modal>
    );
}
