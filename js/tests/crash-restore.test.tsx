// A restored document survives its recovery (#734).
//
// Restore opens the crashed instance's sidecar .mage as the live document,
// then clears the crash state, which removes that instance's dir. Two things
// went wrong there, both found by the Windows real-app proof:
//
// 1. The document was opened IN PLACE, inside the dir being removed. Windows
//    cannot delete a file SQLite holds open, so the dir stayed and the next
//    launch would offer a document the user had already recovered. The Mac
//    unlinks it, so the open document's file vanished under it.
// 2. The app tracks its document as soon as the session hook is ready, which
//    during a recovery prompt is before the session runs, so the native side
//    drops it, and starting the session afterwards begins with no documents.
//    Nothing was backed up after a recovery, Restore or Dismiss: a crash of
//    the recovering instance lost the recovered work.

import React, { useEffect } from "react"
import { describe, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import { View } from "magerie-react"
import {
    SessionManager,
    generateSessionDocId,
    type BackupData,
} from "../src/document"
import { createDocument, openDocumentForEdit, openRecoveredArchive, deleteDraftIfDraftPath, useSession } from "../src/document"
import type { MagerieDocument, UseSessionResult } from "../src/document"
import { getNodeRegistry } from "../src/nodes"

function testRoot(): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-session-test-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
}

function mockDocument(name: string): MagerieDocument {
    return {
        schemaVersion: "1.0.0",
        meta: { name, author: null, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() },
        graph: { nodes: [], connections: [] },
        assets: [],
    }
}

const VIEWPORT = { x: 0, y: 0, scale: 1 }

/** Run an instance on `rootDir` that tracks one dirty document, backs it up
 *  (with a sidecar .mage when `archive`), then dies: its lock is released and
 *  its dir stays, which is what a crash looks like to the next launch. */
async function crashWith(rootDir: string, name: string, archive: boolean): Promise<string> {
    const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
    await mgr.initialize()
    await mgr.startSession()
    const id = generateSessionDocId()
    mgr.setBackupCallback((docId, backupStem): BackupData | null => {
        if (docId !== id) return null
        let archivePath: string | undefined
        if (archive) {
            archivePath = `${backupStem}.mage`
            const created = createDocument(archivePath, name)
            if (!created.ok) return null
            created.value.writeAssetText("recovered-marker", "layerData", "\"from the crashed instance\"")
            created.value.save()
            created.value.close()
        }
        return { document: mockDocument(name), viewport: VIEWPORT, backedUpAt: new Date().toISOString(), archivePath }
    })
    mgr.trackDocument(id, name, null, VIEWPORT, true)
    await mgr._triggerAutoSaveTickForTests()
    if (!mgr.getTrackedDocuments()[0]?.backupPath) throw new Error("the crashed instance never backed up")
    mgr.dispose()
    return id
}

/** Poll across real time (the session hook's init is async) until `ready`. */
async function until(ready: () => boolean, what: string, ms = 3000): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) {
        flushAll()
        if (ready()) return
        await wallSleep(5)
    }
    throw new Error(`timed out waiting for ${what}`)
}

