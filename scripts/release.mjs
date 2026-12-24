// Builds a Hiro release ready to publish on GitHub Releases:
//
//   npm run release
//   npm run release -- --notes "What changed in this version"
//
// 1. Regenerates THIRD-PARTY-NOTICES.md (scripts/generate-notices.mjs).
// 2. Builds the installer with the updater artifacts: the installer's .sig is
//    signed with the private updater key, read from TAURI_SIGNING_PRIVATE_KEY
//    when set, else from HIRO_UPDATER_KEY, else from
//    %USERPROFILE%\.tauri\hiro-updater.key.
// 3. Writes latest.json, the feed every installed Hiro reads to find updates.
//    Its notes are the summary and the section of this version in
//    src/releaseNotes.md (which the app shows in What's new after updating)
//    unless --notes is given. Hiro 1.0.x shows
//    only their first 280 characters, so they start with a short summary.
// 4. Copies the installer, its .sig and latest.json to release/v<version>/.
//
// Then create a GitHub release with the tag v<version> and upload those three
// files. The plain `npm run tauri build` keeps working without the key.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Node 22.18+ runs these TypeScript files as they are
import { formatDisplayVersion } from "../src/core/appVersion.ts";
import { notesOfVersion } from "../src/core/releaseNotes.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "Rhyzt/Hiro";
const RELEASE_CONFIG = "src-tauri/tauri.release.conf.json";
const DEFAULT_KEY_PATH = join(homedir(), ".tauri", "hiro-updater.key");
const RELEASE_NOTES_PATH = join(ROOT, "src", "releaseNotes.md");

function fail(text) {
    console.error(`\nrelease: ${text}`);
    process.exit(1);
}

function readNotes(argv, version) {
    const idx = argv.indexOf("--notes");
    if (idx === -1) {
        if (!existsSync(RELEASE_NOTES_PATH)) return "";
        const shown = formatDisplayVersion(version);
        const notes = notesOfVersion(readFileSync(RELEASE_NOTES_PATH, "utf8"), shown);
        if (notes === null) {
            fail(`src/releaseNotes.md does not start with a "## New in ${shown}" section`);
        }
        return notes;
    }
    const value = argv[idx + 1];
    if (value === undefined || value.startsWith("--")) fail("--notes needs a text");
    return value;
}

function run(command, args, options = {}) {
    const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit", ...options });
    if (result.error) fail(`could not run ${command}: ${result.error.message}`);
    if (result.status !== 0) fail(`${command} exited with code ${result.status}`);
}

function main() {
    const conf = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
    const version = conf.version;
    const productName = conf.productName;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version)) {
        fail(`tauri.conf.json has no semver version (found ${JSON.stringify(version)})`);
    }
    const notes = readNotes(process.argv.slice(2), version);

    // The private key may be given as its content or as a file path
    const env = { ...process.env };
    if (!env.TAURI_SIGNING_PRIVATE_KEY) {
        const keyPath = env.HIRO_UPDATER_KEY || DEFAULT_KEY_PATH;
        if (!existsSync(keyPath)) {
            fail(
                `updater private key not found at ${keyPath}. Set TAURI_SIGNING_PRIVATE_KEY or HIRO_UPDATER_KEY.`,
            );
        }
        env.TAURI_SIGNING_PRIVATE_KEY = keyPath;
    }
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";

    console.log(`\n== Hiro ${version}: third-party notices ==`);
    run(process.execPath, [join(ROOT, "scripts", "generate-notices.mjs")]);

    console.log(`\n== Hiro ${version}: building the installer ==`);
    // npx is a .cmd on Windows, so it needs a shell; the command has no user input
    run(`npx tauri build --config ${RELEASE_CONFIG}`, [], { env, shell: true });

    const bundleDir = join(ROOT, "src-tauri", "target", "release", "bundle", "nsis");
    const setupName = `${productName}_${version}_x64-setup.exe`;
    const setupPath = join(bundleDir, setupName);
    const sigPath = `${setupPath}.sig`;
    if (!existsSync(setupPath)) fail(`installer not found: ${setupPath}`);
    if (!existsSync(sigPath)) fail(`updater signature not found: ${sigPath}`);

    const tag = `v${version}`;
    const latest = {
        version,
        notes,
        // RFC 3339 without milliseconds
        pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        platforms: {
            "windows-x86_64": {
                signature: readFileSync(sigPath, "utf8").trim(),
                url: `https://github.com/${REPO}/releases/download/${tag}/${setupName}`,
            },
        },
    };

    const outDir = join(ROOT, "release", tag);
    mkdirSync(outDir, { recursive: true });
    copyFileSync(setupPath, join(outDir, setupName));
    copyFileSync(sigPath, join(outDir, `${setupName}.sig`));
    writeFileSync(join(outDir, "latest.json"), `${JSON.stringify(latest, null, 4)}\n`, "utf8");

    console.log(`\nRelease files ready in ${outDir}:`);
    console.log(`  ${setupName}`);
    console.log(`  ${setupName}.sig`);
    console.log("  latest.json");
    console.log(
        `\nPublish: create a GitHub release with the tag ${tag} on https://github.com/${REPO}/releases/new and upload the three files.`,
    );

    sweepOldBuildArtifacts();
}

// Drops build artifacts unused for 14 days from src-tauri/target. Optional:
// a missing cargo-sweep or a failed sweep never fails the release.
function sweepOldBuildArtifacts() {
    console.log("\n== Sweeping build artifacts unused for 14 days ==");
    const result = spawnSync("cargo", ["sweep", "--time", "14", "src-tauri"], {
        cwd: ROOT,
        stdio: "inherit",
    });
    if (result.error || result.status !== 0) {
        console.warn("release: skipped the sweep (install it with `cargo install cargo-sweep`)");
    }
}

main();
