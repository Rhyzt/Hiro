import { describe, expect, it } from "vitest";
import {
    buildFeedbackIssueUrl,
    describeUserAgent,
    FEEDBACK_NEW_ISSUE_URL,
    formatFeedbackSystemInfo,
    MAX_FEEDBACK_URL_LENGTH,
} from "./feedback";

const WEBVIEW_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70";

describe("feedback issue link", () => {
    it("prefills the issue form fields", () => {
        const url = new URL(
            buildFeedbackIssueUrl({
                kind: "bug",
                title: "  Pause   shows a menu ",
                fields: { "what-happened": "It breaks", steps: "", expected: "x" },
                systemInfo: "Hiro: v1.01",
            }),
        );
        expect(`${url.origin}${url.pathname}`).toBe(FEEDBACK_NEW_ISSUE_URL);
        expect(url.searchParams.get("template")).toBe("bug_report.yml");
        expect(url.searchParams.get("title")).toBe("Pause shows a menu");
        expect(url.searchParams.get("what-happened")).toBe("It breaks");
        // Empty fields are left out
        expect(url.searchParams.has("steps")).toBe(false);
        expect(url.searchParams.get("system")).toBe("Hiro: v1.01");
    });

    it("uses the feature form and can leave the system info out", () => {
        const url = new URL(
            buildFeedbackIssueUrl({
                kind: "feature",
                title: "Swap panes",
                fields: { problem: "p", proposal: "q" },
                systemInfo: null,
            }),
        );
        expect(url.searchParams.get("template")).toBe("feature_request.yml");
        expect(url.searchParams.has("system")).toBe(false);
    });

    it("cuts the longest text so the link always fits", () => {
        const url = buildFeedbackIssueUrl({
            kind: "bug",
            title: "Long",
            fields: { "what-happened": "é/".repeat(10000), steps: "short" },
            systemInfo: "info",
        });
        expect(url.length).toBeLessThanOrEqual(MAX_FEEDBACK_URL_LENGTH);
        const params = new URL(url).searchParams;
        expect(params.get("what-happened")).toContain("cut to fit");
        expect(params.get("steps")).toBe("short");
    });
});

describe("feedback system info", () => {
    it("reads the OS and the WebView2 version from the user agent", () => {
        expect(describeUserAgent(WEBVIEW_UA)).toEqual({
            os: "Windows (NT 10.0)",
            webView: "131.0.2903.70",
        });
        expect(describeUserAgent("something")).toEqual({
            os: "Unknown",
            webView: null,
        });
    });

    it("lists the version, OS, screen and map format, nothing else", () => {
        expect(
            formatFeedbackSystemInfo({
                appVersion: "1.01",
                os: "Windows (NT 10.0)",
                webView: "131.0",
                screen: "Editor",
                chartFormat: "osu",
                keyCount: 7,
            }),
        ).toBe(
            "Hiro: v1.01\nOS: Windows (NT 10.0)\nWebView2: 131.0\nScreen: Editor\nMap: osu · 7K",
        );
    });
});
