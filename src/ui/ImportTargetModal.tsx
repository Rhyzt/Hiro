import { classifyImportPath } from "../core/importPackage";
import { folderBaseName, type LibrarySource } from "../core/library";
import { Modal } from "./Modal";
import { SongPackField } from "./SongPackField";

interface ImportTargetModalProps {
    pendingPaths: readonly string[];
    libraries: readonly LibrarySource[];
    targetId: string;
    remember: boolean;
    // StepMania libraries: the pack folder, null while none is chosen
    pack: string | null;
    importing: boolean;
    onChangeTargetId: (id: string) => void;
    onChangeRemember: (remember: boolean) => void;
    onChangePack: (pack: string | null) => void;
    onCancel: () => void;
    onConfirm: () => void;
}

export function ImportTargetModal({
    pendingPaths,
    libraries,
    targetId,
    remember,
    pack,
    importing,
    onChangeTargetId,
    onChangeRemember,
    onChangePack,
    onCancel,
    onConfirm,
}: ImportTargetModalProps) {
    const singleChartFilePending =
        pendingPaths.length === 1 &&
        classifyImportPath(pendingPaths[0]) !== "package";
    const target = libraries.find((l) => l.id === targetId);
    const needsPack = target?.kind === "stepmania";

    return (
        <Modal
            className="modal-card batch-modal"
            ariaLabel="Import to library"
            busy={importing}
            onClose={onCancel}
        >
            <h3 className="batch-modal-title">
                {singleChartFilePending
                    ? "Import chart / song folder"
                    : pendingPaths.length === 1
                      ? "Import beatmap package"
                      : `Import ${pendingPaths.length} packages / charts`}
            </h3>
            <p className="batch-modal-sub">
                {singleChartFilePending
                    ? "This chart is outside your libraries. Hiro will copy its song folder (or just this chart and its media if it's a loose file) into the selected library while keeping its original format."
                    : "Hiro will extract or copy the chart(s) into the selected library, then open their beatmapset in the Library Explorer so you can pick a difficulty."}
            </p>
            <div className="import-file-pill" title={pendingPaths.join("\n")}>
                {pendingPaths.length === 1
                    ? folderBaseName(pendingPaths[0])
                    : `${folderBaseName(pendingPaths[0])} + ${pendingPaths.length - 1} more`}
            </div>

            <label className="field-row">
                <span className="field-label">Destination library</span>
                <select
                    value={targetId}
                    disabled={importing}
                    onChange={(e) => onChangeTargetId(e.target.value)}
                >
                    {libraries.map((lib) => (
                        <option key={lib.id} value={lib.id}>
                            {lib.name}
                        </option>
                    ))}
                </select>
            </label>

            {target && needsPack && (
                <>
                    <SongPackField
                        library={target}
                        pack={pack}
                        disabled={importing}
                        onChange={onChangePack}
                    />
                    {!singleChartFilePending && (
                        <p className="panel-hint">
                            A package with several songs is added as a pack of
                            its own.
                        </p>
                    )}
                </>
            )}

            <label className="check-row">
                <input
                    type="checkbox"
                    checked={remember}
                    disabled={importing}
                    onChange={(e) => onChangeRemember(e.target.checked)}
                />
                <span>
                    {needsPack
                        ? "Set as default destination"
                        : "Set as default destination (don't ask next time)"}
                </span>
            </label>

            <div className="modal-actions">
                <button disabled={importing} onClick={onCancel}>
                    Cancel
                </button>
                <button
                    className="btn-primary"
                    disabled={importing || (needsPack && pack === null)}
                    onClick={onConfirm}
                >
                    Import to Library
                </button>
            </div>
        </Modal>
    );
}
