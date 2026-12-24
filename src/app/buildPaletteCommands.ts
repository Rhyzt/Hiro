import type { PaletteCommand } from "../core/commandPalette";
import { convertTargetFor } from "../core/convertChart";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import { HOME_MAP_NAME_MODES } from "../core/homeMapNames";
import type { LibrarySource } from "../core/library";
import { LAYOUT_PRESET_ID_PREFIX } from "../core/menuBar";
import {
    supportsRiceOnLn,
    type Chart,
    type ChartFormat,
    type NoteType,
} from "../core/model";
import { mapJudgmentPreset } from "../core/playtest";
import type { PluginCatalogEntry } from "../core/plugins/types";
import type { LoadedReferenceMap, ReferenceSyncState } from "../core/reference";
import type { Settings } from "../core/settings";
import { DOCK_BLOCKS, type DockBlockId } from "../core/dockLayout";
import { SPECTROGRAM_PALETTES } from "../core/spectrogram";
import type { ToolMode } from "../ui/Field";
import type { OptionsTab } from "../ui/OptionsModal";
import type { AppView, EditorSideMode, Session } from "./storage";

export interface PaletteCommandActions {
    navigateTo: (view: AppView) => void;
    resumeEditor: () => void;
    requestNewChart: () => void;
    openFromFileDialog: () => void;
    addLibraryFolder: () => void;
    rescanLibraries: () => void;
    saveAndExitMap: (returnToHub: boolean) => void;
    openOptions: () => void;
    openSkins: () => void;
    openKeybinds: () => void;
    checkForUpdates: () => void;
    openWhatsNew: () => void;
    // Report a bug / Suggest a feature (absent hides the command)
    openFeedback?: () => void;
    exitApp: () => void;
    showVolumeHud: () => void;
    setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    shuffleLibraryOrder: () => void;
    toggleHideLazerStableLinks: () => void;
    // Map preview of the difficulty selected in the Library Explorer
    toggleLibraryPreview: () => void;
    // Background music of Home
    toggleHomeMusic: () => void;

    save: () => void;
    requestNewDifficulty: () => void;
    openRateCreator: () => void;
    openExport: () => void;
    openCopyToLibrary: () => void;
    // .osu <-> .qua
    openConvertFormat: () => void;
    openVersionHistory: () => void;
    openMapFolder: () => void;
    requestCloseMap: () => void;
    togglePlay: () => void;
    startPlaytestFromCursor: () => void;
    startPlaytestFromStart: () => void;
    toggleReferenceMode: () => void;
    openReferencePicker: () => void;
    toggleReferenceSync: () => void;
    alignReferenceRedLine: () => void;
    toggleBookmarkAtCursor: () => void;
    jumpBookmark: (direction: -1 | 1) => void;
    // Song preview point
    setPreviewHere: () => void;
    goToPreview: () => void;
    playPreview: () => void;
    removePreview: () => void;
    applyPreviewToSiblings: () => void;
    seekToStart: () => void;
    seekToEnd: () => void;
    jumpTimingPoint: (direction: -1 | 1) => void;
    zoomField: (direction: 1 | -1) => void;
    copySelectionTimestamp: () => void;
    setMode: (mode: ToolMode) => void;
    toggleKeyboardMode: () => void;
    undo: () => void;
    redo: () => void;
    selectAllNotes: () => void;
    armRangeSelect: () => void;
    clearSelection: () => void;
    copySelected: () => void;
    cutSelected: () => void;
    pasteAtCurrent: () => void;
    deleteSelected: () => void;
    nudgeSelected: (direction: 1 | -1) => void;
    toggleSelectedHoldType: () => void;
    toggleSelectedFake: () => void;
    mirrorSelected: () => void;
    swapSelectedColumns: () => void;
    rotateSelected: (delta: -1 | 1) => void;
    shuffleSelected: () => void;
    convertSelectedToFullLn: () => void;
    shortenSelectedLns: () => void;
    convertSelectedToRice: () => void;
    toggleSvPreview: () => void;
    addTimingPointAtCursor: () => void;
    addSvPointAtCursor: () => void;
    addBreakAtCursor: () => void;
    autoDetectBreaks: () => void;
    convertToSsc: () => void;
    addSectionAtCursor: () => void;
    setAllSectionsLocked: (locked: boolean) => void;
    toggleNotesHidden: () => void;
    togglePlayfieldHidden: () => void;
    toggleInspector: () => void;
    togglePluginsDrawer: () => void;
    openPluginsModal: () => void;
    pickBackground: () => void;
    removeBackground: () => void;
    pickVideo: () => void;
    removeVideo: () => void;
    toggleClicks: () => void;
    toggleMetronome: () => void;
    toggleCustomizeLayout: () => void;
    resetLayout: () => void;
    openLayoutPresets: () => void;
    applyLayoutPreset: (id: string) => void;
    openPlugin: (pluginId: string) => void;
    runPluginNow: (pluginId: string) => void;
    openOptionsTab: (tab: OptionsTab) => void;
    // Opens (or brings forward) one editor dock panel
    openDockBlock: (id: Exclude<DockBlockId, "plugins">) => void;
    applyBackgroundToSiblings: () => void;
    openApplyMetadata: () => void;
    resetFieldPosition: () => void;
    resetWorkTimer: () => void;
    togglePlaytestAuto: () => void;
    togglePlaytestPause: () => void;
    // Minimap of the editor pane in use (alone / split) or of the reference
    toggleMinimap: (pane: PaletteMinimapPane) => void;
    resetMinimap: (pane: PaletteMinimapPane) => void;
    stepSnap: (direction: 1 | -1) => void;
    stepPlaybackRate: (direction: 1 | -1) => void;
    resetFpsPosition: () => void;
    // Swaps the mapping field and the playtest / reference pane (absent
    // hides the command)
    swapSidePane?: () => void;
    // Full-screen recording mode of the open map
    enterShowcase: () => void;
    // Collab commands; absent hides them (the loopback test is dev only)
    toggleCollabLoopbackTest?: () => void;
    hostCollabSession?: () => void;
    joinCollabSession?: () => void;
    leaveCollabSession?: () => void;
    downloadCollabMapFiles?: () => void;
    downloadCollabVideo?: () => void;
    saveCollabCopy?: () => void;
    openCollabPanel?: () => void;
    openCollabChat?: () => void;
    copyCollabInvite?: () => void;
    renewCollabInvite?: () => void;
    setCollabRoomLocked?: (locked: boolean) => void;
    pingCollabCurrentTime?: () => void;
}

export type PaletteMinimapPane = "editor" | "reference";

export interface BuildPaletteCommandsContext {
    view: AppView;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    scanning: boolean;
    libraries: readonly LibrarySource[];
    session: Session | null;
    chart: Chart;
    dirty: boolean;
    settings: Settings;
    playing: boolean;
    sideMode: EditorSideMode;
    refMap: LoadedReferenceMap | null;
    refSync: ReferenceSyncState;
    mode: ToolMode;
    allowedNoteTypes: readonly NoteType[];
    keyboardMode: boolean;
    canUndo: boolean;
    canRedo: boolean;
    collabRole?: "loopback" | "host" | "guest" | null;
    // A guest session (open or just ended) can be saved to the Workspace
    collabCanSaveCopy?: boolean;
    // Host: no new mappers get in
    collabRoomLocked?: boolean;
    selectedCount: number;
    // The selection takes exactly two columns
    canSwapColumns: boolean;
    notesHidden: boolean;
    playfieldHidden: boolean;
    hasClipboard: boolean;
    selectedHasHold: boolean;
    selectedHasRice: boolean;
    activeFormat: ChartFormat;
    svPreview: boolean;
    sectionsCount: number;
    inspectorOpen: boolean;
    pluginsOpen: boolean;
    pluginCatalog: readonly PluginCatalogEntry[];
    customizingLayout: boolean;
    layoutPresets: readonly { id: string; name: string }[];
    activeLayoutPresetId: string | null;
    playtestAuto: boolean;
    playtestPaused: boolean;
    editorMinimapHidden: boolean;
    referenceMinimapHidden: boolean;
    // The FPS counter was moved away from its default spot
    fpsPositionCustom: boolean;
    // Side of the stage the playtest / reference pane takes
    sidePaneSide?: "left" | "right";
    actions: PaletteCommandActions;
}

type ShortcutLookup = (action: ShortcutAction) => string | undefined;

const OPTIONS_TAB_COMMANDS: readonly {
    tab: OptionsTab;
    label: string;
    keywords: string[];
}[] = [
    {
        tab: "collab",
        label: "Collab",
        keywords: ["profile", "name", "avatar", "whitelist", "discord"],
    },
    {
        tab: "library",
        label: "Library",
        keywords: ["preview", "backups", "folders", "lazer"],
    },
    {
        tab: "audio",
        label: "Audio",
        keywords: ["volume", "pitch", "hitsound", "output", "music"],
    },
    {
        tab: "editor",
        label: "Editor",
        keywords: [
            "scroll",
            "density",
            "timing lines",
            "upscroll",
            "snap colors",
        ],
    },
    {
        tab: "appearance",
        label: "Appearance",
        keywords: ["skin", "background", "dim", "video", "fps", "scale"],
    },
];

