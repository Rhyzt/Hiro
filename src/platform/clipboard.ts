// Writes text to the system clipboard; false when the WebView refuses
export async function writeClipboardText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

// Reads text from the system clipboard; null when the WebView refuses
export async function readClipboardText(): Promise<string | null> {
    try {
        return await navigator.clipboard.readText();
    } catch {
        return null;
    }
}
