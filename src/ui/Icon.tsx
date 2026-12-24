import type { ReactNode } from "react";

export interface IconProps {
    size?: number;
    className?: string;
}

// Base of every UI icon. Icons are decorative: the button or label around
// them carries the accessible name
export function Icon({
    size = 18,
    className,
    children,
}: IconProps & { children: ReactNode }) {
    return (
        <svg
            className={className}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
        >
            {children}
        </svg>
    );
}
