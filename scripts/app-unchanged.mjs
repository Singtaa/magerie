#!/usr/bin/env node
// app-unchanged.mjs — does a branch leave the golden nothing new to find?
//
// The merge gate's rule (docs/merge-gate.md, "A stack that leaves the app
// alone"): a golden drives the built app, so a stack that changes neither
// that platform's app nor the golden itself skips that platform's golden.
// This is the check, per platform, and it fails closed. The golden runs when:
//
//   1. a changed path is an input of that platform's build: what
//      CMakeLists.txt reads (src/ outside the other platform's folder,
//      assets/, shaders/, vendor/, third-party/, the notices generator, the
//      model config, the JS lockfile and build script), CMakeLists.txt
//      itself, the run script, and on Windows the vendor fetch scripts;
//   2. a changed path is part of the golden: its wrapper, scripts/
//      golden-path.mjs and what it imports or reads (the known list, the
//      showcase board, the video and Lottie fixtures, the platform's audio
//      helper);
//   3. or the app's JS bundle (js/dist/bundle.js, `node build.js`) built from
//      both commits differs. That covers everything the bundle pulls in,
//      wherever it lives. Each build stamps a fresh id into its bundle
//      (js/build.js), so the two are compared with that id put back to its
//      placeholder (bundleDigest; before that every stack ran its golden, #1023).
//
// Markdown counts only as a licence file (the notices generator reads
// those); the JS build has no Markdown loader and CMake copies no doc.
//
// It compares <top> with its merge base on <base>, so a branch that is not
// on the newest main is judged by its own changes. The builds run in
// throwaway worktrees that borrow this checkout's js/node_modules.
//
//   node scripts/app-unchanged.mjs <base> <top>
//   exit 0: no golden needed on either platform; 1: one or both need it
//   (the lines say which). scripts/gate-plan.mjs prints the same verdicts.

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, dirname } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")

// js/build.js writes the build's id on the bundle's first line, and wherever
// the code reads it, over this placeholder (check-gate-plan.mjs holds the two
// files to the same banner and placeholder).
export const BUNDLE_ID_BANNER = /^\/\*magerie-bundle-id:([^*]+)\*\//
export const BUNDLE_ID_PLACEHOLDER = "@@MAGERIE_BUNDLE_ID@@@@"

/** A bundle's digest with its build id put back to the placeholder: two builds
 *  of one tree digest the same, and any other byte still differs. */
export function bundleDigest(text) {
    const id = text.match(BUNDLE_ID_BANNER)?.[1]
    const masked = id ? text.split(id).join(BUNDLE_ID_PLACEHOLDER) : text
    return createHash("sha256").update(masked).digest("hex").slice(0, 12)
}

// Keep in step with the paths CMakeLists.txt reads (grep SOURCE_DIR there)
// and with what scripts/golden-path.mjs imports and reads.
const APP = [
    /^src\//, /^assets\//, /^shaders\//, /^vendor\//, /^third-party\//, /^cmake\//,
    /^CMakeLists\.txt$/, /^scripts\/third-party-notices\.mjs$/, /^scripts\/models\.config\.json$/,
    /^js\/package(-lock)?\.json$/, /^js\/build\.js$/,
]
const GOLDEN = [
    /^scripts\/golden-path\.mjs$/, /^scripts\/golden-world\.mjs$/, /^scripts\/harness-app\.mjs$/,
    /^scripts\/golden-path-known\.json$/, /^fixtures\/steam-showcase\.mage$/,
    /^js\/tests\/fixtures\/video\//, /^js\/tests\/fixtures\/lottie\/gatin\//,
]
export const PLATFORMS = {
    mac: {
        app: [...APP, /^run\.sh$/], golden: [...GOLDEN, /^golden-path\.sh$/, /^scripts\/app-audio-tap\.m$/],
        other: /^src\/platform\/windows\//,
    },
    windows: {
        app: [...APP, /^run\.ps1$/, /^scripts\/(ensure-vendor-deps|fetch-[\w-]+)\.ps1$/],
        golden: [...GOLDEN, /^golden-path\.ps1$/, /^scripts\/record-output-audio\.ps1$/],
        other: /^src\/platform\/apple\//,
    },
}
const doc = (f) => /\.md$/i.test(f) && !/(^|\/)(licen[cs]e|copying)[^/]*$/i.test(f)

