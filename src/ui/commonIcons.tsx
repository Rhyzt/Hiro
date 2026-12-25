import { Icon, type IconProps } from "./Icon";

// --- Playback ---

export function SkipIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 4l10 8-10 8z" />
            <path d="M19 5v14" />
        </Icon>
    );
}

export function PauseIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M8 5v14M16 5v14" />
        </Icon>
    );
}

export function PlayIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M7 4l12 8-12 8z" />
        </Icon>
    );
}

export function StopIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="6" y="6" width="12" height="12" rx="1.5" />
        </Icon>
    );
}

// Gamepad: play the map, as opposed to playing its audio
export function PlaytestIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M7 7h10a4.5 4.5 0 0 1 4.4 3.6l.9 4.6a2.6 2.6 0 0 1-4.6 2.1L16 15H8l-1.7 2.3a2.6 2.6 0 0 1-4.6-2.1l.9-4.6A4.5 4.5 0 0 1 7 7z" />
            <path d="M8 9.5v3M6.5 11h3M15.5 10h.01M17.5 12h.01" />
        </Icon>
    );
}

// --- Bookmarks ---

export function BookmarkIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M7 4h10v16l-5-4-5 4z" />
        </Icon>
    );
}

export function PrevBookmarkIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M11 4h9v16l-4.5-3.6L11 20z" />
            <path d="M7 8l-4 4 4 4" />
        </Icon>
    );
}

export function NextBookmarkIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 4h9v16l-4.5-3.6L4 20z" />
            <path d="M17 8l4 4-4 4" />
        </Icon>
    );
}

// --- Editing ---

export function UndoIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 14L4 9l5-5" />
            <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </Icon>
    );
}

export function RedoIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M15 14l5-5-5-5" />
            <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
        </Icon>
    );
}

// Back to the default value
export function ResetIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4.5 4.5V9H9" />
            <path d="M5 9a8 8 0 1 1-1 5" />
        </Icon>
    );
}

export function DeleteIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" />
            <path d="M10.5 11v5M13.5 11v5" />
        </Icon>
    );
}

// Two halves facing a vertical axis
export function MirrorIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M12 3v18" />
            <path d="M9 7v10H3zM15 7v10h6z" />
        </Icon>
    );
}

export function ShuffleIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 7h3.5l8 10H20M4 17h3.5l2.4-3M13 10l2.5-3H20" />
            <path d="M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5" />
        </Icon>
    );
}

// --- Arrows ---

export function ArrowLeftIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M19 12H5M11 6l-6 6 6 6" />
        </Icon>
    );
}

export function ArrowRightIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 12h14M13 6l6 6-6 6" />
        </Icon>
    );
}

export function ChevronLeftIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M15 6l-6 6 6 6" />
        </Icon>
    );
}

export function ChevronRightIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 6l6 6-6 6" />
        </Icon>
    );
}

export function ChevronUpIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M6 15l6-6 6 6" />
        </Icon>
    );
}

export function ChevronDownIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M6 9l6 6 6-6" />
        </Icon>
    );
}

export function MoveHorizontalIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4" />
        </Icon>
    );
}

export function MoveVerticalIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" />
        </Icon>
    );
}

export function SwapVerticalIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M8 20V4M4.5 7.5L8 4l3.5 3.5" />
            <path d="M16 4v16M12.5 16.5L16 20l3.5-3.5" />
        </Icon>
    );
}

// --- Windows and layout ---

export function CloseIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M6 6l12 12M18 6L6 18" />
        </Icon>
    );
}

export function PlusIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M12 5v14M5 12h14" />
        </Icon>
    );
}

export function MinusIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 12h14" />
        </Icon>
    );
}

// Takes a docked panel out to its own window
export function FloatWindowIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M13 4h7v7M20 4l-9 9" />
            <path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />
        </Icon>
    );
}

// Puts a floating window back in a side column
export function DockWindowIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16M18 12h-5M15 9.5L12.5 12l2.5 2.5" />
        </Icon>
    );
}

// Two panes side by side
export function ReferenceIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M12 5v14" />
        </Icon>
    );
}

// A strip on each side of the stage
export function DocksIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M7.5 5v14M16.5 5v14" />
        </Icon>
    );
}

export function MenuIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 7h16M4 12h16M4 17h16" />
        </Icon>
    );
}

// --- Marks ---

export function CheckIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 12.5l4.5 4.5L19 7.5" />
        </Icon>
    );
}

// The option in use of an exclusive group
export function DotIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" />
        </Icon>
    );
}

export function StarIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" />
        </Icon>
    );
}

export function FlagIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M6 21V4M6 5h12l-3 4 3 4H6" />
        </Icon>
    );
}

export function PinIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 4h6l-1 6 3.5 3.5h-11L10 10z" />
            <path d="M12 13.5V21" />
        </Icon>
    );
}

export function TimerIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="13.5" r="7.5" />
            <path d="M12 9.5v4l2.5 1.5M9.5 3h5" />
        </Icon>
    );
}

// Pinned command
export function QuickActionIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M13 3L5 13.5h6L10 21l8-10.5h-6z" />
        </Icon>
    );
}

export function FolderIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3.5 18.5v-12A1.5 1.5 0 0 1 5 5h4.5l2 2.5H19A1.5 1.5 0 0 1 20.5 9v9.5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5z" />
        </Icon>
    );
}

// Timing and SV lines with Kiai on
export function KiaiMark() {
    return (
        <span role="img" aria-label="Kiai">
            <StarIcon size={12} className="icon-inline" />
        </span>
    );
}