// "Open Options: <tab>" commands, shared by every view
function optionsTabCommands(actions: PaletteCommandActions): PaletteCommand[] {
    return OPTIONS_TAB_COMMANDS.map(({ tab, label, keywords }) => ({
        id: `app.options.${tab}`,
        title: `Open Options: ${label}`,
        category: "View" as const,
        keywords: ["settings", "preferences", ...keywords],
        run: () => actions.openOptionsTab(tab),
    }));
}

// Mute toggles, shared by every view
function muteCommands(
    settings: Settings,
    actions: PaletteCommandActions,
): PaletteCommand[] {
    return [
        {
            id: "audio.mute-master",
            title: "Mute All Audio",
            category: "Audio",
            keywords: ["mute", "master", "volume", "silence"],
            checked: settings.masterMuted,
            run: () => actions.setSetting("masterMuted", !settings.masterMuted),
        },
        {
            id: "audio.mute-music",
            title: "Mute Music",
            category: "Audio",
            keywords: ["mute", "music", "song", "volume"],
            checked: settings.musicMuted,
            run: () => actions.setSetting("musicMuted", !settings.musicMuted),
        },
    ];
}

// Discord Rich Presence toggles, shared by every view
function discordCommands(
    settings: Settings,
    actions: PaletteCommandActions,
): PaletteCommand[] {
    return [
        {
            id: "app.discord",
            title: "Discord Rich Presence",
            category: "View",
            keywords: ["discord", "presence", "rpc", "status", "activity"],
            checked: settings.discordPresenceEnabled,
            run: () =>
                actions.setSetting(
                    "discordPresenceEnabled",
                    !settings.discordPresenceEnabled,
                ),
        },
        {
            id: "app.discord-details",
            title: "Discord Map Details (Title & Difficulty)",
            category: "View",
            keywords: ["discord", "privacy", "title", "difficulty"],
            checked: settings.discordShowMapDetails,
            disabled: !settings.discordPresenceEnabled,
            disabledReason: "Discord Rich Presence is off",
            run: () =>
                actions.setSetting(
                    "discordShowMapDetails",
                    !settings.discordShowMapDetails,
                ),
        },
    ];
}

// Manual update check, shared by every view
function updateCommands(actions: PaletteCommandActions): PaletteCommand[] {
    return [
        {
            id: "app.check-updates",
            title: "Check for Updates…",
            category: "View",
            keywords: ["update", "upgrade", "new version", "release"],
            run: actions.checkForUpdates,
        },
        {
            id: "app.whats-new",
            title: "What's New in Hiro…",
            category: "View",
            keywords: ["release", "notes", "changelog", "changes", "version"],
            run: actions.openWhatsNew,
        },
        ...(actions.openFeedback
            ? [
                  {
                      id: "app.feedback",
                      title: "Report a Bug / Suggest a Feature…",
                      category: "View" as const,
                      keywords: [
                          "bug",
                          "issue",
                          "feedback",
                          "feature",
                          "request",
                          "github",
                          "report",
                      ],
                      run: actions.openFeedback,
                  },
              ]
            : []),
    ];
}

function buildHomeCommands(
    ctx: BuildPaletteCommandsContext,
    sc: ShortcutLookup,
): PaletteCommand[] {
    const { actions, scanning, libraries, session, chart, dirty, settings } =
        ctx;
    const cmds: PaletteCommand[] = [
        {
            id: "home.explorer",
            title: "Open Library Explorer",
            category: "Navigation",
            keywords: ["songs", "browse", "maps"],
            run: () => actions.navigateTo("library"),
        },
        {
            id: "file.new-chart",
            title: "New Chart…",
            category: "File",
            keywords: ["create", "blank", "song"],
            shortcut: sc("newChart"),
            run: actions.requestNewChart,
        },
        {
            id: "file.open-import",
            title: "Open / Import Chart or Package…",
            category: "File",
            keywords: ["osz", "qp", "zip", "osu", "qua", "sm", "ssc"],
            run: actions.openFromFileDialog,
        },
        {
            id: "lib.add",
            title: "Add External Library Folder…",
            category: "File",
            keywords: ["osu", "quaver", "stepmania", "etterna", "lazer"],
            run: actions.addLibraryFolder,
        },
        {
            id: "lib.rescan",
            title: "Rescan All Libraries",
            category: "File",
            keywords: ["refresh", "scan", "update"],
            disabled: scanning || libraries.length === 0,
            run: actions.rescanLibraries,
        },
        {
            id: "home.music",
            title: "Home Music",
            category: "Audio",
            keywords: ["pause", "resume", "song", "background", "play", "stop"],
            checked: !settings.homeMusicPaused,
            disabled: session !== null,
            disabledReason: "Home music is off while a map is open",
            run: actions.toggleHomeMusic,
        },
        ...HOME_MAP_NAME_MODES.map(
            (nameMode): PaletteCommand => ({
                id: `home.map-names.${nameMode.id}`,
                title: `Home Map Names: ${nameMode.label}`,
                category: "View",
                keywords: ["title", "difficulty", "recent", "name"],
                selected: settings.homeMapNameMode === nameMode.id,
                run: () => actions.setSetting("homeMapNameMode", nameMode.id),
            }),
        ),
    ];

    if (session) {
        cmds.push(
            {
                id: "nav.resume-editor",
                title: `Resume Editor: ${chart.metadata.title || "Untitled"}`,
                category: "Navigation",
                subtitle: `[${chart.metadata.diffName}]`,
                run: actions.resumeEditor,
            },
            {
                id: "file.save-exit-session",
                title: dirty ? "Save & Close Active Map" : "Close Active Map",
                category: "File",
                run: () => actions.saveAndExitMap(false),
            },
        );
    }

    cmds.push(
        {
            id: "app.options",
            title: "Open Options…",
            category: "View",
            keywords: ["settings", "preferences", "backups"],
            shortcut: sc("openOptions"),
            run: actions.openOptions,
        },
        {
            id: "app.skins",
            title: "Manage Note Skins…",
            category: "View",
            keywords: ["osk", "theme", "columns"],
            run: actions.openSkins,
        },
        {
            id: "app.keybinds",
            title: "Keybinds & Shortcuts…",
            category: "View",
            keywords: ["keys", "hotkeys"],
            run: actions.openKeybinds,
        },
        {
            id: "audio.volume",
            title: "Show Volume Mixer HUD",
            category: "Audio",
            keywords: ["master", "music", "mute"],
            run: actions.showVolumeHud,
        },
        ...muteCommands(settings, actions),
        ...discordCommands(settings, actions),
        ...updateCommands(actions),
        {
            id: "view.fps",
            title: "FPS Counter",
            category: "View",
            checked: settings.showFpsCounter,
            run: () =>
                actions.setSetting("showFpsCounter", !settings.showFpsCounter),
        },
        {
            id: "app.exit",
            title: "Exit Hiro",
            category: "File",
            keywords: ["quit", "close", "app"],
            run: actions.exitApp,
        },
        ...optionsTabCommands(actions),
    );

    return cmds;
}

