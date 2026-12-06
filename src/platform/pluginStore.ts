import { invoke } from "@tauri-apps/api/core";

export interface StoredUserPlugin {
    fileName: string;
    path: string;
    code: string;
    modifiedMs: number;
}

export async function listUserPlugins(): Promise<StoredUserPlugin[]> {
    return invoke<StoredUserPlugin[]>("list_user_plugins");
}

export async function importUserPlugin(
    sourcePath: string,
): Promise<StoredUserPlugin> {
    return invoke<StoredUserPlugin>("import_user_plugin", { sourcePath });
}

export async function deleteUserPlugin(fileName: string): Promise<void> {
    return invoke<void>("delete_user_plugin", { fileName });
}

export async function createSamplePlugin(): Promise<StoredUserPlugin> {
    return invoke<StoredUserPlugin>("create_sample_plugin");
}

export async function openPluginsDir(): Promise<void> {
    return invoke<void>("open_plugins_dir");
}
