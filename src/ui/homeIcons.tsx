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

export function LibraryIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3.5" y="4" width="4" height="16" rx="1" />
            <rect x="9.5" y="4" width="4" height="16" rx="1" />
            <path d="M15.6 5.2l3.7-1 3.2 14.8-3.7 1z" />
        </Icon>
    );
}

export function NewChartIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5" />
            <path d="M12 11v6M9 14h6" />
        </Icon>
    );
}

// Two mappers: join someone's collab session
export function JoinSessionIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="9" cy="8" r="3.2" />
            <path d="M3.5 19.5a5.5 5.5 0 0 1 11 0" />
            <circle cx="17" cy="9" r="2.6" />
            <path d="M15.6 14.2a4.5 4.5 0 0 1 5.4 4.3" />
        </Icon>
    );
}

export function OptionsIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </Icon>
    );
}

export function ExitIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <path d="M16 17l5-5-5-5" />
            <path d="M21 12H9" />
        </Icon>
    );
}

export function MusicIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 18V5l11-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="17" cy="16" r="3" />
        </Icon>
    );
}

export function SkipIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 4l10 8-10 8z" />
            <path d="M19 5v14" />
        </Icon>
    );
}

export function VolumeIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M11 5L6 9H2v6h4l5 4z" />
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path d="M19 5a10 10 0 0 1 0 14" />
        </Icon>
    );
}

export function MutedIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M11 5L6 9H2v6h4l5 4z" />
            <path d="M23 9l-6 6M17 9l6 6" />
        </Icon>
    );
}
