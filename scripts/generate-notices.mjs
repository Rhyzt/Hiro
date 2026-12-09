// Generates THIRD-PARTY-NOTICES.md: the license texts of every third-party
// component that ends up inside Hiro's installer.
//
//   npm run notices
//
// Run it again after adding, removing or updating a dependency.
//
// What is covered:
// - Rust crates linked into hiro.exe: the normal (non-build, non-dev)
//   dependency graph for x86_64-pc-windows-msvc. Proc-macro crates only run
//   at compile time and are skipped, together with their own dependencies.
// - JavaScript packages bundled into the frontend: the production entries of
//   package-lock.json, plus the build tools whose small runtime helpers are
//   emitted into the bundle (see BUNDLED_BUILD_TOOLS).
// - Code ported into Hiro's own source tree (see PORTED_SOURCES).
//
// License texts are read from each package's own files. For a dual-licensed
// package ("MIT OR Apache-2.0") one option is picked, preferring one whose
// text the package actually ships. Identical texts are printed once.
// No dependencies: only Node built-ins and the cargo CLI.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, "THIRD-PARTY-NOTICES.md");
const CARGO_MANIFEST = join(ROOT, "src-tauri", "Cargo.toml");
// Hiro only ships for 64-bit Windows
const CARGO_TARGET = "x86_64-pc-windows-msvc";
const REPO_URL = "https://github.com/Rhyzt/Hiro";

// Extra files to print for a package, relative to its folder
const EXTRA_FILES = {
    // The LAME sources the crate compiles carry their own license (LGPL v2)
    "mp3lame-sys": ["lame-3.100/COPYING"],
};

// Dev dependencies whose runtime helpers are emitted into the frontend bundle
const BUNDLED_BUILD_TOOLS = ["vite", "rolldown"];

