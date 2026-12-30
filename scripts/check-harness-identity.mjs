#!/usr/bin/env node
// check-harness-identity.mjs — no harness launches the real app's identity.
//
// macOS keys an app's preferences, caches, cookies and LaunchServices
// registration by its bundle id, not by HOME. Until 2026-10-11 every dev build
// was com.magerie.app, the id of the installed Magerie, so a harness that
// launched build/Magerie.app wrote the real preferences: window frames, panel
// state, and Sparkle's update checks from any checkout with Sparkle vendored.
// Dev builds are <id>.dev now (com.magerie.app.dev; see below), and every
// harness still launches the clone scripts/harness-app.mjs makes, under
// com.magerie.app.harness (it drops the ".dev"), so a test run never shares
// even the dev build's data.
//
// This gate fails when:
//   - a harness below does not go through scripts/harness-app.mjs, or still
//     launches build/Magerie.app's executable itself;
//   - another script launches the app headless (--test) or through `open -a`
//     without being listed here (a new harness must use the clone);
//   - a script configures CMake without saying dev build or not;
//   - (macOS) harness-app.mjs, run on a synthetic bundle, does not give the
//     copy its own id and Sparkle's checks off, or touches the source;
//   - (macOS) build/Magerie.app is a dev build (it carries the dev-build
//     marker) but its id is not <id>.dev, or it carries Sparkle's feed. Since
//     2026-10-11 CMake gives every MAGERIE_DEV_BUILD=ON build <id>.dev and
//     no Sparkle, so ANY direct launch of a dev build (run.sh, a scratch
//     script) stays out of the real Magerie's data; only
//     the staging script stamps the real id back, for staged builds;
//   - code in src/ or js/src/ names the user's data folder (".magerie",
//     ".magerie-dev") or the session or draft names ("magerie-session",
//     "magerie-draft-") in a string literal outside the one helper. The data
//     is keyed by PATH, not bundle id, so a dev launch keeps its own
//     (~/.magerie-dev, magerie-session-dev, magerie-dev-draft-) through
//     src/core/runtime/AppDataDir.h, and JS reads magerie.fs.appDataDir /
//     agentDir / appDataIsDev. A path built from its own literal would put a
//     dev run back into the real settings, recents and crash backups.
//
// Run by test.sh alongside the other static gates.

import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs"
import { join, dirname } from "node:path"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { harnessApp } from "./harness-app.mjs"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

// Every script that launches a Magerie app bundle to test, bench, build
// fixtures or drive it. `launch` lists what may not appear in it any more.
const HARNESSES = {
    "test.sh": [/MAGERIE_BIN="[^"]*Magerie\.app\/Contents\/MacOS/],
    "bench.sh": [/Magerie\.app\/Contents\/MacOS\/Magerie"?\s+--test/],
    "make-fixture.sh": [/MAGERIE_BIN="[^"]*Magerie\.app\/Contents\/MacOS/],
    "scripts/golden-path.mjs": [/"-a",\s*BUILT_APP/, /spawn\(BUILT_APP/],
    "scripts/bench-app.mjs": [/"-a",\s*arm\.app\b/],
}
// Scripts that reference the app bundle but are not harnesses.
const NOT_HARNESSES = new Set([
    "golden-path.sh",             // builds, then runs scripts/golden-path.mjs
    "run.sh",                     // launches the dev build itself: <id>.dev (checked below)
    "scripts/home-entries.mjs",   // reads the home before and after a run (its self-test names link targets); never launches
    "scripts/sign.sh",
])

const problems = []
const read = (rel) => readText(join(ROOT, rel))

for (const [rel, launches] of Object.entries(HARNESSES)) {
    if (!existsSync(join(ROOT, rel))) { problems.push(`${rel}: listed as a harness but missing`); continue }
    const src = read(rel)
    if (!src.includes("harness-app.mjs")) problems.push(`${rel}: launches the app without scripts/harness-app.mjs (it would run as the real app's bundle id)`)
    for (const re of launches) {
        const m = src.match(re)
        if (m) problems.push(`${rel}: launches the built app itself: \`${m[0]}\` (launch the harness-app.mjs clone)`)
    }
}

