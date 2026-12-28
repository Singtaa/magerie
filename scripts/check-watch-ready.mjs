#!/usr/bin/env node
// check-watch-ready.mjs: by hand after a change to build.js's watch mode or
// the -Dev launch in run.sh / run.ps1 (about 5 s, no app).
//
// The watcher's first build rewrites js/dist/bundle.js, and hot reload
// reloads an app that is already up on it, before the document the app was
// opened with is open, so -Dev -Mal comes up on an empty Main Board. So
// `build.js --watch --ready <file>` writes the file once that build is on
// disk, and the launchers start the app only after it. This starts a watcher
// that way, waits for the file, then reads the bundle's id for a few seconds:
// a new id after the file is the reload a just-started app would take.
//
//   node scripts/check-watch-ready.mjs
//
// It rebuilds js/dist/bundle.js, as any build does. Exit 0 pass, 1 fail.

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const JS = path.join(ROOT, "js")
const BUNDLE = path.join(JS, "dist", "bundle.js")
const READY_WAIT_MS = 30000
const QUIET_MS = 3000

const sleep = ms => new Promise(r => setTimeout(r, ms))
const bundleId = () => {
    try { return fs.readFileSync(BUNDLE, "utf8").slice(0, 80).match(/magerie-bundle-id:([^*]+)\*/)?.[1] ?? "" } catch { return "" }
}

async function check() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-ready-"))
    const ready = path.join(dir, "ready")
    const t0 = Date.now()
    const at = () => `+${((Date.now() - t0) / 1000).toFixed(1)} s`
    const ids = [{ id: bundleId(), at: "start" }]
    const note = () => { const id = bundleId(); if (id !== ids[ids.length - 1].id) ids.push({ id, at: at() }) }
    const watcher = spawn(process.execPath, ["build.js", "--watch", "--ready", ready], { cwd: JS, stdio: "ignore" })
    let exited = false
    watcher.on("exit", () => { exited = true })
    try {
        while (!fs.existsSync(ready) && !exited && Date.now() - t0 < READY_WAIT_MS) { note(); await sleep(20) }
        note()
        if (!fs.existsSync(ready)) return { fail: exited ? "the watcher exited and wrote no ready file" : `no ready file in ${READY_WAIT_MS / 1000} s`, ids }
        const readyAt = at(), seen = ids.length
        for (const end = Date.now() + QUIET_MS; Date.now() < end; await sleep(20)) note()
        if (ids.length > seen) return { fail: `the bundle was rewritten after the ready file (${readyAt})`, ids }
        return { ok: `ready file at ${readyAt}, the bundle unchanged for ${QUIET_MS / 1000} s after it`, ids }
    } finally {
        // build.js disposes esbuild on SIGTERM, then exits.
        if (!exited) await new Promise(r => { watcher.once("exit", r); watcher.kill() })
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
    const r = await check()
    console.log(`bundle ids: ${r.ids.map(e => `${e.id || "(none)"} at ${e.at}`).join(", ")}`)
    console.log(r.ok ? `PASS: ${r.ok}` : `FAIL: ${r.fail}`)
    process.exit(r.ok ? 0 : 1)
}
