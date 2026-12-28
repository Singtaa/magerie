#!/usr/bin/env node
// check-tee-exit.mjs: the stderr tee survives exit (#1374). It builds
// scripts/tee-exit/main.cpp against the real POSIX StderrTee.cpp and runs it
// RUNS times: each run starts the tee, writes a line, and exits with the
// process outliving the tee's statics. Exit 1 when any run exits other than
// 0 (the abort was "mutex lock failed: Invalid argument", exit 134, in 289 of
// 300 runs before the fix), or when the build fails. Mac only (the Windows
// tee is not built yet).

import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const RUNS = 40

const dir = mkdtempSync(join(tmpdir(), "magerie-tee-exit-"))
try {
    const exe = join(dir, "tee-exit")
    const build = spawnSync("xcrun", ["clang++", "-std=c++20", "-O1", "-I", join(ROOT, "src/core"),
        join(ROOT, "scripts/tee-exit/main.cpp"), join(ROOT, "src/core/os/posix/StderrTee.cpp"), "-o", exe], { encoding: "utf8" })
    if (build.status !== 0) {
        console.error(`check-tee-exit: the build failed:\n${build.stderr}`)
        process.exit(1)
    }
    const bad = []
    for (let i = 0; i < RUNS; i++) {
        const r = spawnSync(exe, [], { encoding: "utf8" })
        if (r.status !== 0) bad.push(`run ${i + 1}: ${r.status ?? r.signal} ${r.stderr.split("\n").filter(l => !l.startsWith("tee-exit line")).join(" ").trim()}`)
    }
    if (bad.length > 0) {
        console.error(`check-tee-exit: ${bad.length} of ${RUNS} runs did not exit 0 (#1374):\n  ${bad.slice(0, 5).join("\n  ")}`)
        process.exit(1)
    }
} finally {
    rmSync(dir, { recursive: true, force: true })
}
