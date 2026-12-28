#!/usr/bin/env node
// harness-app.mjs — the app bundle a harness launches on macOS: a clone of
// the built app under its OWN bundle id, so a test, bench, fixture or golden
// run never writes the real app's data.
//
// macOS keys an app's preferences (window frames, open/save panel state,
// Sparkle's update-check state), its URL cache, its cookies and its
// LaunchServices registration by CFBundleIdentifier, not by $HOME. Dev
// builds were com.magerie.app, the same id as the
// installed Magerie, so a golden run with an isolated HOME still wrote the
// real ~/Library/Preferences/com.magerie.app.plist, and a checkout with
// Sparkle vendored ran real update checks from inside test runs.
// Since then CMake makes every dev build <id>.dev with no Sparkle, and only
// the staging script stamps the real id back. The harness copy stays:
// it keeps the tests', golden's and run.sh's data apart, and golden --app can
// point at a staged build, which carries the real id.
//
// The copy is <App>-harness.app beside the built app (or in `dir`, for a
// harness with a world of its own: golden-path's, so a --app pointed at a
// staged build never writes beside it):
//   - an APFS clone (cp -c): instant, no extra disk; ditto where cloning is
//     unsupported;
//   - CFBundleIdentifier <id>.harness (or another suffix: a harness whose
//     preferences must not mix with golden's and the tests', such as a
//     measurement app with a seeded window frame, passes its own), where
//     <id> drops a dev build's ".dev", so the ids (a seeded .felt
//     domain among them) stay what they were before dev builds took it;
//   - Sparkle never checks on its own: SUEnableAutomaticChecks and
//     SUAutomaticallyUpdate false, SUFeedURL removed;
//   - no re-sign: a dev build is linker-signed ad hoc, which covers the
//     executable and seals no Info.plist.
// It is remade on every call, so it always carries what the harness just put
// in the built app (test.sh's test bundle, bench.sh's bench bundle). Make it
// AFTER installing the bundle, and once per run (shards share one copy).
//
// Elsewhere (Windows, Linux) the built app is returned unchanged: there the
// app's own data is keyed by HOME / USERPROFILE, which the harnesses move.
//
// CLI: node scripts/harness-app.mjs <path/to/App.app> [--exe] [--suffix=.felt]
//   prints the copy's path (with --exe, the path of its executable).
// Gated by scripts/check-harness-identity.mjs.

import { execFileSync } from "node:child_process"
import { existsSync, realpathSync, rmSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PLISTBUDDY = "/usr/libexec/PlistBuddy"
export const HARNESS_SUFFIX = ".harness"

function plist(file, command) {
    return execFileSync(PLISTBUDDY, ["-c", command, file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

function plistTry(file, command) {
    try { return plist(file, command) } catch { return null }
}

/** The bundle a harness should launch for `app` (a built .app), made in `dir`
 *  (default: beside `app`) under the id `<id><suffix>`. Returns the clone's
 *  path on macOS, `app` itself elsewhere or when it already is one. */
export function harnessApp(app, dir = undefined, suffix = HARNESS_SUFFIX) {
    if (!/^\.[a-z][a-z0-9-]*$/.test(suffix)) throw new Error(`harness-app: suffix ${suffix} is not ".<lowercase word>"`)
    app = resolve(app)
    if (process.platform !== "darwin") return app
    const info = join(app, "Contents", "Info.plist")
    if (!existsSync(info)) throw new Error(`harness-app: no app bundle at ${app}`)
    const id = plist(info, "Print :CFBundleIdentifier")
    if (id.endsWith(suffix)) return app
    const copy = join(dir ? resolve(dir) : dirname(app), `${basename(app, ".app")}-${suffix.slice(1)}.app`)
    rmSync(copy, { recursive: true, force: true })
    try {
        execFileSync("cp", ["-cR", app, copy], { stdio: ["ignore", "ignore", "pipe"] })
    } catch {
        rmSync(copy, { recursive: true, force: true })
        execFileSync("ditto", [app, copy], { stdio: ["ignore", "ignore", "pipe"] })
    }
    const copyInfo = join(copy, "Contents", "Info.plist")
    const harnessId = `${id.replace(/\.dev$/, "")}${suffix}`
    plist(copyInfo, `Set :CFBundleIdentifier ${harnessId}`)
    plistTry(copyInfo, "Delete :SUFeedURL")
    for (const key of ["SUEnableAutomaticChecks", "SUAutomaticallyUpdate"]) {
        if (plistTry(copyInfo, `Set :${key} false`) === null) plist(copyInfo, `Add :${key} bool false`)
    }
    const got = plist(copyInfo, "Print :CFBundleIdentifier")
    if (got !== harnessId) throw new Error(`harness-app: ${copy} reads back bundle id ${got}, not ${harnessId}`)
    return copy
}

/** The executable inside an app bundle, by its CFBundleExecutable. */
export function appExecutable(app) {
    if (process.platform !== "darwin") return app
    return join(app, "Contents", "MacOS", plist(join(app, "Contents", "Info.plist"), "Print :CFBundleExecutable"))
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2)
    const app = args.find(a => !a.startsWith("--"))
    const suffix = args.find(a => a.startsWith("--suffix="))?.slice("--suffix=".length) ?? HARNESS_SUFFIX
    if (!app) {
        console.error("usage: node scripts/harness-app.mjs <path/to/App.app> [--exe] [--suffix=.felt]")
        process.exit(2)
    }
    try {
        const copy = harnessApp(app, undefined, suffix)
        console.log(args.includes("--exe") ? appExecutable(copy) : copy)
    } catch (e) {
        console.error(e instanceof Error ? e.message : String(e))
        process.exit(1)
    }
}
