import { useState } from "react";
import { formatPreviewPoint } from "../core/mapPreview";
import { parseSeekInput, timestampSeekTime } from "../core/modTimestamp";

interface PreviewTimeFieldProps {
    // undefined: the map has no preview point
    timeMs: number | undefined;
    onChange: (timeMs: number) => void;
}

// Editable preview point: takes mm:ss.mmm, mm:ss, ms or an osu! timestamp.
// Applied on Enter or when the field loses focus, only after typing.
export function PreviewTimeField({ timeMs, onChange }: PreviewTimeFieldProps) {
    // null while not typing: the chart's value is shown
    const [draft, setDraft] = useState<string | null>(null);

    function commit() {
        const stamp = draft === null ? null : parseSeekInput(draft);
        setDraft(null);
        if (stamp) onChange(timestampSeekTime(stamp));
    }

    return (
        <input
            type="text"
            style={{ width: 82 }}
            spellCheck={false}
            aria-label="Preview point"
            aria-invalid={
                draft !== null && draft.trim() !== "" && !parseSeekInput(draft)
            }
            placeholder="None"
            title="Type a time (mm:ss.mmm, mm:ss or ms) or paste an osu! timestamp"
            value={
                draft ??
                (timeMs !== undefined ? formatPreviewPoint(timeMs) : "")
            }
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.blur();
                } else if (e.key === "Escape" && draft !== null) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDraft(null);
                }
            }}
        />
    );
}
