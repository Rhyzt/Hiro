// Release notes: the Markdown of src/releaseNotes.md (bundled, for the
// installed version) or of an update (latest.json), read into blocks the
// What's new window draws. Only what the notes use is understood:
// headings, bullets, paragraphs, **bold** and `code`. Everything is plain
// text; nothing is turned into HTML.

export type NotesInline =
    | { kind: "text"; text: string }
    | { kind: "bold"; text: string }
    | { kind: "code"; text: string };

export type NotesBlock =
    | { kind: "heading"; level: number; inlines: NotesInline[] }
    | { kind: "paragraph"; inlines: NotesInline[] }
    | { kind: "list"; items: NotesInline[][] };

// **bold** and `code` inside one line; unmatched markers stay as text
export function parseNotesInline(text: string): NotesInline[] {
    const out: NotesInline[] = [];
    const pattern = /\*\*([^*]+)\*\*|`([^`]+)`/g;
    let last = 0;
    for (const match of text.matchAll(pattern)) {
        const at = match.index ?? 0;
        if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
        if (match[1] !== undefined) out.push({ kind: "bold", text: match[1] });
        else out.push({ kind: "code", text: match[2] });
        last = at + match[0].length;
    }
    if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
    return out;
}

// Blocks of the notes: a heading per "#" line, one list per run of bullet
// lines (a line that does not start a block continues the bullet before
// it), and one paragraph per run of other lines
export function parseReleaseNotes(markdown: string): NotesBlock[] {
    const blocks: NotesBlock[] = [];
    let paragraph: string[] = [];
    let list: string[] | null = null;

    const flushParagraph = () => {
        if (paragraph.length === 0) return;
        blocks.push({
            kind: "paragraph",
            inlines: parseNotesInline(paragraph.join(" ")),
        });
        paragraph = [];
    };
    const flushList = () => {
        if (list === null) return;
        blocks.push({ kind: "list", items: list.map(parseNotesInline) });
        list = null;
    };

    for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
        const line = raw.trim();
        if (line === "") {
            flushParagraph();
            flushList();
            continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
            flushParagraph();
            flushList();
            blocks.push({
                kind: "heading",
                level: heading[1].length,
                inlines: parseNotesInline(heading[2]),
            });
            continue;
        }
        const bullet = /^[-*+]\s+(.*)$/.exec(line);
        if (bullet) {
            flushParagraph();
            (list ??= []).push(bullet[1]);
            continue;
        }
        if (list !== null && list.length > 0) {
            list[list.length - 1] += ` ${line}`;
            continue;
        }
        paragraph.push(line);
    }
    flushParagraph();
    flushList();
    return blocks;
}

// The first paragraph of the notes (their summary), or null
export function releaseNotesSummary(markdown: string): string | null {
    const first = parseReleaseNotes(markdown)[0];
    if (first?.kind !== "paragraph") return null;
    return first.inlines.map((i) => i.text).join("");
}

// What's new opens by itself on the first start of a version: when the
// version changed since the last start, or on the first start after an
// update from a Hiro that did not remember it (1.0.x), told apart from a new
// install by its saved settings. A new install only remembers the version.
export function shouldShowWhatsNew(options: {
    lastSeenVersion: string | null;
    currentVersion: string;
    hadSettings: boolean;
}): boolean {
    const { lastSeenVersion, currentVersion, hadSettings } = options;
    if (lastSeenVersion === null) return hadSettings;
    return lastSeenVersion !== currentVersion;
}