const MIT_PERMISSION = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`;

// Code ported into Hiro's source tree (not a package, so listed by hand).
// MIT texts are copied verbatim from the upstream repositories.
const PORTED_SOURCES = [
    {
        name: "osu! (ppy/osu) — osu!mania difficulty",
        version: "20241007",
        license: "MIT",
        source: "https://github.com/ppy/osu",
        usedIn: "src/core/plugins/builtin/difficulty/osuMania.ts",
        texts: [`Copyright (c) 2025 ppy Pty Ltd <contact@ppy.sh>.\n\n${MIT_PERMISSION}`],
    },
    {
        name: "Quaver.API — difficulty processor",
        version: "0.0.5",
        license: "MPL-2.0",
        source: "https://github.com/Quaver/Quaver.API",
        usedIn: "src/core/plugins/builtin/difficulty/quaver.ts",
        // Filled in with the canonical MPL-2.0 text found among the crates
        texts: null,
    },
    {
        name: "Etterna — MinaCalc (C++, built by minacalc-sys)",
        version: "527",
        license: "MIT",
        source: "https://github.com/etternagame/etterna",
        usedIn: "minacalc-sys / minacalc-rs crates",
        texts: [`Copyright (c) 2016-2023 Etterna <etternadev@gmail.com>.\n\n${MIT_PERMISSION}`],
    },
];

// Preference when a package offers a choice of licenses
const LICENSE_PREFERENCE = [
    "MIT",
    "MIT-0",
    "Apache-2.0",
    "BSD-3-Clause",
    "BSD-2-Clause",
    "ISC",
    "0BSD",
    "Zlib",
    "Unlicense",
    "CC0-1.0",
    "BSL-1.0",
    "Unicode-3.0",
    "Unicode-DFS-2016",
    "MPL-2.0",
];

// SPDX id -> the family detected by sniffing a license file
function licenseFamily(id) {
    const base = id.replace(/\s+WITH\s+.*$/i, "").trim();
    if (base === "MIT" || base === "MIT-0") return "MIT";
    if (base.startsWith("Apache-")) return "Apache-2.0";
    if (base.startsWith("BSD-")) return "BSD";
    if (base === "ISC" || base === "0BSD") return "ISC";
    if (base === "Zlib") return "Zlib";
    if (base === "Unlicense") return "Unlicense";
    if (base === "MPL-2.0") return "MPL-2.0";
    if (base.startsWith("LGPL-")) return "LGPL";
    if (base.startsWith("GPL-")) return "GPL";
    if (base.startsWith("Unicode-")) return "Unicode";
    if (base === "BSL-1.0") return "BSL-1.0";
    if (base === "CC0-1.0") return "CC0";
    return base;
}

function sniffLicense(text) {
    if (/Apache License,?\s+Version 2\.0/i.test(text) && /TERMS AND CONDITIONS/i.test(text)) {
        return "Apache-2.0";
    }
    if (/Mozilla Public License,?\s+[Vv]ersion 2\.0/.test(text)) return "MPL-2.0";
    if (/GNU (LESSER|LIBRARY) GENERAL PUBLIC LICENSE/.test(text)) return "LGPL";
    if (/GNU GENERAL PUBLIC LICENSE/.test(text)) return "GPL";
    if (/free and unencumbered software released into the public domain/i.test(text)) {
        return "Unlicense";
    }
    if (/Boost Software License/i.test(text)) return "BSL-1.0";
    if (/UNICODE LICENSE|Unicode, Inc\.|UNICODE, INC\./i.test(text)) return "Unicode";
    if (/Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(text)) {
        return "MIT";
    }
    if (/Redistribution and use in source and binary forms/i.test(text)) return "BSD";
    if (/Permission to use, copy, modify, and\/or distribute this software for any/i.test(text)) {
        return "ISC";
    }
    if (/provided ['‘]as-is['’], without any express or implied/i.test(text)) return "Zlib";
    if (/CC0 1\.0|Creative Commons Legal Code/i.test(text)) return "CC0";
    return "unknown";
}

// --- SPDX expression parsing ("MIT OR Apache-2.0", "(A OR B) AND C") ---

function tokenize(expr) {
    return expr
        .replace(/\//g, " OR ")
        .replace(/\(/g, " ( ")
        .replace(/\)/g, " ) ")
        .split(/\s+/)
        .filter(Boolean);
}

function parseExpression(expr) {
    const tokens = tokenize(expr);
    let pos = 0;
    function parseOr() {
        const items = [parseAnd()];
        while (tokens[pos]?.toUpperCase() === "OR") {
            pos++;
            items.push(parseAnd());
        }
        return items.length === 1 ? items[0] : { op: "OR", items };
    }
    function parseAnd() {
        const items = [parseAtom()];
        while (tokens[pos]?.toUpperCase() === "AND") {
            pos++;
            items.push(parseAtom());
        }
        return items.length === 1 ? items[0] : { op: "AND", items };
    }
    function parseAtom() {
        if (tokens[pos] === "(") {
            pos++;
            const inner = parseOr();
            if (tokens[pos] === ")") pos++;
            return inner;
        }
        let id = tokens[pos++] ?? "UNKNOWN";
        if (tokens[pos]?.toUpperCase() === "WITH") {
            id += ` WITH ${tokens[pos + 1] ?? ""}`;
            pos += 2;
        }
        return { op: "ID", id };
    }
    return parseOr();
}

function preferenceRank(id) {
    const base = id.replace(/\s+WITH\s+.*$/i, "").trim();
    const idx = LICENSE_PREFERENCE.indexOf(base);
    return idx === -1 ? LICENSE_PREFERENCE.length : idx;
}

// Picks the SPDX ids to honour: every AND branch, one option per OR.
// An option whose texts the package ships wins over a preferred one it lacks.
function chooseLicenses(node, availableFamilies) {
    if (node.op === "ID") return [node.id];
    if (node.op === "AND") {
        return node.items.flatMap((item) => chooseLicenses(item, availableFamilies));
    }
    const options = node.items.map((item) => chooseLicenses(item, availableFamilies));
    const score = (ids) => Math.max(...ids.map(preferenceRank));
    const covered = (ids) => ids.every((id) => availableFamilies.has(licenseFamily(id)));
    const sorted = [...options].sort((a, b) => score(a) - score(b));
    return sorted.find(covered) ?? sorted[0];
}

// --- License files ---

const LICENSE_FILE_RE = /^(licen[cs]e|copying|copyright|notice|unlicense)([-_. ].*)?$/i;
const ALWAYS_KEEP_RE = /^(notice|copyright)/i;

function normalizeText(text) {
    return text
        .replace(/^﻿/, "")
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => line.replace(/\s+$/, ""))
        .join("\n")
        .trim();
}

function readLicenseFiles(dir) {
    if (!dir || !existsSync(dir)) return [];
    const files = [];
    const scan = (folder, prefix) => {
        for (const name of readdirSync(folder).sort()) {
            const full = join(folder, name);
            if (!statSync(full).isFile() || !LICENSE_FILE_RE.test(name)) continue;
            const text = normalizeText(readFileSync(full, "utf8"));
            if (text) files.push({ name: prefix + name, text, family: sniffLicense(text) });
        }
    };
    scan(dir, "");
    // REUSE layout: LICENSES/MIT.txt
    const reuse = join(dir, "LICENSES");
    if (existsSync(reuse) && statSync(reuse).isDirectory()) {
        for (const name of readdirSync(reuse).sort()) {
            const full = join(reuse, name);
            if (!statSync(full).isFile()) continue;
            const text = normalizeText(readFileSync(full, "utf8"));
            if (text) files.push({ name: `LICENSES/${name}`, text, family: sniffLicense(text) });
        }
    }
    return files;
}

// --- Collecting packages ---

function collectRustCrates() {
    const raw = execFileSync(
        "cargo",
        [
            "metadata",
            "--format-version",
            "1",
            "--locked",
            "--manifest-path",
            CARGO_MANIFEST,
            "--filter-platform",
            CARGO_TARGET,
        ],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 },
    );
    const meta = JSON.parse(raw);
    const byId = new Map(meta.packages.map((p) => [p.id, p]));
    const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
    const rootId = meta.resolve.root;
    const isProcMacro = (pkg) =>
        pkg.targets.length > 0 && pkg.targets.every((t) => t.kind.includes("proc-macro"));

    const seen = new Set([rootId]);
    const queue = [rootId];
    const linked = [];
    while (queue.length > 0) {
        const node = nodes.get(queue.shift());
        if (!node) continue;
        for (const dep of node.deps) {
            const normal = dep.dep_kinds.some((k) => k.kind === null);
            if (!normal || seen.has(dep.pkg)) continue;
            seen.add(dep.pkg);
            const pkg = byId.get(dep.pkg);
            if (!pkg || isProcMacro(pkg)) continue;
            linked.push(pkg);
            queue.push(dep.pkg);
        }
    }

    const crates = linked.map((pkg) => ({
        kind: "crate",
        name: pkg.name,
        version: pkg.version,
        license: pkg.license ?? "",
        source: pkg.repository ?? `https://crates.io/crates/${pkg.name}`,
        authors: pkg.authors ?? [],
        dir: dirname(pkg.manifest_path),
    }));
    // Every resolved package (build tools too) can supply a canonical text
    // for licenses whose wording has no copyright line (Apache, MPL, LGPL)
    const pool = meta.packages.map((pkg) => dirname(pkg.manifest_path));
    return { crates, pool };
}