describe("a restored document survives its recovery (#734)", () => {
    test("restore: the crashed dir is removed, and the restored document still has a file of its own", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        await crashWith(rootDir, "Restore Me", true)

        const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
        let restoredPath = ""
        try {
            await mgr.initialize()
            const crash = await mgr.checkForCrash()
            expect(crash.recoverableDocuments.length).toBe(1)
            const data = await mgr.readBackup(crash.recoverableDocuments[0].backupPath!)
            const archivePath = data?.archivePath ?? ""
            // Liveness: the crashed instance's archive is there to restore.
            expect(archivePath !== "" && magerie.fs.exists(archivePath)).toBe(true)
            // <root>/instances/<id>/backups/<file>.mage
            const crashedDir = magerie.fs.dirname(magerie.fs.dirname(archivePath))

            // What handleCrashRecover does: open the archive as the live
            // document, then Restore clears the crash state.
            const opened = openRecoveredArchive(archivePath, getNodeRegistry())
            if (!opened.ok) throw new Error(`restore could not open the archive: ${opened.error.message}`)
            const handle = opened.value.handle
            restoredPath = handle.filePath
            await mgr.clearCrashState()

            // The restored document keeps working: an edit saves, and reads back.
            const wrote = handle.writeAssetText("after-restore", "layerData", "\"edited after the restore\"")
            handle.save()
            handle.close()
            const reread = magerie.fs.exists(restoredPath) ? openDocumentForEdit(restoredPath, getNodeRegistry()) : null
            const kept = !!reread && reread.ok && reread.value.hasAsset("recovered-marker") && reread.value.hasAsset("after-restore")
            if (reread?.ok) reread.value.close()

            expect([
                `crashed dir removed: ${!magerie.fs.exists(crashedDir)}`,
                `restored document outside the session root: ${!restoredPath.startsWith(rootDir)}`,
                `edit after restore written: ${wrote}`,
                `restored document on disk with its content and the edit: ${kept}`,
            ]).toEqual([
                "crashed dir removed: true",
                "restored document outside the session root: true",
                "edit after restore written: true",
                "restored document on disk with its content and the edit: true",
            ])
        } finally {
            mgr.dispose()
            deleteDraftIfDraftPath(restoredPath)
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    // Dismiss; the #953 test below checks the same after a Restore (finishRestore).
    test("after a recovery, the open document is tracked in the recovering instance's session", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        await crashWith(rootDir, "Crashed Earlier", false)

        const hook: { api: UseSessionResult | null } = { api: null }
        const docId = generateSessionDocId()
        function Harness() {
            const s = useSession({ autoSaveInterval: 0, rootDir })
            hook.api = s
            // As index.tsx does: track the open document once the hook is ready.
            useEffect(() => {
                if (!s.isReady) return
                s.trackDocument({ sessionId: docId, buildDocument: () => mockDocument("Open Now"), name: "Open Now", filePath: null, isDirty: true, viewport: VIEWPORT })
                // eslint-disable-next-line react-hooks/exhaustive-deps
            }, [s.isReady])
            return <View testID="crash-restore-harness" />
        }
        try {
            mountTestHarness(<Harness />)
            await until(() => !!hook.api?.isReady, "the session hook")
            // Liveness: the prompt really is up, so the document was tracked during it.
            expect(hook.api!.crashInfo?.crashed === true && hook.api!.crashInfo.recoverableDocuments.length === 1).toBe(true)

            await hook.api!.dismissRecovery()
            await until(() => hook.api!.crashInfo === null, "the recovery to clear")
            const tracked = hook.api!.getTrackedDocuments().map(d => `${d.name} dirty=${d.isDirty}`)
            expect(tracked).toEqual(["Open Now dirty=true"])
        } finally {
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(rootDir)
        }
    })
})

// #953: a restored recording whose segments did not all copy still reads
// them from the crashed session's folder, so that restore keeps it.
describe("a restore that could not copy everything keeps the crashed session (#953)", () => {
    test("finishRestore with keepCrashed leaves the crashed dir, and the session still runs", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        await crashWith(rootDir, "Recording", true)

        const hook: { api: UseSessionResult | null } = { api: null }
        const docId = generateSessionDocId()
        function Harness() {
            const s = useSession({ autoSaveInterval: 0, rootDir })
            hook.api = s
            useEffect(() => {
                if (!s.isReady) return
                s.trackDocument({ sessionId: docId, buildDocument: () => mockDocument("Restored"), name: "Restored", filePath: null, isDirty: true, viewport: VIEWPORT })
                // eslint-disable-next-line react-hooks/exhaustive-deps
            }, [s.isReady])
            return <View testID="crash-restore-harness" />
        }
        try {
            mountTestHarness(<Harness />)
            await until(() => !!hook.api?.isReady, "the session hook")
            const backupPath = hook.api!.crashInfo?.recoverableDocuments[0]?.backupPath ?? ""
            // Liveness: there is a crashed session to keep.
            expect(backupPath !== "" && magerie.fs.exists(backupPath)).toBe(true)
            const crashedDir = magerie.fs.dirname(magerie.fs.dirname(backupPath))
            await hook.api!.finishRestore({ keepCrashed: true })
            await until(() => hook.api!.crashInfo === null, "the recovery to resolve")
            expect([
                `crashed dir kept: ${magerie.fs.exists(crashedDir)}`,
                `tracked: ${hook.api!.getTrackedDocuments().map(d => d.name).join(",")}`,
            ]).toEqual(["crashed dir kept: true", "tracked: Restored"])
        } finally {
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(rootDir)
        }
    })
})

