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
import { describe, test, expect, mountTestHarness, flushAll, wallSleep, click, pressKey, elementExists, getText } from "./framework"
import { View } from "magerie-react"
import {
    SessionManager,
    generateSessionDocId,
    type BackupData,
} from "../src/document"
import { createDocument, openDocumentForEdit, openRecoveredArchive, deleteDraftIfDraftPath, useSession } from "../src/document"
import type { MagerieDocument, UseSessionResult } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { ConfirmDialog } from "../src/components"
import { useRecoveryPrompt } from "../src/app/useRecoveryPrompt"
import type { RecoveryPrompt } from "../src/app/types"
import { mountProductionApp } from "./test-helpers"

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
async function crashWith(rootDir: string, name: string, archive: boolean, filePath: string | null = null): Promise<string> {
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
    mgr.trackDocument(id, name, filePath, VIEWPORT, true)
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

// #1525: Windows holds a killed process's file locks a moment longer than the
// process lives (half a second, measured). A Magerie started right after the
// crash found the lock taken, looked once, and offered no Restore.
describe("a crashed session whose lock is still taken (#1525)", () => {
    const DEAD_PID = 2147483646   // no process has it, on either platform

    const read = (path: string) => {
        const r = magerie.fs.readFile(path)
        if (!r.ok) throw new Error(`cannot read ${path}: ${r.error.message}`)
        return r.value
    }

    /** Crash a session, move it to the folder a dead process would have left
     *  (the name starts with its pid) and take its lock, as the dying process
     *  still does. `claimed`: the holder is a running Magerie that offers it. */
    async function crashedButLocked(rootDir: string, claimed: boolean) {
        await crashWith(rootDir, "Still Locked", false)
        const instances = magerie.fs.join(rootDir, "instances")
        const listed = magerie.fs.readDir(instances)
        if (!listed.ok || listed.value.length !== 1) throw new Error("expected one crashed session")
        const old = listed.value[0].path
        const dir = magerie.fs.join(instances, `${DEAD_PID}-1-1`)
        const state = JSON.parse(read(magerie.fs.join(old, "session.json")))
        const backup = magerie.fs.join(dir, "backups", state.documents[0].backupPath.split(/[\\/]/).pop())
        magerie.fs.mkdir(magerie.fs.dirname(backup), true)
        magerie.fs.writeFile(backup, read(state.documents[0].backupPath))
        state.documents[0].backupPath = backup
        magerie.fs.writeFile(magerie.fs.join(dir, "session.json"), JSON.stringify(state))
        magerie.fs.deleteRecursive(old)

        const holder = new SessionManager({ autoSaveInterval: 0, rootDir })
        await holder.initialize()
        expect((await holder.checkForCrash()).recoverableDocuments.map(d => d.name)).toEqual(["Still Locked"])
        // The claim names the claimer's pid, as the claimer's own folder does.
        const claim = magerie.fs.join(dir, "claimed")
        expect(read(claim)).toBe(holder.getSessionDir().split(/[\\/]/).pop()!.split("-")[0])
        if (!claimed) magerie.fs.delete(claim)
        return { holder, dir }
    }

    /** The session hook and the question it leads to, as App has them. */
    interface Hook { api: UseSessionResult | null; prompt: RecoveryPrompt | null; ran: string[] }

    function mountHook(rootDir: string): Hook {
        const hook: Hook = { api: null, prompt: null, ran: [] }
        function Harness() {
            const s = useSession({ autoSaveInterval: 0, rootDir })
            const run = (what: string) => async () => { hook.ran.push(`${what} with ${names(hook).length} offered, ready ${s.isReady}`) }
            hook.api = s
            hook.prompt = useRecoveryPrompt({ session: s, recover: run("restore"), dismiss: run("dismiss") })
            return <View testID="crash-restore-harness" />
        }
        mountTestHarness(<Harness />)
        return hook
    }

    const names = (hook: Hook) => hook.api!.crashInfo?.recoverableDocuments.map(d => d.name) ?? []

    test("the app asks at once, keeps an early answer, and runs it when the lock is free", async () => {
        const rootDir = testRoot()
        const { holder } = await crashedButLocked(rootDir, false)
        try {
            const hook = mountHook(rootDir)
            // The app asks while the lock is taken, and keeps an answer.
            await until(() => !!hook.api?.crashStillLocked, "the question")
            expect(`shown ${hook.prompt!.show}: ${hook.prompt!.dialog.message}`).toBe("shown true: Magerie didn’t shut down cleanly. You can restore your board.")
            await hook.prompt!.answer("restore")
            for (let i = 0; i < 10; i++) { flushAll(); await wallSleep(5) }
            expect(`ready ${hook.api!.isReady}, ran ${hook.ran.length}: ${hook.prompt!.dialog.message}`).toBe("ready false, ran 0: Restoring your board…")
            holder.dispose()
            await until(() => hook.ran.length > 0, "the kept answer")
            for (let i = 0; i < 5; i++) { flushAll(); await wallSleep(5) }
            expect(names(hook)).toEqual(["Still Locked"])
            expect(hook.ran).toEqual(["restore with 1 offered, ready true"])
            expect(hook.prompt!.dialog.waiting).toBe(true)
        } finally {
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a lock that never comes free ends the wait, and the next start offers the board", async () => {
        const rootDir = testRoot()
        const { holder } = await crashedButLocked(rootDir, false)
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            const hook = mountHook(rootDir)
            await until(() => !!hook.api?.crashStillLocked, "the question")
            await hook.prompt!.answer("dismiss")
            expect(hook.prompt!.dialog.message).toBe("One moment…")
            // The whole wait, on the timer clock.
            for (let i = 0; i < 2000 && !hook.api!.isReady; i++) {
                magerie.advanceTime(250)
                flushAll()
                await Promise.resolve()
            }
            await until(() => !!hook.api?.isReady, "the wait to end")
            for (let i = 0; i < 5; i++) { flushAll(); await wallSleep(5) }
            // Nothing could be offered, so nothing is thrown away.
            expect(names(hook)).toEqual([])
            expect(`ran ${hook.ran.length}, shown ${hook.prompt!.show}`).toBe("ran 0, shown false")
            holder.dispose()
            await next.initialize()
            expect((await next.checkForCrash()).recoverableDocuments.map(d => d.name)).toEqual(["Still Locked"])
        } finally {
            next.dispose()
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a board another running window offers is not waited for", async () => {
        const rootDir = testRoot()
        const { holder } = await crashedButLocked(rootDir, true)
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await next.initialize()
            const crash = await next.checkForCrash()
            expect(`offered ${crash.recoverableDocuments.length}, still locked ${crash.stillLocked}`).toBe("offered 0, still locked 0")
        } finally {
            next.dispose()
            holder.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })
})

// A click beside the question, or Escape, was a Dismiss, and Dismiss deletes
// the crashed board for good.
describe("only its buttons answer the question after a crash", () => {
    interface Shown { dir: string; restores: number; dismissed: number; finish: (error?: Error) => void; answer: RecoveryPrompt["answer"] }

    /** A crashed session with the question over it, as App shows it. Restore
     *  runs until `finish`; Dismiss is the session's own. */
    async function ask(rootDir: string): Promise<Shown> {
        await crashWith(rootDir, "Lost Work", false)
        const listed = magerie.fs.readDir(magerie.fs.join(rootDir, "instances"))
        if (!listed.ok || listed.value.length !== 1) throw new Error("expected one crashed session")
        const shown: Shown = { dir: listed.value[0].path, restores: 0, dismissed: 0, finish: () => {}, answer: async () => {} }
        function Harness() {
            const session = useSession({ autoSaveInterval: 0, rootDir })
            const prompt = useRecoveryPrompt({
                session,
                recover: () => {
                    shown.restores++
                    return new Promise<void>((done, fail) => { shown.finish = e => { if (e) fail(e); else done() } })
                },
                dismiss: async () => { shown.dismissed++; await session.dismissRecovery() },
            })
            shown.answer = prompt.answer
            return (
                <View testID="crash-restore-harness" style={{ flex: 1 }}>
                    {prompt.show && <ConfirmDialog {...prompt.dialog} />}
                </View>
            )
        }
        mountTestHarness(<Harness />)
        await until(() => elementExists("confirm-dialog"), "the question")
        return shown
    }

    async function settle() { for (let i = 0; i < 5; i++) { flushAll(); await wallSleep(5) } }

    function clickBeside() {
        const r = magerie.findElementByTestId("confirm-dialog-backdrop")!.getScreenRect!()!
        magerie.injectClick(r.x + 10, r.y + 10)
    }

    const state = (s: Shown) => `${elementExists("confirm-dialog") ? getText("confirm-dialog-title") : "no question"}, restores ${s.restores}, dismissed ${s.dismissed}, crashed board ${magerie.fs.exists(s.dir) ? "kept" : "gone"}`

    async function inARoot(run: (rootDir: string) => Promise<void>) {
        const rootDir = testRoot()
        try {
            await run(rootDir)
        } finally {
            mountTestHarness(<View />)
            magerie.fs.deleteRecursive(rootDir)
        }
    }

    test("a click beside it and Escape do nothing", () => inARoot(async rootDir => {
        const s = await ask(rootDir)
        clickBeside()
        await settle()
        expect(state(s)).toBe("Recover Document?, restores 0, dismissed 0, crashed board kept")
        pressKey("Escape", "Escape")
        await settle()
        expect(state(s)).toBe("Recover Document?, restores 0, dismissed 0, crashed board kept")
    }))

    test("Dismiss asks once more before it deletes the board", () => inARoot(async rootDir => {
        const s = await ask(rootDir)
        click("confirm-dialog-cancel")
        await settle()
        expect(state(s)).toBe("Delete the unsaved work?, restores 0, dismissed 0, crashed board kept")
        expect(getText("confirm-dialog-message")).toBe("Magerie can’t restore Lost Work after this.")
        clickBeside()
        pressKey("Escape", "Escape")
        await settle()
        expect(state(s)).toBe("Delete the unsaved work?, restores 0, dismissed 0, crashed board kept")
        // Enter is the way back, never the way out.
        pressKey("Enter", "Enter")
        await settle()
        expect(state(s)).toBe("Recover Document?, restores 0, dismissed 0, crashed board kept")
        click("confirm-dialog-cancel")
        await settle()
        click("confirm-dialog-confirm")
        await until(() => !elementExists("confirm-dialog"), "the dismissal")
        expect(state(s)).toBe("no question, restores 0, dismissed 1, crashed board gone")
    }))

    test("once Restore is pressed, nothing else answers", () => inARoot(async rootDir => {
        const s = await ask(rootDir)
        click("confirm-dialog-confirm")
        // Before the next render, and after it.
        clickBeside()
        await settle()
        expect(getText("confirm-dialog-message")).toBe("Restoring your board…")
        expect([elementExists("confirm-dialog-confirm"), elementExists("confirm-dialog-cancel")]).toEqual([false, false])
        clickBeside()
        pressKey("Escape", "Escape")
        pressKey("Enter", "Enter")
        await settle()
        expect(state(s)).toBe("Recover Document?, restores 1, dismissed 0, crashed board kept")
        s.finish()
        await settle()
        expect(state(s)).toBe("Recover Document?, restores 1, dismissed 0, crashed board kept")
    }))

    test("a Restore that fails asks again", () => inARoot(async rootDir => {
        const s = await ask(rootDir)
        const failed = s.answer("restore").then(() => "fine", (e: Error) => e.message)
        await settle()
        s.finish(new Error("disk full"))
        expect(await failed).toBe("disk full")
        await settle()
        expect(getText("confirm-dialog-message")).toBe("Magerie didn’t shut down cleanly. You can restore Lost Work.")
        expect(elementExists("confirm-dialog-confirm")).toBe(true)
    }))
})

// Two windows can wait for one crash. The one that gets the board says so at
// once with the file's owner file, or the other opens the old file beside it.
describe("a crashed board's file belongs to the window that asks about it (#1525)", () => {
    const holds = (path: string) => magerie.document!._ownersForTests().held.includes(path)

    async function appAfterCrash(body: (path: string) => Promise<void>, launchedWithIt = false): Promise<void> {
        const path = magerie.fs.join(magerie.fs.tempDir, `crashed-owner-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`)
        const saved = createDocument(path, "Lost Work")
        if (!saved.ok) throw new Error(saved.error.message)
        saved.value.save()
        saved.value.close()
        await crashWith(magerie.session!._defaultRootForTests(true), "Lost Work", true, path)
        try {
            mountProductionApp(launchedWithIt ? { document: path } : {})
            await until(() => elementExists("confirm-dialog"), "the question")
            await body(path)
        } finally {
            mountTestHarness(<></>)
            await until(() => magerie.document!._ownersForTests().claiming.length === 0, "the claims")
            magerie.document!.releaseOwner(path)
            magerie.fs.delete(path)
        }
    }

    async function dismiss(): Promise<void> {
        click("confirm-dialog-cancel")
        await until(() => getText("confirm-dialog-title") === "Delete the unsaved work?", "the second question")
        click("confirm-dialog-confirm")
        await until(() => !elementExists("confirm-dialog"), "the dismissal")
    }

    test("from the question on, and after Restore", () => appAfterCrash(async path => {
        expect(getText("confirm-dialog-title")).toBe("Recover Document?")
        await until(() => holds(path), "the claim while the question is up")
        click("confirm-dialog-confirm")
        await until(() => !elementExists("confirm-dialog"), "the restore")
        await wallSleep(100)
        flushAll()
        expect([holds(path), elementExists("confirm-dialog")]).toEqual([true, false])
    }))

    test("Dismiss lets it go", () => appAfterCrash(async path => {
        await until(() => holds(path), "the claim while the question is up")
        await dismiss()
        await until(() => !holds(path), "the release")
        expect(magerie.fs.exists(magerie.document!.ownerFilePath(path))).toBe(false)
    }))

    test("Dismiss in a window started with that file opens it, still its own", () => appAfterCrash(async path => {
        await dismiss()
        await until(() => getText("titlebar-document-name").includes("crashed-owner") || holds(path), "the open")
        await wallSleep(200)
        flushAll()
        expect([holds(path), magerie.fs.exists(magerie.document!.ownerFilePath(path)), elementExists("confirm-dialog")]).toEqual([true, true, false])
    }, true))
})
