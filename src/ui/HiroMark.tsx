import hiroMarkUrl from "../assets/hiro-mark.svg";

interface HiroMarkProps {
    size?: number;
    className?: string;
}

// Hiro flower logo (no background). Decorative: the parent provides the label.
export function HiroMark({ size = 24, className }: HiroMarkProps) {
    return (
        <img
            className={className}
            src={hiroMarkUrl}
            width={size}
            height={size}
            alt=""
            aria-hidden="true"
            // Avoid starting a native image drag (would trigger the global drop overlay)
            draggable={false}
        />
    );
}
