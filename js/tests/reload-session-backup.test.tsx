// A dev reload keeps a crash backup the whole way through (#1035).
//
// A reload (#1028) starts a new session for the new script and ends the old
// one, its folder and backups with it. Ended at once, the new session has no
// backup until its first autosave, about 30 s: a crash in that window (Win's
// lane 53: reload, stop by pid 5 s later) relaunched to no Recover prompt and
// an empty board. The bake the old script makes as the reload begins is a
// backup of the old session, and the old session goes only once the new one
// holds a backup with its archive, so a crash at any moment is offered the
// board.
//
// The runner cannot reload or crash itself. These drive the two sessions the
// way App does through useSession (backupForReload in the old script,
// takeOverSession in the new), and a crash is a dispose: the lock goes and the
// folder stays, as when the process dies. The whole reload on the real app is
// the golden path's step 5a.

import { describe, test, expect } from "./framework"
import { SessionManager, generateSessionDocId, createDocument, type BackupData, type MagerieDocument } from "../src/document"

const VIEWPORT = { x: -300, y: -150, scale: 1 }

function testRoot(): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-reload-backup-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
}

function manifest(name: string): MagerieDocument {
    return {
        schemaVersion: "1.0.0",
        meta: { name, author: null, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() },
        graph: { nodes: [], connections: [] },
        assets: [],
    }
}

/** A bake that writes a real archive carrying `marker`. */
function bakeWith(marker: string): (archivePath: string) => boolean {
    return (archivePath) => {
        const created = createDocument(archivePath, "Reloaded Board")
        if (!created.ok) return false
        created.value.writeAssetText("reload-marker", "layerData", JSON.stringify(marker))
        created.value.save()
        created.value.close()
        return true
    }
}

async function started(rootDir: string): Promise<SessionManager> {
    const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
    await mgr.initialize()
    await mgr.startSession()
    return mgr
}

/** The old script, as the reload begins: a dirty board, baked. */
async function oldScriptReloads(rootDir: string, docId: string): Promise<{ old: SessionManager; archivePath: string }> {
    const old = await started(rootDir)
    old.trackDocument(docId, "Reloaded Board", null, VIEWPORT, true)
    const archivePath = old.backupForReload(docId, () => ({ document: manifest("Reloaded Board"), viewport: VIEWPORT }), bakeWith("at the reload"))
    if (!archivePath) throw new Error("the reload's bake failed")
    return { old, archivePath }
}

/** The new script: its own session, crash-checked as at a boot, the board
 *  tracked as App tracks the adopted one, then the old session taken over. */
async function newScriptAdopts(rootDir: string, docId: string, oldId: string, dirty = true): Promise<SessionManager> {
    const fresh = new SessionManager({ autoSaveInterval: 0, rootDir })
    await fresh.initialize()
    const crash = await fresh.checkForCrash()
    // Liveness: the old session is alive in this process, not a crash.
    expect(crash.recoverableDocuments.length).toBe(0)
    await fresh.startSession()
    fresh.trackDocument(docId, "Reloaded Board", null, VIEWPORT, dirty)
    fresh.takeOverSession(oldId)
    return fresh
}

function crash(...mgrs: SessionManager[]): void {
    for (const m of mgrs) m.dispose()
}

/** What the next launch is offered: the recoverable documents, the marker
 *  in the first one's archive ("" with no archive), and the crashed sessions
 *  left for windows of their own (#955). */
async function nextLaunch(rootDir: string): Promise<{ count: number; marker: string; backupPath: string; others: number }> {
    const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
    try {
        await mgr.initialize()
        const found = await mgr.checkForCrash()
        const first = found.recoverableDocuments[0]
        const others = found.othersToRecover
        if (!first?.backupPath) return { count: found.recoverableDocuments.length, marker: "", backupPath: "", others }
        const data = await mgr.readBackup(first.backupPath)
        let marker = ""
        const archive = data?.archivePath
        if (archive && magerie.fs.exists(archive)) {
            const store = magerie.blobstore?.openReadOnly(archive)
            if (store) {
                marker = JSON.parse(store.readAssetText("reload-marker") ?? "\"\"") as string
                store.close()
            }
        }
        return { count: found.recoverableDocuments.length, marker, backupPath: first.backupPath, others }
    } finally {
        await mgr.clearCrashState()
        mgr.dispose()
    }
}

