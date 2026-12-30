// Test-suite settings isolation.
//
// The native settings singleton (magerie.settings) persists every
// mutating call straight to ~/.magerie/settings.json — the user's REAL
// settings file. Several suites call saveSettings(getDefaultSettings())
// as cleanup, so before this module existed, every full test run
// silently clobbered the user's file with defaults (wiping
// mcpServerEnabled, recentDocuments, theme tweaks, ...). The #531
// zero-config MCP toggle "turning itself off" was this.
//
// Loading this module — which happens when the framework entry point
// loads, before any test module — points the singleton at a per-run
// scratch file in tempDir, so nothing a test does can reach the
// production file.
//
// Tests that manage their own scratch path (native-settings.test) must
// restore to TEST_SETTINGS_PATH when done, never to "" (the native default
// path: under --test a file in the run's own temp folder, but not the scratch
// file the other suites use). The runner checks after every top-level suite, in every
// shard, that the store is back on TEST_SETTINGS_PATH: it fails the run,
// naming the suite that left it elsewhere, and re-points it (#822 item 15,
// runner.ts checkSettingsStore).
// settings-isolation.test pins that the scratch file is the one written.

// Unique per process: --parallel shards share tempDir, and a fixed name
// would let two binaries cross-talk through the same scratch file.
const scratchName = `magerie-test-settings-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`

export const TEST_SETTINGS_PATH: string =
    typeof magerie !== "undefined" && magerie.fs
        ? magerie.fs.join(magerie.fs.tempDir, scratchName)
        : scratchName

// The native store has no path getter, so the path is tracked here: every
// _setPathForTests call goes through this wrapper.
let currentPath = TEST_SETTINGS_PATH

if (typeof magerie !== "undefined" && magerie.settings) {
    const settings = magerie.settings
    const setPath = settings._setPathForTests.bind(settings)
    settings._setPathForTests = (path: string) => {
        currentPath = path
        setPath(path)
    }
    setPath(TEST_SETTINGS_PATH)
}

/** The path a suite left the settings store on, when it is not the
 *  scratch file ("" is the native default path); null when isolated. */
export function leakedSettingsPath(): string | null {
    return currentPath === TEST_SETTINGS_PATH ? null : currentPath
}

/** Point the store back at the scratch file. */
export function restoreTestSettingsPath(): void {
    magerie.settings?._setPathForTests(TEST_SETTINGS_PATH)
}
