import { appDataDir, join } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import {
    copyFile,
    exists,
    mkdir,
    readDir,
    readFile,
    readTextFile,
    remove,
    rename,
    stat,
    writeTextFile,
} from "@tauri-apps/plugin-fs";
import type {
    ConvertedOsuFile,
    ExtractedChartPackage,
    ImportedChartSource,
} from "../core/importPackage";
import { backupFolderName } from "../core/backup";
import type {
    CopiedToLibrary,
    SongDestination,
    SongPacks,
} from "../core/copyToLibrary";
import type { SmTwin } from "../core/deleteChart";
import type { LibrarySource } from "../core/library";
import type { FileOps } from "../core/saveMap";
import { decodeUtf8Strict } from "../core/textEncoding";
import type {
    AssetToTrash,
    SetAssetScan,
    TrashAssetsResult,
} from "../core/unusedAssets";

// The real disk, built on the Tauri file plugin.
export const tauriFs: FileOps = {
    exists: (path) => exists(path),
    async stat(path) {
        const info = await stat(path);
        return info.mtime
            ? { mtimeMs: info.mtime.getTime(), size: info.size }
            : null;
    },
    makeDir: (path) => mkdir(path, { recursive: true }),
    async list(dir) {
        if (!(await exists(dir))) return [];
        const entries = await readDir(dir);
        return entries.filter((e) => e.isFile).map((e) => e.name);
    },
    readText: (path) => readTextFile(path),
    readTextStrict: async (path) =>
        decodeUtf8Strict(await readFile(path), path),
    readBytes: (path) => readFile(path),
    writeText: (path, content) => writeTextFile(path, content),
    writeTextSynced: (path, content) =>
        invoke<void>("write_text_file_synced", { path, content }),
    copy: (from, to) => copyFile(from, to),
    rename: (from, to) => rename(from, to),
    remove: (path) => remove(path),
};

export async function backupsRootDir(): Promise<string> {
    return join(await appDataDir(), "backups");
}

// Folder, inside Hiro's own data folder, where the backups of one map live.
export async function backupDirFor(
    library: string,
    relativePath: string,
): Promise<string> {
    return join(
        await appDataDir(),
        "backups",
        backupFolderName(library, relativePath),
    );
}

// Built-in folder inside Hiro's data directory for imported & newly created maps.
export async function hiroMapsDir(): Promise<string> {
    return join(await appDataDir(), "maps");
}

export interface ImportedOsuMap {
    mapPath: string;
    folderName: string;
}

export interface CreateNewOsuMapParams {
    targetLibraryRoot: string;
    folderBaseName: string;
    osuFileName: string;
    osuContent: string;
    sourceAudioPath: string;
    sourceBgPath?: string;
}

// Creates a new beatmapset folder with its audio, optional background, and .osu file.
export async function createNewOsuMap(
    params: CreateNewOsuMapParams,
): Promise<ImportedOsuMap> {
    return invoke<ImportedOsuMap>("create_new_osu_map", {
        targetLibraryRoot: params.targetLibraryRoot,
        folderBaseName: params.folderBaseName,
        osuFileName: params.osuFileName,
        osuContent: params.osuContent,
        sourceAudioPath: params.sourceAudioPath,
        sourceBgPath: params.sourceBgPath ?? null,
    });
}

export interface AudioFileMetadata {
    title?: string | null;
    artist?: string | null;
}

// Reads embedded ID3 title/artist tags from an audio file (returns empty if absent).
export async function readAudioMetadata(
    audioPath: string,
): Promise<AudioFileMetadata> {
    try {
        return await invoke<AudioFileMetadata>("read_audio_metadata", {
            audioPath,
        });
    } catch {
        return {};
    }
}

export interface CreateSiblingDifficultyParams {
    currentMapPath: string;
    osuFileName: string;
    osuContent: string;
}

// Writes a brand-new .osu difficulty into the active beatmapset folder
// without ever overwriting an existing difficulty file.
export async function createSiblingOsuDifficulty(
    params: CreateSiblingDifficultyParams,
): Promise<ImportedOsuMap> {
    return invoke<ImportedOsuMap>("create_sibling_osu_difficulty", {
        currentMapPath: params.currentMapPath,
        osuFileName: params.osuFileName,
        osuContent: params.osuContent,
    });
}

export interface CopiedMapAudio {
    fileName: string;
    copied: boolean;
}

// Copies an external audio file into a beatmapset's folder (or reuses its
// relative path directly if it already resides inside that folder).
export async function copyAudioIntoMapDir(
    mapPath: string,
    sourceAudioPath: string,
): Promise<CopiedMapAudio> {
    return invoke<CopiedMapAudio>("copy_audio_into_map_dir", {
        mapPath,
        sourceAudioPath,
    });
}

export interface CopiedMapBackground {
    fileName: string;
    copied: boolean;
}

// Copies an external background image into a beatmapset's folder (or reuses its
// relative path directly if it already resides inside that folder).
export async function copyBackgroundIntoMapDir(
    mapPath: string,
    sourceBgPath: string,
): Promise<CopiedMapBackground> {
    return invoke<CopiedMapBackground>("copy_background_into_map_dir", {
        mapPath,
        sourceBgPath,
    });
}

