// #781: an autosave tick builds its payload on the main thread and writes
// the backup on a TaskQueue worker; the main-thread completion then made
// that backup the document's backupPath. An explicit backup is written at
// once. So an autosave whose completion lands after a later explicit backup
// pointed backupPath (and session.json) back at the older backup, and crash
// recovery restored older work than the newest whole backup.
//
// No seam needed to order it: the completion runs on the main thread, so it
// cannot land until this test yields, by which time the explicit backup has
// been written.

import { describe, test, expect, wallSleep } from "./framework"
import type { NativeSessionDocument, SessionHandle } from "../src/magerie"

function privateRoot(): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-session-order-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
}

function launch(root: string): SessionHandle {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const s = magerie.session.create({ autoSaveIntervalMs: 0, rootDir: root })!
    s.initialize()
    return s
}

const doc = (id: string): NativeSessionDocument => ({
    id, filePath: "", backupPath: "", lastBackupAt: "", name: id, isDirty: true, viewportJson: `{"x":0,"y":0,"zoom":1}`,
})

const payload = (tag: string) =>
    `{"document":{"meta":{"name":"${tag}"}},"viewport":{},"backedUpAt":"2026-10-11T00:00:00.000Z","tag":"${tag}"}`

describe("an autosave that finishes after a later backup", () => {
    test("backupPath stays on the later backup, and recovery reads it", async () => {
        const root = privateRoot()
        try {
            const d = doc("doc-781")
            const s = launch(root)
            let explicitPath = ""
            let autoSaveDone = false
            try {
                s.start()
                s.registerDocument(d)
                s.onChange(ev => {
                    if (ev.kind === "backupComplete" && ev.backupTrigger === "autoSave") autoSaveDone = true
                })
                let tag = "autosave"
                s.setBackupCallback(() => payload(tag))
                // The autosave's write goes to a worker; its completion waits
                // for the main thread.
                expect(s.requestBackup(d.id, "autoSave")).toBe(true)
                tag = "explicit"
                expect(s.requestBackup(d.id)).toBe(true)
                explicitPath = s.getDocument(d.id)?.backupPath ?? ""
                expect(explicitPath.length).toBeGreaterThan(0)
                expect(autoSaveDone).toBe(false)   // liveness: the autosave completes after, not before

                const start = Date.now()
                while (!autoSaveDone && Date.now() - start < 5000) await wallSleep(10)
                expect(autoSaveDone).toBe(true)

                expect(s.getDocument(d.id)?.backupPath).toBe(explicitPath)
            } finally {
                s.release()   // no stop(): the process is gone
            }

            const next = launch(root)
            try {
                const crash = next.checkForCrash()
                expect(crash.recoverableDocuments.length).toBe(1)
                const backupPath = crash.recoverableDocuments[0].backupPath
                expect(backupPath).toBe(explicitPath)
                expect((JSON.parse(next.readBackup(backupPath)) as { tag: string }).tag).toBe("explicit")
            } finally {
                next.release()
            }
        } finally {
            magerie.fs.deleteRecursive(root)
        }
    })
})
