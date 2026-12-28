#!/usr/bin/env node
// golden-sessions.mjs: the golden path's session folders across a forced
// stop (#1128). A step whose quit has to fall back to SIGKILL leaves the
// killed app's session folders (<appData>/session/instances/<id>) behind,
// and the next launch then stops the whole run at Recover Document? The
// folders a launch made are the launched app's; after a forced stop they are
// moved aside (kept with the run's logs), and the folders that were there
// before the launch stay. A step that kills on purpose to test recovery
// kills by its own hand and keeps them.
//
//   node scripts/golden-sessions.mjs --self-check   (run by test.sh)

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const instancesDir = (appData) => path.join(appData, "session", "instances")

/** The session folder names under `appData` now. */
export function listInstances(appData) {
    try { return fs.readdirSync(instancesDir(appData)) } catch { return [] }
}

/** Move the folders that are not in `before` (the launch made them) into
 *  `<aside>`; returns their names. */
export function setAsideSessions(appData, before, aside) {
    const made = listInstances(appData).filter((d) => !before.has(d))
    if (made.length === 0) return []
    fs.mkdirSync(aside, { recursive: true })
    const moved = []
    for (const d of made) {
        try {
            fs.renameSync(path.join(instancesDir(appData), d), path.join(aside, d))
            moved.push(d)
        } catch { /* gone */ }
    }
    return moved
}

function selfCheck() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "golden-sessions-"))
    try {
        const appData = path.join(root, "home", ".magerie")
        const aside = path.join(root, "killed-sessions-1")
        const make = (id) => {
            fs.mkdirSync(path.join(instancesDir(appData), id, "backups"), { recursive: true })
            fs.writeFileSync(path.join(instancesDir(appData), id, "session.json"), "{}")
        }
        const fail = (why) => { console.error(`golden-sessions: ${why}`); process.exitCode = 1 }

        // No session folder yet: nothing moves.
        if (setAsideSessions(appData, new Set(), aside).length !== 0) fail("moved something from a missing instances folder")
        make("old-crash")
        const before = new Set(listInstances(appData))
        // The launch makes one folder a window, two windows here.
        make("launched-a")
        make("launched-b")
        const moved = setAsideSessions(appData, before, aside).sort()
        if (JSON.stringify(moved) !== JSON.stringify(["launched-a", "launched-b"])) fail(`moved ${JSON.stringify(moved)}, not the launch's two`)
        if (JSON.stringify(listInstances(appData)) !== JSON.stringify(["old-crash"])) fail(`left ${JSON.stringify(listInstances(appData))}, not the folder from before the launch`)
        if (!fs.existsSync(path.join(aside, "launched-a", "session.json"))) fail("the moved folder lost its contents")
        // A second call moves nothing more.
        if (setAsideSessions(appData, before, aside).length !== 0) fail("moved a folder twice")
        if (!process.exitCode) console.log("golden-sessions: a forced stop moves aside only the folders its launch made")
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv.includes("--self-check")) selfCheck()
    else console.log("usage: node scripts/golden-sessions.mjs --self-check")
}