function buildLibraryCommands(
    ctx: BuildPaletteCommandsContext,
    sc: ShortcutLookup,
): PaletteCommand[] {
    const { actions, scanning, libraries, session, chart, dirty, settings } =
        ctx;
    const cmds: PaletteCommand[] = [
        {
            id: "nav.home",
            title: "Go to Home",
            category: "Navigation",
            keywords: ["start", "recent"],
            run: () => actions.navigateTo("home"),
        },
        {
            id: "file.new-chart",
            title: "New Chart…",
            category: "File",
            keywords: ["create", "blank"],
            shortcut: sc("newChart"),
            run: actions.requestNewChart,
        },
        {
            id: "file.open-import",
            title: "Open / Import Chart or Package…",
            category: "File",
            keywords: ["osz", "qp", "zip", "osu", "qua", "sm", "ssc"],
            run: actions.openFromFileDialog,
        },
        {
            id: "lib.add",
            title: "Add External Library Folder…",
            category: "File",
            run: actions.addLibraryFolder,
        },
        {
            id: "lib.rescan",
            title: "Rescan All Libraries",
            category: "File",
            keywords: ["refresh", "scan", "update"],
            disabled: scanning || libraries.length === 0,
            run: actions.rescanLibraries,
        },
        {
            id: "lib.sort.title",
            title: "Sort Library by Title (A–Z)",
            category: "View",
            selected: settings.librarySortBy === "title",
            run: () => actions.setSetting("librarySortBy", "title"),
        },
        {
            id: "lib.sort.artist",
            title: "Sort Library by Artist (A–Z)",
            category: "View",
            selected: settings.librarySortBy === "artist",
            run: () => actions.setSetting("librarySortBy", "artist"),
        },
        {
            id: "lib.sort.mapper",
            title: "Sort Library by Mapper (A–Z)",
            category: "View",
            selected: settings.librarySortBy === "mapper",
            run: () => actions.setSetting("librarySortBy", "mapper"),
        },
        {
            id: "lib.sort.recent",
            title: "Sort Library by Recently Modified",
            category: "View",
            selected: settings.librarySortBy === "recent",
            run: () => actions.setSetting("librarySortBy", "recent"),
        },
        {
            id: "lib.sort.bpm",
            title: "Sort Library by BPM",
            category: "View",
            selected: settings.librarySortBy === "bpm",
            run: () => actions.setSetting("librarySortBy", "bpm"),
        },
        {
            id: "lib.sort.random",
            title: "Shuffle Library Order (Random)",
            category: "View",
            keywords: ["random", "shuffle"],
            selected: settings.librarySortBy === "random",
            run: actions.shuffleLibraryOrder,
        },
        {
            id: "lib.preview.diff",
            title: "Library Audio Preview (Diff)",
            category: "Audio",
            keywords: ["off"],
            checked: settings.libraryAutoPreviewDiff,
            run: () =>
                actions.setSetting(
                    "libraryAutoPreviewDiff",
                    !settings.libraryAutoPreviewDiff,
                ),
        },
        {
            id: "lib.preview.map",
            title: "Show / Hide Map Preview",
            category: "View",
            subtitle: "The notes of the selected difficulty, playing",
            keywords: ["chart", "notes", "playfield", "watch"],
            shortcut: sc("libraryPreview"),
            run: actions.toggleLibraryPreview,
        },
        {
            id: "view.fps",
            title: "FPS Counter",
            category: "View",
            checked: settings.showFpsCounter,
            run: () =>
                actions.setSetting("showFpsCounter", !settings.showFpsCounter),
        },
    ];

    if (libraries.some((l) => l.kind === "osu-lazer")) {
        cmds.push({
            id: "lib.lazer-links",
            title: "Hide osu!lazer Stable Links",
            category: "View",
            checked: settings.hideLazerStableLinks,
            disabled: scanning,
            run: actions.toggleHideLazerStableLinks,
        });
    }

    if (session) {
        cmds.push(
            {
                id: "nav.resume-editor",
                title: `Resume Editor: ${chart.metadata.title || "Untitled"}`,
                category: "Navigation",
                subtitle: `[${chart.metadata.diffName}]`,
                run: actions.resumeEditor,
            },
            {
                id: "file.save-exit-session",
                title: dirty ? "Save & Close Active Map" : "Close Active Map",
                category: "File",
                run: () => actions.saveAndExitMap(false),
            },
        );
    }

    cmds.push(
        {
            id: "app.options",
            title: "Open Options…",
            category: "View",
            shortcut: sc("openOptions"),
            run: actions.openOptions,
        },
        ...optionsTabCommands(actions),
        {
            id: "app.skins",
            title: "Manage Note Skins…",
            category: "View",
            run: actions.openSkins,
        },
        {
            id: "app.keybinds",
            title: "Keybinds & Shortcuts…",
            category: "View",
            run: actions.openKeybinds,
        },
        {
            id: "audio.volume",
            title: "Show Volume Mixer HUD",
            category: "Audio",
            run: actions.showVolumeHud,
        },
        ...muteCommands(settings, actions),
        ...discordCommands(settings, actions),
        ...updateCommands(actions),
        {
            id: "app.exit",
            title: "Exit Hiro",
            category: "File",
            keywords: ["quit", "close", "app"],
            run: actions.exitApp,
        },
    );

    return cmds;
}

const COLLAB_KEYWORDS = ["collab", "multiplayer", "together", "session"];

// Collaborative mapping commands (only when their actions are provided)
function collabCommands(
    ctx: BuildPaletteCommandsContext,
    editableSession: boolean,
): PaletteCommand[] {
    const { actions } = ctx;
    const role = ctx.collabRole ?? null;
    // A guest's copy of the host's map cannot be hosted again
    const hasEditableSession =
        editableSession && ctx.session?.collabGuest === undefined;
    const cmds: PaletteCommand[] = [];
    const keywords = COLLAB_KEYWORDS;
    const noMap = "Open an editable map first";
    const busy = "A collab session is active";
    if (actions.toggleCollabLoopbackTest) {
        cmds.push({
            id: "dev.collab-loopback",
            title: "Collab Test Mode (Loopback)",
            category: "Tools",
            subtitle:
                "Edits run through the collab op pipeline with a local sequencer",
            keywords: [...keywords, "loopback", "ops"],
            checked: role === "loopback",
            disabled:
                role === "host" ||
                role === "guest" ||
                (!hasEditableSession && role !== "loopback"),
            disabledReason: role === null ? noMap : busy,
            run: actions.toggleCollabLoopbackTest,
        });
    }
    if (actions.hostCollabSession) {
        cmds.push({
            id: "collab.host",
            title: "Collab: Host Session (Copy Invite)",
            category: "Tools",
            subtitle: "Shares this map; the invite is copied to the clipboard",
            keywords: [...keywords, "host", "invite"],
            disabled: role !== null || !hasEditableSession,
            disabledReason: role !== null ? busy : noMap,
            run: actions.hostCollabSession,
        });
    }
    cmds.push(...collabJoinCommand(ctx));
    if (actions.leaveCollabSession) {
        cmds.push({
            id: "collab.leave",
            title: "Collab: Leave Session",
            category: "Tools",
            keywords: [...keywords, "leave", "disconnect", "end"],
            ...(role === "host" || role === "guest"
                ? { badge: role === "host" ? "HOST" : "GUEST", badgeTone: "ok" as const }
                : {}),
            disabled: role !== "host" && role !== "guest",
            disabledReason: "Not in a collab session",
            run: actions.leaveCollabSession,
        });
    }
    const notGuest = "Only for guests of a collab session";
    if (actions.downloadCollabMapFiles) {
        cmds.push({
            id: "collab.download-files",
            title: "Collab: Download Map Files",
            category: "Tools",
            subtitle: "The song, background and hitsounds the host shares",
            keywords: [...keywords, "download", "files", "audio", "retry"],
            disabled: role !== "guest",
            disabledReason: notGuest,
            run: actions.downloadCollabMapFiles,
        });
    }
    if (actions.downloadCollabVideo) {
        cmds.push({
            id: "collab.download-video",
            title: "Collab: Download Video",
            category: "Tools",
            subtitle: "The background video is only downloaded on demand",
            keywords: [...keywords, "download", "video", "bga"],
            disabled: role !== "guest",
            disabledReason: notGuest,
            run: actions.downloadCollabVideo,
        });
    }
    if (actions.openCollabPanel) {
        cmds.push({
            id: "collab.panel",
            title: "Collab: Open Session & Chat",
            category: "Tools",
            subtitle: "Host, join, the session's mappers and its chat",
            keywords: [...keywords, "chat", "panel", "members", "invite"],
            run: actions.openCollabPanel,
        });
    }
    const hostOnly = "Only for the host of a collab session";
    if (actions.copyCollabInvite) {
        cmds.push({
            id: "collab.copy-invite",
            title: "Collab: Copy Invite",
            category: "Tools",
            keywords: [...keywords, "share", "clipboard", "invite"],
            disabled: role !== "host",
            disabledReason: hostOnly,
            run: actions.copyCollabInvite,
        });
    }
    if (actions.renewCollabInvite) {
        cmds.push({
            id: "collab.new-invite",
            title: "Collab: New Invite",
            category: "Tools",
            subtitle: "The old invite stops letting new mappers in",
            keywords: [...keywords, "renew", "replace", "invite"],
            disabled: role !== "host",
            disabledReason: hostOnly,
            run: actions.renewCollabInvite,
        });
    }
    if (actions.setCollabRoomLocked) {
        const { setCollabRoomLocked } = actions;
        const locked = ctx.collabRoomLocked === true;
        cmds.push({
            id: "collab.allow-new",
            title: "Collab: Allow New Mappers",
            category: "Tools",
            keywords: [...keywords, "lock", "close", "room", "join"],
            checked: !locked,
            disabled: role !== "host",
            disabledReason: hostOnly,
            run: () => setCollabRoomLocked(!locked),
        });
    }
    if (actions.pingCollabCurrentTime) {
        cmds.push({
            id: "collab.ping",
            title: "Collab: Ping Current Time",
            category: "Tools",
            subtitle: "Points everyone at this moment of the map",
            keywords: [...keywords, "ping", "mark", "point"],
            shortcut: formatShortcut(ctx.shortcuts.collabPing) || undefined,
            disabled: role !== "host" && role !== "guest",
            disabledReason: "Not in a collab session",
            run: actions.pingCollabCurrentTime,
        });
    }
    cmds.push(...collabHubCommands(ctx));
    return cmds;
}

function collabJoinCommand(ctx: BuildPaletteCommandsContext): PaletteCommand[] {
    const { actions } = ctx;
    const role = ctx.collabRole ?? null;
    if (!actions.joinCollabSession) return [];
    return [
        {
            id: "collab.join",
            title: "Collab: Join Session (Paste Invite)",
            category: "Tools",
            subtitle:
                "Reads the invite from the clipboard; the host's map files are downloaded",
            keywords: [...COLLAB_KEYWORDS, "join", "invite", "guest"],
            disabled: role !== null,
            disabledReason: "A collab session is active",
            run: actions.joinCollabSession,
        },
    ];
}

