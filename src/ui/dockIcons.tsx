import type { ComponentType } from "react";
import type { DockBlockId } from "../core/dockLayout";
import { Icon, type IconProps } from "./Icon";
import { JoinSessionIcon, MusicIcon } from "./homeIcons";

// Pencil
function ComposeIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z" />
            <path d="M14.5 6.5l3 3" />
        </Icon>
    );
}

// Metronome
function TimingIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 4h6l4 16H5z" />
            <path d="M6.3 15h11.4M12 15l5-8" />
        </Icon>
    );
}

// Stacked parts of a song
function StructureIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="4" y="4" width="16" height="5" rx="1.5" />
            <rect x="4" y="12" width="16" height="8" rx="1.5" />
        </Icon>
    );
}

// Clock going back
function HistoryIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4.5 4.5V9H9" />
            <path d="M5 9a8 8 0 1 1-1 5" />
            <path d="M12 9v4l3 2" />
        </Icon>
    );
}

// Map information
function SetupIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5.5M12 7.5h.01" />
        </Icon>
    );
}

function ChecksIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="4" y="4" width="16" height="16" rx="3" />
            <path d="M8 12.5l2.8 2.8L16 9.5" />
        </Icon>
    );
}

// Contrast: how the playfield looks
function ViewIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" />
        </Icon>
    );
}

// Plug
function PluginsIcon(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 3v5M15 3v5M12 17v4" />
            <path d="M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0z" />
        </Icon>
    );
}

export const DOCK_ICONS: Record<DockBlockId, ComponentType<IconProps>> = {
    compose: ComposeIcon,
    hitsounds: MusicIcon,
    timing: TimingIcon,
    structure: StructureIcon,
    history: HistoryIcon,
    setup: SetupIcon,
    checks: ChecksIcon,
    view: ViewIcon,
    collab: JoinSessionIcon,
    plugins: PluginsIcon,
};
