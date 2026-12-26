import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    BACKUP_AGE_OPTIONS,
    backupCleanupCutoff,
    formatByteSize,
    type BackupAgePreset,
} from "../core/backup";
import {
    backupsRootDir,
    openInFileManager,
    purgeOldBackups,
    scanBackupCleanup,
    tauriFs,
    type BackupCleanupScan,
} from "../platform/tauriFs";
import {
    cloneSnapColors,
    DEFAULT_SNAP_COLORS,
    DEFAULT_SNAP_DIVISOR_KEYS,
    parseSnapDivisorInput,
    removeSnapDivisorColor,
    setSnapDivisorColor,
    sortedSnapDivisorKeys,
} from "../core/snapColors";
import {
    AUDIO_OFFSET_LIBRARY_KINDS,
    clampAudioOffset,
    clampAutosaveInterval,
    clampClickOffset,
    defaultAudioOffsetForLibrary,
    MAX_AUDIO_OFFSET,
    MAX_CLICK_OFFSET,
    MIN_AUDIO_OFFSET,
    MIN_CLICK_OFFSET,
    type AudioDecoder,
    type Settings,
    clampFastScrollBeats,
    MAX_FAST_SCROLL_BEATS,
    MIN_FAST_SCROLL_BEATS,
    clampPlaytestLeadIn,
    clampRateStep,
    clampSectionLabelFontSize,
    DEFAULT_RATE_STEP,
    MAX_PLAYTEST_LEAD_IN_SEC,
    MAX_RATE_STEP,
    MAX_SECTION_LABEL_FONT_SIZE,
    MIN_RATE_STEP,
    MIN_SECTION_LABEL_FONT_SIZE,
    MAX_CLICK_VOLUME,
    clampUiScale,
    MAX_UI_SCALE,
    MIN_UI_SCALE,
} from "../core/settings";
import { ChordVolumesSection } from "./ChordVolumesSection";
import {
    INHERIT_SKIN_ID,
    type HiroSkin,
    type JudgementLineMode,
} from "../core/skin";
import {
    libraryKindLabel,
    type LibraryMapEntry,
    type LibrarySource,
} from "../core/library";
import {
    HOME_MAP_NAME_MODES,
    type HomeMapNameMode,
} from "../core/homeMapNames";
import type { ScanProgress } from "../platform/libraryScanner";
import type { DefaultHitsoundControls } from "../app/useDefaultHitsound";
import { AudioOutputSection } from "./AudioOutputSection";
import { CollabProfileSection } from "./CollabProfileSection";
import { CollabWhitelistSection } from "./CollabWhitelistSection";
import { KeybindsPanel } from "./KeybindsPanel";
import { Modal } from "./Modal";
import { NumberField } from "./NumberField";
import { CloseIcon } from "./commonIcons";

export type OptionsTab =
    | "general"
    | "collab"
    | "library"
    | "audio"
    | "editor"
    | "appearance"
    | "controls";

const OPTIONS_TABS: readonly { id: OptionsTab; label: string }[] = [
    { id: "general", label: "General" },
    { id: "collab", label: "Collab" },
    { id: "library", label: "Library" },
    { id: "audio", label: "Audio" },
    { id: "editor", label: "Editor" },
    { id: "appearance", label: "Appearance" },
    { id: "controls", label: "Controls" },
];

interface OptionsModalProps {
    settings: Settings;
    libraries: readonly LibrarySource[];
    libraryMaps: readonly LibraryMapEntry[];
    editableLibraries: readonly LibrarySource[];
    defaultTargetLibraryId: string | null;
    skins: readonly HiroSkin[];
    scanning: boolean;
    scanProgress: ScanProgress | null;
    scanError: string | null;
    refreshNotice: string | null;
    initialTab?: OptionsTab;
    // Keymode preselected in Controls → Lane Keys (the open chart's keymode)
    activeKeyCount: number;
    defaultHitsound: DefaultHitsoundControls;
    // A collab session is active (the collab ID cannot be reset then)
    collabActive: boolean;
    // False while a StepMania map is open (see supportsRiceOnLn)
    riceOnLnSupported: boolean;
    onChange: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    onToggleClicks: (enabled: boolean) => void;
    onToggleMetronome: (enabled: boolean) => void;
    onChangeLibraryAudioOffset: (libraryKind: string, offsetMs: number) => void;
    onToggleHideLazerStableLinks: (hide: boolean) => void;
    onChangeDefaultTargetLibrary: (id: string | null) => void;
    onAddLibrary: () => void;
    onRescanLibraries: () => void;
    onRescanLibrary: (id: string) => void;
    onRemoveLibrary: (id: string) => void;
    onOpenLibraryFolder: (rootPath: string) => void;
    onOpenSkins: () => void;
    onCheckForUpdates: () => void;
    onClose: () => void;
}

