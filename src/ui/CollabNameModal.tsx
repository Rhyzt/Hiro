import { useState } from "react";
import { cleanProfileName, MAX_PROFILE_NAME_CHARS } from "../core/collab/protocol";
import { Modal } from "./Modal";

interface CollabNameModalProps {
    // null: cancelled (the host / join does not go on)
    onAnswer: (name: string | null) => void;
}

// The first host or join: the name other mappers will see
export function CollabNameModal({ onAnswer }: CollabNameModalProps) {
    const [name, setName] = useState("");
    const cleaned = cleanProfileName(name);

    return (
        <Modal
            ariaLabel="Choose your collab name"
            as="form"
            closeOnBackdrop={false}
            onClose={() => onAnswer(null)}
            onSubmit={(e) => {
                e.preventDefault();
                if (cleaned !== "") onAnswer(cleaned);
            }}
        >
            <h3 className="batch-modal-title">Choose your collab name</h3>
            <label className="field-row">
                <span className="field-label">Name</span>
                <input
                    type="text"
                    value={name}
                    maxLength={MAX_PROFILE_NAME_CHARS}
                    data-autofocus
                    placeholder="The name other mappers will see"
                    onChange={(e) => setName(e.target.value)}
                />
            </label>
            <p className="collab-offer-note">
                Other mappers see it in collab sessions. You can change it and add a
                picture in Options → General → Collab Profile.
            </p>
            <div className="modal-actions">
                <button type="button" onClick={() => onAnswer(null)}>
                    Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={cleaned === ""}>
                    Continue
                </button>
            </div>
        </Modal>
    );
}
