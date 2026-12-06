import { classifyImportPath } from "../core/importPackage";
import { folderBaseName, type LibrarySource } from "../core/library";

interface ImportTargetModalProps {
    pendingPaths: readonly string[];
    libraries: readonly LibrarySource[];
    targetId: string;
    remember: boolean;
    importing: boolean;
    onChangeTargetId: (id: string) => void;
    onChangeRemember: (remember: boolean) => void;
    onCancel: () => void;
    onConfirm: () => void;
}

export function ImportTargetModal({
    pendingPaths,
    libraries,
    targetId,
    remember,
    importing,
    onChangeTargetId,
    onChangeRemember,
    onCancel,
    onConfirm,
}: ImportTargetModalProps) {
    const singleChartFilePending =
        pendingPaths.length === 1 &&
        classifyImportPath(pendingPaths[0]) !== "package";

    return (
        <div className="modal-backdrop">
            <div className="modal-card batch-modal">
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
                <div
                    className="import-file-pill"
                    title={pendingPaths.join("\n")}
                >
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

                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={remember}
                        disabled={importing}
                        onChange={(e) => onChangeRemember(e.target.checked)}
                    />
                    <span>
                        Set as default destination (don&apos;t ask next time)
                    </span>
                </label>

                <div className="modal-actions">
                    <button disabled={importing} onClick={onCancel}>
                        Cancel
                    </button>
                    <button
                        className="btn-primary"
                        disabled={importing}
                        onClick={onConfirm}
                    >
                        Import to Library
                    </button>
                </div>
            </div>
        </div>
    );
}
