import { useState } from "react";
import type { CollabCopyResult, CollabEndedInfo } from "../app/collabUi";
import { Modal } from "./Modal";

interface CollabEndedModalProps {
    ended: CollabEndedInfo;
    canSaveCopy: boolean;
    onSaveCopy: () => Promise<CollabCopyResult>;
    onClose: () => void;
}

// A guest's session is over and its editor closed: says why (kicked,
// blocked, the host ended it, the connection was lost, or the mapper left)
// and offers to keep the map. Toasts are not seen outside the editor.
export function CollabEndedModal({
    ended,
    canSaveCopy,
    onSaveCopy,
    onClose,
}: CollabEndedModalProps) {
    const [saving, setSaving] = useState(false);
    const [result, setResult] = useState<CollabCopyResult | null>(null);

    async function saveCopy() {
        setSaving(true);
        try {
            setResult(await onSaveCopy());
        } finally {
            setSaving(false);
        }
    }

    const saved = result?.ok === true ? result : null;

    return (
        <Modal
            ariaLabel="Collab session ended"
            busy={saving}
            closeOnBackdrop={false}
            onClose={onClose}
        >
            <h3 className="batch-modal-title">
                {ended.left ? "You left the collab session" : "Collab session ended"}
            </h3>
            {!ended.left && <p>{ended.reason}</p>}
            {saved !== null ? (
                <p className="collab-offer-note">
                    Saved a copy to Hiro Workspace — {saved.folderName}
                </p>
            ) : (
                canSaveCopy && (
                    <p className="collab-offer-note">
                        The map stays on the host's computer. Save a copy to keep it in
                        your Hiro Workspace.
                    </p>
                )
            )}
            {result?.ok === false && <div className="collab-join-error">{result.error}</div>}
            <div className="modal-actions">
                {saved !== null ? (
                    <button
                        onClick={() => {
                            onClose();
                            saved.open();
                        }}
                    >
                        Open the copy
                    </button>
                ) : (
                    canSaveCopy && (
                        <button disabled={saving} onClick={() => void saveCopy()}>
                            {saving ? "Saving…" : "Save a copy"}
                        </button>
                    )
                )}
                <button className="btn-primary" data-autofocus disabled={saving} onClick={onClose}>
                    OK
                </button>
            </div>
        </Modal>
    );
}
