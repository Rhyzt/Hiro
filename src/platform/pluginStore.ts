import { invoke } from "@tauri-apps/api/core";
import { hashPluginCode } from "../core/plugins/trust";

export interface StoredUserPlugin {
    fileName: string;
    path: string;
    code: string;
    modifiedMs: number;
    // SHA-256 of `code`: what the user's approval is tied to
    codeHash: string;
}

type RawStoredUserPlugin = Omit<StoredUserPlugin, "codeHash">;

async function withHash(raw: RawStoredUserPlugin): Promise<StoredUserPlugin> {
    return { ...raw, codeHash: await hashPluginCode(raw.code) };
}

export async function listUserPlugins(): Promise<StoredUserPlugin[]> {
    const raw = await invoke<RawStoredUserPlugin[]>("list_user_plugins");
    return Promise.all(raw.map(withHash));
}

export async function importUserPlugin(
    sourcePath: string,
): Promise<StoredUserPlugin> {
    return withHash(
        await invoke<RawStoredUserPlugin>("import_user_plugin", { sourcePath }),
    );
}

export async function deleteUserPlugin(fileName: string): Promise<void> {
    return invoke<void>("delete_user_plugin", { fileName });
}

export type SamplePluginKind = "analysis" | "showcase";

export async function createSamplePlugin(
    kind: SamplePluginKind,
): Promise<StoredUserPlugin> {
    return withHash(
        await invoke<RawStoredUserPlugin>("create_sample_plugin", {
            showcase: kind === "showcase",
        }),
    );
}

export async function openPluginsDir(): Promise<void> {
    return invoke<void>("open_plugins_dir");
}
