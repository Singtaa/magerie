// #778 stage 0: a recovery archive is never under its final name until it
// is complete. The autosave built `<stem>.mage` in place (createDocument at
// the final name, then the bake, then save), so a kill or a failed bake
// mid-callback left a half-built `.mage` there. Recovery stayed away from it
// only by order (the `.json` that names it is written after a successful
// bake); #778's layer folder counts the archives on disk, so the rule is
// made true by construction: the archive is built as `<stem>.mage.part` and
// renamed after it is closed. A crashed instance's leftover `.part` is
// deleted when the next launch claims it, with the unnamed archives (#769).

import { describe, test, expect } from "./framework"
import { buildDocumentFile, openDocument } from "../src/document"
import type { NativeSessionDocument, SessionHandle } from "../src/magerie"

function scratchDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-archive-atomic-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
    magerie.fs.mkdir(dir)
    return dir
}

describe("a recovery archive reaches disk complete", () => {
    test("while it is being built, nothing is under its final name", () => {
        const dir = scratchDir("building")
        try {
            const path = magerie.fs.join(dir, "doc-1-1.mage")
            let checked = false
            let finalDuringBuild = true
            const r = buildDocumentFile(path, "Building", handle => {
                finalDuringBuild = magerie.fs.exists(path)
                checked = true
                handle.updateMeta({ name: "Building" })
                return handle.save()
            })
            expect(checked).toBe(true)   // liveness: the build ran
            expect(finalDuringBuild).toBe(false)
            expect(r.ok).toBe(true)
            expect(magerie.fs.exists(path)).toBe(true)
            expect(magerie.fs.exists(`${path}.part`)).toBe(false)
            const opened = openDocument(path)
            expect(opened.ok).toBe(true)
            if (opened.ok) expect(opened.value.document.meta.name).toBe("Building")
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("a build that throws leaves nothing under either name", () => {
        const dir = scratchDir("throws")
        try {
            const path = magerie.fs.join(dir, "doc-1-2.mage")
            let threw = false
            const r = buildDocumentFile(path, "Throws", () => {
                threw = true
                throw new Error("bake failed")
            })
            expect(threw).toBe(true)
            expect(r.ok).toBe(false)
            expect(magerie.fs.exists(path)).toBe(false)
            expect(magerie.fs.exists(`${path}.part`)).toBe(false)
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("a crashed instance's half-built archive is deleted when the next launch claims it", () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const root = scratchDir("crashed")
        try {
            const launch = (): SessionHandle => {
                const s = magerie.session!.create({ autoSaveIntervalMs: 0, rootDir: root })!
                s.initialize()
                return s
            }
            const d: NativeSessionDocument = {
                id: "doc-part", filePath: "", backupPath: "", lastBackupAt: "", name: "Part", isDirty: true,
                viewportJson: `{"x":0,"y":0,"zoom":1}`,
            }
            const s = launch()
            s.start()
            s.registerDocument(d)
            s.setBackupCallback(() => `{"document":{"meta":{"name":"Part"}},"viewport":{},"backedUpAt":"2026-10-11T00:00:00.000Z"}`)
            expect(s.requestBackup(d.id)).toBe(true)
            // The kill came mid-bake: the next archive was still a .part.
            const part = magerie.fs.join(s.getBackupsDir(), "doc-part-9999999999999.mage.part")
            expect(magerie.fs.writeFile(part, "half an archive").ok).toBe(true)
            s.release()   // no stop(): the process is gone

            const next = launch()
            try {
                const crash = next.checkForCrash()
                expect(crash.crashed).toBe(true)   // liveness: the instance was claimed
                expect(crash.recoverableDocuments.length).toBe(1)
                expect(magerie.fs.exists(part)).toBe(false)
            } finally {
                next.release()
            }
        } finally {
            magerie.fs.deleteRecursive(root)
        }
    })
})