function normalizeRepoUrl(repository) {
    const url = typeof repository === "string" ? repository : repository?.url;
    if (!url) return null;
    return url
        .replace(/^git\+/, "")
        .replace(/^git:\/\//, "https://")
        .replace(/\.git$/, "")
        .replace(/^github:/, "https://github.com/");
}

function collectNpmPackages() {
    const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
    const entries = Object.entries(lock.packages ?? {}).filter(([key, value]) => {
        if (!key || value.link) return false;
        const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
        const bundledTool = key === `node_modules/${name}` && BUNDLED_BUILD_TOOLS.includes(name);
        return bundledTool || (!value.dev && !value.devOptional);
    });
    for (const tool of BUNDLED_BUILD_TOOLS) {
        if (!lock.packages?.[`node_modules/${tool}`]) {
            console.warn(`warning: ${tool} is not in package-lock.json`);
        }
    }
    return entries.map(([key, value]) => {
        const dir = join(ROOT, key);
        const manifestPath = join(dir, "package.json");
        const manifest = existsSync(manifestPath)
            ? JSON.parse(readFileSync(manifestPath, "utf8"))
            : {};
        const name = manifest.name ?? key.slice(key.lastIndexOf("node_modules/") + 13);
        const author = manifest.author;
        const authors = author
            ? [typeof author === "string" ? author : author.name].filter(Boolean)
            : [];
        return {
            kind: "npm",
            name,
            version: manifest.version ?? value.version ?? "",
            license: manifest.license ?? value.license ?? "",
            source:
                normalizeRepoUrl(manifest.repository) ?? `https://www.npmjs.com/package/${name}`,
            authors,
            dir,
        };
    });
}

// --- Resolving texts ---

function buildCanonicalPool(dirs) {
    const canonical = new Map();
    const wanted = new Set(["Apache-2.0", "MPL-2.0", "LGPL", "GPL", "BSL-1.0", "CC0", "Unlicense"]);
    for (const dir of [...new Set(dirs)].sort()) {
        for (const file of readLicenseFiles(dir)) {
            if (wanted.has(file.family) && !canonical.has(file.family)) {
                canonical.set(file.family, file.text);
            }
        }
        if (canonical.size === wanted.size) break;
    }
    return canonical;
}

function resolveTexts(pkg, canonical, warnings) {
    const files = readLicenseFiles(pkg.dir);
    for (const rel of EXTRA_FILES[pkg.name] ?? []) {
        const full = join(pkg.dir, rel);
        if (existsSync(full)) {
            const text = normalizeText(readFileSync(full, "utf8"));
            files.push({ name: rel, text, family: sniffLicense(text) });
        } else {
            warnings.push(`${pkg.name}: extra file ${rel} not found`);
        }
    }
    const available = new Set(files.map((f) => f.family));
    const chosen = pkg.license ? chooseLicenses(parseExpression(pkg.license), available) : [];

    const texts = [];
    const notes = [];
    const pushText = (text) => {
        if (!texts.includes(text)) texts.push(text);
    };
    for (const id of chosen) {
        const family = licenseFamily(id);
        const matching = files.filter((f) => f.family === family);
        if (matching.length > 0) {
            for (const f of matching) pushText(f.text);
            continue;
        }
        if (family === "MIT") {
            const holders = pkg.authors.length > 0 ? pkg.authors.join(", ") : `the ${pkg.name} authors`;
            pushText(`Copyright (c) ${holders}\n\n${MIT_PERMISSION}`);
            notes.push("The package ships no license file; MIT text reproduced with its listed authors.");
        } else if (canonical.has(family)) {
            pushText(canonical.get(family));
            const by = pkg.authors.length > 0 ? ` Authors: ${pkg.authors.join(", ")}.` : "";
            notes.push(`The package ships no license file; standard ${id} text reproduced.${by}`);
        } else {
            notes.push(
                `The package ships no ${id} text. Full text: https://spdx.org/licenses/${id.replace(/\s+WITH\s+.*$/i, "")}.html`,
            );
            warnings.push(`${pkg.name} ${pkg.version}: no text for ${id}`);
        }
    }
    if (chosen.length === 0) {
        if (files.length > 0) {
            for (const f of files) pushText(f.text);
        } else {
            warnings.push(`${pkg.name} ${pkg.version}: no license declared and no license file`);
        }
    }
    // Attribution files (NOTICE, COPYRIGHT) are always kept
    for (const f of files) {
        if (ALWAYS_KEEP_RE.test(f.name.replace(/^LICENSES\//, ""))) pushText(f.text);
    }
    for (const rel of EXTRA_FILES[pkg.name] ?? []) {
        const extra = files.find((f) => f.name === rel);
        if (extra) pushText(extra.text);
    }
    return { texts, notes, chosen };
}

// --- Output ---

const HEADER = `# Third-party notices

Hiro is © 2026 rhyzt and released under the MIT License (see \`LICENSE\`).
Its source code is available at ${REPO_URL}.

Hiro includes the third-party components listed below. Each one remains under
its own license; the license texts are reproduced at the end of this file.

> This file is generated by \`scripts/generate-notices.mjs\` (\`npm run notices\`).
> Edit the script, not this file.

## Notable components

### LAME (MP3 encoder)

Hiro uses LAME 3.100 (https://lame.sourceforge.io, formerly www.mp3dev.org) to
encode rate-changed MP3 files. LAME is licensed under the GNU Library General
Public License, version 2 or (at your option) any later version. It is compiled
and linked statically into \`hiro.exe\` through the \`mp3lame-sys\` crate
(LGPL-3.0). Hiro does not modify LAME.

To use Hiro with a modified version of LAME, get Hiro's complete source code
from ${REPO_URL}, replace the LAME sources used by \`mp3lame-sys\`, and rebuild
with \`npm run tauri build\` (see the README for build requirements).

### Symphonia (audio decoding)

Symphonia (https://github.com/pdeljanov/Symphonia) is licensed under the
Mozilla Public License 2.0. Hiro uses it unmodified; the Source Code Form of
every Symphonia crate listed below is available from that repository and from
crates.io.

### Quaver difficulty algorithm

\`src/core/plugins/builtin/difficulty/quaver.ts\` is a port of Quaver.API's
difficulty processor (https://github.com/Quaver/Quaver.API) and stays under the
Mozilla Public License 2.0, not under Hiro's MIT License. Its Source Code Form
is that file in Hiro's repository (${REPO_URL}).

### osu!mania difficulty algorithm

\`src/core/plugins/builtin/difficulty/osuMania.ts\` is a port of osu!'s
osu!mania difficulty calculator (https://github.com/ppy/osu), MIT License,
Copyright (c) ppy Pty Ltd.

### MinaCalc (Etterna)

The Etterna difficulty calculator is MinaCalc (https://github.com/etternagame/etterna,
MIT License, Copyright (c) Etterna), built through the \`minacalc-rs\` and
\`minacalc-sys\` crates (https://github.com/Glubus/minacalc-rs, MIT License).

### SQLite

SQLite (https://sqlite.org) is compiled in through \`libsqlite3-sys\` and is in
the public domain.

### Sunny's Star Rating (Star-Rating-Rebirth)

\`src/core/plugins/builtin/difficulty/sunny.ts\` is a port of [Crz]sunnyxxy's
Star-Rating-Rebirth (https://github.com/sunnyxxy/Star-Rating-Rebirth). The
original repository does not include a license, so this file is **not covered
by Hiro's MIT License** and Hiro grants no license to it. All credit for the
algorithm belongs to its author.
`;

function escapeCell(text) {
    return String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function table(rows) {
    const lines = ["| Name | Version | License | Source |", "| --- | --- | --- | --- |"];
    for (const row of rows) {
        lines.push(
            `| ${escapeCell(row.name)} | ${escapeCell(row.version)} | ${escapeCell(row.license || "—")} | ${escapeCell(row.source)} |`,
        );
    }
    return lines.join("\n");
}

function fence(text) {
    // Longer than any backtick run inside the text
    const longest = Math.max(3, ...(text.match(/`+/g) ?? []).map((m) => m.length));
    const marks = "`".repeat(longest + 1);
    return `${marks}text\n${text}\n${marks}`;
}

function main() {
    const warnings = [];
    const { crates, pool } = collectRustCrates();
    const npm = collectNpmPackages();
    const canonical = buildCanonicalPool(pool);
    if (!canonical.has("MPL-2.0")) warnings.push("no canonical MPL-2.0 text found");

    const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
    crates.sort(byName);
    npm.sort(byName);

    // Text -> components using it, in first-seen order
    const groups = new Map();
    const addToGroup = (text, label) => {
        if (!groups.has(text)) groups.set(text, []);
        groups.get(text).push(label);
    };

    const ported = PORTED_SOURCES.map((p) => ({
        ...p,
        texts: p.texts ?? (canonical.has("MPL-2.0") ? [canonical.get("MPL-2.0")] : []),
    }));
    const noteLines = [];
    for (const p of ported) {
        for (const text of p.texts) addToGroup(text, `${p.name} (${p.usedIn})`);
    }
    for (const pkg of [...crates, ...npm]) {
        const { texts, notes } = resolveTexts(pkg, canonical, warnings);
        const label = `${pkg.name} ${pkg.version}`;
        for (const text of texts) addToGroup(text, label);
        for (const note of notes) noteLines.push(`- **${label}**: ${note}`);
    }

    const parts = [HEADER];
    parts.push(`## Ported source code (${ported.length})\n`);
    parts.push(
        table(ported.map((p) => ({ name: `${p.name} → ${p.usedIn}`, version: p.version, license: p.license, source: p.source }))),
    );
    parts.push(`\n## Rust crates linked into hiro.exe (${crates.length})\n`);
    parts.push(table(crates));
    parts.push(`\n## JavaScript packages bundled into the frontend (${npm.length})\n`);
    parts.push(table(npm));
    if (noteLines.length > 0) {
        parts.push("\n## Notes\n");
        parts.push(noteLines.join("\n"));
    }
    parts.push(`\n## License texts (${groups.size})\n`);
    let index = 1;
    for (const [text, labels] of groups) {
        parts.push(`### ${index}. Used by: ${labels.join(", ")}\n`);
        parts.push(`${fence(text)}\n`);
        index++;
    }

    writeFileSync(OUTPUT, `${parts.join("\n").trimEnd()}\n`, "utf8");
    console.log(
        `Wrote ${OUTPUT}: ${ported.length} ported sources, ${crates.length} crates, ${npm.length} npm packages, ${groups.size} distinct license texts.`,
    );
    for (const w of warnings) console.warn(`warning: ${w}`);
}

main();
