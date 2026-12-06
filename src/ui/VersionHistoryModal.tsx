import { useEffect, useRef, useState } from "react";
import type { BackupVersionEntry } from "../core/versionHistory";

interface VersionHistoryModalProps {
    mapTitle: string;
    diffName: string;
    currentNoteCount: number;
    currentLnCount: number;
    dirty: boolean;
    onLoadVersions: () => Promise<BackupVersionEntry[]>;
    onRestore: (entry: BackupVersionEntry) => Promise<void>;
    onClose: () => void;
}

function formatBackupDate(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
        `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    );
}

function formatDelta(diff: number): string {
    if (diff === 0) return "same notes";
    return diff > 0 ? `+${diff} notes` : `${diff} notes`;
}

export function VersionHistoryModal({
    mapTitle,
    diffName,
    currentNoteCount,
    currentLnCount,
    dirty,
    onLoadVersions,
    onRestore,
    onClose,
}: VersionHistoryModalProps) {
    const [versions, setVersions] = useState<BackupVersionEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const [restoringFile, setRestoringFile] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const loadRef = useRef(onLoadVersions);
    loadRef.current = onLoadVersions;
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        void loadRef
            .current()
            .then((list) => {
                if (!cancelled) setVersions(list);
            })
            .catch((e) => {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                }
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape" && restoringFile === null) {
                e.preventDefault();
                e.stopPropagation();
                onCloseRef.current();
            }
        }
        window.addEventListener("keydown", onKeyDown, { capture: true });
        return () =>
            window.removeEventListener("keydown", onKeyDown, { capture: true });
    }, [restoringFile]);

    async function handleRestore(entry: BackupVersionEntry) {
        setRestoringFile(entry.fileName);
        setError(null);
        try {
            await onRestore(entry);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setRestoringFile(null);
        }
    }

    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && restoringFile === null) {
                    onClose();
                }
            }}
        >
            <div className="modal-card version-history-modal">
                <div className="section-header-row">
                    <h3 className="batch-modal-title">Version History</h3>
                    <span className="pill muted">
                        {versions.length}{" "}
                        {versions.length === 1 ? "backup" : "backups"}
                    </span>
                </div>

                <p className="batch-modal-sub">
                    {mapTitle} [{diffName}] — Current editor:{" "}
                    <strong>{currentNoteCount}</strong> notes ({currentLnCount}{" "}
                    LN){dirty ? " · unsaved changes" : " · saved"}. Restoring a
                    version is undoable with Ctrl+Z.
                </p>

                {error && <div className="panel-hint danger-hint">{error}</div>}

                {loading ? (
                    <div className="panel-hint">Loading saved backups…</div>
                ) : versions.length === 0 ? (
                    <div className="panel-hint">
                        No backups recorded yet for this difficulty. Hiro saves
                        an original copy when you open a map and keeps up to 10
                        recent backups on save.
                    </div>
                ) : (
                    <div className="version-history-list">
                        {versions.map((entry) => {
                            const delta = entry.noteCount - currentNoteCount;
                            const isBusy = restoringFile === entry.fileName;
                            return (
                                <div
                                    key={entry.fileName}
                                    className={`version-row${
                                        entry.isOriginal ? " original" : ""
                                    }`}
                                >
                                    <div className="version-row-info">
                                        <div className="version-row-top">
                                            <span className="version-row-label">
                                                {entry.isOriginal
                                                    ? "Original (first opened)"
                                                    : entry.savedAt
                                                      ? formatBackupDate(
                                                            entry.savedAt,
                                                        )
                                                      : entry.tag}
                                            </span>
                                            {entry.isOriginal && (
                                                <span className="pill accent">
                                                    Original
                                                </span>
                                            )}
                                            {entry.unreadable && (
                                                <span className="pill danger-pill">
                                                    Unreadable
                                                </span>
                                            )}
                                        </div>
                                        {!entry.unreadable && (
                                            <span className="version-row-meta">
                                                {entry.noteCount} notes (
                                                {entry.lnCount} LN) ·{" "}
                                                {entry.timingCount} red ·{" "}
                                                {entry.svCount} SV ·{" "}
                                                <span className="version-delta">
                                                    {formatDelta(delta)}
                                                </span>
                                            </span>
                                        )}
                                    </div>
                                    <button
                                        className="btn-compact"
                                        disabled={
                                            entry.unreadable ||
                                            restoringFile !== null
                                        }
                                        onClick={() =>
                                            void handleRestore(entry)
                                        }
                                    >
                                        {isBusy ? "Restoring…" : "Restore"}
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}

                <div className="modal-actions">
                    <button
                        className="btn-primary"
                        disabled={restoringFile !== null}
                        onClick={onClose}
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}
