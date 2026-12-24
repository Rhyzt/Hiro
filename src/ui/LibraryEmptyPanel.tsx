import type { LibraryEmptyState } from "../core/libraryEmptyState";
import "./LibraryView.css";

interface LibraryEmptyPanelProps {
    state: LibraryEmptyState;
    // Why the last scan failed, where nothing else on the page shows it
    scanError?: string | null;
    onAddLibrary: () => void;
    onImport: () => void;
    onNewChart: () => void;
    onRescan: () => void;
}

// Home and Library Explorer without any chart. The data-home attributes make
// the buttons one stop of Home's arrow key navigation.
export function LibraryEmptyPanel({
    state,
    scanError,
    onAddLibrary,
    onImport,
    onNewChart,
    onRescan,
}: LibraryEmptyPanelProps) {
    const externalEmpty = state === "external-empty";
    return (
        <div className="hub-empty library-empty" data-home-group>
            <strong className="library-empty-title">
                {externalEmpty
                    ? "No charts found in your libraries"
                    : "No charts yet"}
            </strong>
            <span>
                {externalEmpty
                    ? "Rescan to look again. If nothing shows up, check that the folder paths in Options → Library are right."
                    : "Add the Songs folder of osu!, Quaver, StepMania or Etterna to browse your maps, import a chart or package, or create a new chart."}
            </span>
            {scanError && <div className="explorer-error">{scanError}</div>}
            <div className="library-empty-actions">
                {externalEmpty && (
                    <button
                        className="hub-btn primary"
                        data-home-nav
                        onClick={onRescan}
                    >
                        Rescan
                    </button>
                )}
                <button
                    className={`hub-btn${externalEmpty ? "" : " primary"}`}
                    data-home-nav={externalEmpty ? undefined : true}
                    onClick={onAddLibrary}
                >
                    Add Songs folder
                </button>
                <button
                    className="hub-btn"
                    title="Import .osu, .osz, .qua, .qp, .sm, .ssc or .zip files"
                    onClick={onImport}
                >
                    Import
                </button>
                <button className="hub-btn" onClick={onNewChart}>
                    New chart
                </button>
            </div>
        </div>
    );
}
