import { useEffect, useState } from "react";

// Every field needs a name for screen readers: the id of its visible text, or
// a text of its own when there is none
type NumberFieldName =
    | { ariaLabelledBy: string; ariaLabel?: undefined }
    | { ariaLabel: string; ariaLabelledBy?: undefined };

type NumberFieldProps = NumberFieldName & {
    value: number;
    min: number;
    max: number;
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
        const parsed = Number(text);
        if (text.trim() === "" || !Number.isFinite(parsed)) {
            setDraft(String(value));
            return;
        }
        const clamped = Math.min(max, Math.max(min, parsed));
        setDraft(String(clamped));
        onChange(clamped);
    }

    return (
        <input
            type="number"
            aria-labelledby={ariaLabelledBy}
            aria-label={ariaLabel}
            aria-valuetext={
                unit && draft.trim() !== "" ? `${draft} ${unit}` : undefined
            }
            min={min}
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
                    parsed >= min &&
                    parsed <= max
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
