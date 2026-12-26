import { useEffect, useState } from "react";
import { clampFieldValue, numberFieldCommit } from "../core/numberField";

// Every field needs a name for screen readers: the id of its visible text, or
// a text of its own when there is none
type NumberFieldName =
    | { ariaLabelledBy: string; ariaLabel?: undefined }
    | { ariaLabel: string; ariaLabelledBy?: undefined };

type NumberFieldProps = NumberFieldName & {
    value: number;
    min: number;
    max: number;
    // From -max to -min as well
    allowNegative?: boolean;
    step: number;
    width?: number;
    disabled?: boolean;
    // Read after the value, e.g. "ms"
    unit?: string;
    onChange: (value: number) => void;
};

export function NumberField({
    ariaLabelledBy,
    ariaLabel,
    value,
    min,
    max,
    allowNegative = false,
    step,
    width = 62,
    disabled = false,
    unit,
    onChange,
}: NumberFieldProps) {
    const [draft, setDraft] = useState(String(value));

    useEffect(() => {
        setDraft((prev) => (Number(prev) === value ? prev : String(value)));
    }, [value]);

    function commitDraft(text: string) {
        const next = numberFieldCommit(text, value, min, max, allowNegative);
        setDraft(String(next ?? value));
        if (next !== null) onChange(next);
    }

    return (
        <input
            type="number"
            aria-labelledby={ariaLabelledBy}
            aria-label={ariaLabel}
            aria-valuetext={
                unit && draft.trim() !== "" ? `${draft} ${unit}` : undefined
            }
            min={allowNegative ? -max : min}
            max={max}
            step={step}
            style={{ width }}
            disabled={disabled}
            value={draft}
            onChange={(e) => {
                const text = e.target.value;
                setDraft(text);
                const parsed = Number(text);
                if (
                    text.trim() !== "" &&
                    Number.isFinite(parsed) &&
                    clampFieldValue(parsed, min, max, allowNegative) === parsed
                ) {
                    onChange(parsed);
                }
            }}
            onBlur={() => commitDraft(draft)}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    commitDraft(draft);
                    e.currentTarget.blur();
                }
            }}
        />
    );
}
