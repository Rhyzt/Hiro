import { formatBytes, type AssetOffer } from "../core/collab/assets";
import { Modal } from "./Modal";

interface CollabOfferModalProps {
    offer: AssetOffer;
    // Offers waiting after this one
    queued: number;
    onAccept: () => void;
    onReject: () => void;
}

// The host decides whether a guest's background or hitsound goes into the
// map. Esc rejects; the backdrop does not close it.
export function CollabOfferModal({
    offer,
    queued,
    onAccept,
    onReject,
}: CollabOfferModalProps) {
    const what = offer.kind === "background" ? "background" : "hitsound";
    return (
        <Modal
            ariaLabel="Upload from a guest"
            closeOnBackdrop={false}
            onClose={onReject}
        >
            <h3 className="batch-modal-title">
                Mapper #{offer.clientId} sent a {what}
            </h3>
            <p>
                <strong>{offer.fileName}</strong> ({formatBytes(offer.size)})
            </p>
            {offer.preview && (
                <img
                    className="collab-offer-preview"
                    src={offer.preview}
                    alt={`Preview of ${offer.fileName}`}
                />
            )}
            <p className="collab-offer-note">
                {offer.kind === "background"
                    ? "Accepting copies it into your map folder and sets it as the background for everyone."
                    : "Accepting copies it into your map folder and shares it with everyone."}
                {queued > 0 &&
                    ` ${queued} more ${queued === 1 ? "upload is" : "uploads are"} waiting.`}
            </p>
            <div className="modal-actions">
                <button onClick={onReject}>Reject</button>
                <button className="btn-primary" data-autofocus onClick={onAccept}>
                    Accept
                </button>
            </div>
        </Modal>
    );
}