export function OptionsModal({
    settings,
    libraries,
    libraryMaps,
    editableLibraries,
    defaultTargetLibraryId,
    skins,
    scanning,
    scanProgress,
    scanError,
    refreshNotice,
    initialTab = "general",
    activeKeyCount,
    defaultHitsound,
    collabActive,
    riceOnLnSupported,
    onChange,
    onToggleClicks,
    onToggleMetronome,
    onChangeLibraryAudioOffset,
    onToggleHideLazerStableLinks,
    onChangeDefaultTargetLibrary,
    onAddLibrary,
    onRescanLibraries,
    onRescanLibrary,
    onRemoveLibrary,
    onOpenLibraryFolder,
    onOpenSkins,
    onCheckForUpdates,
    onClose,
}: OptionsModalProps) {
    const labelId = useId();
    const [tab, setTab] = useState<OptionsTab>(initialTab);
    // Search: every tab but Controls is shown, only the sections that match
    const [query, setQuery] = useState("");
    const searchText = query.trim().toLowerCase();
    const searching = searchText !== "";
    const show = (id: OptionsTab) =>
        searching ? id !== "controls" : tab === id;
    const bodyRef = useRef<HTMLDivElement>(null);
    const [noMatches, setNoMatches] = useState(false);
    // A section matches by its text, its select options and its tooltips
    useLayoutEffect(() => {
        const body = bodyRef.current;
        if (!body) return;
        let shown = 0;
        for (const el of body.querySelectorAll<HTMLElement>(
            ".options-section",
        )) {
            if (!searching) {
                el.style.display = "";
                continue;
            }
            const titles = [...el.querySelectorAll("[title]")]
                .map((t) => t.getAttribute("title") ?? "")
                .join(" ");
            const text = `${el.textContent ?? ""} ${titles}`.toLowerCase();
            const match = searchText
                .split(/\s+/)
                .every((word) => text.includes(word));
            el.style.display = match ? "" : "none";
            if (match) shown++;
        }
        setNoMatches(searching && shown === 0);
    });
    // True while Controls is capturing a key, so Escape cancels the capture instead
    const keyCapturingRef = useRef(false);
    const handleKeyCapturingChange = useCallback((capturing: boolean) => {
        keyCapturingRef.current = capturing;
    }, []);
    const hasLazerLibrary = libraries.some((l) => l.kind === "osu-lazer");
    const countsByLibrary = useMemo(() => {
        const counts = new Map<string, number>();
        for (const map of libraryMaps) {
            counts.set(map.libraryId, (counts.get(map.libraryId) ?? 0) + 1);
        }
        return counts;
    }, [libraryMaps]);
    const [uiScaleDraft, setUiScaleDraft] = useState<number | null>(null);
    function commitUiScale() {
        if (uiScaleDraft === null) return;
        onChange("uiScale", uiScaleDraft);
        setUiScaleDraft(null);
    }
    const [customSnapInput, setCustomSnapInput] = useState("");
    const [customSnapColor, setCustomSnapColor] = useState("#70c49a");
    const [customSnapError, setCustomSnapError] = useState<string | null>(null);
    const defaultDivisorSet = new Set<string>(DEFAULT_SNAP_DIVISOR_KEYS);
    const snapDivisorKeys = sortedSnapDivisorKeys(
        settings.snapColors.byDivisor,
    );
    const [backupAge, setBackupAge] = useState<BackupAgePreset>("30d");
    const [backupScan, setBackupScan] = useState<BackupCleanupScan | null>(
        null,
    );
    const [backupScanning, setBackupScanning] = useState(false);
    const [backupPurging, setBackupPurging] = useState(false);
    const [confirmingPurge, setConfirmingPurge] = useState(false);
    const [backupNotice, setBackupNotice] = useState<string | null>(null);
    const [backupError, setBackupError] = useState<string | null>(null);

    async function refreshBackupScan(preset: BackupAgePreset = backupAge) {
        setBackupScanning(true);
        setBackupError(null);
        try {
            const { cutoffStamp, cutoffEpochMs } = backupCleanupCutoff(preset);
            const result = await scanBackupCleanup(cutoffStamp, cutoffEpochMs);
            setBackupScan(result);
        } catch (e) {
            setBackupError(e instanceof Error ? e.message : String(e));
        } finally {
            setBackupScanning(false);
        }
    }

    // The Backups section is shown in its tab and while searching
    const libraryShown = show("library");
    useEffect(() => {
        if (!libraryShown) return;
        setConfirmingPurge(false);
        void refreshBackupScan(backupAge);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [libraryShown, backupAge]);

    async function handleConfirmPurgeBackups() {
        setBackupPurging(true);
        setBackupError(null);
        setBackupNotice(null);
        try {
            const { cutoffStamp, cutoffEpochMs } =
                backupCleanupCutoff(backupAge);
            const res = await purgeOldBackups(cutoffStamp, cutoffEpochMs);
            setConfirmingPurge(false);
            if (res.deletedFiles === 0) {
                setBackupNotice("No backups matched the selected age filter.");
            } else {
                const failNote =
                    res.failedFiles > 0
                        ? ` (${res.failedFiles} could not be removed)`
                        : "";
                setBackupNotice(
                    `Removed ${res.deletedFiles} ${res.deletedFiles === 1 ? "backup" : "backups"} across ${res.affectedMaps} ${res.affectedMaps === 1 ? "map" : "maps"} (${formatByteSize(res.freedBytes)} freed). All [original] copies preserved.${failNote}`,
                );
            }
            await refreshBackupScan(backupAge);
        } catch (e) {
            setBackupError(e instanceof Error ? e.message : String(e));
        } finally {
            setBackupPurging(false);
        }
    }

    async function handleOpenBackupsFolder() {
        try {
            const dir = await backupsRootDir();
            await tauriFs.makeDir(dir);
            await openInFileManager(dir);
        } catch (e) {
            setBackupError(e instanceof Error ? e.message : String(e));
        }
    }

    function handleAddCustomSnapColor() {
        const key = parseSnapDivisorInput(customSnapInput);
        if (!key) {
            setCustomSnapError("Enter a valid divisor (e.g. 5, 1/7, or 1.5).");
            return;
        }
        setCustomSnapError(null);
        onChange(
            "snapColors",
            setSnapDivisorColor(settings.snapColors, key, customSnapColor),
        );
        setCustomSnapInput("");
    }

    return (
        <Modal
            className="modal-card options-modal"
            ariaLabel="Hiro Options"
            onClose={() => {
                // Esc while a key is being captured only cancels the capture
                if (keyCapturingRef.current) return;
                // Esc clears the search first, then closes
                if (query !== "") {
                    setQuery("");
                    return;
                }
                onClose();
            }}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">Options</h3>
                <div className="options-search-wrap">
                    <input
                        type="text"
                        className="options-search"
                        data-autofocus
                        placeholder="Search options…"
                        aria-label="Search options"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                    {query !== "" && (
                        <button
                            type="button"
                            className="options-search-clear"
                            title="Clear search"
                            aria-label="Clear search"
                            onClick={() => setQuery("")}
                        >
                            <CloseIcon size={12} className="icon-inline" />
                        </button>
                    )}
                </div>
                <button className="btn-compact" onClick={onClose}>
                    Close
                </button>
            </div>

            <div className="sub-tabs seven">
                {OPTIONS_TABS.map((t) => (
                    <button
                        key={t.id}
                        className={`sub-tab accent${!searching && tab === t.id ? " active" : ""}`}
                        onClick={() => {
                            setQuery("");
                            setTab(t.id);
                        }}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            <div className="options-body" ref={bodyRef}>
                {noMatches && (
                    <p className="batch-modal-sub">
                        No options match “{query.trim()}”. Keybinds are
                        searched in the Controls tab.
                    </p>
                )}
                {show("general") && (
                    <>
                        <section className="options-section">
                            <h4 className="section-title">
                                Saving &amp; Clipboard
                            </h4>
                            <label
                                className="check-row"
                                title="When pasting patterns from other formats, convert rolls to LNs and strip fake flags if unsupported; uncheck to skip incompatible notes"
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.smartPasteAdapt}
                                    onChange={(e) =>
                                        onChange(
                                            "smartPasteAdapt",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Smart paste adaptation</span>
                            </label>

                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={settings.autosaveEnabled}
                                    onChange={(e) =>
                                        onChange(
                                            "autosaveEnabled",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Autosave changes in background</span>
                            </label>

                            {settings.autosaveEnabled && (
                                <div className="inline-row">
                                    <span id={`${labelId}-autosave-interval`}>
                                        Autosave interval
                                    </span>
                                    <select
                                        aria-labelledby={`${labelId}-autosave-interval`}
                                        value={settings.autosaveIntervalSec}
                                        onChange={(e) =>
                                            onChange(
                                                "autosaveIntervalSec",
                                                clampAutosaveInterval(
                                                    Number(e.target.value),
                                                ),
                                            )
                                        }
                                    >
                                        <option value={30}>
                                            Every 30 sec
                                        </option>
                                        <option value={60}>
                                            Every 1 min
                                        </option>
                                        <option value={120}>
                                            Every 2 min
                                        </option>
                                        <option value={300}>
                                            Every 5 min
                                        </option>
                                        <option value={600}>
                                            Every 10 min
                                        </option>
                                        <option value={900}>
                                            Every 15 min
                                        </option>
                                    </select>
                                </div>
                            )}
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">New Maps</h4>
                            <label className="field-row">
                                <span className="field-label">
                                    Default destination for new &amp;
                                    imported maps
                                </span>
                                <select
                                    value={defaultTargetLibraryId ?? ""}
                                    onChange={(e) =>
                                        onChangeDefaultTargetLibrary(
                                            e.target.value || null,
                                        )
                                    }
                                >
                                    <option value="">Always ask</option>
                                    {editableLibraries.map((lib) => (
                                        <option key={lib.id} value={lib.id}>
                                            {lib.name}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Home</h4>
                            <label
                                className="field-row"
                                title="Smart shows the difficulty name for packs (sets with several songs) and the set title for the rest"
                            >
                                <span className="field-label">
                                    Name shown for open &amp; recent maps
                                </span>
                                <select
                                    value={settings.homeMapNameMode}
                                    onChange={(e) =>
                                        onChange(
                                            "homeMapNameMode",
                                            e.target.value as HomeMapNameMode,
                                        )
                                    }
                                >
                                    {HOME_MAP_NAME_MODES.map((mode) => (
                                        <option key={mode.id} value={mode.id}>
                                            {mode.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Updates</h4>
                            <label
                                className="check-row"
                                title="A few seconds after Hiro starts, look for a new version on GitHub"
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.checkUpdatesOnStartup}
                                    onChange={(e) =>
                                        onChange(
                                            "checkUpdatesOnStartup",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Check for updates on startup</span>
                            </label>
                            <button
                                className="btn-compact"
                                onClick={onCheckForUpdates}
                            >
                                Check now
                            </button>
                        </section>
                    </>
                )}

                {show("collab") && (
                    <>
                        <CollabProfileSection
                            settings={settings}
                            collabActive={collabActive}
                            onChange={onChange}
                        />
                        <CollabWhitelistSection settings={settings} onChange={onChange} />

                        <section className="options-section">
                            <h4 className="section-title">Chat</h4>
                            <label
                                className="check-row"
                                title="Shows new messages on every screen while the chat is not open"
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.collabChatPopups}
                                    onChange={(e) =>
                                        onChange(
                                            "collabChatPopups",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Show new messages as popups</span>
                            </label>
                            <label
                                className="check-row"
                                title="Silent during a playtest and in Showcase mode"
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.collabChatSound}
                                    onChange={(e) =>
                                        onChange(
                                            "collabChatSound",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Play a sound for new messages</span>
                            </label>
                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-chat-volume`}>
                                        Message sound volume
                                    </span>
                                    <span className="field-value">
                                        {Math.round(
                                            settings.collabChatSoundVolume * 100,
                                        )}
                                        %
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-chat-volume`}
                                    aria-valuetext={`${Math.round(settings.collabChatSoundVolume * 100)}%`}
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={settings.collabChatSoundVolume}
                                    disabled={!settings.collabChatSound}
                                    onChange={(e) =>
                                        onChange(
                                            "collabChatSoundVolume",
                                            Number(e.target.value),
                                        )
                                    }
                                />
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Discord</h4>
                            <label
                                className="check-row"
                                title="Show what you are doing in Hiro on your Discord profile (Discord must be running)"
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.discordPresenceEnabled}
                                    onChange={(e) =>
                                        onChange(
                                            "discordPresenceEnabled",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Show activity in Discord (Rich Presence)</span>
                            </label>
                            <label
                                className="check-row"
                                title="When off, Discord only shows the keymode and format of the open map"
                                style={
                                    settings.discordPresenceEnabled
                                        ? undefined
                                        : { opacity: 0.5, cursor: "default" }
                                }
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.discordShowMapDetails}
                                    disabled={!settings.discordPresenceEnabled}
                                    onChange={(e) =>
                                        onChange(
                                            "discordShowMapDetails",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Show map title and difficulty</span>
                            </label>
                            <label
                                className="check-row"
                                title="When off, a collab session only shows how many mappers are in it"
                                style={
                                    settings.discordPresenceEnabled
                                        ? undefined
                                        : { opacity: 0.5, cursor: "default" }
                                }
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.discordShowCollabUsers}
                                    disabled={!settings.discordPresenceEnabled}
                                    onChange={(e) =>
                                        onChange(
                                            "discordShowCollabUsers",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Show who is mapping with you (collab)</span>
                            </label>
                        </section>
                    </>
                )}

                {show("library") && (
                    <>
                        <section className="options-section">
                            <h4 className="section-title">
                                Library Explorer Previews
                            </h4>
                            <div
                                className="inline-row"
                                title="Diff: plays the clicked difficulty's preview, and the first difficulty of each set you move to"
                            >
                                <span id={`${labelId}-audio-preview`}>
                                    Audio preview
                                </span>
                                <select
                                    aria-labelledby={`${labelId}-audio-preview`}
                                    value={
                                        settings.libraryAutoPreviewDiff
                                            ? "diff"
                                            : "off"
                                    }
                                    onChange={(e) =>
                                        onChange(
                                            "libraryAutoPreviewDiff",
                                            e.target.value === "diff",
                                        )
                                    }
                                >
                                    <option value="off">Off</option>
                                    <option value="diff">Diff</option>
                                </select>
                            </div>

                            {hasLazerLibrary && (
                                <label
                                    className="check-row"
                                    title="Hide osu!lazer charts hard-linked from osu!stable"
                                >
                                    <input
                                        type="checkbox"
                                        checked={
                                            settings.hideLazerStableLinks
                                        }
                                        disabled={scanning}
                                        onChange={(e) =>
                                            onToggleHideLazerStableLinks(
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>
                                        Hide osu!lazer stable hard-links
                                    </span>
                                </label>
                            )}
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Libraries</h4>
                            <div className="options-btn-row">
                                <button
                                    onClick={() => {
                                        onClose();
                                        onAddLibrary();
                                    }}
                                >
                                    + Add Library Folder…
                                </button>
                                <button
                                    disabled={
                                        scanning || libraries.length === 0
                                    }
                                    onClick={onRescanLibraries}
                                >
                                    {scanning
                                        ? "Scanning…"
                                        : "Rescan All Libraries"}
                                </button>
                            </div>

                            {libraries.length > 0 && (
                                <div className="options-lib-list">
                                    {libraries.map((lib) => {
                                        const scanningThis =
                                            scanning &&
                                            scanProgress?.libraryId ===
                                                lib.id;
                                        return (
                                            <div
                                                key={lib.id}
                                                className="lib-card"
                                            >
                                                <div className="lib-card-top">
                                                    <span className="lib-card-name">
                                                        {lib.name}
                                                    </span>
                                                    <span className="lib-badge">
                                                        {libraryKindLabel(
                                                            lib.kind,
                                                        )}{" "}
                                                        ·{" "}
                                                        {(
                                                            countsByLibrary.get(
                                                                lib.id,
                                                            ) ?? 0
                                                        ).toLocaleString()}{" "}
                                                        maps
                                                    </span>
                                                </div>
                                                <span className="lib-card-path">
                                                    {lib.rootPath}
                                                </span>
                                                <div className="lib-card-actions">
                                                    <button
                                                        className="btn-compact"
                                                        disabled={scanning}
                                                        onClick={() =>
                                                            onRescanLibrary(
                                                                lib.id,
                                                            )
                                                        }
                                                    >
                                                        {scanningThis
                                                            ? `Scanning… ${(scanProgress?.maniaFound ?? 0).toLocaleString()} charts`
                                                            : "Rescan"}
                                                    </button>
                                                    <button
                                                        className="btn-compact"
                                                        title="Open library folder in your file manager"
                                                        onClick={() =>
                                                            onOpenLibraryFolder(
                                                                lib.rootPath,
                                                            )
                                                        }
                                                    >
                                                        Open folder
                                                    </button>
                                                    <button
                                                        className="btn-compact danger-text"
                                                        disabled={scanning}
                                                        onClick={() =>
                                                            onRemoveLibrary(
                                                                lib.id,
                                                            )
                                                        }
                                                    >
                                                        Remove
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {!scanning && refreshNotice && (
                                <div className="backup-cleanup-notice">
                                    {refreshNotice}
                                </div>
                            )}
                            {scanError && (
                                <div className="snap-color-error">
                                    {scanError}
                                </div>
                            )}
                        </section>

                        <section className="options-section">
                            <div className="section-header-row">
                                <h4 className="section-title">Backups</h4>
                                <button
                                    type="button"
                                    className="btn-compact"
                                    onClick={() =>
                                        void handleOpenBackupsFolder()
                                    }
                                >
                                    Open Folder
                                </button>
                            </div>
                            <p className="batch-modal-sub">
                                Clean dated backup copies to reclaim disk
                                space. Every map&apos;s{" "}
                                <code>[original]</code> backup is always
                                kept intact.
                            </p>

                            <div className="inline-row">
                                <span id={`${labelId}-backup-age`}>
                                    Delete backups
                                </span>
                                <select
                                    aria-labelledby={`${labelId}-backup-age`}
                                    value={backupAge}
                                    disabled={backupPurging}
                                    onChange={(e) => {
                                        setBackupNotice(null);
                                        setBackupAge(
                                            e.target
                                                .value as BackupAgePreset,
                                        );
                                    }}
                                >
                                    {BACKUP_AGE_OPTIONS.map((opt) => (
                                        <option key={opt.id} value={opt.id}>
                                            {opt.label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="backup-cleanup-summary">
                                {backupScanning && !backupScan ? (
                                    <span>Scanning backups…</span>
                                ) : backupScan ? (
                                    <>
                                        <div className="backup-cleanup-row">
                                            <span>
                                                Stored:{" "}
                                                <strong>
                                                    {backupScan.datedFiles}
                                                </strong>{" "}
                                                dated (
                                                {formatByteSize(
                                                    backupScan.datedBytes,
                                                )}
                                                ) ·{" "}
                                                <strong>
                                                    {
                                                        backupScan.originalFiles
                                                    }
                                                </strong>{" "}
                                                <code>[original]</code>{" "}
                                                protected (
                                                {formatByteSize(
                                                    backupScan.originalBytes,
                                                )}
                                                )
                                            </span>
                                        </div>
                                        <div className="backup-cleanup-row preview">
                                            {backupScan.removableFiles >
                                            0 ? (
                                                <span>
                                                    Will remove{" "}
                                                    <strong>
                                                        {
                                                            backupScan.removableFiles
                                                        }
                                                    </strong>{" "}
                                                    {backupScan.removableFiles ===
                                                    1
                                                        ? "file"
                                                        : "files"}{" "}
                                                    across{" "}
                                                    <strong>
                                                        {
                                                            backupScan.affectedMaps
                                                        }
                                                    </strong>{" "}
                                                    {backupScan.affectedMaps ===
                                                    1
                                                        ? "map"
                                                        : "maps"}{" "}
                                                    (
                                                    <strong>
                                                        {formatByteSize(
                                                            backupScan.removableBytes,
                                                        )}
                                                    </strong>{" "}
                                                    to free)
                                                </span>
                                            ) : (
                                                <span>
                                                    No dated backups match
                                                    this filter.
                                                </span>
                                            )}
                                        </div>
                                    </>
                                ) : null}
                            </div>

                            {confirmingPurge &&
                            backupScan &&
                            backupScan.removableFiles > 0 ? (
                                <div className="backup-cleanup-confirm">
                                    <span>
                                        Permanently delete{" "}
                                        <strong>
                                            {backupScan.removableFiles}
                                        </strong>{" "}
                                        old{" "}
                                        {backupScan.removableFiles === 1
                                            ? "backup"
                                            : "backups"}{" "}
                                        (
                                        {formatByteSize(
                                            backupScan.removableBytes,
                                        )}
                                        )? All <code>[original]</code>{" "}
                                        backups will remain untouched.
                                    </span>
                                    <div className="options-btn-row">
                                        <button
                                            type="button"
                                            disabled={backupPurging}
                                            onClick={() =>
                                                setConfirmingPurge(false)
                                            }
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            className="btn-danger-solid"
                                            disabled={backupPurging}
                                            onClick={() =>
                                                void handleConfirmPurgeBackups()
                                            }
                                        >
                                            {backupPurging
                                                ? "Cleaning…"
                                                : `Delete ${backupScan.removableFiles} ${backupScan.removableFiles === 1 ? "file" : "files"}`}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <div className="options-btn-row">
                                    <button
                                        type="button"
                                        disabled={
                                            backupScanning || backupPurging
                                        }
                                        onClick={() =>
                                            void refreshBackupScan()
                                        }
                                    >
                                        {backupScanning
                                            ? "Scanning…"
                                            : "Refresh"}
                                    </button>
                                    <button
                                        type="button"
                                        className="btn-danger-solid"
                                        disabled={
                                            backupScanning ||
                                            backupPurging ||
                                            !backupScan ||
                                            backupScan.removableFiles === 0
                                        }
                                        onClick={() => {
                                            setBackupNotice(null);
                                            setConfirmingPurge(true);
                                        }}
                                    >
                                        Clean Old Backups…
                                    </button>
                                </div>
                            )}

                            {backupNotice && (
                                <div className="backup-cleanup-notice">
                                    {backupNotice}
                                </div>
                            )}
                            {backupError && (
                                <div className="snap-color-error">
                                    {backupError}
                                </div>
                            )}
                        </section>
                    </>
                )}

                {show("audio") && (
                    <>
                        <section className="options-section">
                            <h4 className="section-title">Volume</h4>
                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-master-volume`}>
                                        Master volume
                                    </span>
                                    <div className="inline-row">
                                        <button
                                            type="button"
                                            className={`btn-compact${
                                                settings.masterMuted
                                                    ? " active-seg"
                                                    : ""
                                            }`}
                                            onClick={() =>
                                                onChange(
                                                    "masterMuted",
                                                    !settings.masterMuted,
                                                )
                                            }
                                        >
                                            {settings.masterMuted
                                                ? "Muted"
                                                : "Mute"}
                                        </button>
                                        <span className="field-value">
                                            {Math.round(
                                                settings.masterVolume * 100,
                                            )}
                                            %
                                        </span>
                                    </div>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-master-volume`}
                                    aria-valuetext={`${Math.round(settings.masterVolume * 100)}%`}
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={settings.masterVolume}
                                    onChange={(e) =>
                                        onChange(
                                            "masterVolume",
                                            Number(e.target.value),
                                        )
                                    }
                                />
                            </div>

                            <div className="options-grid-2">
                                <div className="field-row">
                                    <div className="field-header">
                                        <span id={`${labelId}-music-volume`}>
                                            Music volume
                                        </span>
                                        <div className="inline-row">
                                            <button
                                                type="button"
                                                className={`btn-compact${
                                                    settings.musicMuted
                                                        ? " active-seg"
                                                        : ""
                                                }`}
                                                onClick={() =>
                                                    onChange(
                                                        "musicMuted",
                                                        !settings.musicMuted,
                                                    )
                                                }
                                            >
                                                {settings.musicMuted
                                                    ? "Muted"
                                                    : "Mute"}
                                            </button>
                                            <span className="field-value">
                                                {Math.round(
                                                    settings.musicVolume *
                                                        100,
                                                )}
                                                %
                                            </span>
                                        </div>
                                    </div>
                                    <input
                                        type="range"
                                        aria-labelledby={`${labelId}-music-volume`}
                                        aria-valuetext={`${Math.round(settings.musicVolume * 100)}%`}
                                        min={0}
                                        max={1}
                                        step={0.01}
                                        value={settings.musicVolume}
                                        onChange={(e) =>
                                            onChange(
                                                "musicVolume",
                                                Number(e.target.value),
                                            )
                                        }
                                    />
                                </div>

                                <div className="field-row">
                                    <div className="field-header">
                                        <span id={`${labelId}-hitsounds-volume`}>
                                            Hitsounds volume
                                        </span>
                                        <span className="field-value">
                                            {Math.round(
                                                settings.clickVolume * 100,
                                            )}
                                            %
                                        </span>
                                    </div>
                                    <input
                                        type="range"
                                        aria-labelledby={`${labelId}-hitsounds-volume`}
                                        aria-valuetext={`${Math.round(settings.clickVolume * 100)}%`}
                                        min={0}
                                        max={MAX_CLICK_VOLUME}
                                        step={0.01}
                                        value={settings.clickVolume}
                                        title="Above 100% the hitsounds are boosted (a soft limiter keeps them from clipping)"
                                        onChange={(e) =>
                                            onChange(
                                                "clickVolume",
                                                Number(e.target.value),
                                            )
                                        }
                                    />
                                </div>

                                <div className="field-row">
                                    <div className="field-header">
                                        <span id={`${labelId}-metronome-volume`}>
                                            Beat clicks volume
                                        </span>
                                        <span className="field-value">
                                            {Math.round(
                                                settings.metronomeVolume *
                                                    100,
                                            )}
                                            %
                                        </span>
                                    </div>
                                    <input
                                        type="range"
                                        aria-labelledby={`${labelId}-metronome-volume`}
                                        aria-valuetext={`${Math.round(settings.metronomeVolume * 100)}%`}
                                        min={0}
                                        max={1}
                                        step={0.01}
                                        value={settings.metronomeVolume}
                                        onChange={(e) =>
                                            onChange(
                                                "metronomeVolume",
                                                Number(e.target.value),
                                            )
                                        }
                                    />
                                </div>
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Playback</h4>
                            <div className="options-grid-2">
                                <div
                                    className="inline-row"
                                    title="How much the Increase / Decrease rate shortcuts change the playback rate"
                                >
                                    <span id={`${labelId}-rate-step`}>
                                        Rate shortcut step
                                    </span>
                                    <div className="unit-input">
                                        <NumberField
                                            ariaLabelledBy={`${labelId}-rate-step`}
                                            unit="x"
                                            value={settings.rateStep}
                                            min={MIN_RATE_STEP}
                                            max={MAX_RATE_STEP}
                                            step={0.05}
                                            width={68}
                                            onChange={(v) =>
                                                onChange(
                                                    "rateStep",
                                                    clampRateStep(v),
                                                )
                                            }
                                        />
                                        <span className="unit">x</span>
                                        <button
                                            type="button"
                                            className="btn-compact"
                                            disabled={
                                                settings.rateStep ===
                                                DEFAULT_RATE_STEP
                                            }
                                            title={`Reset to ${DEFAULT_RATE_STEP}x`}
                                            onClick={() =>
                                                onChange(
                                                    "rateStep",
                                                    DEFAULT_RATE_STEP,
                                                )
                                            }
                                        >
                                            Reset
                                        </button>
                                    </div>
                                </div>

                                <div
                                    className="inline-row"
                                    title="Positive values make note clicks sound earlier"
                                >
                                    <span id={`${labelId}-click-offset`}>
                                        Click offset
                                    </span>
                                    <div className="unit-input">
                                        <NumberField
                                            ariaLabelledBy={`${labelId}-click-offset`}
                                            unit="ms"
                                            value={settings.clickOffsetMs}
                                            min={MIN_CLICK_OFFSET}
                                            max={MAX_CLICK_OFFSET}
                                            step={1}
                                            width={68}
                                            onChange={(v) =>
                                                onChange(
                                                    "clickOffsetMs",
                                                    clampClickOffset(v),
                                                )
                                            }
                                        />
                                        <span className="unit">ms</span>
                                    </div>
                                </div>
                            </div>

                            <div className="options-checks-row">
                                <label
                                    className="check-row"
                                    title="Keep the original musical pitch when the playback rate changes (WSOLA). Off: pitch follows the speed."
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.preservePitch}
                                        onChange={(e) =>
                                            onChange(
                                                "preservePitch",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Keep pitch on rate change</span>
                                </label>
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={settings.metronomeOn}
                                        onChange={(e) =>
                                            onToggleMetronome(
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Metronome</span>
                                </label>
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Hitsounds</h4>
                            <div className="options-checks-row">
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={settings.clicksOn}
                                        onChange={(e) =>
                                            onToggleClicks(e.target.checked)
                                        }
                                    />
                                    <span>Note hitsounds</span>
                                </label>
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={settings.mapHitsoundsOn}
                                        onChange={(e) =>
                                            onChange(
                                                "mapHitsoundsOn",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Use map hitsounds</span>
                                </label>
                                <label
                                    className="check-row"
                                    title="Single notes and chords of any size play their hitsound at the same volume. A sample repeated inside a chord plays once (in Playtest, only the first key of a chord sounds)."
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.equalChordVolume}
                                        onChange={(e) =>
                                            onChange(
                                                "equalChordVolume",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Same volume for chords</span>
                                </label>
                                <label
                                    className="check-row"
                                    title="Default hitsounds (built-in click or your own file) follow the volume of the timing line they sit on, or the note's own sample volume. Applies with map hitsounds on or off."
                                >
                                    <input
                                        type="checkbox"
                                        checked={
                                            settings.defaultHitsoundLineVolume
                                        }
                                        onChange={(e) =>
                                            onChange(
                                                "defaultHitsoundLineVolume",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Timing line volume on default hitsounds</span>
                                </label>
                            </div>

                            <div className="field-row">
                                <div className="field-header">
                                    <span>Default hitsound</span>
                                    <span className="field-value">
                                        {defaultHitsound.enabled
                                            ? (defaultHitsound.fileName ??
                                              "Custom file")
                                            : "Built-in click"}
                                    </span>
                                </div>
                                <div className="inline-row">
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        disabled={defaultHitsound.busy}
                                        title="Use your own .wav / .ogg / .mp3 file for notes without a map hitsound"
                                        onClick={defaultHitsound.onChoose}
                                    >
                                        Choose…
                                    </button>
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        onClick={defaultHitsound.onPreview}
                                    >
                                        Preview
                                    </button>
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        disabled={
                                            !defaultHitsound.enabled ||
                                            defaultHitsound.busy
                                        }
                                        onClick={defaultHitsound.onReset}
                                    >
                                        Reset
                                    </button>
                                </div>
                                {defaultHitsound.error && (
                                    <p className="batch-modal-sub">
                                        {defaultHitsound.error}
                                    </p>
                                )}
                            </div>
                        </section>

                        <ChordVolumesSection
                            value={settings.chordVolumes}
                            initialKeyCount={activeKeyCount}
                            equalChords={settings.equalChordVolume}
                            onChange={(next) => onChange("chordVolumes", next)}
                        />

                        <AudioOutputSection
                            deviceId={settings.audioOutputDeviceId}
                            onChange={(id) =>
                                onChange("audioOutputDeviceId", id)
                            }
                        />

                        <section className="options-section">
                            <h4 className="section-title">
                                Library Default Audio Offsets
                            </h4>
                            <p className="batch-modal-sub">
                                Applied automatically to maps in each game
                                library unless overridden per map in the
                                editor.
                            </p>
                            <div className="options-offset-list">
                                {AUDIO_OFFSET_LIBRARY_KINDS.map((opt) => (
                                    <div
                                        key={opt.kind}
                                        className="inline-row"
                                    >
                                        <span id={`${labelId}-offset-${opt.kind}`}>
                                            {opt.label}
                                        </span>
                                        <div className="unit-input">
                                            <NumberField
                                                ariaLabelledBy={`${labelId}-offset-${opt.kind}`}
                                                unit="ms"
                                                value={defaultAudioOffsetForLibrary(
                                                    opt.kind,
                                                    settings.libraryAudioOffsets,
                                                )}
                                                min={MIN_AUDIO_OFFSET}
                                                max={MAX_AUDIO_OFFSET}
                                                step={1}
                                                width={68}
                                                onChange={(v) =>
                                                    onChangeLibraryAudioOffset(
                                                        opt.kind,
                                                        clampAudioOffset(v),
                                                    )
                                                }
                                            />
                                            <span className="unit">ms</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Audio Decoder</h4>
                            <p className="batch-modal-sub">
                                Rust decodes songs natively, which is faster,
                                and plays StepMania MP3s on StepMania&apos;s
                                own timeline, so they need no automatic
                                compensation. If it fails, the song is
                                decoded by Chromium instead. Chromium uses
                                the browser engine. Applies the next time a
                                map is opened.
                            </p>
                            <label className="field-row">
                                <span className="field-label">Decoder</span>
                                <select
                                    value={settings.audioDecoder}
                                    onChange={(e) =>
                                        onChange(
                                            "audioDecoder",
                                            e.target.value as AudioDecoder,
                                        )
                                    }
                                >
                                    <option value="rust">
                                        Rust (default)
                                    </option>
                                    <option value="chromium">Chromium</option>
                                </select>
                            </label>
                        </section>
                    </>
                )}

                {show("editor") && (
                    <>
                        <section className="options-section">
                            <h4 className="section-title">Mapping Field</h4>
                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-section-label-size`}>
                                        Section label size
                                    </span>
                                    <span className="field-value">
                                        {settings.sectionLabelFontSize}px
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-section-label-size`}
                                    aria-valuetext={`${settings.sectionLabelFontSize}px`}
                                    min={MIN_SECTION_LABEL_FONT_SIZE}
                                    max={MAX_SECTION_LABEL_FONT_SIZE}
                                    step={1}
                                    value={settings.sectionLabelFontSize}
                                    onChange={(e) =>
                                        onChange(
                                            "sectionLabelFontSize",
                                            clampSectionLabelFontSize(
                                                Number(e.target.value),
                                            ),
                                        )
                                    }
                                />
                            </div>

                            <div className="options-checks-row">
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={settings.upscroll}
                                        onChange={(e) =>
                                            onChange(
                                                "upscroll",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Upscroll (mapping field)</span>
                                </label>

                                <label
                                    className="check-row"
                                    title="Show BPM red lines, SV green lines, and SM/SSC gimmick markers on the playfield"
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.showTimingLines}
                                        onChange={(e) =>
                                            onChange(
                                                "showTimingLines",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Show timing lines</span>
                                </label>

                                <label
                                    className={`check-row${riceOnLnSupported ? "" : " is-disabled"}`}
                                    title={
                                        riceOnLnSupported
                                            ? "Rices can go on the body of an LN, and an LN can cross rices, never on its head or tail (.osu and .qua)"
                                            : "Only for .osu and .qua: StepMania drops an LN that has a rice on it"
                                    }
                                >
                                    <input
                                        type="checkbox"
                                        disabled={!riceOnLnSupported}
                                        checked={
                                            riceOnLnSupported &&
                                            settings.riceOnLn
                                        }
                                        onChange={(e) =>
                                            onChange(
                                                "riceOnLn",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Allow rice on LN bodies</span>
                                </label>

                                <label
                                    className="check-row"
                                    title="The preview of the note to place follows the mouse; the note still lands on the closest snap line"
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.freeGhost}
                                        onChange={(e) =>
                                            onChange(
                                                "freeGhost",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Free placement ghost</span>
                                </label>

                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={settings.invertScroll}
                                        onChange={(e) =>
                                            onChange(
                                                "invertScroll",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Invert wheel scroll</span>
                                </label>
                            </div>

                            <div className="inline-row">
                                <label
                                    className="check-row"
                                    title="Scroll by whole beats (multiples of 1/1) while playing instead of the active snap divisor. Paused scrolling is unchanged."
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.fastScrollOnPlay}
                                        onChange={(e) =>
                                            onChange(
                                                "fastScrollOnPlay",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span id={`${labelId}-fast-scroll`}>
                                        Fast scroll while playing
                                    </span>
                                </label>

                                {settings.fastScrollOnPlay && (
                                    <div className="seg-inline">
                                        {[1, 2, 4].map((beats) => (
                                            <button
                                                key={beats}
                                                type="button"
                                                className={`btn-compact${
                                                    settings.fastScrollBeats ===
                                                    beats
                                                        ? " active-seg"
                                                        : ""
                                                }`}
                                                onClick={() =>
                                                    onChange(
                                                        "fastScrollBeats",
                                                        beats,
                                                    )
                                                }
                                            >
                                                {beats === 1
                                                    ? "1/1"
                                                    : `${beats}×1/1`}
                                            </button>
                                        ))}
                                        <div className="unit-input">
                                            <NumberField
                                                ariaLabelledBy={`${labelId}-fast-scroll`}
                                                unit="× 1/1"
                                                value={
                                                    settings.fastScrollBeats
                                                }
                                                min={MIN_FAST_SCROLL_BEATS}
                                                max={MAX_FAST_SCROLL_BEATS}
                                                step={1}
                                                width={48}
                                                onChange={(v) =>
                                                    onChange(
                                                        "fastScrollBeats",
                                                        clampFastScrollBeats(
                                                            v,
                                                        ),
                                                    )
                                                }
                                            />
                                            <span className="unit">
                                                × 1/1
                                            </span>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Playtest</h4>
                            <div className="options-checks-row">
                                <label
                                    className="check-row"
                                    title="Scroll direction of the playtest, independent of the mapping field"
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.playtestUpscroll}
                                        onChange={(e) =>
                                            onChange(
                                                "playtestUpscroll",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Playtest upscroll</span>
                                </label>
                            </div>
                            <div
                                className="inline-row"
                                title="Seconds a playtest starts before its position (real time at any rate). Notes before it are dimmed and not judged. 0 turns it off."
                            >
                                <span id={`${labelId}-lead-in`}>
                                    Lead-in time (0 = off)
                                </span>
                                <div className="unit-input">
                                    <NumberField
                                        ariaLabelledBy={`${labelId}-lead-in`}
                                        unit="s"
                                        value={settings.playtestLeadInSec}
                                        min={0}
                                        max={MAX_PLAYTEST_LEAD_IN_SEC}
                                        step={0.5}
                                        width={58}
                                        onChange={(v) =>
                                            onChange(
                                                "playtestLeadInSec",
                                                clampPlaytestLeadIn(v),
                                            )
                                        }
                                    />
                                    <span className="unit">s</span>
                                </div>
                            </div>
                            <div
                                className="inline-row"
                                title="White line at the hit position, in Playtest and Showcase. Follow skin uses JudgementLine from the skin's skin.ini and shows the line when it has none."
                            >
                                <span id={`${labelId}-judgement-line`}>
                                    Judgement line (also in Showcase)
                                </span>
                                <select
                                    aria-labelledby={`${labelId}-judgement-line`}
                                    value={settings.playtestJudgementLine}
                                    onChange={(e) =>
                                        onChange(
                                            "playtestJudgementLine",
                                            e.target
                                                .value as JudgementLineMode,
                                        )
                                    }
                                >
                                    <option value="skin">Follow skin</option>
                                    <option value="show">Always show</option>
                                    <option value="hide">Always hide</option>
                                </select>
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Timeline</h4>
                            <div
                                className="inline-row"
                                title="How the density graph in the bottom bar is colored"
                            >
                                <span id={`${labelId}-density-colors`}>
                                    Timeline density colors
                                </span>
                                <select
                                    aria-labelledby={`${labelId}-density-colors`}
                                    value={settings.densityColorMode}
                                    onChange={(e) =>
                                        onChange(
                                            "densityColorMode",
                                            e.target.value === "type"
                                                ? "type"
                                                : "nps",
                                        )
                                    }
                                >
                                    <option value="nps">By intensity</option>
                                    <option value="type">
                                        By note type (rice / LN)
                                    </option>
                                </select>
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">StepMania</h4>
                            <div className="inline-row">
                                <label
                                    className="check-row"
                                    title="StepMania stores 48 rows per beat, so snaps like 1/5 or 1/11 need a BPM change. When on, Hiro shows what it will insert before doing it."
                                >
                                    <input
                                        type="checkbox"
                                        checked={!settings.smSnapBpmSkipPrompt}
                                        onChange={(e) =>
                                            onChange(
                                                "smSnapBpmSkipPrompt",
                                                !e.target.checked,
                                            )
                                        }
                                    />
                                    <span>
                                        Ask before inserting a BPM change for
                                        .sm / .ssc snaps
                                    </span>
                                </label>
                            </div>
                        </section>

                        <section className="options-section">
                            <div className="section-header-row">
                                <h4 className="section-title">
                                    Snap Grid Colors
                                </h4>
                                <button
                                    type="button"
                                    className="btn-compact"
                                    onClick={() => {
                                        onChange(
                                            "snapColors",
                                            cloneSnapColors(
                                                DEFAULT_SNAP_COLORS,
                                            ),
                                        );
                                        onChange("coarseSnapOpacity", 1);
                                    }}
                                >
                                    Reset defaults
                                </button>
                            </div>
                            <p className="batch-modal-sub">
                                Grid lines are colored by each line&apos;s
                                irreducible beat divisor. Unlisted divisors
                                use the Default color.
                            </p>

                            <div className="snap-color-grid">
                                <label className="snap-color-item">
                                    <input
                                        type="color"
                                        className="snap-color-swatch"
                                        value={settings.snapColors.measure}
                                        onChange={(e) =>
                                            onChange("snapColors", {
                                                ...settings.snapColors,
                                                measure: e.target.value,
                                            })
                                        }
                                    />
                                    <span className="snap-color-label">
                                        Measure
                                    </span>
                                </label>

                                {snapDivisorKeys.map((key) => {
                                    const isBuiltIn =
                                        defaultDivisorSet.has(key);
                                    return (
                                        <div
                                            key={key}
                                            className="snap-color-item"
                                        >
                                            <input
                                                type="color"
                                                className="snap-color-swatch"
                                                aria-label={`1/${key} snap color`}
                                                value={
                                                    settings.snapColors
                                                        .byDivisor[key]
                                                }
                                                onChange={(e) =>
                                                    onChange(
                                                        "snapColors",
                                                        setSnapDivisorColor(
                                                            settings.snapColors,
                                                            key,
                                                            e.target.value,
                                                        ),
                                                    )
                                                }
                                            />
                                            <span className="snap-color-label">
                                                1/{key}
                                            </span>
                                            {!isBuiltIn && (
                                                <button
                                                    type="button"
                                                    className="snap-color-remove"
                                                    title={`Remove 1/${key} color (falls back to Default)`}
                                                    aria-label={`Remove 1/${key} color`}
                                                    onClick={() =>
                                                        onChange(
                                                            "snapColors",
                                                            removeSnapDivisorColor(
                                                                settings.snapColors,
                                                                key,
                                                            ),
                                                        )
                                                    }
                                                >
                                                    <CloseIcon size={12} className="icon-inline" />
                                                </button>
                                            )}
                                        </div>
                                    );
                                })}

                                <label className="snap-color-item">
                                    <input
                                        type="color"
                                        className="snap-color-swatch"
                                        value={settings.snapColors.default}
                                        onChange={(e) =>
                                            onChange("snapColors", {
                                                ...settings.snapColors,
                                                default: e.target.value,
                                            })
                                        }
                                    />
                                    <span className="snap-color-label">
                                        Default
                                    </span>
                                </label>
                            </div>

                            <div className="snap-color-add">
                                <input
                                    type="text"
                                    aria-label="Custom snap"
                                    placeholder="Custom snap (e.g. 1/5 or 1.5)"
                                    value={customSnapInput}
                                    onChange={(e) => {
                                        setCustomSnapInput(e.target.value);
                                        if (customSnapError)
                                            setCustomSnapError(null);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            handleAddCustomSnapColor();
                                        }
                                    }}
                                />
                                <input
                                    type="color"
                                    className="snap-color-swatch"
                                    aria-label="Custom snap color"
                                    value={customSnapColor}
                                    onChange={(e) =>
                                        setCustomSnapColor(e.target.value)
                                    }
                                />
                                <button
                                    type="button"
                                    className="btn-compact"
                                    onClick={handleAddCustomSnapColor}
                                >
                                    + Add
                                </button>
                            </div>
                            {customSnapError && (
                                <span className="snap-color-error">
                                    {customSnapError}
                                </span>
                            )}

                            <div
                                className="field-row"
                                title="Opacity of the lines of coarser snaps than the active one: with 1/6, those of 1/3, 1/2 and 1/1. Measure lines stay as they are."
                            >
                                <div className="field-header">
                                    <span id={`${labelId}-coarse-snaps`}>
                                        Coarser snap lines
                                    </span>
                                    <span className="field-value">
                                        {Math.round(
                                            settings.coarseSnapOpacity * 100,
                                        )}
                                        %
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-coarse-snaps`}
                                    aria-valuetext={`${Math.round(settings.coarseSnapOpacity * 100)}%`}
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={settings.coarseSnapOpacity}
                                    onChange={(e) =>
                                        onChange(
                                            "coarseSnapOpacity",
                                            Number(e.target.value),
                                        )
                                    }
                                />
                            </div>
                        </section>
                    </>
                )}

                {show("appearance") && (
                    <>
                        <section className="options-section">
                            <h4 className="section-title">Interface Size</h4>
                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-ui-scale`}>
                                        Scale
                                    </span>
                                    <div className="inline-row">
                                        <button
                                            type="button"
                                            className="btn-compact"
                                            disabled={settings.uiScale === 1}
                                            onClick={() =>
                                                onChange("uiScale", 1)
                                            }
                                        >
                                            Reset
                                        </button>
                                        <span className="field-value">
                                            {Math.round(
                                                (uiScaleDraft ??
                                                    settings.uiScale) * 100,
                                            )}
                                            %
                                        </span>
                                    </div>
                                </div>
                                {/* Applied on release: zooming while dragging
                                    would move the slider under the pointer */}
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-ui-scale`}
                                    aria-valuetext={`${Math.round((uiScaleDraft ?? settings.uiScale) * 100)}%`}
                                    min={MIN_UI_SCALE}
                                    max={MAX_UI_SCALE}
                                    step={0.05}
                                    value={uiScaleDraft ?? settings.uiScale}
                                    title="Zooms the whole interface (menus, panels and playfield)"
                                    onChange={(e) =>
                                        setUiScaleDraft(
                                            clampUiScale(Number(e.target.value)),
                                        )
                                    }
                                    onPointerUp={commitUiScale}
                                    onKeyUp={commitUiScale}
                                    onBlur={commitUiScale}
                                />
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">Background &amp; Video</h4>
                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-background-dim`}>
                                        Background dim
                                    </span>
                                    <span className="field-value">
                                        {Math.round(
                                            settings.backgroundDim * 100,
                                        )}
                                        %
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-background-dim`}
                                    aria-valuetext={`${Math.round(settings.backgroundDim * 100)}%`}
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={settings.backgroundDim}
                                    onChange={(e) =>
                                        onChange(
                                            "backgroundDim",
                                            Number(e.target.value),
                                        )
                                    }
                                />
                            </div>

                            <div className="field-row">
                                <div className="field-header">
                                    <span id={`${labelId}-field-opacity`}>
                                        Field opacity
                                    </span>
                                    <span className="field-value">
                                        {Math.round(
                                            settings.fieldOpacity * 100,
                                        )}
                                        %
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    aria-labelledby={`${labelId}-field-opacity`}
                                    aria-valuetext={`${Math.round(settings.fieldOpacity * 100)}%`}
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={settings.fieldOpacity}
                                    onChange={(e) =>
                                        onChange(
                                            "fieldOpacity",
                                            Number(e.target.value),
                                        )
                                    }
                                />
                            </div>

                            <div className="options-checks-row">
                                <label
                                    className="check-row"
                                    title="Play beatmap background videos (.mp4 / .webm) when available"
                                >
                                    <input
                                        type="checkbox"
                                        checked={settings.videoEnabled}
                                        onChange={(e) =>
                                            onChange(
                                                "videoEnabled",
                                                e.target.checked,
                                            )
                                        }
                                    />
                                    <span>Background videos</span>
                                </label>
                            </div>
                        </section>

                        <section className="options-section">
                            <div className="section-header-row">
                                <h4 className="section-title">Skins</h4>
                                <button
                                    className="btn-compact"
                                    onClick={() => {
                                        onClose();
                                        onOpenSkins();
                                    }}
                                >
                                    Manage / Import Skins…
                                </button>
                            </div>

                            <div className="options-grid-3">
                                <label className="field-row">
                                    <span className="field-label">
                                        Editor
                                    </span>
                                    <select
                                        value={settings.editorSkinId}
                                        onChange={(e) =>
                                            onChange(
                                                "editorSkinId",
                                                e.target.value,
                                            )
                                        }
                                    >
                                        {skins.map((s) => (
                                            <option key={s.id} value={s.id}>
                                                {s.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label className="field-row">
                                    <span className="field-label">
                                        Playtest
                                    </span>
                                    <select
                                        value={settings.playtestSkinId}
                                        onChange={(e) =>
                                            onChange(
                                                "playtestSkinId",
                                                e.target.value,
                                            )
                                        }
                                    >
                                        <option value={INHERIT_SKIN_ID}>
                                            Same as Editor
                                        </option>
                                        {skins.map((s) => (
                                            <option key={s.id} value={s.id}>
                                                {s.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label className="field-row">
                                    <span className="field-label">
                                        Reference
                                    </span>
                                    <select
                                        value={settings.referenceSkinId}
                                        onChange={(e) =>
                                            onChange(
                                                "referenceSkinId",
                                                e.target.value,
                                            )
                                        }
                                    >
                                        <option value={INHERIT_SKIN_ID}>
                                            Same as Editor
                                        </option>
                                        {skins.map((s) => (
                                            <option key={s.id} value={s.id}>
                                                {s.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>
                        </section>

                        <section className="options-section">
                            <h4 className="section-title">
                                Performance &amp; FPS
                            </h4>
                            <label
                                className="check-row"
                                title="Display live FPS, average frame time (ms), and 1% low across all screens"
                            >
                                <input
                                    type="checkbox"
                                    checked={settings.showFpsCounter}
                                    onChange={(e) =>
                                        onChange(
                                            "showFpsCounter",
                                            e.target.checked,
                                        )
                                    }
                                />
                                <span>Show FPS counter</span>
                            </label>
                        </section>
                    </>
                )}

                {show("controls") && (
                    <KeybindsPanel
                        initialKeyCount={activeKeyCount}
                        laneKeybinds={settings.laneKeybinds}
                        shortcuts={settings.shortcuts}
                        onChangeLaneKeybinds={(next) =>
                            onChange("laneKeybinds", next)
                        }
                        disabledShortcuts={settings.disabledShortcuts}
                        onChangeShortcuts={(next) =>
                            onChange("shortcuts", next)
                        }
                        onChangeDisabledShortcuts={(next) =>
                            onChange("disabledShortcuts", next)
                        }
                        snapKeybinds={settings.snapKeybinds}
                        onChangeSnapKeybinds={(next) =>
                            onChange("snapKeybinds", next)
                        }
                        onCapturingChange={handleKeyCapturingChange}
                    />
                )}
            </div>
        </Modal>
    );
}
