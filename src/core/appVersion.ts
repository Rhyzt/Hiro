// Hiro's build files keep a semver version (A.B.C: Cargo, Tauri and the
// installer require it), but the UI shows it as A.BC: minor and patch are
// joined, and a zero patch is dropped.
//   1.0.0 -> "1.0"   1.0.5 -> "1.05"   1.2.3 -> "1.23"   1.2.0 -> "1.2"
// A pre-release / build suffix is kept as is (1.1.0-beta.1 -> "1.1-beta.1").
// Anything that is not semver is returned unchanged.
export function formatDisplayVersion(semver: string): string {
    const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(semver.trim());
    if (!match) return semver;
    const [, major, minor, patch, suffix] = match;
    const tail = Number(patch) === 0 ? "" : patch;
    return `${major}.${minor}${tail}${suffix}`;
}
