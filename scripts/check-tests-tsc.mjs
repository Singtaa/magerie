#!/usr/bin/env node
// check-tests-tsc.mjs — test-suite type-drift ratchet gate (2026-07 audit).
//
// The test suite (js/tests/, 540 files) is only transpiled by esbuild — the
// main tsc gate covers js/src only. The 2026-07 audit type-checked the tests
// (js/tsconfig.tests.json) and found ~4.6k errors of accumulated interface
// drift, meaning a rename or removal in any shape file is never caught
// statically in tests. Burning that down is incremental; this gate freezes
// the error count PER FILE so no new drift lands while the burn-down runs:
//
//   - a file's error count exceeds its baseline entry  -> FAIL
//   - a file not in the baseline produces errors       -> FAIL
//   - counts drop -> pass, with a nudge to re-freeze via --update-baseline
//
// Usage:
//   node scripts/check-tests-tsc.mjs --check              gate (CI / test.sh / test.ps1)
//   node scripts/check-tests-tsc.mjs --update-baseline    re-freeze after a burn-down step
//   node scripts/check-tests-tsc.mjs --check --files js/tests/a.test.tsx,js/tests/b.test.tsx
//                                                         the filtered lane (test.sh --lane,
//                                                         test.ps1 -Lane): only these files
//
// --files: tsc runs on a temporary tsconfig that extends tsconfig.tests.json
// with only the named files (plus the ambient js/src/**/*.d.ts), so it checks
// their import closure, not all 540 files. Only the NAMED files are judged,
// against the same per-file baseline: errors tsc reports in the files they
// import are the full gate's business. Fail closed: a named file that does
// not exist, or that tsc did not list as part of the program, fails the run.
// Without --files the script does exactly what it always did.
//
// Baseline: scripts/tests-tsc-baseline.json (committed).

import { writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { dirname, join, resolve, relative, isAbsolute } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { readText } from "./read-text.mjs"
import { dropStaleBuildInfo } from "./tsc-buildinfo.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const JS_DIR = join(ROOT, "js")
const BASELINE_PATH = join(ROOT, "scripts", "tests-tsc-baseline.json")

const mode = process.argv.includes("--update-baseline") ? "update" : "check"

// --files a,b: repo-root-relative (or absolute) paths of test files.
const filesIndex = process.argv.indexOf("--files")
let scopedFiles = null
if (filesIndex !== -1) {
    const raw = process.argv[filesIndex + 1] ?? ""
    const list = raw.split(",").map(s => s.trim()).filter(Boolean)
    if (list.length === 0) {
        console.error("check-tests-tsc: --files needs a comma-separated list of test files")
        process.exit(1)
    }
    if (mode === "update") {
        console.error("check-tests-tsc: --update-baseline freezes the whole suite; it does not take --files")
        process.exit(1)
    }
    scopedFiles = list.map(f => (isAbsolute(f) ? f : resolve(ROOT, f)))
    const missing = scopedFiles.filter(f => !existsSync(f))
    if (missing.length > 0) {
        console.error(`check-tests-tsc: --files names file(s) that do not exist: ${missing.join(", ")}`)
        process.exit(1)
    }
}

// Run tsc over the tests project and bucket errors per file

const require = createRequire(join(JS_DIR, "package.json"))
let tscBin
try {
    tscBin = require.resolve("typescript/bin/tsc")
} catch {
    console.error("check-tests-tsc: could not resolve typescript from js/node_modules — run: cd js && npm install")
    process.exit(1)
}

// Scoped: a temporary config extending the tests config, under js/dist
// (ignored by git) so @types resolve from js/node_modules exactly as for the
// full run (a config outside js/ cannot find them); its own build-info file
// so the full gate's incremental cache is left alone.
let scopedDir = null
// The private body parts (js/body-parts.js): checked when the run has them.
const testsConfig = process.env.MAGERIE_BODY_PARTS === "1" ? "tsconfig.body-parts.json" : "tsconfig.tests.json"
let tscArgs = [tscBin, "--noEmit", "-p", testsConfig]
// The full run's incremental cache, built at another commit, can flip a
// checker limit (TS2859) and count a new error (scripts/tsc-buildinfo.mjs).
if (!scopedFiles) dropStaleBuildInfo(join(JS_DIR, "dist", testsConfig === "tsconfig.tests.json" ? ".tsbuildinfo-tests" : ".tsbuildinfo-body-parts"))
if (scopedFiles) {
    mkdirSync(join(JS_DIR, "dist"), { recursive: true })
    scopedDir = mkdtempSync(join(JS_DIR, "dist", "check-tests-tsc-"))
    const config = join(scopedDir, "tsconfig.json")
    writeFileSync(config, JSON.stringify({
        extends: join(JS_DIR, testsConfig),
        compilerOptions: { tsBuildInfoFile: join(scopedDir, "tsbuildinfo") },
        // Forward slashes: on Windows join() gives backslashes, and tsc reads
        // a backslash in an include glob as no match, so the ambient
        // src/**/*.d.ts (the magerie-*.d.ts augmentations) dropped out and
        // every magerie.* test hook read as a new error.
        files: scopedFiles.map(f => f.replace(/\\/g, "/")),
        include: [join(JS_DIR, "src", "**", "*.d.ts").replace(/\\/g, "/")],
    }, null, 2))
    tscArgs = [tscBin, "--noEmit", "-p", config, "--listFiles"]
}
const run = spawnSync(process.execPath, tscArgs, {
    cwd: JS_DIR,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
})
if (scopedDir) rmSync(scopedDir, { recursive: true, force: true })
if (run.error) {
    console.error(`check-tests-tsc: failed to spawn tsc: ${run.error.message}`)
    process.exit(1)
}

// tsc error lines: "path(line,col): error TSxxxx: message"
const errorsByFile = new Map()
let total = 0
for (const line of `${run.stdout}\n${run.stderr}`.split("\n")) {
    const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line)
    if (!m) continue
    const file = m[1].replace(/\\/g, "/")
    errorsByFile.set(file, (errorsByFile.get(file) ?? 0) + 1)
    total++
}

