import type { ReactNode } from "react";

interface IconProps {
    size?: number;
    className?: string;
}

function Icon({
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

// Select & move: arrow cursor
export function EditToolIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 3.5l13 7.2-5.6 1.4 3.4 6.1-2.4 1.3-3.4-6.1L5.6 17z" />
        </Icon>
    );
}

// Rice: a single tap note
export function RiceToolIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="4" y="9" width="16" height="6" rx="2" />
        </Icon>
    );
}

// Long note: head, body and tail
export function LnToolIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="4" y="15.5" width="16" height="5" rx="2" />
            <path d="M8 15.5V7M16 15.5V7" />
            <rect x="4" y="3.5" width="16" height="3.5" rx="1.5" />
        </Icon>
    );
}

// Roll: long note with a zigzag body
export function RollToolIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="4" y="15.5" width="16" height="5" rx="2" />
            <path d="M8 15.5l8-2.6-8-2.6 8-2.6L8 5" />
        </Icon>
    );
}

// Mine: spiked ball
export function MineToolIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="12" r="5" />
            <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
        </Icon>
    );
}

// Lift: note with an upward arrow
export function LiftToolIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="4" y="15" width="16" height="5" rx="2" />
            <path d="M12 12V4M8.5 7.5L12 4l3.5 3.5" />
        </Icon>
    );
}

// Keyboard placement mode
export function KeyboardModeIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="2.5" y="6" width="19" height="12" rx="2" />
            <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
        </Icon>
    );
}

// Notes visible
export function NotesVisibleIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
            <circle cx="12" cy="12" r="2.8" />
        </Icon>
    );
}

// Notes hidden
export function NotesHiddenIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
            <circle cx="12" cy="12" r="2.8" />
            <path d="M4 20L20 4" />
        </Icon>
    );
}
