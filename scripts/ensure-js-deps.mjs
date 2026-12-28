#!/usr/bin/env node
// ensure-js-deps.mjs: js/node_modules matches js/package-lock.json, or it
// is reinstalled (npm ci) before anything builds.
//
// A pull that bumps a pinned package (onejs-sl 0.7.0 -> 0.9.2, 2026-10-17)
// left the old copy in node_modules, and the next .\run.ps1 failed in esbuild
// with "No matching export", which names a symbol, not the cause. The entry
// scripts (run, test, golden-path, bench, make-fixture; .sh and .ps1) call
// this first so a stale install fixes itself.
//
// After a successful npm ci it writes the lockfile's SHA-256 to
// node_modules/.magerie-lock-sha256. A run whose lockfile hashes the same is
// a few ms and touches nothing. A hash, not mtimes: git stamps a file's mtime
// on every checkout, so an mtime test reinstalls on branch switches that
// changed nothing. npm ci wipes node_modules first, so a failed install
// leaves no stamp and the next run tries again.
//
// A lock directory (js/.deps-install.lock) keeps two scripts started at once
// in one checkout from running npm ci over each other: the second waits,
// then re-reads the stamp. A lock whose pid is gone is taken over.
//
// Usage: node scripts/ensure-js-deps.mjs [--check] [--dir <folder>]
//   --check   report only: exit 0 in sync, 1 stale, no install
//   --dir     npm project folder (default js): website/, api/, dl/ (audit L12)

import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const DIR_ARG = process.argv.indexOf("--dir")
const REL = DIR_ARG >= 0 ? process.argv[DIR_ARG + 1] : "js"
const JS_DIR = path.join(ROOT, REL)
const LOCKFILE = path.join(JS_DIR, "package-lock.json")
const STAMP = path.join(JS_DIR, "node_modules", ".magerie-lock-sha256")
const INSTALL_LOCK = path.join(JS_DIR, ".deps-install.lock")
const WIN = process.platform === "win32"
const LOCK_WAIT_MS = 10 * 60 * 1000

const lockHash = () => crypto.createHash("sha256").update(fs.readFileSync(LOCKFILE)).digest("hex")

function stampedHash() {
    try {
        return fs.readFileSync(STAMP, "utf8").trim()
    } catch {
        return ""
    }
}

const inSync = () => stampedHash() === lockHash()

function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        // EPERM: it exists, it is just not ours to signal.
        return e.code === "EPERM"
    }
}

function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// true = this process holds the lock. false = another install finished
// while we waited (the caller re-reads the stamp).
function acquireLock() {
    const deadline = Date.now() + LOCK_WAIT_MS
    let announced = false
    for (;;) {
        try {
            fs.mkdirSync(INSTALL_LOCK)
            fs.writeFileSync(path.join(INSTALL_LOCK, "pid"), String(process.pid))
            return true
        } catch (e) {
            if (e.code !== "EEXIST") throw e
        }
        let owner = 0
        try {
            owner = parseInt(fs.readFileSync(path.join(INSTALL_LOCK, "pid"), "utf8"), 10)
        } catch {
            // Between the owner's mkdir and its pid write: give it a moment.
        }
        if (owner && !pidAlive(owner)) {
            fs.rmSync(INSTALL_LOCK, { recursive: true, force: true })
            continue
        }
        if (Date.now() > deadline) {
            console.error(`ensure-js-deps: another npm ci has held ${path.relative(ROOT, INSTALL_LOCK)} for 10 minutes (pid ${owner || "unknown"}).`)
            console.error("  If nothing is installing, delete that directory and run again.")
            process.exit(1)
        }
        if (!announced) {
            console.log(`ensure-js-deps: waiting for another npm ci in this checkout (pid ${owner || "unknown"})...`)
            announced = true
        }
        sleep(500)
        if (inSync()) return false
    }
}

if (!fs.existsSync(LOCKFILE)) {
    console.error(`ensure-js-deps: ${path.relative(ROOT, LOCKFILE)} not found`)
    process.exit(1)
}

if (inSync()) process.exit(0)

// npm ci through a link empties the checkout it points at.
const MODULES = path.join(JS_DIR, "node_modules")
if (fs.lstatSync(MODULES, { throwIfNoEntry: false })?.isSymbolicLink()) {
    console.error(`ensure-js-deps: ${REL}/node_modules links to ${fs.readlinkSync(MODULES)}, which does not match ${REL}/package-lock.json. Not installing: npm ci would wipe that checkout's packages. Remove the link and run again.`)
    process.exit(1)
}

if (process.argv.includes("--check")) {
    console.log(`ensure-js-deps: ${REL}/node_modules does not match ${REL}/package-lock.json (run: cd ${REL} && npm ci)`)
    process.exit(1)
}

function install() {
    // Re-check under the lock: an install may have finished just before we took it.
    if (inSync()) return 0
    const why = !fs.existsSync(path.join(JS_DIR, "node_modules"))
        ? `${REL}/node_modules is missing`
        : stampedHash()
            ? `${REL}/package-lock.json changed since the last install`
            : `${REL}/node_modules has no install stamp yet`
    console.log(`ensure-js-deps: ${why}; running npm ci...`)
    const hash = lockHash()
    // npm is npm.cmd on Windows, which spawn only runs through a shell.
    const r = spawnSync(WIN ? "npm.cmd" : "npm", ["ci", "--no-audit", "--no-fund"], {
        cwd: JS_DIR, stdio: "inherit", shell: WIN,
    })
    if (r.status !== 0) {
        console.error(`ensure-js-deps: npm ci failed (exit ${r.status ?? r.signal ?? r.error?.message}).`)
        console.error(`  The build would run against a stale or partial ${REL}/node_modules, so it stops here.`)
        console.error("  Fix the npm error above (offline? registry down?) and run again.")
        return 1
    }
    fs.writeFileSync(STAMP, hash + "\n")
    console.log(`ensure-js-deps: ${REL}/node_modules is in sync with ${REL}/package-lock.json`)
    return 0
}

if (!acquireLock()) process.exit(0)
// process.exit skips a finally, so the lock is released before exiting.
let code = 1
try {
    code = install()
} finally {
    fs.rmSync(INSTALL_LOCK, { recursive: true, force: true })
}
process.exit(code)
