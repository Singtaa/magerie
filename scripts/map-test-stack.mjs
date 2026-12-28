#!/usr/bin/env node
// map-test-stack.mjs: the failing test's own line under each failure (#922 H4
// fix 3). The test bundle is minified and has an external sourcemap
// (js/dist/test-bundle.js.map, js/build.js); QuickJS names its frames
// "bundle.js:<line>:<col>" (App.cpp), which nobody can read.
//
// Reads a run's output on stdin and writes it back with, in each "  ✗ FAIL"
// block, an "    At: js/tests/<file>:<line>:<col>" line: the first stack
// frame that maps into a test file (tests/framework/ is skipped), put before
// the block's console errors and stack, so the runners' failure listing (cut
// at "Stack:") shows it. In the leftover-timer report's "  made at" rows
// (#897, js/tests/framework/testBoundary.ts) every frame becomes
// "<file>:<line>". Every other line passes through unchanged, and so does all
// of it when the map is missing or a frame does not map.
//
//   node scripts/map-test-stack.mjs <map> < output > mapped
//   node scripts/map-test-stack.mjs --self-check
//       Builds a two-file bundle as js/build.js does (minified, external
//       map), maps a planted failure's frames, exits 1 unless the line is
//       the test file's call, not the framework's throw.

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const FRAME = /[( ]([^()\s]+\.js):(\d+):(\d+)\)?\s*$/
const RESULT = /^  (✓|✗|○|⚡|▶)/
const ANY_FRAME = /([^()\s<]+\.js):(\d+):(\d+)/g
const SITE_ROW = /^  made at /

// One mappings line's segments as [genCol, src, line, col], the running
// source/line/col carried in `state` across lines (all 0-based).
function decodeLine(text, state) {
    const segs = []
    let genCol = 0
    for (const seg of text.split(",")) {
        if (!seg) continue
        const vals = []
        let v = 0, shift = 0
        for (const ch of seg) {
            const d = B64.indexOf(ch)
            v += (d & 31) << shift
            if (d & 32) { shift += 5; continue }
            vals.push(v & 1 ? -(v >>> 1) : v >>> 1)
            v = 0; shift = 0
        }
        genCol += vals[0]
        if (vals.length >= 4) {
            state.src += vals[1]; state.line += vals[2]; state.col += vals[3]
            segs.push([genCol, state.src, state.line, state.col])
        }
    }
    return segs
}

// A map's lookup: (1-based line, 1-based col) to { source, line, col },
// 1-based, or null. Lines are decoded once, in order, as far as asked.
export function mapLookup(mapPath) {
    const map = JSON.parse(readFileSync(mapPath, "utf8"))
    const lines = map.mappings.split(";")
    const decoded = []
    const state = { src: 0, line: 0, col: 0 }
    const root = resolve(dirname(mapPath), map.sourceRoot ?? "")
    return (line, col) => {
        const at = line - 1
        if (at < 0 || at >= lines.length) return null
        while (decoded.length <= at) decoded.push(decodeLine(lines[decoded.length], state))
        let best = null
        for (const s of decoded[at]) if (s[0] <= col - 1) best = s; else break
        if (!best) return null
        return { source: resolve(root, map.sources[best[1]]), line: best[2] + 1, col: best[3] + 1 }
    }
}

const inTestFile = (p) => /(^|[\\/])tests[\\/]/.test(p) && !/(^|[\\/])tests[\\/]framework[\\/]/.test(p)
const shown = (p) => {
    const r = relative(ROOT, p)
    return (r.startsWith("..") ? p : r).split(sep).join("/")
}