// Discovery: a script that names the app bundle AND launches something
// headless or through `open -a` is a harness, and must be listed above.
const candidates = [
    ...readdirSync(ROOT).filter(f => f.endsWith(".sh")),
    ...readdirSync(join(ROOT, "scripts")).filter(f => /\.(sh|mjs|js)$/.test(f)).map(f => `scripts/${f}`),
]
for (const rel of candidates) {
    if (rel in HARNESSES || NOT_HARNESSES.has(rel) || rel === "scripts/check-harness-identity.mjs" || rel === "scripts/harness-app.mjs") continue
    const src = read(rel)
    if (!/Magerie\.app|Contents\/MacOS\/Magerie/.test(src)) continue
    if (/\s--test\b|open\s+-a\b|"-a",/.test(src)) {
        problems.push(`${rel}: launches a Magerie app bundle and is not a listed harness (add it to HARNESSES and launch the harness-app.mjs clone)`)
    }
}

// Every configure names the kind of build. Left to CMake's default, a fresh
// copy's first bench or fixture build was the real app: same bundle id, and
// ~/.magerie as its data folder.
const configures = [
    ...readdirSync(ROOT).filter(f => /\.(sh|ps1)$/.test(f)),
    ...readdirSync(join(ROOT, "scripts"), { recursive: true }).map(f => String(f).replaceAll("\\", "/")).filter(f => /\.(sh|ps1)$/.test(f)).map(f => `scripts/${f}`),
]
for (const rel of configures) {
    if (rel === "build.sh") continue // builds the plain app and never launches it
    read(rel).split("\n").forEach((line, i) => {
        if (/^\s*(#|echo\b|Write-Host\b)/.test(line) || line.includes("-DMAGERIE_DEV_BUILD=")) return
        if (/\bcmake\b(?! --build)[^|;&]*\s(\.\.|-S)(\s|$)/.test(line)) problems.push(`${rel}:${i + 1}: configures CMake without -DMAGERIE_DEV_BUILD=ON or OFF (a fresh copy would build the real app's identity)`)
    })
}

// The helper itself, on a synthetic bundle (macOS: PlistBuddy, clonefile).
if (process.platform === "darwin") {
    const dir = mkdtempSync(join(tmpdir(), "magerie-harness-gate-"))
    try {
        const app = join(dir, "Magerie.app")
        mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
        writeFileSync(join(app, "Contents", "MacOS", "Magerie"), "")
        const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.magerie.app</string>
<key>CFBundleExecutable</key><string>Magerie</string>
<key>SUFeedURL</key><string>https://example.invalid/appcast.xml</string>
<key>SUEnableAutomaticChecks</key><true/>
</dict></plist>
`
        writeFileSync(join(app, "Contents", "Info.plist"), plist)
        const copy = harnessApp(app)
        const pb = (file, key) => {
            try { return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null }
        }
        const info = join(copy, "Contents", "Info.plist")
        const want = { CFBundleIdentifier: "com.magerie.app.harness", SUFeedURL: null, SUEnableAutomaticChecks: "false", SUAutomaticallyUpdate: "false" }
        for (const [key, value] of Object.entries(want)) {
            const got = pb(info, key)
            if (got !== value) problems.push(`harness-app.mjs: the copy's ${key} is ${got === null ? "absent" : JSON.stringify(got)}, want ${value === null ? "absent" : JSON.stringify(value)}`)
        }
        if (readFileSync(join(app, "Contents", "Info.plist"), "utf8") !== plist) problems.push("harness-app.mjs: the source bundle's Info.plist changed")
        if (harnessApp(copy) !== copy) problems.push("harness-app.mjs: a clone given back to it is cloned again")
        // A dev build (<id>.dev) clones to the same <id>.harness.
        execFileSync("/usr/libexec/PlistBuddy", ["-c", "Set :CFBundleIdentifier com.magerie.app.dev", join(app, "Contents", "Info.plist")])
        const devId = pb(join(harnessApp(app), "Contents", "Info.plist"), "CFBundleIdentifier")
        if (devId !== "com.magerie.app.harness") problems.push(`harness-app.mjs: a dev build (com.magerie.app.dev) clones to ${devId}, want com.magerie.app.harness`)
    } catch (e) {
        problems.push(`harness-app.mjs: failed on a synthetic bundle: ${e instanceof Error ? e.message : e}`)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}


// The built app (macOS): a dev build must not carry the real id or Sparkle.
const BUILT = join(ROOT, "build", "Magerie.app")
let builtNote = ""
if (process.platform === "darwin" && existsSync(join(BUILT, "Contents", "Info.plist"))) {
    const info = join(BUILT, "Contents", "Info.plist")
    const pb = (key) => {
        try { return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, info], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null }
    }
    const exe = join(BUILT, "Contents", "MacOS", pb("CFBundleExecutable") ?? "Magerie")
    const dev = existsSync(exe) && readFileSync(exe).includes("magerie:dev-build=1")
    const id = pb("CFBundleIdentifier")
    if (dev) {
        if (!id || !id.endsWith(".dev")) problems.push(`build/Magerie.app: a dev build whose bundle id is ${id}, not <id>.dev: a direct launch writes the real Magerie's preferences (CMakeLists.txt gives MAGERIE_DEV_BUILD=ON builds <id>.dev; rebuild)`)
        if (pb("SUFeedURL") !== null) problems.push("build/Magerie.app: a dev build that carries SUFeedURL: it would run Sparkle update checks (CMakeLists.txt leaves Sparkle out of dev builds; rebuild)")
        builtNote = `; build/Magerie.app is ${id}, no Sparkle feed`
    }
}

// Stray data-folder literals (both platforms): the folder names live in one
// helper (src/core/runtime/AppDataDir.cpp) and the draft prefixes in
// js/src/document/draft.ts.
const DATA_LITERAL_HOMES = new Set(["src/core/runtime/AppDataDir.cpp", "js/src/document/draft.ts"])
const DATA_LITERAL = /[`"']\.magerie(-dev)?(?=[`"'/]|\\\\)|[`"']magerie-(session|draft-|dev-draft-)/
let dataFiles = 0
const walk = (rel) => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
        const child = `${rel}/${e.name}`
        if (e.isDirectory()) { walk(child); continue }
        if (!/\.(cpp|mm|h|ts|tsx)$/.test(e.name) || e.name.endsWith(".d.ts") || DATA_LITERAL_HOMES.has(child)) continue
        dataFiles++
        readText(join(ROOT, child)).split("\n").forEach((line, i) => {
            const code = line.trimStart()
            if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return
            const m = code.match(DATA_LITERAL)
            if (m) problems.push(`${child}:${i + 1}: names the user's data folder or a session/draft name itself (${m[0]}...): a dev launch must keep its own data. Use AppData::Dir / AgentDir / SessionDirName (src/core/runtime/AppDataDir.h) or magerie.fs.appDataDir / agentDir (JS)`)
        })
    }
}
for (const dir of ["src/core", "src/platform", "js/src"]) walk(dir)

if (problems.length) {
    console.error(`harness-identity: ${problems.length} problem(s). A harness that launches build/Magerie.app runs as com.magerie.app and writes the real Magerie's preferences and caches:`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
}
console.log(`harness-identity: ${Object.keys(HARNESSES).length} harnesses launch the harness-app.mjs clone; no other script launches the app; no data-folder literal outside AppDataDir in ${dataFiles} files${process.platform === "darwin" ? "; the clone gets its own id with Sparkle's checks off" : ""}${builtNote}`)