export interface CopiedMapVideo {
    fileName: string;
    copied: boolean;
}

// Copies an external background video into a beatmapset's folder (or reuses
// its relative path directly if it already resides inside that folder).
export async function copyVideoIntoMapDir(
    mapPath: string,
    sourceVideoPath: string,
): Promise<CopiedMapVideo> {
    return invoke<CopiedMapVideo>("copy_video_into_map_dir", {
        mapPath,
        sourceVideoPath,
    });
}

// `singleSongRoot`: where a package with one song goes instead (a StepMania
// pack); one with several songs is a pack of its own
export async function extractChartPackage(
    sourceArchivePath: string,
    targetLibraryRoot: string,
    singleSongRoot?: string,
): Promise<ExtractedChartPackage> {
    return invoke<ExtractedChartPackage>("extract_chart_package", {
        sourceArchivePath,
        targetLibraryRoot,
        singleSongRoot: singleSongRoot ?? null,
    });
}

export async function readExternalChartText(
    sourcePath: string,
): Promise<string> {
    return invoke<string>("read_external_chart_text", { sourcePath });
}

export async function importChartSource(args: {
    sourceChartPath: string;
    targetLibraryRoot: string;
    fallbackFolderName: string;
    referencedAssets: string[];
}): Promise<ImportedChartSource> {
    return invoke<ImportedChartSource>("import_chart_source", args);
}

// Detects MP3 priming trimmed by Chromium/FFmpeg but not by StepMania (ms), or 0 for
// OGG/WAV/raw CBR MP3. A "Xing" VBR header frame is skipped by both, so only the
// encoder delay counts there; "Info"/"VBRI" frames also add one frame of silence.
export async function detectAudioPrimingMs(audioPath: string): Promise<number> {
    try {
        return await invoke<number>("detect_audio_priming_ms", { audioPath });
    } catch {
        return 0;
    }
}

// Timeline a Rust-decoded song is placed on (see decodeAudioPcmStream):
// "stepmania" aligns MP3s with the timeline StepMania plays them on;
// "chromium" matches decodeAudioData.
export type AudioDecodeProfile = "chromium" | "stepmania";

// Lets the asset protocol (video streaming) read these library folders again.
// Rust only accepts folders the user already granted through a folder dialog.
export async function authorizeLibraryRoots(roots: string[]): Promise<number> {
    try {
        return await invoke<number>("authorize_library_roots", { roots });
    } catch {
        return 0;
    }
}

// Opens a folder (or selects a file inside its folder) in the OS file manager.
export async function openInFileManager(path: string): Promise<void> {
    await invoke<void>("open_in_file_manager", { path });
}

// Deletes an entire beatmapset folder inside `libraryRoot`.
export async function deleteBeatmapsetFolder(
    libraryRoot: string,
    mapPath: string,
): Promise<void> {
    await invoke<void>("delete_beatmapset_folder", {
        libraryRoot,
        mapPath,
    });
}

// Deletes a single chart file inside `libraryRoot`: .osu / .qua, or a .sm /
// .ssc that holds only one chart (see core/deleteChart.ts for the others).
export async function deleteOsuFile(
    libraryRoot: string,
    mapPath: string,
): Promise<void> {
    await invoke<void>("delete_osu_file", {
        libraryRoot,
        mapPath,
    });
}

// The .ssc charts the Library hides behind the charts of these .sm files
export async function findSmTwins(smPaths: string[]): Promise<SmTwin[]> {
    if (smPaths.length === 0) return [];
    return invoke<SmTwin[]>("find_sm_twins", { smPaths });
}

// Copies a set, or one chart with its files, into a library. The copy only
// shows up there once it is complete, and never replaces an existing folder.
export async function copyToLibrary(request: {
    sourceMapPath: string;
    libraryRoot: string;
    libraryKind: string;
    pack: string | null;
    // null copies the whole folder of the chart
    chartFolderName: string | null;
    chartBytes: string | null;
    keepOnlineIds: boolean;
}): Promise<CopiedToLibrary> {
    return invoke<CopiedToLibrary>("copy_to_library", { request });
}

export interface ConvertedSet {
    mapPath: string;
    folderName: string;
    // Folder the names of the song folders are relative to
    folderBase: string;
    missingAssets: string[];
}

// A chart converted to another format, with the files it uses, in a new
// folder of a library that reads that format
export async function createConvertedSet(request: {
    sourceMapPath: string;
    libraryRoot: string;
    libraryKind: string;
    folderName: string;
    chartFileName: string;
    chartContent: string;
    assetFiles: string[];
}): Promise<ConvertedSet> {
    return invoke<ConvertedSet>("create_converted_set", { request });
}

export async function listSongPacks(libraryRoot: string): Promise<SongPacks> {
    return invoke<SongPacks>("list_song_packs", { libraryRoot });
}

// Folder a new song of this library goes in
export async function resolveSongDestination(
    library: Pick<LibrarySource, "rootPath" | "kind">,
    pack: string | null,
): Promise<SongDestination> {
    return invoke<SongDestination>("resolve_song_destination", {
        libraryRoot: library.rootPath,
        libraryKind: library.kind,
        pack,
    });
}