// A tsc crash (no output at all, non-zero exit, zero parsed errors while the
// baseline expects thousands) must not read as "all clean". Fail closed.
if (total === 0 && run.status !== 0) {
    console.error(`check-tests-tsc: tsc exited ${run.status} with no parseable errors — config problem?`)
    console.error((run.stdout + run.stderr).split("\n").slice(0, 20).join("\n"))
    process.exit(1)
}

// Update mode: freeze the current state

if (mode === "update") {
    const files = Object.fromEntries([...errorsByFile.entries()].sort(([a], [b]) => a.localeCompare(b)))
    writeFileSync(BASELINE_PATH, `${JSON.stringify({ total, files }, null, 2)}\n`)
    console.log(`check-tests-tsc: baseline frozen at ${total} errors across ${errorsByFile.size} files.`)
    process.exit(0)
}

// Check mode: per-file ratchet against the committed baseline

if (!existsSync(BASELINE_PATH)) {
    console.error(`check-tests-tsc: baseline missing at ${BASELINE_PATH} — run with --update-baseline once.`)
    process.exit(1)
}
const baseline = JSON.parse(readText(BASELINE_PATH))

if (scopedFiles) {
    // Liveness: tsc must have checked every named file (--listFiles prints
    // the program's files, absolute), or a clean result means nothing.
    const norm = (p) => resolve(p).replace(/\\/g, "/").toLowerCase()
    const listed = new Set(`${run.stdout}`.split("\n").map(l => l.trim()).filter(l => isAbsolute(l)).map(norm))
    const unchecked = scopedFiles.filter(f => !listed.has(norm(f)))
    if (unchecked.length > 0) {
        console.error(`check-tests-tsc: tsc did not check ${unchecked.map(f => relative(ROOT, f)).join(", ")} (tsc exit ${run.status})`)
        console.error((run.stdout + run.stderr).split("\n").filter(l => !isAbsolute(l.trim())).slice(0, 20).join("\n"))
        process.exit(1)
    }
    const keys = scopedFiles.map(f => relative(JS_DIR, f).replace(/\\/g, "/"))
    const scopedRegressions = []
    let scopedTotal = 0
    for (const key of keys) {
        const count = errorsByFile.get(key) ?? 0
        const allowed = baseline.files[key] ?? 0
        scopedTotal += count
        if (count > allowed) scopedRegressions.push({ file: key, count, allowed })
    }
    if (scopedRegressions.length > 0) {
        console.error(`check-tests-tsc: NEW test-suite type errors in the named file(s):`)
        for (const r of scopedRegressions) console.error(`  ${r.file}: ${r.count} error(s), baseline allows ${r.allowed}`)
        const shown = new Set(scopedRegressions.map(r => r.file))
        const detail = `${run.stdout}\n${run.stderr}`.split("\n").filter(l => {
            const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(l)
            return m && shown.has(m[1].replace(/\\/g, "/"))
        })
        for (const l of detail.slice(0, 30)) console.error(`  ${l}`)
        console.error("The tests type-drift ratchet only goes down: fix these before landing.")
        process.exit(1)
    }
    console.log(`check-tests-tsc: OK (scoped to ${keys.length} file(s)): ${scopedTotal} error(s), within their baseline.`)
    process.exit(0)
}

const regressions = []
for (const [file, count] of errorsByFile) {
    const allowed = baseline.files[file] ?? 0
    if (count > allowed) regressions.push({ file, count, allowed })
}

if (regressions.length > 0) {
    console.error(`check-tests-tsc: NEW test-suite type errors (total ${total}, baseline ${baseline.total}).`)
    console.error("The tests type-drift ratchet only goes down — fix these before landing:")
    for (const r of regressions.sort((a, b) => b.count - a.count - (b.allowed - a.allowed))) {
        console.error(`  ${r.file}: ${r.count} error(s), baseline allows ${r.allowed}`)
    }
    console.error("If a test file was renamed (errors moved, not added), verify the move and")
    console.error("re-freeze with: node scripts/check-tests-tsc.mjs --update-baseline")
    process.exit(1)
}

// Fixed errors left in the baseline are slack a new error in the same file
// could spend (#822 item 19): the branch that fixes them freezes the lower count.
const slack = Object.entries(baseline.files).filter(([file, allowed]) => (errorsByFile.get(file) ?? 0) < allowed)
if (slack.length > 0) {
    console.error(`check-tests-tsc: ${baseline.total - total} error(s) fixed but still allowed by the baseline (${slack.map(([f]) => f).join(", ")}).`)
    console.error("Lock in the progress in the same branch: node scripts/check-tests-tsc.mjs --update-baseline")
    process.exit(1)
} else {
    console.log(`check-tests-tsc: OK — ${total} errors, within the frozen baseline (${baseline.total}).`)
}
process.exit(0)