describe("a dev reload keeps a crash backup (#1035)", () => {
    test("a crash just after the new script adopts the board is offered the board (lane 53)", async () => {
        const rootDir = testRoot()
        try {
            const docId = generateSessionDocId()
            const { old } = await oldScriptReloads(rootDir, docId)
            const fresh = await newScriptAdopts(rootDir, docId, old.getId())
            // Before the new session's first autosave.
            crash(fresh, old)
            const offered = await nextLaunch(rootDir)
            expect(offered.count).toBe(1)
            expect(offered.marker).toBe("at the reload")
        } finally {
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a crash while the new script boots, before it adopts, is offered the board", async () => {
        const rootDir = testRoot()
        try {
            const docId = generateSessionDocId()
            const { old } = await oldScriptReloads(rootDir, docId)
            crash(old)
            const offered = await nextLaunch(rootDir)
            expect(offered.count).toBe(1)
            expect(offered.marker).toBe("at the reload")
        } finally {
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("the old session goes once the new one holds a backup with its archive", async () => {
        const rootDir = testRoot()
        try {
            const docId = generateSessionDocId()
            const { old } = await oldScriptReloads(rootDir, docId)
            const oldDir = old.getSessionDir()
            const fresh = await newScriptAdopts(rootDir, docId, old.getId())
            fresh.setBackupCallback((id, stem): BackupData | null => {
                if (id !== docId) return null
                const archivePath = `${stem}.mage`
                if (!bakeWith("after the reload")(archivePath)) return null
                return { document: manifest("Reloaded Board"), viewport: VIEWPORT, backedUpAt: new Date().toISOString(), archivePath }
            })
            await fresh._triggerAutoSaveTickForTests()
            // Liveness: the new session backed up, with its archive.
            expect(!!fresh.getTrackedDocuments()[0]?.backupPath).toBe(true)
            expect(magerie.fs.exists(oldDir)).toBe(false)
            crash(fresh)
            const offered = await nextLaunch(rootDir)
            expect(offered.count).toBe(1)
            expect(offered.marker).toBe("after the reload")
            expect(offered.backupPath.startsWith(fresh.getSessionDir())).toBe(true)
        } finally {
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a backup without its archive (a failed bake) keeps the old session", async () => {
        const rootDir = testRoot()
        try {
            const docId = generateSessionDocId()
            const { old } = await oldScriptReloads(rootDir, docId)
            const oldDir = old.getSessionDir()
            const fresh = await newScriptAdopts(rootDir, docId, old.getId())
            fresh.setBackupCallback((id): BackupData | null =>
                id === docId ? { document: manifest("Reloaded Board"), viewport: VIEWPORT, backedUpAt: new Date().toISOString() } : null)
            await fresh._triggerAutoSaveTickForTests()
            // Liveness: the manifest-only backup was written.
            expect(!!fresh.getTrackedDocuments()[0]?.backupPath).toBe(true)
            expect(magerie.fs.exists(oldDir)).toBe(true)
            crash(fresh, old)
            // Both are recoverable: the launch offers one and leaves the other
            // for a window of its own, so the reload's pixels are not lost.
            const offered = await nextLaunch(rootDir)
            expect(offered.count + offered.others).toBe(2)
        } finally {
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a clean board needs no backup: the old session goes at once", async () => {
        const rootDir = testRoot()
        try {
            const docId = generateSessionDocId()
            const old = await started(rootDir)
            old.trackDocument(docId, "Clean Board", null, VIEWPORT, false)
            const oldDir = old.getSessionDir()
            // Liveness: the old session's folder is there to go.
            expect(magerie.fs.exists(oldDir)).toBe(true)
            const fresh = await newScriptAdopts(rootDir, docId, old.getId(), false)
            expect(magerie.fs.exists(oldDir)).toBe(false)
            crash(fresh)
            expect((await nextLaunch(rootDir)).count).toBe(0)
        } finally {
            magerie.fs.deleteRecursive(rootDir)
        }
    })
})
