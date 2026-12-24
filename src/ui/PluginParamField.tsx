import { useId } from "react";
import type { PluginParamDef } from "../core/plugins/types";
import { COMMON_SNAP_DIVISORS } from "../core/snaps";
import { NumberField } from "./NumberField";

interface PluginParamFieldProps {
    def: PluginParamDef;
    value: unknown;
    keyCount: number;
    onChange: (value: unknown) => void;
}

// One setting of a plugin (Plugins panel windows and Showcase elements)
export function PluginParamField({
    def,
    value: val,
    keyCount,
    onChange,
}: PluginParamFieldProps) {
    const labelId = useId();
    if (def.type === "boolean") {
        return (
            <label
                className="check-row"
                title={def.description}
            >
                <input
                    type="checkbox"
                    checked={Boolean(val)}
                    onChange={(e) =>
                        onChange(e.target.checked)
                    }
                />
                <span>{def.label}</span>
            </label>
        );
    }

    if (def.type === "number") {
        return (
            <div
                className="inline-row"
                title={def.description}
            >
                <span id={labelId}>{def.label}</span>
                <div className="unit-input">
                    <NumberField
                        ariaLabelledBy={labelId}
                        unit={def.unit}
                        value={typeof val === "number" ? val : def.default}
                        min={def.min ?? -1_000_000}
                        max={def.max ?? 1_000_000}
                        step={def.step ?? 1}
                        width={74}
                        onChange={(v) => onChange(v)}
                    />
                    {def.unit && <span className="unit">{def.unit}</span>}
                </div>
            </div>
        );
    }

    if (def.type === "select") {
        return (
            <label
                className="field-row"
                title={def.description}
            >
                <span className="field-label">{def.label}</span>
                <select
                    value={typeof val === "string" ? val : def.default}
                    onChange={(e) => onChange(e.target.value)}
                >
                    {def.options.map((o) => (
                        <option key={o.value} value={o.value}>
                            {o.label}
                        </option>
                    ))}
                </select>
            </label>
        );
    }

    if (def.type === "text") {
        return (
            <label
                className="field-row"
                title={def.description}
            >
                <span className="field-label">{def.label}</span>
                <input
                    type="text"
                    value={typeof val === "string" ? val : def.default}
                    placeholder={def.placeholder}
                    onChange={(e) => onChange(e.target.value)}
                />
            </label>
        );
    }

    if (def.type === "snap") {
        const num = typeof val === "number" ? val : def.default;
        return (
            <div
                className="inline-row"
                title={def.description}
            >
                <span>{def.label}</span>
                <select
                    value={num}
                    onChange={(e) =>
                        onChange(Number(e.target.value))
                    }
                >
                    {COMMON_SNAP_DIVISORS.map((d) => (
                        <option key={d} value={d}>
                            1/{d}
                        </option>
                    ))}
                </select>
            </div>
        );
    }

    if (def.type === "lane") {
        const lane = Math.min(
            keyCount,
            Math.max(1, typeof val === "number" ? val : def.default),
        );
        return (
            <div
                className="inline-row"
                title={def.description}
            >
                <span>{def.label}</span>
                <select
                    value={lane}
                    onChange={(e) =>
                        onChange(Number(e.target.value))
                    }
                >
                    {Array.from({ length: keyCount }, (_, i) => i + 1).map(
                        (k) => (
                            <option key={k} value={k}>
                                K{k}
                            </option>
                        ),
                    )}
                </select>
            </div>
        );
    }

    return null;
}
