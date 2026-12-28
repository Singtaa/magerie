#!/usr/bin/env node
// check-heavy-headers.mjs: the native headers allowed to include a heavy
// header (#926 A14). A header that includes <thread>, <condition_variable>,
// <queue>, <list> or Yoga hands it to every file that includes it, and the
// leaky ones reached 50-70 translation units each. A pimpl or a narrower
// header keeps it in the .cpp; this list keeps the win.
//
// Counts include EDGES (which header names which heavy header), not reach,
// so an ordinary new .cpp never moves it. ALLOWED is exact: a new pair fails,
// and so does a listed pair that is gone (tighten the list). New headers
// count before they are committed.
//
//   node scripts/check-heavy-headers.mjs           report
//   node scripts/check-heavy-headers.mjs --check   gate

import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const HEAVY = ["thread", "condition_variable", "queue", "list", "yoga/Yoga.h"]

// Today's header -> heavy includes, sorted: shrink only.
const ALLOWED = {
    "src/core/canvas/CanvasRecorder.h": ["condition_variable"],
    "src/core/canvas/HistoryStore.h": ["condition_variable"],
    "src/core/http/HTTPServer.h": ["condition_variable", "queue", "thread"],
    "src/core/storage/WorkingCopy.h": ["condition_variable", "thread"],
    "src/platform/apple/shared/CoreTextEngine.h": ["list"],
    "src/platform/apple/shared/MetalRenderer.h": ["list"],
    "src/platform/windows/D2DRenderer.h": ["thread"],
    "src/platform/windows/WindowsFileSystem.h": ["thread"],
    "src/platform/windows/WindowsUpdater.h": ["condition_variable", "thread"],
    "src/platform/windows/WindowsVideoInternal.h": ["condition_variable", "thread"],
}

const VENDORED = /^src\/core\/(layout\/yoga\/|scripting\/quickjs\/|storage\/sqlite3|path\/libtess2\/|terminal\/libvterm\/|renderer\/libdeflate\/|crypto\/tweetnacl)/
const headers = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src/core", "src/platform"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => /\.(h|hpp|inl)$/.test(f) && !VENDORED.test(f) && existsSync(join(ROOT, f)))

const found = {}   // header -> [heavy]
for (const h of headers) {
    const heavy = new Set()
    for (const line of readText(join(ROOT, h)).split("\n")) {
        const m = /^\s*#\s*(?:include|import)\s+[<"]([^>"]+)[>"]/.exec(line)
        if (m && HEAVY.includes(m[1])) heavy.add(m[1])
    }
    if (heavy.size) found[h] = [...heavy].sort()
}

const pairs = Object.entries(found).sort(([a], [b]) => a.localeCompare(b))
const total = pairs.reduce((n, [, l]) => n + l.length, 0)
console.log(`heavy headers: ${pairs.length} header(s) name ${total} heavy include(s) (${HEAVY.map(h => `<${h}>`).join(" ")})`)
if (!process.argv.includes("--check")) {
    for (const [h, l] of pairs) console.log(`  ${h}: ${l.join(", ")}`)
    process.exit(0)
}

const failures = []
for (const [h, l] of pairs) {
    const allowed = new Set(ALLOWED[h] ?? [])
    const extra = l.filter(x => !allowed.has(x))
    if (extra.length) {
        failures.push(`${h} includes ${extra.map(x => `<${x}>`).join(", ")}, which every file including it then compiles.\n` +
            `    Fix: include it in the .cpp instead, behind a pimpl (struct Impl; std::unique_ptr<Impl>) or a narrower header (TaskQueue.h is the pattern).`)
    }
}
for (const [h, l] of Object.entries(ALLOWED)) {
    const gone = l.filter(x => !(found[h] ?? []).includes(x))
    if (gone.length) failures.push(`${h} no longer includes ${gone.map(x => `<${x}>`).join(", ")}. Tighten: drop ${gone.length === l.length ? "its line" : gone.map(x => `"${x}"`).join(", ")} from ALLOWED in scripts/check-heavy-headers.mjs`)
}
if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log("✓ no new heavy include in a native header")
