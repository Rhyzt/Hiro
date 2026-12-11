import { useEffect, useRef, useState } from "react";
import { cleanProfileColor } from "../core/collab/protocol";
import { PROFILE_COLOR_CHOICES } from "../core/collab/roster";
import type { CollabCursorLabel } from "../core/settings";

interface CursorLabelToggleProps {
    value: CollabCursorLabel;
    onChange: (mode: CollabCursorLabel) => void;
}

// What the other mappers' cursors show next to them
export function CursorLabelToggle({ value, onChange }: CursorLabelToggleProps) {
    return (
        <div className="inline-row">
            <span className="field-label">Others' cursors show</span>
            <div className="seg-inline">
                {(["name", "picture"] as const).map((mode) => (
                    <button
                        key={mode}
                        className={`btn-compact${
                            value === mode ? " active-seg" : ""
                        }`}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onChange(mode);
                        }}
                    >
                        {mode === "name" ? "Name" : "Picture"}
                    </button>
                ))}
            </div>
        </div>
    );
}

interface CollabColorPickerProps {
    // "#rrggbb", or "" for the automatic color
    value: string;
    // The automatic color (picked from the collab ID)
    autoColor: string;
    onChange: (color: string) => void;
}

// The color other mappers see this one with: automatic, a quick choice or
// any color
export function CollabColorPicker({
    value,
    autoColor,
    onChange,
}: CollabColorPickerProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    // Color shown while the system picker is open (committed when it closes)
    const [draft, setDraft] = useState<string | null>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    // React's onChange fires on every move inside the picker; the native
    // change event fires once, when a color was picked
    useEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        const commit = () => {
            setDraft(null);
            const color = cleanProfileColor(input.value);
            if (color !== null) onChangeRef.current(color);
        };
        input.addEventListener("change", commit);
        return () => input.removeEventListener("change", commit);
    }, []);

    const custom = value !== "" && !PROFILE_COLOR_CHOICES.includes(value);
    const shown = draft ?? (value || autoColor);

    return (
        <div className="color-swatches collab-color-swatches">
            <button
                className={`color-swatch collab-color-auto${
                    value === "" ? " active" : ""
                }`}
                style={{ background: autoColor }}
                title="Automatic (picked from your collab ID)"
                onClick={() => onChange("")}
            >
                A
            </button>
            {PROFILE_COLOR_CHOICES.map((c) => (
                <button
                    key={c}
                    className={`color-swatch${value === c ? " active" : ""}`}
                    style={{ background: c }}
                    title={c}
                    onClick={() => onChange(c)}
                />
            ))}
            <label
                className={`color-swatch collab-color-custom${
                    custom || draft !== null ? " active" : ""
                }`}
                style={custom || draft !== null ? { background: shown } : undefined}
                title="Pick any color"
            >
                <input
                    ref={inputRef}
                    type="color"
                    value={shown}
                    onChange={(e) => setDraft(e.target.value)}
                />
            </label>
        </div>
    );
}