// Collab commands that also make sense outside the editor
function collabHubCommands(ctx: BuildPaletteCommandsContext): PaletteCommand[] {
    const { actions, settings } = ctx;
    if (!actions.joinCollabSession) return [];
    const cmds: PaletteCommand[] = [];
    if (actions.openCollabChat) {
        cmds.push({
            id: "collab.chat",
            title: "Collab: Open Chat",
            category: "Tools",
            keywords: [...COLLAB_KEYWORDS, "message", "talk", "reply"],
            disabled: ctx.collabRole !== "host" && ctx.collabRole !== "guest",
            disabledReason: "Not in a collab session",
            run: actions.openCollabChat,
        });
    }
    if (actions.saveCollabCopy) {
        cmds.push({
            id: "collab.save-copy",
            title: "Collab: Save a Copy to Workspace",
            category: "Tools",
            subtitle: "The host's map and its files, as a new map in Hiro Workspace",
            keywords: [...COLLAB_KEYWORDS, "save", "copy", "keep", "guest"],
            disabled: ctx.collabCanSaveCopy !== true,
            disabledReason: "Join a collab session first",
            run: actions.saveCollabCopy,
        });
    }
    cmds.push(
        {
            id: "collab.auto-download",
            title: "Collab: Auto-download New Map Files",
            category: "Tools",
            subtitle: "As a guest, download files the host adds during a session",
            keywords: [...COLLAB_KEYWORDS, "download", "files", "automatic"],
            checked: settings.collabAutoDownloadFiles,
            run: () =>
                actions.setSetting(
                    "collabAutoDownloadFiles",
                    !settings.collabAutoDownloadFiles,
                ),
        },
        {
            id: "collab.auto-accept",
            title: "Collab: Auto-accept Uploads from Guests",
            category: "Tools",
            subtitle: "As the host, take guests' backgrounds and hitsounds without asking",
            keywords: [...COLLAB_KEYWORDS, "upload", "accept", "automatic", "host"],
            checked: settings.collabAutoAcceptUploads,
            run: () =>
                actions.setSetting(
                    "collabAutoAcceptUploads",
                    !settings.collabAutoAcceptUploads,
                ),
        },
    );
    return cmds;
}