// The library seen from the folder its scanner names the songs from: a library
// can be the folder of the game. Never fails, as it is asked for files that are
// already written.
export async function indexedLibrary(
    library: LibrarySource,
): Promise<LibrarySource> {
    try {
        const songs = await resolveSongDestination(library, null);
        return { ...library, rootPath: songs.folderBase };
    } catch {
        return library;
    }
}

// Files of the set no chart uses. Fails, with the reason, when that cannot be
// told for sure.
export async function scanUnusedAssets(
    libraryRoot: string,
    mapPath: string,
): Promise<SetAssetScan> {
    return invoke<SetAssetScan>("scan_unused_assets", { libraryRoot, mapPath });
}

// To the Recycle Bin. The set is checked again first; files in use stay.
export async function trashUnusedAssets(
    libraryRoot: string,
    mapPath: string,
    files: AssetToTrash[],
): Promise<TrashAssetsResult> {
    return invoke<TrashAssetsResult>("trash_unused_assets", {
        libraryRoot,
        mapPath,
        files,
    });
}

export interface ExportPackageResult {
    outputPath: string;
    filesWritten: number;
    missingAssets: string[];
}

export async function exportChartPackage(args: {
    destPath: string;
    sourceDir: string;
    wrapperFolder?: string;
    chartFiles: ConvertedOsuFile[];
    assetFiles: string[];
}): Promise<ExportPackageResult> {
    return invoke<ExportPackageResult>("export_chart_package", {
        destPath: args.destPath,
        sourceDir: args.sourceDir,
        wrapperFolder: args.wrapperFolder ?? null,
        chartFiles: args.chartFiles,
        assetFiles: args.assetFiles,
    });
}

export async function writeExportFile(
    destPath: string,
    content: string,
): Promise<string> {
    return invoke<string>("write_export_file", { destPath, content });
}

export async function readTextTemplate(sourcePath: string): Promise<string> {
    return invoke<string>("read_text_template", { sourcePath });
}

export interface LazerSiblingOsu {
    mapPath: string;
    fileName: string;
}

export interface LazerMapMedia {
    audioPath?: string | null;
    backgroundPath?: string | null;
    videoPath?: string | null;
    fileMap: Record<string, string>;
    siblingOsuFiles: LazerSiblingOsu[];
}

export interface ClonedLazerBeatmapSet {
    folderName: string;
    folderPath: string;
    openedMapPath: string;
    osuPaths: string[];
}

export async function resolveLazerMapMedia(
    mapPath: string,
): Promise<LazerMapMedia> {
    return invoke<LazerMapMedia>("resolve_lazer_map_media", { mapPath });
}

export async function cloneLazerBeatmapset(
    lazerMapPath: string,
    targetLibraryRoot: string,
): Promise<ClonedLazerBeatmapSet> {
    return invoke<ClonedLazerBeatmapSet>("clone_lazer_beatmapset", {
        lazerMapPath,
        targetLibraryRoot,
    });
}

export interface ImportedHitsoundFile {
    relPath: string;
    fullPath: string;
    copied: boolean;
}

export async function importMapHitsounds(
    mapPath: string,
    sourcePaths: string[],
): Promise<ImportedHitsoundFile[]> {
    return invoke<ImportedHitsoundFile[]>("import_map_hitsounds", {
        mapPath,
        sourcePaths,
    });
}

export interface BackupCleanupScan {
    totalMaps: number;
    originalFiles: number;
    originalBytes: number;
    datedFiles: number;
    datedBytes: number;
    removableFiles: number;
    removableBytes: number;
    affectedMaps: number;
}

export interface BackupPurgeResult {
    deletedFiles: number;
    freedBytes: number;
    affectedMaps: number;
    failedFiles: number;
}

export async function scanBackupCleanup(
    cutoffStamp: string | null,
    cutoffEpochMs: number | null,
): Promise<BackupCleanupScan> {
    return invoke<BackupCleanupScan>("scan_backup_cleanup", {
        cutoffStamp,
        cutoffEpochMs,
    });
}

export async function purgeOldBackups(
    cutoffStamp: string | null,
    cutoffEpochMs: number | null,
): Promise<BackupPurgeResult> {
    return invoke<BackupPurgeResult>("purge_old_backups", {
        cutoffStamp,
        cutoffEpochMs,
    });
}

export interface RateAudioJob {
    outputFileName: string;
    rate: number;
    keepPitch: boolean;
}

export interface RateAudioBatchItem {
    rate: number;
    fileName: string;
    outputPath: string;
    reused: boolean;
    error?: string | null;
}

export async function createRateAudiosMp3(args: {
    sourceAudioPath: string;
    destDir: string;
    jobs: RateAudioJob[];
}): Promise<RateAudioBatchItem[]> {
    return invoke<RateAudioBatchItem[]>("create_rate_audios_mp3", {
        sourceAudioPath: args.sourceAudioPath,
        destDir: args.destDir,
        jobs: args.jobs,
    });
}
