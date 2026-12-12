// Bug reports and feature requests: Hiro opens a prefilled GitHub issue
// form (.github/ISSUE_TEMPLATE) in the browser, where the user reviews it,
// adds screenshots and submits it. Nothing is sent from Hiro itself.

export const FEEDBACK_REPO_URL = "https://github.com/Rhyzt/Hiro";
export const FEEDBACK_NEW_ISSUE_URL = `${FEEDBACK_REPO_URL}/issues/new`;

export type FeedbackKind = "bug" | "feature";

// Issue form file and the ids of its fields (see .github/ISSUE_TEMPLATE)
export const FEEDBACK_TEMPLATES: Record<FeedbackKind, string> = {
    bug: "bug_report.yml",
    feature: "feature_request.yml",
};

export interface FeedbackDraft {
    kind: FeedbackKind;
    title: string;
    // Bug: what happened / steps / expected. Feature: problem / proposal.
    fields: Record<string, string>;
    // Pasted into the "system" field (null leaves it empty)
    systemInfo: string | null;
}

// What Hiro may add about the user's setup. Never paths, file or map names.
export interface FeedbackSystemInfo {
    appVersion: string | null;
    os: string;
    webView: string | null;
    screen: string;
    chartFormat: string | null;
    keyCount: number | null;
}

// GitHub rejects very long URLs; prefilled text is cut to stay under this
export const MAX_FEEDBACK_URL_LENGTH = 7000;
const MAX_TITLE_CHARS = 120;
const TRUNCATED_NOTE = "\n\n[…cut to fit the link: add the rest on GitHub]";

export function formatFeedbackSystemInfo(info: FeedbackSystemInfo): string {
    const lines = [
        `Hiro: ${info.appVersion ? `v${info.appVersion}` : "unknown"}`,
        `OS: ${info.os}`,
    ];
    if (info.webView) lines.push(`WebView2: ${info.webView}`);
    lines.push(`Screen: ${info.screen}`);
    if (info.chartFormat) {
        lines.push(
            `Map: ${info.chartFormat}${info.keyCount ? ` · ${info.keyCount}K` : ""}`,
        );
    }
    return lines.join("\n");
}

// OS and WebView2 version from the user agent (Windows only tells "10.0"
// for both Windows 10 and 11)
export function describeUserAgent(userAgent: string): {
    os: string;
    webView: string | null;
} {
    const windows = /Windows NT ([\d.]+)/.exec(userAgent);
    const os = windows
        ? `Windows (NT ${windows[1]})`
        : /Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "Unknown";
    const edge = /Edg\/([\d.]+)/.exec(userAgent);
    return { os, webView: edge ? edge[1] : null };
}

function cleanTitle(title: string): string {
    const flat = title.replace(/\s+/g, " ").trim();
    return flat.length > MAX_TITLE_CHARS
        ? `${flat.slice(0, MAX_TITLE_CHARS - 1)}…`
        : flat;
}

function buildUrl(
    kind: FeedbackKind,
    title: string,
    fields: readonly [string, string][],
): string {
    const params = new URLSearchParams();
    params.set("template", FEEDBACK_TEMPLATES[kind]);
    if (title !== "") params.set("title", title);
    for (const [id, value] of fields) {
        if (value.trim() !== "") params.set(id, value.trim());
    }
    return `${FEEDBACK_NEW_ISSUE_URL}?${params.toString()}`;
}

// The prefilled issue form link. When the text does not fit, the longest
// field is cut first (and says so), so the link always opens.
export function buildFeedbackIssueUrl(draft: FeedbackDraft): string {
    const title = cleanTitle(draft.title);
    const fields: [string, string][] = Object.entries(draft.fields).map(
        ([id, value]) => [id, value],
    );
    if (draft.systemInfo !== null) fields.push(["system", draft.systemInfo]);

    let url = buildUrl(draft.kind, title, fields);
    for (
        let guard = 0;
        url.length > MAX_FEEDBACK_URL_LENGTH && fields.length > 0 && guard < 50;
        guard++
    ) {
        let longest = 0;
        for (let i = 1; i < fields.length; i++) {
            if (fields[i][1].length > fields[longest][1].length) longest = i;
        }
        const [id, value] = fields[longest];
        const base = value.endsWith(TRUNCATED_NOTE)
            ? value.slice(0, -TRUNCATED_NOTE.length)
            : value;
        if (base.length === 0) break;
        // Encoded text can be up to ~3x longer: cut by the excess, at least
        // a tenth each round
        const excess = url.length - MAX_FEEDBACK_URL_LENGTH;
        const cut = Math.max(Math.ceil(excess / 3), Math.ceil(base.length / 10));
        const kept = base.slice(0, Math.max(0, base.length - cut));
        fields[longest] = [id, `${kept}${TRUNCATED_NOTE}`];
        url = buildUrl(draft.kind, title, fields);
    }
    return url;
}
