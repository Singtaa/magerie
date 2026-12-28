#!/usr/bin/env node
// check-build-jobs.mjs: every `cmake --build ... --parallel` in a tracked
// shell or PowerShell script passes a job count.
//
// A bare --parallel hands the count to the build tool: Unix Makefiles runs
// `make -j` with no limit, one compile per source file at once. On 15 Dec
// 2026 the 0.1.35 release build (release-mac.sh) ran 611 compiles side by
// side and took the shared Mac to 6% free memory, 14 GB of swap and half its
// free disk. The dev scripts already pass scripts/build-jobs.sh (or its
// PowerShell twin); this keeps every build, release lanes included, on it.
//
// The matcher is proved live first: planted lines (a bare --parallel before
// a `)`, a pipe, a redirect, the line's end) must be flagged, and lines with
// a count must not, or the gate fails as broken rather than passing.
// Run by test.sh and test.ps1 with the other static gates (scripts/run-gates.mjs).

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")

// A `--parallel` with nothing after it but the end of the command: the line's
// end, a closing paren or brace, a pipe, `;`, `&`, or a redirect.
const BARE = /--parallel(?=\s*(?:$|[)}|;&]|\d?>|\*>))/

// Join continuation lines (a trailing `\` in shell, a trailing backtick in
// PowerShell), then keep the commands that run `cmake --build`.
function buildCommands(text, file) {
    const out = []
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
        const start = i
        let line = lines[i]
        while (/[\\`]\s*$/.test(line) && i + 1 < lines.length) {
            line = line.replace(/[\\`]\s*$/, " ") + lines[++i]
        }
        if (/^\s*#/.test(line)) continue
        if (/cmake\s+--build\b/.test(line)) out.push({ file, line: start + 1, text: line.trim() })
    }
    return out
}

function bare(cmd) {
    return BARE.test(cmd.text.slice(cmd.text.search(/cmake\s+--build\b/)))
}

const PLANTED_BARE = [
    "(cd build && cmake --build . --parallel)",
    "cmake --build . --parallel",
    "cmake --build . --parallel 2>&1 | tail -5",
    "& cmake --build . --config Release --parallel *>&1 | Out-File $log",
    "cmake --build . --parallel; echo done",
]
const PLANTED_COUNTED = [
    "(cd build && cmake --build . --parallel \"$(\"$SCRIPT_DIR/scripts/build-jobs.sh\")\")",
    "& cmake --build . --config Release --parallel $BuildJobs 2>&1",
    "cmake --build $bd --config Release --parallel (& (Join-Path $Live \"scripts\\build-jobs.ps1\")) *>&1",
    "cmake --build . --parallel 6",
]
const misses = [
    ...PLANTED_BARE.filter((t) => !bare({ text: t })).map((t) => `not flagged: ${t}`),
    ...PLANTED_COUNTED.filter((t) => bare({ text: t })).map((t) => `flagged with a count: ${t}`),
]
if (misses.length) {
    console.error("check-build-jobs: the matcher itself is broken:")
    for (const m of misses) console.error(`  ${m}`)
    process.exit(2)
}

const files = execFileSync("git", ["ls-files", "-z", "--", "*.sh", "*.ps1"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
const found = []
let commands = 0
for (const file of files) {
    let text
    try {
        text = fs.readFileSync(path.join(ROOT, file), "utf8")
    } catch {
        continue
    }
    for (const cmd of buildCommands(text, file)) {
        commands++
        if (bare(cmd)) found.push(cmd)
    }
}

if (found.length) {
    console.error(`check-build-jobs: ${found.length} cmake build(s) with a bare --parallel (no job count):`)
    for (const f of found) console.error(`  ${f.file}:${f.line}: ${f.text}`)
    console.error("Fix: pass a count, `--parallel \"$(\"$SCRIPT_DIR/scripts/build-jobs.sh\")\"` in shell or")
    console.error("`--parallel (& (Join-Path $PSScriptRoot \"build-jobs.ps1\"))` in PowerShell. A bare one")
    console.error("runs `make -j` with no limit: 611 compiles at once on 15 Dec 2026.")
    process.exit(1)
}
console.log(`check-build-jobs: ${commands} cmake build command(s) in ${files.length} scripts, each with a job count`)
