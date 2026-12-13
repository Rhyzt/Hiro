// Builds the collab test installer ("Hiro Collab"):
//
//   npm run build:collab
//
// It installs beside the stable Hiro (own name, identifier and data folder),
// so two Hiros can map together on one computer, and never checks for
// updates on startup (VITE_HIRO_COLLAB=1, see src/app/collabBuild.ts; collab
// itself is in every build). No updater key is needed: this build is shared
// by hand, never published as a release.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COLLAB_CONFIG = "src-tauri/tauri.collab.conf.json";

function fail(text) {
    console.error(`\nbuild:collab: ${text}`);
    process.exit(1);
}

const env = { ...process.env, VITE_HIRO_COLLAB: "1" };

console.log("\n== Hiro Collab: building the test installer ==");
// npx is a .cmd on Windows, so it needs a shell; the command has no user input
const result = spawnSync(`npx tauri build --config ${COLLAB_CONFIG}`, [], {
    cwd: ROOT,
    stdio: "inherit",
    env,
    shell: true,
});
if (result.error) fail(`could not run tauri: ${result.error.message}`);
if (result.status !== 0) fail(`tauri build exited with code ${result.status}`);

const bundleDir = join(ROOT, "src-tauri", "target", "release", "bundle", "nsis");
const installers = existsSync(bundleDir)
    ? readdirSync(bundleDir).filter(
          (name) => name.startsWith("Hiro Collab") && name.endsWith("-setup.exe"),
      )
    : [];
if (installers.length === 0) fail(`installer not found in ${bundleDir}`);

console.log("\nCollab test installer ready:");
for (const name of installers) console.log(`  ${join(bundleDir, name)}`);
console.log(
    "\nShare it by hand. It installs as \"Hiro Collab\" beside the stable Hiro.",
);