export function mapOutput(text, lookup) {
    const lines = text.split("\n")
    const out = []
    for (let i = 0; i < lines.length; i++) {
        if (SITE_ROW.test(lines[i])) {
            out.push(lines[i].replace(ANY_FRAME, (whole, _file, line, col) => {
                const hit = lookup(Number(line), Number(col))
                return hit ? `${shown(hit.source)}:${hit.line}` : whole
            }))
            continue
        }
        if (!lines[i].startsWith("  ✗")) { out.push(lines[i]); continue }
        let end = i + 1
        while (end < lines.length && !RESULT.test(lines[end])) end++
        const block = lines.slice(i, end)
        let at = null
        const stackAt = block.findIndex(l => l.startsWith("    Stack:"))
        if (stackAt >= 0) {
            for (const l of block.slice(stackAt + 1)) {
                const m = FRAME.exec(l)
                if (!m) continue
                const hit = lookup(Number(m[2]), Number(m[3]))
                if (hit && inTestFile(hit.source)) { at = `    At: ${shown(hit.source)}:${hit.line}:${hit.col}`; break }
            }
        }
        if (at) {
            const before = block.findIndex(l => /^    (Console errors \(|Stack:)/.test(l))
            block.splice(before, 0, at)
        }
        out.push(...block)
        i = end - 1
    }
    return out.join("\n")
}

function selfCheck() {
    const require = createRequire(join(ROOT, "js", "package.json"))
    const esbuild = require("esbuild")
    const dir = mkdtempSync(join(tmpdir(), "map-test-stack-"))
    try {
        mkdirSync(join(dir, "tests", "framework"), { recursive: true })
        writeFileSync(join(dir, "tests", "framework", "fail.ts"), `export function fail(why: string) {\n    throw new Error("MARK_F " + why)\n}\n`)
        writeFileSync(join(dir, "tests", "x.test.ts"), `import { fail } from "./framework/fail"\n\nexport function run() {\n    return 1 + 1\n}\n\nexport function bad() {\n    fail("MARK_T")\n}\n`)
        mkdirSync(join(dir, "dist"))
        esbuild.buildSync({ entryPoints: [join(dir, "tests", "x.test.ts")], bundle: true, minify: true, sourcemap: "external",
            format: "iife", globalName: "x", outfile: join(dir, "dist", "bundle.js"), logLevel: "silent" })
        const js = readFileSync(join(dir, "dist", "bundle.js"), "utf8")
        const pos = (token) => {
            const k = js.indexOf(token)
            const before = js.slice(0, k).split("\n")
            return `${before.length}:${before[before.length - 1].length + 1}`
        }
        // The call site is the frame QuickJS reports for bad(); the throw's
        // frame comes first and is the framework's.
        const callAt = pos(`("MARK_T")`).split(":")
        const call = `${callAt[0]}:${Number(callAt[1]) - 1}`
        const planted = ["  ✗ FAIL: planted (1ms) [js/tests/x.test.tsx]", "    Error: MARK_F MARK_T", "    Stack:",
            `      at fail (bundle.js:${pos(`"MARK_F "`)})`, `      at bad (bundle.js:${call})`, "  ✓ PASS: after",
            `  made at fail (bundle.js:${pos(`"MARK_F "`)}) < bad (bundle.js:${call}): 2 timer(s) in 1 test(s)`, ""].join("\n")
        const mapped = mapOutput(planted, mapLookup(join(dir, "dist", "bundle.js.map")))
        const at = mapped.split("\n").find(l => l.startsWith("    At: ")) ?? ""
        const want = /tests\/x\.test\.ts:8:\d+$/
        const placed = mapped.split("\n").indexOf(at) === 2
        // The site row: each frame as its source line (#897).
        const siteRow = mapped.split("\n").find(l => l.startsWith("  made at ")) ?? ""
        if (!/^  made at fail \(tests\/framework\/fail\.ts:2\) < bad \(tests\/x\.test\.ts:8\): 2 timer/.test(siteRow.replace(/\([^ ]*?\/(tests\/)/g, "($1"))) {
            console.error(`map-test-stack self-check FAILED: the site row did not map: "${siteRow}"`)
            process.exit(1)
        }
        if (!want.test(at) || !placed) {
            console.error(`map-test-stack self-check FAILED: wanted "    At: .../tests/x.test.ts:8:<col>" before Stack:, got "${at}" at line ${mapped.split("\n").indexOf(at)}\n${mapped}`)
            process.exit(1)
        }
        console.log(`map-test-stack self-check passed (${at.trim()})`)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    if (process.argv[2] === "--self-check") {
        selfCheck()
    } else {
        const text = readFileSync(0, "utf8")
        const mapPath = process.argv[2]
        if (!mapPath || !existsSync(mapPath)) { process.stdout.write(text); process.exit(0) }
        try {
            process.stdout.write(mapOutput(text, mapLookup(mapPath)))
        } catch (e) {
            process.stderr.write(`map-test-stack: ${e instanceof Error ? e.message : e}; output left unmapped\n`)
            process.stdout.write(text)
        }
    }
}
