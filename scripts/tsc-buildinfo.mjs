#!/usr/bin/env node
// tsc-buildinfo.mjs: drop tsc's incremental cache when HEAD changes.
//
// js/tsconfig.json and js/tsconfig.tests.json keep build info in js/dist
// (.tsbuildinfo, .tsbuildinfo-tests). A cache built at another commit re-checks
// only what changed, and a checker limit such as TS2859 ("Excessive
// complexity comparing types") depends on the order tsc meets the types: a
// warm cache carried across branch switches read one fixture file red on a
// tree where a cold run gave 0 errors. Within a commit the warm cache stays
// (about 5 s against 23 s for --incremental false); at a new HEAD it goes.
// <file>.head beside each build-info file holds the commit it was built at.
//
//   node scripts/tsc-buildinfo.mjs <build-info file>...
//       Deletes each one whose stamp is not HEAD (or that has none) and
//       stamps HEAD; one line per dropped cache. Exit 0.
//   node scripts/tsc-buildinfo.mjs --self-check
//       Temp dir: an unstamped cache goes, a stamped one stays at its HEAD
//       and goes at another, no git drops it, a missing folder is made.
//       Exit 1 on a miss (a gate).
//
// Callers: test.sh and test.ps1 before tsc, check-tests-tsc.mjs before its
// full run.

import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/** The commit checked out at `dir`, or null outside git. */
export function currentHead(dir = ROOT) {
    const run = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" })
    const sha = run.status === 0 ? run.stdout.trim() : ""
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

/** Keeps `buildInfo` only if it was built at `head`; stamps `head` beside it.
 *  "kept", "dropped" (a cache was deleted) or "none" (there was none). A null
 *  head (no git) always drops: nothing says the cache fits the tree. */
export function dropStaleBuildInfo(buildInfo, head = currentHead()) {
    const stampFile = `${buildInfo}.head`
    const stamped = existsSync(stampFile) ? readFileSync(stampFile, "utf8").trim() : null
    const had = existsSync(buildInfo)
    if (head !== null && stamped === head) return had ? "kept" : "none"
    if (had) rmSync(buildInfo, { force: true })
    if (head !== null) {
        // A fresh worktree has no js/dist yet.
        mkdirSync(dirname(stampFile), { recursive: true })
        writeFileSync(stampFile, `${head}\n`)
    } else rmSync(stampFile, { force: true })
    return had ? "dropped" : "none"
}

function selfCheck() {
    const dir = mkdtempSync(join(tmpdir(), "tsc-buildinfo-"))
    const misses = []
    const info = join(dir, ".tsbuildinfo")
    const plant = () => writeFileSync(info, "{}")
    const expectOutcome = (what, got, want, present) => {
        if (got !== want) misses.push(`${what}: ${got}, expected ${want}`)
        if (existsSync(info) !== present) misses.push(`${what}: the cache is ${existsSync(info) ? "there" : "gone"}, expected ${present ? "there" : "gone"}`)
    }
    const A = "a".repeat(40)
    const B = "b".repeat(40)
    try {
        plant()
        expectOutcome("an unstamped cache", dropStaleBuildInfo(info, A), "dropped", false)
        plant()
        expectOutcome("a cache built at this HEAD", dropStaleBuildInfo(info, A), "kept", true)
        expectOutcome("a cache built at another HEAD", dropStaleBuildInfo(info, B), "dropped", false)
        expectOutcome("no cache yet", dropStaleBuildInfo(info, B), "none", false)
        plant()
        expectOutcome("no git", dropStaleBuildInfo(info, null), "dropped", false)
        if (existsSync(`${info}.head`)) misses.push("no git: a stamp was left, so the next run would trust a cache built without one")
        plant()
        expectOutcome("after no git", dropStaleBuildInfo(info, B), "dropped", false)
        const fresh = join(dir, "dist", ".tsbuildinfo")
        try {
            const got = dropStaleBuildInfo(fresh, A)
            if (got !== "none") misses.push(`no folder yet: ${got}, expected none`)
            if (!existsSync(`${fresh}.head`)) misses.push("no folder yet: no stamp was left")
        } catch (e) {
            misses.push(`no folder yet (a fresh worktree has no js/dist): ${e.message}`)
        }
        if (currentHead() === null) misses.push("currentHead() found no commit in this checkout")
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
    if (misses.length) {
        console.error(`tsc-buildinfo self-check FAILED:\n  ${misses.join("\n  ")}`)
        process.exit(1)
    }
    console.log("tsc-buildinfo self-check passed")
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    if (process.argv.includes("--self-check")) {
        selfCheck()
    } else {
        const head = currentHead()
        for (const file of process.argv.slice(2)) {
            if (dropStaleBuildInfo(resolve(file), head) === "dropped") {
                console.log(`tsc cache dropped (built at another commit): ${file}`)
            }
        }
    }
}
