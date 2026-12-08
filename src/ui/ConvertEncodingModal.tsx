import { useEffect, useState } from "react";
import { useModalLayer } from "../app/modalLayer";
import type { LegacyPreview } from "../core/convertEncoding";
import { LEGACY_ENCODINGS, type LegacyEncoding } from "../core/textEncoding";

export interface EncodingPreviewRow {
    encoding: LegacyEncoding;
    label: string;
    preview: LegacyPreview | null;
}

export interface ConvertEncodingModalProps {
    fileName: string;
    // True when edits were made while the map was read-only
    hasUnsavedEdits: boolean;
    busy: boolean;
    error: string | null;
    onLoadPreviews: () => Promise<EncodingPreviewRow[]>;
    onCancel: () => void;
    onConvert: (encoding: LegacyEncoding) => void;
}

export function ConvertEncodingModal({
    fileName,
    hasUnsavedEdits,
    busy,
    error,
    onLoadPreviews,
    onCancel,
    onConvert,
}: ConvertEncodingModalProps) {
    const [rows, setRows] = useState<EncodingPreviewRow[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [encoding, setEncoding] = useState<LegacyEncoding>(
        LEGACY_ENCODINGS[0].id,
    );

    useModalLayer({
        onEscape: () => {
            if (!busy) onCancel();
        },
    });

    useEffect(() => {
        let cancelled = false;
        onLoadPreviews()
            .then((list) => {
                if (cancelled) return;
                setRows(list);
                // Pick the first encoding that parses without replacement chars
                const best = list.find(
                    (r) =>
                        r.preview !== null &&
                        !`${r.preview.title}${r.preview.artist}`.includes("�"),
                );
                if (best) setEncoding(best.encoding);
            })
            .catch((e: unknown) => {
                if (!cancelled) {
                    setLoadError(e instanceof Error ? e.message : String(e));
                }
            });
        return () => {
            cancelled = true;
        };
    }, []);

    return (
        <div className="modal-backdrop">
            <div className="modal-card batch-modal">
                <h3 className="batch-modal-title">Convert to UTF-8 and edit</h3>
                <p className="batch-modal-sub">
                    "{fileName}" uses an older text encoding, so it was opened
                    read-only. Pick the encoding whose title and artist look
                    right; the file is rewritten as UTF-8 and the original is
                    kept in your backups.
                </p>

                <div className="batch-group">
                    <span className="section-title">Source encoding</span>
                    {rows === null && loadError === null ? (
                        <div className="panel-hint">Reading file…</div>
                    ) : (
                        <div className="batch-list">
                            {(rows ?? []).map((row) => (
                                <label
                                    key={row.encoding}
                                    className="check-row batch-diff-row"
                                    style={
                                        row.preview
                                            ? undefined
                                            : { opacity: 0.45 }
                                    }
                                >
                                    <input
                                        type="radio"
                                        name="legacy-encoding"
                                        disabled={row.preview === null || busy}
                                        checked={encoding === row.encoding}
                                        onChange={() =>
                                            setEncoding(row.encoding)
                                        }
                                    />
                                    <span className="pill">{row.label}</span>
                                    <span className="batch-diff-name">
                                        {row.preview
                                            ? `${row.preview.artist} - ${row.preview.title}`
                                            : "Could not read the chart"}
                                    </span>
                                </label>
                            ))}
                        </div>
                    )}
                </div>

                {hasUnsavedEdits && (
                    <div className="panel-hint">
                        Edits made while the map was read-only are discarded;
                        the chart is reloaded from the converted file.
                    </div>
                )}
                {(error ?? loadError) && (
                    <div className="panel-hint active">
                        {error ?? loadError}
                    </div>
                )}

                <div className="modal-actions">
                    <button disabled={busy} onClick={onCancel}>
                        Cancel
                    </button>
                    <button
                        className="btn-primary"
                        disabled={
                            busy ||
                            rows === null ||
                            !rows.some(
                                (r) => r.encoding === encoding && r.preview,
                            )
                        }
                        onClick={() => onConvert(encoding)}
                    >
                        {busy ? "Converting…" : "Convert and edit"}
                    </button>
                </div>
            </div>
        </div>
    );
}
