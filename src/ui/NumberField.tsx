import { useEffect, useState } from "react";

interface NumberFieldProps {
    value: number;
    min: number;
    max: number;
    step: number;
    width?: number;
    disabled?: boolean;
    onChange: (value: number) => void;
}

export function NumberField({
    value,
    min,
    max,
    step,
    width = 62,
    disabled = false,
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
