import { NumberField } from "./NumberField";
import { ChevronLeftIcon, ChevronRightIcon } from "./commonIcons";

interface OffsetStepperProps {
    // Id of the visible text that names the field
    ariaLabelledBy: string;
    unit: string;
    // Exact value the arrows step from (may be fractional)
    value: number;
    // Value shown in the text field (defaults to `value`)
    fieldValue?: number;
    min: number;
    max: number;
    // Arrow step on a plain click and on Shift+click, in the unit of `value`
    coarseStep: number;
    fineStep: number;
    // How many milliseconds one unit of `value` is (1 = ms, 1000 = seconds)
    msPerUnit?: number;
    width?: number;
    onChange: (value: number) => void;
}

// Rounds away float drift (0.1 + 0.2) without snapping fractional values
const STEP_PRECISION = 1e6;

// Offset field with an arrow on each side: click steps the coarse amount,
// Shift+click the fine amount
export function OffsetStepper({
    ariaLabelledBy,
    unit,
    value,
    fieldValue,
    min,
    max,
    coarseStep,
    fineStep,
    msPerUnit = 1,
    width = 76,
    onChange,
}: OffsetStepperProps) {
    function step(direction: 1 | -1, fine: boolean) {
        const delta = (fine ? fineStep : coarseStep) * direction;
        const next =
            Math.round((value + delta) * STEP_PRECISION) / STEP_PRECISION;
        onChange(Math.min(max, Math.max(min, next)));
    }

    const coarseMs = Math.round(coarseStep * msPerUnit * 1000) / 1000;
    const fineMs = Math.round(fineStep * msPerUnit * 1000) / 1000;

    return (
        <div className="rate-stepper offset-stepper">
            <button
                type="button"
                className="btn-step"
                title={`Shift offset by -${coarseMs} ms (Shift+click: -${fineMs} ms)`}
                aria-label="Decrease offset"
                onClick={(e) => step(-1, e.shiftKey)}
            >
                <ChevronLeftIcon size={12} />
            </button>
            <NumberField
                ariaLabelledBy={ariaLabelledBy}
                unit={unit}
                value={fieldValue ?? value}
                min={min}
                max={max}
                step={fineStep}
                width={width}
                onChange={onChange}
            />
            <button
                type="button"
                className="btn-step"
                title={`Shift offset by +${coarseMs} ms (Shift+click: +${fineMs} ms)`}
                aria-label="Increase offset"
                onClick={(e) => step(1, e.shiftKey)}
            >
                <ChevronRightIcon size={12} />
            </button>
        </div>
    );
}
