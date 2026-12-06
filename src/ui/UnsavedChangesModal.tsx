interface UnsavedChangesModalProps {
    onCancel: () => void;
    onDiscard: () => void;
    onSave: () => void | Promise<void>;
}

export function UnsavedChangesModal({
    onCancel,
    onDiscard,
    onSave,
}: UnsavedChangesModalProps) {
    return (
        <div className="modal-backdrop">
            <div className="modal-card">
                <p>You have unsaved changes.</p>
                <div className="modal-actions">
                    <button onClick={onCancel}>Cancel</button>
                    <button onClick={onDiscard}>Discard</button>
                    <button className="btn-primary" onClick={onSave}>
                        Save
                    </button>
                </div>
            </div>
        </div>
    );
}