/** The paths of `paths` that make `platform` run its golden, and why. */
export function goldenInputs(paths, platform) {
    const p = PLATFORMS[platform]
    const live = paths.filter(f => !doc(f) && !p.other.test(f))
    return {
        app: live.filter(f => p.app.some(re => re.test(f))),
        golden: live.filter(f => p.golden.some(re => re.test(f))),
    }
}

/** { mergeBase, changed, bundle, platforms: { mac: { run, reason }, windows } }.
 *  bundle is null when no platform needed it to decide. */
export function goldenVerdicts(base, top, root = ROOT) {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
    const mergeBase = git("merge-base", base, top)
    const changed = git("diff", "--name-only", mergeBase, top).split("\n").filter(Boolean)
    const inputs = Object.fromEntries(Object.keys(PLATFORMS).map(p => [p, goldenInputs(changed, p)]))
    const undecided = Object.values(inputs).some(i => i.app.length === 0 && i.golden.length === 0)
    let bundle = null
    if (undecided) {
        // root's own, else this script's checkout's (kit-verdicts.mjs judges from the --main
        // checkout, which need not have installed anything).
        const nodeModules = [join(root, "js", "node_modules"), join(ROOT, "js", "node_modules")].find(existsSync)
        if (!nodeModules) throw new Error(`no ${join(root, "js", "node_modules")} to build with: run ./test.sh or npm ci in js first`)
        const bundleHash = (ref) => {
            const dir = mkdtempSync(join(tmpdir(), "magerie-app-unchanged-"))
            git("worktree", "add", "--detach", "--quiet", dir, ref)
            try {
                symlinkSync(nodeModules, join(dir, "js", "node_modules"), "dir")
                execFileSync("node", ["build.js"], { cwd: join(dir, "js"), stdio: ["ignore", "ignore", "inherit"] })
                return bundleDigest(readFileSync(join(dir, "js", "dist", "bundle.js"), "utf8"))
            } finally {
                git("worktree", "remove", "--force", dir)
            }
        }
        const a = bundleHash(mergeBase)
        const b = bundleHash(top)
        bundle = { same: a === b, base: a, top: b }
    }
    const platforms = {}
    for (const [p, i] of Object.entries(inputs)) {
        const why = []
        if (i.app.length) why.push(`${i.app.length} app build input(s) differ: ${i.app.join(", ")}`)
        if (i.golden.length) why.push(`the golden itself changed: ${i.golden.join(", ")}`)
        if (!why.length && bundle && !bundle.same) why.push(`the JS bundle differs (${bundle.base} vs ${bundle.top})`)
        platforms[p] = why.length
            ? { run: true, reason: why.join("; ") }
            : { run: false, reason: `app unchanged (${changed.length} path(s) differ, none an app or golden input; JS bundle identical (${bundle.top}))` }
    }
    return { mergeBase, changed, bundle, platforms }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    const [base, top] = process.argv.slice(2)
    if (!base || !top) {
        console.error("usage: node scripts/app-unchanged.mjs <base> <top>")
        process.exit(2)
    }
    const v = goldenVerdicts(base, top)
    if (v.mergeBase !== execFileSync("git", ["rev-parse", base], { cwd: ROOT, encoding: "utf8" }).trim()) {
        console.log(`(${top} is not on ${base}: comparing it with its merge base ${v.mergeBase.slice(0, 9)})`)
    }
    for (const [p, r] of Object.entries(v.platforms)) {
        console.log(`${p}: ${r.run ? `golden RUNS, ${r.reason}` : r.reason}`)
    }
    process.exit(Object.values(v.platforms).some(r => r.run) ? 1 : 0)
}
