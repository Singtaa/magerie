#!/usr/bin/env node
// check-core-platform-if.mjs: platform #if lines in the core (#926 A13).
// A core file that branches on _WIN32 / __APPLE__ mixes two backends in one
// body. The OS calls belong in src/core/os/ (one header, a posix/ and a
// windows/ .cpp picked by CMake) or behind a service interface; this list
// keeps the count from growing while A13 moves them out.
//
// ALLOWED is exact per file: more lines fail, fewer say tighten. Files under
// src/core/os/ and vendored trees are not counted. New files count before
// they are committed.
//
//   node scripts/check-core-platform-if.mjs           report
//   node scripts/check-core-platform-if.mjs --check   gate

import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const PLATFORM_IF = /^\s*#\s*(?:if|ifdef|ifndef|elif)\b.*\b(?:_WIN32|_WIN64|__APPLE__|_MSC_VER|__MACH__|__linux__|TARGET_OS_\w+)\b/

// Today's platform #if lines per core file: shrink only.
const ALLOWED = {
    "src/core/app/App.cpp": 1,
    "src/core/elements/TerminalElement.cpp": 1,
    "src/core/elements/TextInputElement.cpp": 1,
    "src/core/elements/TextSelectionHelpers.h": 1,
    "src/core/fs/LongPath.cpp": 2,
    "src/core/fs/LongPath.h": 1,
    "src/core/fs/Quarantine.cpp": 1,
    "src/core/fs/WatchEventBatcher.cpp": 6,
    "src/core/input/PointerEvent.h": 1,
    "src/core/json/Json.cpp": 3,
    "src/core/runtime/CrashKillPoint.cpp": 2,
    "src/core/runtime/TestConfig.cpp": 1,
    "src/core/scripting/bindings/ElementBindings.cpp": 5,
    "src/core/scripting/bindings/FileSystemBindings.cpp": 2,
    "src/core/scripting/bindings/MCPBindings.cpp": 2,
    "src/core/scripting/bindings/TestInjectionBindings.cpp": 2,
    "src/core/scripting/JSRuntime.cpp": 3,
    "src/core/scripting/ScriptLoader.cpp": 5,
    "src/core/session/Session.cpp": 1,
    "src/core/JsMath.h": 1,
}

const SKIP = /^src\/core\/(os\/|layout\/yoga\/|scripting\/quickjs\/|storage\/sqlite3|path\/libtess2\/|terminal\/libvterm\/|renderer\/libdeflate\/|crypto\/tweetnacl|codexconfig\/tomlplusplus\/)/
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src/core"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => /\.(cpp|h|hpp|inl|mm|m|c)$/.test(f) && !SKIP.test(f) && existsSync(join(ROOT, f)))

const found = {}
for (const f of files) {
    const n = readText(join(ROOT, f)).split("\n").filter(l => PLATFORM_IF.test(l)).length
    if (n) found[f] = n
}
const rows = Object.entries(found).sort(([a], [b]) => a.localeCompare(b))
const total = rows.reduce((n, [, c]) => n + c, 0)
console.log(`core platform #if: ${total} line(s) in ${rows.length} file(s), outside src/core/os/`)
if (!process.argv.includes("--check")) {
    for (const [f, c] of rows) console.log(`    "${f}": ${c},`)
    process.exit(0)
}

const failures = []
for (const [f, c] of rows) {
    const allowed = ALLOWED[f] ?? 0
    if (c > allowed) failures.push(`${f} has ${c} platform #if line(s), ${allowed} allowed.\n` +
        `    Fix: put the OS call in src/core/os/ (a header, with posix/ and windows/ bodies CMake picks; os/Process.h is the pattern) or behind the service's interface.`)
}
for (const [f, allowed] of Object.entries(ALLOWED)) {
    const c = found[f] ?? 0
    if (c < allowed) failures.push(`${f} has ${c} platform #if line(s), ${allowed} listed. Tighten: ${c ? `set it to ${c}` : "drop its line"} in ALLOWED in scripts/check-core-platform-if.mjs`)
}
if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log("✓ no new platform #if in the core")
