// Files of a set none of its charts use, as listed by set_assets.rs

export interface UnusedAsset {
    relPath: string;
    size: number;
    modifiedMs: number;
    // Why the file may still be needed; null when nothing points to it
    doubt: string | null;
}

export interface SetAssetScan {
    folderPath: string;
    totalFiles: number;
    unused: UnusedAsset[];
}

export interface AssetToTrash {
    relPath: string;
    size: number;
    modifiedMs: number;
    // The user chose it knowing it may still be needed
    doubtful: boolean;
}

export interface TrashAssetsResult {
    removed: string[];
    kept: { relPath: string; reason: string }[];
}

// Only files nothing points to start checked
export function initialAssetSelection(
    unused: readonly UnusedAsset[],
): Set<string> {
    return new Set(
        unused.filter((f) => f.doubt === null).map((f) => f.relPath),
    );
}

export function assetsToTrash(
    unused: readonly UnusedAsset[],
    selected: ReadonlySet<string>,
): AssetToTrash[] {
    return unused
        .filter((f) => selected.has(f.relPath))
        .map((f) => ({
            relPath: f.relPath,
            size: f.size,
            modifiedMs: f.modifiedMs,
            doubtful: f.doubt !== null,
        }));
}

export function totalAssetBytes(files: readonly { size: number }[]): number {
    return files.reduce((sum, f) => sum + f.size, 0);
}
