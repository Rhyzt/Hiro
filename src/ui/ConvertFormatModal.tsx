import { useId, useMemo, useState } from "react";
import {
    analyzeConversion,
    type ConvertibleFormat,
} from "../core/convertChart";
import { DEFAULT_CONVERTED_OSU_DIFFICULTY } from "../core/exportChart";
import type { LibrarySource } from "../core/library";
import { MAX_DIFF_STAT, MIN_DIFF_STAT } from "../core/mapMeta";
import { chartFormat, type Chart, type Difficulty } from "../core/model";
import { Modal } from "./Modal";
import { NumberField } from "./NumberField";

export interface ConvertFormatSubmission {
    libraryId: string;
    // HP / OD of a new .osu
    difficulty: Difficulty;
    openAfter: boolean;
}

interface ConvertFormatModalProps {
    chart: Chart;
    target: ConvertibleFormat;
    // Libraries that read the new format
    libraries: readonly LibrarySource[];
    initialLibraryId: string;
    // Library of the open map: there the new file goes in the same folder
    currentLibraryId: string;
    unsavedChanges: boolean;
    // Opening the new map would end the collab session of other mappers
    endsCollab: boolean;
    converting: boolean;
    onCancel: () => void;
    onConvert: (submission: ConvertFormatSubmission) => void;
}

export function ConvertFormatModal({
    chart,
    target,
    libraries,
    initialLibraryId,
    currentLibraryId,
    unsavedChanges,
    endsCollab,
    converting,
    onCancel,
    onConvert,
}: ConvertFormatModalProps) {
    const labelId = useId();
    const [libraryId, setLibraryId] = useState(initialLibraryId);
    const [hp, setHp] = useState(DEFAULT_CONVERTED_OSU_DIFFICULTY.hp);
    const [od, setOd] = useState(DEFAULT_CONVERTED_OSU_DIFFICULTY.od);
    const [openAfter, setOpenAfter] = useState(!endsCollab);
    const report = useMemo(
        () => analyzeConversion(chart, target),
        [chart, target],
    );
    const library = libraries.find((l) => l.id === libraryId);

    return (
        <Modal
            className="modal-card batch-modal convert-format-modal"
            ariaLabel={`Convert to .${target}`}
            busy={converting}
            onClose={onCancel}
        >
            <h3 className="batch-modal-title">Convert to .{target}</h3>
            <p className="batch-modal-sub">
                <strong>
                    {chart.metadata.title || "Untitled"} [
                    {chart.metadata.diffName}]
                </strong>
                . A new .{target} file is created and the .{chartFormat(chart)}{" "}
                stays as it is.
            </p>

            {report.lost.length > 0 && (
                <div className="export-warnings">
                    <strong>Lost in the new file:</strong>
                    <ul>
                        {report.lost.map((line) => (
                            <li key={line}>{line}</li>
                        ))}
                    </ul>
                </div>
            )}
            {report.changed.length > 0 && (
                <div className="export-warnings">
                    <strong>Different in the new file:</strong>
                    <ul>
                        {report.changed.map((line) => (
                            <li key={line}>{line}</li>
                        ))}
                    </ul>
                </div>
            )}
            {report.lost.length === 0 && report.changed.length === 0 && (
                <p className="panel-hint">
                    Nothing in this map is lost with the conversion.
                </p>
            )}

            {target === "osu" && (
                <div className="new-chart-stats">
                    <div className="field-row">
                        <span id={`${labelId}-hp`} className="field-label">
                            HP Drain
                        </span>
                        <NumberField
                            ariaLabelledBy={`${labelId}-hp`}
                            value={hp}
                            min={MIN_DIFF_STAT}
                            max={MAX_DIFF_STAT}
                            step={0.1}
                            width={72}
                            onChange={setHp}
                        />
                    </div>
                    <div className="field-row">
                        <span id={`${labelId}-od`} className="field-label">
                            OD (Accuracy)
                        </span>
                        <NumberField
                            ariaLabelledBy={`${labelId}-od`}
                            value={od}
                            min={MIN_DIFF_STAT}
                            max={MAX_DIFF_STAT}
                            step={0.1}
                            width={72}
                            onChange={setOd}
                        />
                    </div>
                </div>
            )}

            <label className="field-row">
                <span className="field-label">Destination library</span>
                <select
                    value={libraryId}
                    disabled={converting}
                    onChange={(e) => setLibraryId(e.target.value)}
                >
                    {libraries.map((lib) => (
                        <option key={lib.id} value={lib.id}>
                            {lib.name}
                        </option>
                    ))}
                </select>
            </label>
            <p className="panel-hint">
                {libraryId === currentLibraryId
                    ? "The new file goes in the same folder as this map."
                    : "The map gets a new folder there, with the audio, background and samples it uses."}
            </p>

            <label className="check-row">
                <input
                    type="checkbox"
                    checked={openAfter}
                    disabled={converting}
                    onChange={(e) => setOpenAfter(e.target.checked)}
                />
                <span>Open after converting</span>
            </label>
            {endsCollab && openAfter && (
                <p className="panel-hint danger-hint">
                    Opening the new map ends the collab session.
                </p>
            )}
            {unsavedChanges && (
                <p className="panel-hint">
                    Your unsaved changes are included in the new file, but not
                    saved in the original.
                </p>
            )}

            <div className="modal-actions">
                <button disabled={converting} onClick={onCancel}>
                    Cancel
                </button>
                <button
                    className="btn-primary"
                    disabled={converting || !library}
                    onClick={() =>
                        onConvert({
                            libraryId,
                            difficulty: { hp, od },
                            openAfter,
                        })
                    }
                >
                    {converting ? "Converting…" : "Convert"}
                </button>
            </div>
        </Modal>
    );
}