// #954: after a restore nothing was backed up until the first autosave tick,
// and the crashed session was already gone, so a second crash in between lost
// the restored work. The restore now backs up at once, and the crashed session
// stays until this session holds a backup with its archive (or the board is
// saved): a manifest-only backup, after a failed bake, has no paint.
describe("a restored board is protected from the restore on (#954)", () => {
    async function restoreHeld(tag: string) {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        await crashWith(rootDir, tag, true)
        // What the bake does: "hold" defers (not ready), "fail" falls back to a
        // manifest-only backup, "archive" writes the archive.
        const probe = { api: null as UseSessionResult | null, bake: "hold" as "hold" | "fail" | "archive", bakes: 0 }
        const docId = generateSessionDocId()
        function Harness() {
            const s = useSession({
                autoSaveInterval: 0, rootDir,
                bakeBackupArchive: (_docId, archivePath) => {
                    probe.bakes++
                    if (probe.bake === "hold") return "deferred"
                    if (probe.bake === "fail") return false
                    const created = createDocument(archivePath, tag)
                    if (!created.ok) return false
                    created.value.save()
                    created.value.close()
                    return true
                },
            })
            probe.api = s
            useEffect(() => {
                if (!s.isReady) return
                s.trackDocument({ sessionId: docId, buildDocument: () => mockDocument(tag), name: tag, filePath: null, isDirty: true, viewport: VIEWPORT })
                // eslint-disable-next-line react-hooks/exhaustive-deps
            }, [s.isReady])
            return <View testID="crash-restore-harness" />
        }
        mountTestHarness(<Harness />)
        await until(() => !!probe.api?.isReady, "the session hook")
        const backupPath = probe.api!.crashInfo?.recoverableDocuments[0]?.backupPath ?? ""
        const crashedDir = magerie.fs.dirname(magerie.fs.dirname(backupPath))
        await probe.api!.finishRestore()
        await until(() => probe.bakes > 0, "the restore's backup")
        return { rootDir, probe, docId, crashedDir }
    }

    test("the restore backs up at once; the crashed session goes when a backup with its archive lands", async () => {
        const r = await restoreHeld("Restored Board")
        try {
            expect(`while held, crashed dir: ${magerie.fs.exists(r.crashedDir)}`).toBe("while held, crashed dir: true")
            // The bake fails: a manifest-only backup lands, and the crashed
            // session's archive is still the only one with the paint.
            r.probe.bake = "fail"
            r.probe.api!.retryAutoSave(r.docId)
            await until(() => !!r.probe.api!.getTrackedDocuments()[0]?.backupPath, "the manifest-only backup to land")
            expect(`after a manifest-only backup, crashed dir: ${magerie.fs.exists(r.crashedDir)}`).toBe("after a manifest-only backup, crashed dir: true")
            r.probe.bake = "archive"
            const manifestOnly = r.probe.api!.getTrackedDocuments()[0]?.backupPath
            r.probe.api!.retryAutoSave(r.docId)
            await until(() => r.probe.api!.getTrackedDocuments()[0]?.backupPath !== manifestOnly, "the archive backup to land")
            await until(() => !magerie.fs.exists(r.crashedDir), "the crashed session to clear")
        } finally {
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(r.rootDir)
        }
    })

    test("a restored board saved before any backup clears the crashed session", async () => {
        const r = await restoreHeld("Saved Board")
        try {
            expect(`while held, crashed dir: ${magerie.fs.exists(r.crashedDir)}`).toBe("while held, crashed dir: true")
            r.probe.api!.updateDocument(r.docId, { isDirty: false })
            await until(() => !magerie.fs.exists(r.crashedDir), "the crashed session to clear")
        } finally {
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(r.rootDir)
        }
    })
})

// #955: a crash with two windows open left two sessions, and the recovering
// window offered both, restored the first and deleted the second's unseen.
describe("a crash with two windows open: each gets a window (#955)", () => {
    test("this window offers one, opens a window for the other, and recovery keeps the other", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        await crashWith(rootDir, "First Window", true)
        await crashWith(rootDir, "Second Window", true)

        const hook: { api: UseSessionResult | null } = { api: null }
        let windowsOpened = 0
        function Harness() {
            hook.api = useSession({ autoSaveInterval: 0, rootDir, openWindow: () => { windowsOpened++ } })
            return <View testID="crash-restore-harness" />
        }
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            mountTestHarness(<Harness />)
            await until(() => !!hook.api?.isReady, "the session hook")
            const offered = hook.api!.crashInfo?.recoverableDocuments.map(d => d.name) ?? []
            // Dismiss; a Restore (finishRestore) ends the prompt the same way.
            await hook.api!.dismissRecovery()
            // The opened window's crash check.
            await next.initialize()
            const left = (await next.checkForCrash()).recoverableDocuments.map(d => d.name)
            expect([
                `offered here: ${offered.length}`,
                `windows opened: ${windowsOpened}`,
                `offered in the new window: ${left.length}`,
                `between them: ${[...offered, ...left].sort().join(", ")}`,
            ]).toEqual([
                "offered here: 1",
                "windows opened: 1",
                "offered in the new window: 1",
                "between them: First Window, Second Window",
            ])
        } finally {
            next.dispose()
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a test run never opens a window", () => {
        expect(magerie.window.openNew()).toBe(false)
    })
})