function buildEditorCommands(
    ctx: BuildPaletteCommandsContext,
    sc: ShortcutLookup,
): PaletteCommand[] {
    const {
        actions,
        session,
        chart,
        dirty,
        settings,
        playing,
        sideMode,
        refMap,
        refSync,
        mode,
        allowedNoteTypes,
        keyboardMode,
        canUndo,
        canRedo,
        selectedCount,
        notesHidden,
        playfieldHidden,
        hasClipboard,
        selectedHasHold,
        selectedHasRice,
        activeFormat,
        svPreview,
        sectionsCount,
        inspectorOpen,
        pluginsOpen,
        pluginCatalog,
        customizingLayout,
        layoutPresets,
        activeLayoutPresetId,
        playtestAuto,
        playtestPaused,
        canSwapColumns,
        editorMinimapHidden,
        referenceMinimapHidden,
        fpsPositionCustom,
        sidePaneSide,
    } = ctx;

    const hasEditableSession = session !== null && !session.readOnly;
    const editorPaneLabel =
        sideMode === "none" ? "Editor alone" : "Editor beside reference / playtest";
    const mapOd = chart.difficulty?.od ?? 8;
    const hasSel = selectedCount > 0;
    const canEditNotes = !notesHidden && !playfieldHidden;
    const isOsu = activeFormat === "osu";
    const isOsuOrQua = activeFormat === "osu" || activeFormat === "qua";
    const isSm = activeFormat === "sm";
    const isSmFamily = activeFormat === "sm" || activeFormat === "ssc";
    const convertTarget = convertTargetFor(activeFormat);

    const cmds: PaletteCommand[] = [
        // File & Session
        {
            id: "file.save",
            title: "Save Map",
            category: "File",
            shortcut: sc("save"),
            disabled: !dirty,
            disabledReason: session?.readOnly
                ? "Read-only map"
                : "No unsaved changes",
            run: actions.save,
        },
        {
            id: "file.save-exit",
            title: "Save & Exit Map",
            category: "File",
            run: () => actions.saveAndExitMap(true),
        },
        {
            id: "file.new-diff",
            title: "New Difficulty in Beatmapset…",
            category: "File",
            keywords: ["diff", "clone", "copy", "create"],
            disabled: !hasEditableSession,
            disabledReason: "Requires an editable map",
            run: actions.requestNewDifficulty,
        },
        ...(isOsu
            ? [
                  {
                      id: "file.create-rates",
                      title: "Create Rates (.osu + .mp3)…",
                      category: "File" as const,
                      keywords: ["rate", "speed", "dt", "ht", "trainer", "mp3"],
                      disabled: !hasEditableSession,
                      disabledReason: "Requires an editable .osu map",
                      run: actions.openRateCreator,
                  },
              ]
            : []),
        {
            id: "file.export",
            title: "Export Beatmap / Template…",
            category: "File",
            keywords: ["osz", "qp", "zip", "txt", "json", "csv"],
            disabled: !session,
            run: actions.openExport,
        },
        {
            id: "file.copy-to-library",
            title: "Copy Set or Chart to Library…",
            category: "File",
            keywords: ["duplicate", "transfer", "osu", "quaver", "stepmania"],
            disabled: !session || session.collabGuest !== undefined,
            disabledReason: session
                ? "Only the host can do that"
                : "No map is open",
            run: actions.openCopyToLibrary,
        },
        ...(convertTarget !== null
            ? [
                  {
                      id: "file.convert-format",
                      title: `Convert to .${convertTarget}…`,
                      category: "File" as const,
                      keywords: ["format", "osu", "quaver", "qua", "change"],
                      disabled:
                          !hasEditableSession ||
                          session?.collabGuest !== undefined,
                      disabledReason:
                          session?.collabGuest !== undefined
                              ? "Only the host can do that"
                              : "Requires an editable map",
                      run: actions.openConvertFormat,
                  },
              ]
            : []),
        {
            id: "file.version-history",
            title: "Version History & Backups…",
            category: "File",
            keywords: ["restore", "backup", "original"],
            disabled: !session,
            run: actions.openVersionHistory,
        },
        {
            id: "file.open-folder",
            title: "Open Map Folder in File Manager",
            category: "File",
            keywords: ["explorer", "directory", "disk"],
            disabled: !session || session.libraryKind === "osu-lazer",
            run: actions.openMapFolder,
        },
        {
            id: "file.new-chart",
            title: "New Chart…",
            category: "File",
            shortcut: sc("newChart"),
            run: actions.requestNewChart,
        },
        {
            id: "file.close",
            title: "Close Active Map",
            category: "File",
            shortcut: sc("closeMap"),
            run: actions.requestCloseMap,
        },
        {
            id: "app.exit",
            title: "Exit Hiro",
            category: "File",
            keywords: ["quit", "close", "app"],
            run: actions.exitApp,
        },
        {
            id: "nav.library",
            title: "Open Library Explorer",
            category: "Navigation",
            shortcut: "Esc",
            run: () => actions.navigateTo("library"),
        },
        {
            id: "nav.home",
            title: "Go to Home",
            category: "Navigation",
            run: () => actions.navigateTo("home"),
        },

        // Playback & Reference
        {
            id: "play.toggle",
            title: playing ? "Pause Playback" : "Play Audio",
            category: "Navigation",
            shortcut: sc("playPause"),
            disabled: !session,
            run: actions.togglePlay,
        },
        {
            id: "play.playtest-cursor",
            title: "Playtest from Cursor",
            category: "Navigation",
            keywords: ["test", "play"],
            shortcut: sc("playtestFromCursor"),
            run: actions.startPlaytestFromCursor,
        },
        {
            id: "play.playtest-start",
            title: "Playtest from Start",
            category: "Navigation",
            keywords: ["test", "play", "beginning"],
            shortcut: sc("playtestFromStart"),
            run: actions.startPlaytestFromStart,
        },
        {
            id: "ref.toggle",
            title: "Reference Map",
            category: "Navigation",
            keywords: ["ref", "compare", "split", "open", "close"],
            checked: sideMode === "reference",
            shortcut: sc("toggleReference"),
            run: actions.toggleReferenceMode,
        },
        ...(sideMode === "reference"
            ? [
                  {
                      id: "ref.picker",
                      title: "Change Reference Chart…",
                      category: "Navigation" as const,
                      keywords: ["ref", "pick"],
                      run: actions.openReferencePicker,
                  },
                  {
                      id: "ref.sync",
                      title: "Reference Sync",
                      category: "Navigation" as const,
                      keywords: ["ref", "unsync"],
                      checked: refSync.synced,
                      shortcut: sc("toggleReferenceSync"),
                      disabled: !refMap,
                      run: actions.toggleReferenceSync,
                  },
                  {
                      id: "ref.align",
                      title: "Align Reference First Red Line",
                      category: "Navigation" as const,
                      keywords: ["ref", "offset", "bpm"],
                      disabled: !refMap,
                      run: actions.alignReferenceRedLine,
                  },
                  {
                      id: "ref.sv",
                      title: "Reference SV",
                      category: "Navigation" as const,
                      keywords: ["ref", "scroll velocity", "sv"],
                      checked: settings.referenceSvOn,
                      run: () =>
                          actions.setSetting(
                              "referenceSvOn",
                              !settings.referenceSvOn,
                          ),
                  },
              ]
            : []),
        {
            id: "nav.bookmark-toggle",
            title: "Toggle Bookmark at Cursor",
            category: "Navigation",
            shortcut: sc("toggleBookmark"),
            run: actions.toggleBookmarkAtCursor,
        },
        {
            id: "nav.bookmark-prev",
            title: "Jump to Previous Bookmark",
            category: "Navigation",
            shortcut: sc("prevBookmark"),
            run: () => actions.jumpBookmark(-1),
        },
        {
            id: "nav.bookmark-next",
            title: "Jump to Next Bookmark",
            category: "Navigation",
            shortcut: sc("nextBookmark"),
            run: () => actions.jumpBookmark(1),
        },
        {
            id: "map.preview-set",
            title: "Set Preview Point Here",
            category: "Navigation",
            keywords: ["song", "sample", "start", "audio"],
            shortcut: sc("setPreviewPoint"),
            disabled: !hasEditableSession,
            disabledReason: "Read-only map",
            run: actions.setPreviewHere,
        },
        ...(chart.previewTimeMs !== undefined
            ? [
                  {
                      id: "map.preview-go",
                      title: "Go to Preview Point",
                      category: "Navigation" as const,
                      keywords: ["song", "sample", "seek", "jump"],
                      run: actions.goToPreview,
                  },
                  {
                      id: "map.preview-play",
                      title: "Play from Preview Point",
                      category: "Navigation" as const,
                      keywords: ["song", "sample", "listen", "audio"],
                      disabled: sideMode === "playtest",
                      disabledReason: "Not while playtesting",
                      run: actions.playPreview,
                  },
                  {
                      id: "map.preview-remove",
                      title: "Remove Preview Point",
                      category: "Navigation" as const,
                      keywords: ["song", "sample", "clear"],
                      disabled: !hasEditableSession,
                      disabledReason: "Read-only map",
                      run: actions.removePreview,
                  },
              ]
            : []),
        ...(isOsuOrQua
            ? [
                  {
                      id: "map.preview-apply-siblings",
                      title: "Apply Preview Point to All Difficulties",
                      category: "Navigation" as const,
                      keywords: ["song", "sample", "diffs", "set", "siblings"],
                      disabled: !hasEditableSession,
                      disabledReason: "Read-only map",
                      run: actions.applyPreviewToSiblings,
                  },
              ]
            : []),
        {
            id: "nav.start",
            title: "Jump to Start (00:00)",
            category: "Navigation",
            keywords: ["seek", "beginning", "top"],
            shortcut: sc("jumpToStart"),
            run: actions.seekToStart,
        },
        {
            id: "nav.end",
            title: "Jump to End",
            category: "Navigation",
            keywords: ["seek", "last", "bottom"],
            shortcut: sc("jumpToEnd"),
            run: actions.seekToEnd,
        },
        {
            id: "nav.timing-prev",
            title: "Jump to Previous Timing Point",
            category: "Navigation",
            keywords: ["red line", "bpm", "uninherited"],
            shortcut: sc("prevTimingPoint"),
            disabled: chart.timingPoints.length === 0,
            disabledReason: "No timing points",
            run: () => actions.jumpTimingPoint(-1),
        },
        {
            id: "nav.timing-next",
            title: "Jump to Next Timing Point",
            category: "Navigation",
            keywords: ["red line", "bpm", "uninherited"],
            shortcut: sc("nextTimingPoint"),
            disabled: chart.timingPoints.length === 0,
            disabledReason: "No timing points",
            run: () => actions.jumpTimingPoint(1),
        },
        {
            id: "nav.step-forward",
            title: "Step Forward 1 Snap",
            category: "Navigation",
            keywords: ["seek", "snap", "next", "scroll"],
            shortcut: sc("stepForward"),
            run: () => actions.stepSnap(1),
        },
        {
            id: "nav.step-backward",
            title: "Step Backward 1 Snap",
            category: "Navigation",
            keywords: ["seek", "snap", "previous", "scroll"],
            shortcut: sc("stepBackward"),
            run: () => actions.stepSnap(-1),
        },
        {
            id: "view.zoom-in",
            title: "Zoom Playfield In",
            category: "View",
            keywords: ["scale", "spacing"],
            shortcut: sc("zoomIn"),
            run: () => actions.zoomField(1),
        },
        {
            id: "view.zoom-out",
            title: "Zoom Playfield Out",
            category: "View",
            keywords: ["scale", "spacing"],
            shortcut: sc("zoomOut"),
            run: () => actions.zoomField(-1),
        },

        // Tools
        {
            id: "tool.edit",
            title: "Tool: Edit / Select",
            category: "Tools",
            selected: mode === "edit",
            shortcut: sc("modeEdit"),
            run: () => actions.setMode("edit"),
        },
        {
            id: "tool.rice",
            title: "Tool: Rice Note",
            category: "Tools",
            selected: mode === "rice",
            shortcut: sc("modeRice"),
            run: () => actions.setMode("rice"),
        },
        {
            id: "tool.ln",
            title: "Tool: Long Note (LN)",
            category: "Tools",
            selected: mode === "ln",
            shortcut: sc("modeLn"),
            run: () => actions.setMode("ln"),
        },
        ...(allowedNoteTypes.includes("roll")
            ? [
                  {
                      id: "tool.roll",
                      title: "Tool: Roll (.sm / .ssc)",
                      category: "Tools" as const,
                      selected: mode === "roll",
                      shortcut: sc("modeRoll"),
                      run: () => actions.setMode("roll"),
                  },
              ]
            : []),
        ...(allowedNoteTypes.includes("mine")
            ? [
                  {
                      id: "tool.mine",
                      title: "Tool: Mine",
                      category: "Tools" as const,
                      selected: mode === "mine",
                      shortcut: sc("modeMine"),
                      run: () => actions.setMode("mine"),
                  },
              ]
            : []),
        ...(allowedNoteTypes.includes("lift")
            ? [
                  {
                      id: "tool.lift",
                      title: "Tool: Lift (.sm / .ssc)",
                      category: "Tools" as const,
                      selected: mode === "lift",
                      shortcut: sc("modeLift"),
                      run: () => actions.setMode("lift"),
                  },
              ]
            : []),
        {
            id: "tool.keyboard",
            title: "Keyboard Placement Mode",
            category: "Tools",
            keywords: ["livemap", "keys", "kb"],
            checked: keyboardMode,
            shortcut: sc("toggleKeyboardMode"),
            run: actions.toggleKeyboardMode,
        },

        // Editing & Selection
        {
            id: "edit.undo",
            title: "Undo",
            category: "Edit",
            shortcut: sc("undo"),
            disabled: !canUndo,
            run: actions.undo,
        },
        {
            id: "edit.redo",
            title: "Redo",
            category: "Edit",
            shortcut: sc("redo"),
            disabled: !canRedo,
            run: actions.redo,
        },
        ...collabCommands(ctx, hasEditableSession),
        {
            id: "edit.select-all",
            title: "Select All Notes",
            category: "Edit",
            shortcut: sc("selectAll"),
            disabled: !canEditNotes || chart.notes.length === 0,
            run: actions.selectAllNotes,
        },
        {
            id: "edit.select-range",
            title: "Two-Point Range Select",
            category: "Edit",
            keywords: ["box", "area", "marquee"],
            subtitle: "Then click the first and second point on the field",
            shortcut: sc("selectRange"),
            disabled: !canEditNotes,
            disabledReason: "Notes or playfield are hidden",
            run: actions.armRangeSelect,
        },
        {
            id: "edit.deselect",
            title: "Clear Selection",
            category: "Edit",
            shortcut: sc("deselect"),
            disabled: !hasSel,
            run: actions.clearSelection,
        },
        {
            id: "edit.copy",
            title: "Copy Selected Notes",
            category: "Edit",
            shortcut: sc("copy"),
            disabled: !hasSel,
            run: actions.copySelected,
        },
        {
            id: "edit.copy-timestamp",
            title: "Copy Timestamp of Selection",
            subtitle: "osu! modding format, e.g. 01:24:500 (84500|2) -",
            category: "Edit",
            keywords: ["mod", "modding", "time", "link"],
            disabled: !hasSel,
            disabledReason: "Select notes first",
            run: actions.copySelectionTimestamp,
        },
        {
            id: "edit.cut",
            title: "Cut Selected Notes",
            category: "Edit",
            shortcut: sc("cut"),
            disabled: !canEditNotes || !hasSel,
            run: actions.cutSelected,
        },
        {
            id: "edit.paste",
            title: "Paste at Cursor",
            category: "Edit",
            shortcut: sc("paste"),
            disabled: !canEditNotes || !hasClipboard,
            run: actions.pasteAtCurrent,
        },
        {
            id: "edit.delete",
            title: "Delete Selected Notes",
            category: "Edit",
            shortcut: sc("deleteSelected"),
            disabled: !canEditNotes || !hasSel,
            run: actions.deleteSelected,
        },
        {
            id: "edit.nudge-up",
            title: "Move Selection Up 1 Snap",
            category: "Edit",
            keywords: ["nudge", "shift"],
            shortcut: sc("nudgeNotesUp"),
            disabled: !canEditNotes || !hasSel,
            run: () => actions.nudgeSelected(settings.upscroll ? -1 : 1),
        },
        {
            id: "edit.nudge-down",
            title: "Move Selection Down 1 Snap",
            category: "Edit",
            keywords: ["nudge", "shift"],
            shortcut: sc("nudgeNotesDown"),
            disabled: !canEditNotes || !hasSel,
            run: () => actions.nudgeSelected(settings.upscroll ? 1 : -1),
        },
        ...(isSmFamily
            ? [
                  {
                      id: "edit.toggle-hold-type",
                      title: "Toggle LN / Roll on Selection",
                      category: "Edit" as const,
                      shortcut: sc("toggleHoldType"),
                      disabled: !canEditNotes || !selectedHasHold,
                      run: actions.toggleSelectedHoldType,
                  },
                  {
                      id: "edit.toggle-fake",
                      title: "Toggle Fake on Selection",
                      category: "Edit" as const,
                      shortcut: sc("toggleFake"),
                      disabled: !canEditNotes || !selectedHasRice,
                      run: actions.toggleSelectedFake,
                  },
              ]
            : []),

        // Pattern Transformations
        {
            id: "patterns.mirror",
            title: "Mirror Selection",
            category: "Patterns",
            keywords: ["flip", "horizontal"],
            shortcut: sc("mirror"),
            disabled: !canEditNotes || !hasSel,
            disabledReason: "Select notes first",
            run: actions.mirrorSelected,
        },
        {
            id: "patterns.swap",
            title: "Swap Selection Columns",
            category: "Patterns",
            keywords: ["exchange", "lanes", "switch"],
            disabled: !canEditNotes || !canSwapColumns,
            disabledReason: "Select notes on exactly two columns",
            run: actions.swapSelectedColumns,
        },
        {
            id: "patterns.rotate-left",
            title: "Rotate Selection Left (-1 Lane)",
            category: "Patterns",
            keywords: ["shift", "columns"],
            disabled: !canEditNotes || !hasSel,
            disabledReason: "Select notes first",
            run: () => actions.rotateSelected(-1),
        },
        {
            id: "patterns.rotate-right",
            title: "Rotate Selection Right (+1 Lane)",
            category: "Patterns",
            keywords: ["shift", "columns"],
            disabled: !canEditNotes || !hasSel,
            disabledReason: "Select notes first",
            run: () => actions.rotateSelected(1),
        },
        {
            id: "patterns.shuffle",
            title: "Shuffle Selection (Anti-Minijacks)",
            category: "Patterns",
            keywords: ["random", "randomize"],
            disabled: !canEditNotes || !hasSel,
            disabledReason: "Select notes first",
            run: actions.shuffleSelected,
        },
        {
            id: "patterns.fln",
            title: "Convert Selection to Full LN (1/4 gap)",
            category: "Patterns",
            keywords: ["fln", "long note", "hold"],
            disabled: !canEditNotes || !hasSel,
            disabledReason: "Select notes first",
            run: actions.convertSelectedToFullLn,
        },
        {
            id: "patterns.shorten-ln",
            title: "Shorten Selected LNs by 1/4",
            category: "Patterns",
            keywords: ["ln", "trim", "hold"],
            disabled: !canEditNotes || !selectedHasHold,
            disabledReason: "Select hold notes first",
            run: actions.shortenSelectedLns,
        },
        {
            id: "patterns.nln",
            title: "Convert Selection to Rice (NLN)",
            category: "Patterns",
            keywords: ["nln", "tap", "remove ln"],
            disabled: !canEditNotes || !selectedHasHold,
            disabledReason: "Select hold notes first",
            run: actions.convertSelectedToRice,
        },

        // Timing, Breaks & Sections
        {
            id: "timing.sv-preview",
            title: "SV Preview",
            category: "Timing",
            keywords: ["sv", "scroll", "gimmicks"],
            checked: svPreview,
            run: actions.toggleSvPreview,
        },
        ...(isOsuOrQua
            ? [
                  {
                      id: "timing.add-red",
                      title: "Add BPM Red Line at Cursor",
                      category: "Timing" as const,
                      keywords: ["bpm", "timing point"],
                      run: actions.addTimingPointAtCursor,
                  },
                  {
                      id: "timing.add-sv",
                      title: "Add SV Green Line at Cursor",
                      category: "Timing" as const,
                      keywords: ["sv", "scroll velocity"],
                      run: actions.addSvPointAtCursor,
                  },
              ]
            : []),
        ...(isOsu
            ? [
                  {
                      id: "map.add-break",
                      title: "Add Break at Cursor",
                      category: "Timing" as const,
                      run: actions.addBreakAtCursor,
                  },
                  {
                      id: "map.auto-breaks",
                      title: "Auto-Detect Breaks",
                      category: "Timing" as const,
                      run: actions.autoDetectBreaks,
                  },
              ]
            : []),
        // In a collab session only the host changes the file's format
        ...(isSm && ctx.collabRole !== "guest"
            ? [
                  {
                      id: "timing.convert-ssc",
                      title: "Convert .sm Chart to .ssc (In Memory)",
                      category: "Timing" as const,
                      keywords: ["ssc", "gimmicks", "split"],
                      run: actions.convertToSsc,
                  },
              ]
            : []),
        {
            id: "sections.add",
            title: "Add Section at Cursor / Selection",
            category: "Timing",
            keywords: ["lock", "region", "marker"],
            run: actions.addSectionAtCursor,
        },
        ...(sectionsCount > 0
            ? [
                  {
                      id: "sections.lock-all",
                      title: "Lock All Sections",
                      category: "Timing" as const,
                      run: () => actions.setAllSectionsLocked(true),
                  },
                  {
                      id: "sections.unlock-all",
                      title: "Unlock All Sections",
                      category: "Timing" as const,
                      run: () => actions.setAllSectionsLocked(false),
                  },
              ]
            : []),

        // View & Audio
        {
            id: "view.audio-off",
            title: "Audio Visual: Off",
            category: "View",
            keywords: ["waveform", "spectrogram", "hide"],
            selected: settings.audioVisualMode === "off",
            run: () => {
                actions.setSetting("audioVisualMode", "off");
                actions.setSetting("waveformOn", false);
            },
        },
        {
            id: "view.audio-waveform",
            title: "Audio Visual: Waveform",
            category: "View",
            keywords: ["wf", "rgb"],
            selected: settings.audioVisualMode === "waveform",
            run: () => {
                actions.setSetting("audioVisualMode", "waveform");
                actions.setSetting("waveformOn", true);
            },
        },
        {
            id: "view.audio-spectrogram",
            title: "Audio Visual: Spectrogram",
            category: "View",
            keywords: ["spec", "fft", "frequency"],
            selected: settings.audioVisualMode === "spectrogram",
            run: () => {
                actions.setSetting("audioVisualMode", "spectrogram");
                actions.setSetting("waveformOn", false);
            },
        },
        {
            id: "view.waveform-colors",
            title: "Toggle Waveform Colors (RGB / Solid)",
            category: "View",
            keywords: ["waveform", "color", "rgb", "solid", "bands"],
            badge: settings.waveformColorMode === "rgb" ? "RGB" : "Solid",
            badgeTone: "accent",
            run: () =>
                actions.setSetting(
                    "waveformColorMode",
                    settings.waveformColorMode === "rgb" ? "solid" : "rgb",
                ),
        },
        {
            id: "view.spectrogram-scale",
            title: "Toggle Spectrogram Scale (Log / Linear)",
            category: "View",
            keywords: ["spectrogram", "frequency", "log", "linear"],
            badge: settings.spectrogramScale === "log" ? "Log" : "Linear",
            badgeTone: "accent",
            run: () =>
                actions.setSetting(
                    "spectrogramScale",
                    settings.spectrogramScale === "log" ? "linear" : "log",
                ),
        },
        ...SPECTROGRAM_PALETTES.map(
            (palette): PaletteCommand => ({
                id: `view.spectrogram-palette.${palette.id}`,
                title: `Spectrogram Palette: ${palette.label}`,
                category: "View",
                keywords: ["spectrogram", "palette", "colors", "theme"],
                selected: settings.spectrogramPalette === palette.id,
                run: () => actions.setSetting("spectrogramPalette", palette.id),
            }),
        ),
        {
            id: "view.upscroll",
            title: "Upscroll",
            category: "View",
            keywords: ["downscroll", "scroll", "direction"],
            checked: settings.upscroll,
            run: () => actions.setSetting("upscroll", !settings.upscroll),
        },
        {
            id: "view.playtest-upscroll",
            title: "Playtest Upscroll",
            category: "View",
            keywords: ["downscroll", "scroll", "direction", "playtest", "test"],
            checked: settings.playtestUpscroll,
            run: () =>
                actions.setSetting(
                    "playtestUpscroll",
                    !settings.playtestUpscroll,
                ),
        },
        {
            id: "view.timing-lines",
            title: "Timing Lines (Red / Green / Gimmicks)",
            category: "View",
            keywords: ["bpm", "sv", "lines"],
            checked: settings.showTimingLines,
            run: () =>
                actions.setSetting(
                    "showTimingLines",
                    !settings.showTimingLines,
                ),
        },
        {
            id: "view.rate-scroll",
            title: "Keep Scroll Speed at Any Rate",
            category: "View",
            keywords: [
                "kept",
                "rate",
                "speed",
                "scroll",
                "dt",
                "playtest",
                "judgment",
                "windows",
            ],
            checked: settings.rateIndependentScroll,
            run: () =>
                actions.setSetting(
                    "rateIndependentScroll",
                    !settings.rateIndependentScroll,
                ),
        },
        ...(actions.swapSidePane
            ? [
                  {
                      id: "view.swap-panes",
                      title: "Swap Mapping Field and Playtest / Reference Pane",
                      category: "View" as const,
                      keywords: ["swap", "side", "left", "right", "split"],
                      badge:
                          sidePaneSide === "left"
                              ? "Pane left"
                              : "Pane right",
                      badgeTone: "accent" as const,
                      run: actions.swapSidePane,
                  },
              ]
            : []),
        {
            id: "view.density-colors",
            title: "Toggle Timeline Density Colors (NPS / Note type)",
            category: "View",
            keywords: ["nps", "density", "timeline", "ln", "rice"],
            badge: settings.densityColorMode === "nps" ? "NPS" : "Type",
            badgeTone: "accent",
            run: () =>
                actions.setSetting(
                    "densityColorMode",
                    settings.densityColorMode === "nps" ? "type" : "nps",
                ),
        },
        {
            id: "view.hide-notes",
            title: "Show Notes",
            category: "View",
            keywords: ["hide", "inspect", "audio"],
            checked: !notesHidden,
            shortcut: sc("toggleHideNotes"),
            run: actions.toggleNotesHidden,
        },
        {
            id: "view.hide-playfield",
            title: "Show Playfield",
            category: "View",
            keywords: ["hide", "bg", "clean", "video"],
            checked: !playfieldHidden,
            shortcut: sc("toggleHidePlayfield"),
            run: actions.togglePlayfieldHidden,
        },
        {
            id: "view.minimap-editor",
            title: "Show Editor Minimap",
            category: "View",
            subtitle: editorPaneLabel,
            keywords: ["minimap", "overview", "preview", "hide", "show"],
            checked: !editorMinimapHidden,
            shortcut: sc("toggleMinimap"),
            run: () => actions.toggleMinimap("editor"),
        },
        ...(sideMode === "reference"
            ? [
                  {
                      id: "view.minimap-reference",
                      title: "Show Reference Minimap",
                      category: "View" as const,
                      keywords: ["minimap", "reference", "ref", "hide", "show"],
                      checked: !referenceMinimapHidden,
                      run: () => actions.toggleMinimap("reference"),
                  },
              ]
            : []),
        {
            id: "view.video",
            title: "Background Video",
            category: "View",
            keywords: ["mv", "mp4", "webm"],
            checked: settings.videoEnabled,
            run: () =>
                actions.setSetting("videoEnabled", !settings.videoEnabled),
        },
        {
            id: "view.inspector",
            title: "Dock Panels",
            category: "View",
            keywords: ["inspector", "panels", "dock", "sidebar"],
            checked: inspectorOpen,
            run: actions.toggleInspector,
        },
        {
            id: "view.plugins-drawer",
            title: "Plugins Panel",
            category: "Plugins",
            checked: pluginsOpen,
            run: actions.togglePluginsDrawer,
        },
        {
            id: "plugins.manage",
            title: "Manage Plugins (Import / Enable / Create)…",
            category: "Plugins",
            keywords: ["js", "custom", "user"],
            run: actions.openPluginsModal,
        },
        {
            id: "map.bg-change",
            title: "Change Background Image…",
            category: "View",
            keywords: ["bg", "image", "cover"],
            disabled: !hasEditableSession,
            run: actions.pickBackground,
        },
        ...(chart.backgroundFile
            ? [
                  {
                      id: "map.bg-remove",
                      title: "Remove Background Image",
                      category: "View" as const,
                      keywords: ["bg", "unlink"],
                      disabled: !hasEditableSession,
                      run: actions.removeBackground,
                  },
              ]
            : []),
        ...(isOsuOrQua
            ? [
                  {
                      id: "map.bg-apply-siblings",
                      title: "Apply Background to All Difficulties",
                      category: "View" as const,
                      keywords: ["bg", "image", "diffs", "set", "siblings"],
                      disabled: !hasEditableSession,
                      disabledReason: "Read-only map",
                      run: actions.applyBackgroundToSiblings,
                  },
              ]
            : []),
        ...(isOsu
            ? [
                  {
                      id: "map.video-change",
                      title: "Change Background Video…",
                      category: "View" as const,
                      keywords: ["bga", "mp4", "webm", "mv"],
                      disabled: !hasEditableSession,
                      disabledReason: "Read-only map",
                      run: actions.pickVideo,
                  },
              ]
            : []),
        ...(isOsu && chart.videoFile
            ? [
                  {
                      id: "map.video-remove",
                      title: "Remove Background Video",
                      category: "View" as const,
                      keywords: ["bga", "unlink"],
                      disabled: !hasEditableSession,
                      disabledReason: "Read-only map",
                      run: actions.removeVideo,
                  },
              ]
            : []),
        {
            id: "map.apply-metadata",
            title: "Apply Metadata to Set…",
            category: "File",
            keywords: ["artist", "mapper", "tags", "source", "diffs", "batch"],
            disabled: !hasEditableSession,
            disabledReason: "Read-only map",
            run: actions.openApplyMetadata,
        },
        ...DOCK_BLOCKS.filter((block) => block.id !== "plugins").map(
            (block): PaletteCommand => ({
                id: `dock.open.${block.id}`,
                title: `Open Panel: ${block.name}`,
                category: "View",
                subtitle: block.title,
                keywords: ["dock", "panel", "window", block.label],
                run: () =>
                    actions.openDockBlock(
                        block.id as Exclude<DockBlockId, "plugins">,
                    ),
            }),
        ),
        {
            id: "view.reset-field-position",
            title: "Reset Playfield Position",
            category: "View",
            keywords: ["center", "playfield", "field", "anchor", "move"],
            subtitle: editorPaneLabel,
            run: actions.resetFieldPosition,
        },
        {
            id: "view.reset-minimap",
            title: "Reset Editor Minimap",
            category: "View",
            subtitle: editorPaneLabel,
            keywords: ["minimap", "position", "width", "default", "move"],
            run: () => actions.resetMinimap("editor"),
        },
        ...(sideMode === "reference"
            ? [
                  {
                      id: "view.reset-minimap-reference",
                      title: "Reset Reference Minimap",
                      category: "View" as const,
                      keywords: ["minimap", "reference", "position", "width"],
                      run: () => actions.resetMinimap("reference"),
                  },
              ]
            : []),
        {
            id: "view.reset-fps-position",
            title: "Reset FPS Counter Position",
            category: "View",
            keywords: ["fps", "counter", "move", "default"],
            disabled: !fpsPositionCustom,
            disabledReason: "Already at its default spot",
            run: actions.resetFpsPosition,
        },
        {
            id: "view.showcase",
            title: "Showcase Mode (record the map)",
            subtitle: "Full screen: background, auto-played playfield and map info · Esc to leave",
            category: "View",
            keywords: ["showcase", "record", "video", "preview", "fullscreen", "stickers"],
            run: actions.enterShowcase,
        },
        {
            id: "view.fast-scroll",
            title: "Fast Scroll While Playing",
            category: "View",
            keywords: ["wheel", "beats", "scroll"],
            checked: settings.fastScrollOnPlay,
            run: () =>
                actions.setSetting(
                    "fastScrollOnPlay",
                    !settings.fastScrollOnPlay,
                ),
        },
        {
            id: "view.invert-scroll",
            title: "Invert Wheel Scroll",
            category: "View",
            keywords: ["wheel", "direction", "scroll"],
            checked: settings.invertScroll,
            run: () =>
                actions.setSetting("invertScroll", !settings.invertScroll),
        },
        ...(session
            ? [
                  {
                      id: "timer.reset",
                      title: "Reset Work Timer for This Difficulty…",
                      category: "File" as const,
                      keywords: ["time", "worked", "clock", "session"],
                      run: actions.resetWorkTimer,
                  },
              ]
            : []),
        ...(sideMode === "playtest"
            ? [
                  {
                      id: "play.playtest-pause",
                      title: playtestPaused
                          ? "Resume Playtest"
                          : "Pause Playtest",
                      category: "Navigation" as const,
                      keywords: ["playtest", "pause", "resume", "stop"],
                      shortcut: sc("playtestPause"),
                      run: actions.togglePlaytestPause,
                  },
                  {
                      id: "play.playtest-auto",
                      title: "Playtest Auto Play",
                      category: "Navigation" as const,
                      keywords: ["autoplay", "bot", "demo"],
                      checked: playtestAuto,
                      run: actions.togglePlaytestAuto,
                  },
                  {
                      id: "play.playtest-sv",
                      title: "Playtest SV",
                      category: "Navigation" as const,
                      keywords: ["playtest", "scroll velocity", "sv"],
                      checked: settings.playtestSvOn,
                      run: () =>
                          actions.setSetting(
                              "playtestSvOn",
                              !settings.playtestSvOn,
                          ),
                  },
                  {
                      id: "play.playtest-hitsounds",
                      title: "Playtest Hitsounds",
                      category: "Navigation" as const,
                      keywords: ["playtest", "hs", "hitsound", "clicks"],
                      checked: settings.playtestHitsoundsOn,
                      run: () =>
                          actions.setSetting(
                              "playtestHitsoundsOn",
                              !settings.playtestHitsoundsOn,
                          ),
                  },
                  ...(
                      [
                          ["default", "OD8 (Default)"],
                          ["mapOd", mapJudgmentPreset(activeFormat, mapOd).label],
                          ["custom", "Custom"],
                      ] as const
                  ).map(
                      ([judgment, label]): PaletteCommand => ({
                          id: `play.playtest-judgment.${judgment}`,
                          title: `Playtest Judgment: ${label}`,
                          category: "Navigation",
                          keywords: ["playtest", "judgment", "windows", "od"],
                          selected: settings.playtestJudgmentMode === judgment,
                          run: () =>
                              actions.setSetting(
                                  "playtestJudgmentMode",
                                  judgment,
                              ),
                      }),
                  ),
              ]
            : []),
        ...optionsTabCommands(actions),
        {
            id: "audio.clicks",
            title: "Hitsound Clicks",
            category: "Audio",
            keywords: ["hs", "hitsound"],
            checked: settings.clicksOn,
            run: actions.toggleClicks,
        },
        {
            id: "audio.map-hitsounds",
            title: "Map Custom Hitsounds",
            category: "Audio",
            keywords: ["hs", "keysound"],
            checked: settings.mapHitsoundsOn,
            run: () =>
                actions.setSetting("mapHitsoundsOn", !settings.mapHitsoundsOn),
        },
        {
            id: "audio.equal-chord-volume",
            title: "Same Volume for Chords",
            category: "Audio",
            keywords: ["hs", "hitsound", "chord", "jump", "volume", "loud"],
            checked: settings.equalChordVolume,
            run: () =>
                actions.setSetting(
                    "equalChordVolume",
                    !settings.equalChordVolume,
                ),
        },
        {
            id: "audio.metronome",
            title: "Metronome (Beats)",
            category: "Audio",
            keywords: ["beats", "tick"],
            checked: settings.metronomeOn,
            run: actions.toggleMetronome,
        },
        {
            id: "audio.pitch",
            title: "Keep Pitch (WSOLA)",
            category: "Audio",
            keywords: ["rate", "speed"],
            shortcut: sc("togglePreservePitch"),
            checked: settings.preservePitch,
            run: () =>
                actions.setSetting("preservePitch", !settings.preservePitch),
        },
        {
            id: "audio.rate-up",
            title: "Increase Playback Rate",
            category: "Audio",
            keywords: ["speed", "rate", "faster"],
            subtitle: `Current: ${settings.playbackRate.toFixed(2)}x`,
            shortcut: sc("rateUp"),
            run: () => actions.stepPlaybackRate(1),
        },
        {
            id: "audio.rate-down",
            title: "Decrease Playback Rate",
            category: "Audio",
            keywords: ["speed", "rate", "slower"],
            subtitle: `Current: ${settings.playbackRate.toFixed(2)}x`,
            shortcut: sc("rateDown"),
            run: () => actions.stepPlaybackRate(-1),
        },
        ...(Math.abs(settings.playbackRate - 1) > 1e-3
            ? [
                  {
                      id: "audio.rate-reset",
                      title: "Reset Playback Rate to 1.00x",
                      category: "Audio" as const,
                      keywords: ["speed"],
                      shortcut: sc("rateReset"),
                      run: () => actions.setSetting("playbackRate", 1),
                  },
              ]
            : []),
        ...muteCommands(settings, actions),
        {
            id: "audio.volume",
            title: "Show Volume Mixer HUD",
            category: "Audio",
            run: actions.showVolumeHud,
        },
        {
            id: "file.autosave",
            title: "Autosave",
            category: "File",
            keywords: ["autosave", "background", "backup", "save"],
            checked: settings.autosaveEnabled,
            run: () =>
                actions.setSetting("autosaveEnabled", !settings.autosaveEnabled),
        },
        {
            id: "edit.smart-paste",
            title: "Smart Paste Adaptation",
            category: "Edit",
            keywords: ["paste", "convert", "rolls", "fake", "formats"],
            checked: settings.smartPasteAdapt,
            run: () =>
                actions.setSetting("smartPasteAdapt", !settings.smartPasteAdapt),
        },
        {
            id: "edit.rice-on-ln",
            title: "Rice on LN Bodies",
            category: "Edit",
            keywords: ["overlap", "stack", "long note", "place"],
            checked: settings.riceOnLn,
            shortcut: sc("toggleRiceOnLn"),
            disabled: !supportsRiceOnLn(activeFormat),
            disabledReason: "StepMania drops an LN with a rice on it",
            run: () => actions.setSetting("riceOnLn", !settings.riceOnLn),
        },
        {
            id: "edit.free-ghost",
            title: "Free Placement Ghost",
            category: "Edit",
            keywords: ["snap", "mouse", "cursor", "preview", "place"],
            checked: settings.freeGhost,
            shortcut: sc("toggleFreeGhost"),
            run: () => actions.setSetting("freeGhost", !settings.freeGhost),
        },
        ...discordCommands(settings, actions),
        ...updateCommands(actions),
        {
            id: "app.options",
            title: "Open Options…",
            category: "View",
            keywords: ["settings", "preferences", "backups"],
            shortcut: sc("openOptions"),
            run: actions.openOptions,
        },
        {
            id: "app.skins",
            title: "Manage Note Skins…",
            category: "View",
            keywords: ["osk", "theme", "columns"],
            run: actions.openSkins,
        },
        {
            id: "app.keybinds",
            title: "Keybinds & Shortcuts…",
            category: "View",
            keywords: ["keys", "hotkeys"],
            run: actions.openKeybinds,
        },
        {
            id: "view.fps",
            title: "FPS Counter",
            category: "View",
            checked: settings.showFpsCounter,
            run: () =>
                actions.setSetting("showFpsCounter", !settings.showFpsCounter),
        },
        {
            id: "layout.customize",
            title: "Layout: Customize Layout",
            category: "View",
            keywords: ["dock", "strip", "playfield", "move", "panels", "edit"],
            checked: customizingLayout,
            run: actions.toggleCustomizeLayout,
        },
        {
            id: "layout.reset",
            title: "Layout: Reset to Default",
            category: "View",
            keywords: ["dock", "strip", "playfield", "default"],
            run: actions.resetLayout,
        },
        {
            id: "layout.presets",
            title: "Layout: Presets (Save / Manage)…",
            category: "View",
            keywords: ["save", "profile", "manage", "rename", "delete"],
            run: actions.openLayoutPresets,
        },
        ...layoutPresets.map(
            (preset): PaletteCommand => ({
                id: `${LAYOUT_PRESET_ID_PREFIX}${preset.id}`,
                title: `Layout: ${preset.name}`,
                category: "View",
                keywords: ["preset", "profile", "dock"],
                selected: preset.id === activeLayoutPresetId,
                run: () => actions.applyLayoutPreset(preset.id),
            }),
        ),
    ];

    // Inject all enabled built-in and user plugins automatically
    for (const entry of pluginCatalog) {
        if (!entry.enabled) continue;
        const needsSel = Boolean(entry.meta.requiresSelection && !hasSel);
        const needsSess = Boolean(
            entry.meta.kind === "new-difficulty" && !session,
        );
        cmds.push({
            id: `plugin:${entry.meta.id}`,
            title: entry.meta.name,
            category: "Plugins",
            subtitle: entry.meta.description,
            keywords: [
                entry.meta.category,
                entry.meta.author,
                entry.meta.kind,
                entry.meta.source,
            ],
            badge:
                entry.meta.kind === "analysis"
                    ? "Analysis"
                    : entry.meta.kind === "new-difficulty"
                      ? "New Diff"
                      : "Transform",
            badgeTone:
                entry.meta.kind === "analysis"
                    ? "warn"
                    : entry.meta.kind === "new-difficulty"
                      ? "ok"
                      : "accent",
            isPlugin: true,
            run: () => actions.openPlugin(entry.meta.id),
            quickRun:
                needsSel || needsSess
                    ? undefined
                    : () => actions.runPluginNow(entry.meta.id),
        });
    }

    return cmds;
}

export function buildPaletteCommands(
    ctx: BuildPaletteCommandsContext,
): PaletteCommand[] {
    // On / off commands are named after what they turn on, and still found
    // by "toggle"
    return buildViewCommands(ctx).map((cmd) =>
        cmd.checked === undefined
            ? cmd
            : { ...cmd, keywords: [...(cmd.keywords ?? []), "toggle"] },
    );
}

function buildViewCommands(ctx: BuildPaletteCommandsContext): PaletteCommand[] {
    const sc: ShortcutLookup = (action) =>
        formatShortcut(ctx.shortcuts[action]) || undefined;

    // Joining needs no open map: the host's files are downloaded
    const hubCollab = [...collabJoinCommand(ctx), ...collabHubCommands(ctx)];
    if (ctx.view === "home") return [...buildHomeCommands(ctx, sc), ...hubCollab];
    if (ctx.view === "library") {
        return [...buildLibraryCommands(ctx, sc), ...hubCollab];
    }
    return buildEditorCommands(ctx, sc);
}
