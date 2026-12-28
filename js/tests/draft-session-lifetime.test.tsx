// An untitled document's draft lives and dies with its session.
//
// Drafts used to sit at the tempDir root, deleted only by a document switch,
// the App's unmount, or a launch sweep of drafts older than 24h. The native
// shutdown never unmounts the React tree, so every quit (and every killed
// agent-driven run) left its draft behind for a day: 22 drafts, 443 MB in
// two days of --dev-ui runs on the Mac.
//
// Now a draft lives in its instance's session dir (`drafts/` beside
// `backups/`): a clean Stop removes it with the dir, and after a crash it is
// kept exactly as long as that crash is offered for recovery.

import { describeIf, test, expect } from "./framework"
import { hasNativeFS } from "../src/fs"
import {
    hasArchive,
    isDraftPath,
    createDraftDocument,
    createDocument,
    openRecoveredArchive,
    deleteDraftIfDraftPath,
    SessionManager,
    generateSessionDocId,
} from "../src/document"
import type { MagerieDocument } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { _isDraftPathInForTests } from "../src/document/testing"

const VIEWPORT = { x: 0, y: 0, scale: 1 }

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

/** A running instance on `rootDir` with an untitled document's draft. */
async function instanceWithDraft(rootDir: string, name: string): Promise<{ mgr: SessionManager, draftPath: string, close: () => void }> {
    const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
    await mgr.initialize()
    await mgr.startSession()
    const draft = createDraftDocument(name, mgr.getDraftsDir())
    if (!draft.ok) throw new Error(`could not create the draft: ${draft.error.message}`)
    draft.value.writeAssetText("dropped", "layerData", "\"an embed in the draft\"")
    return { mgr, draftPath: draft.value.filePath, close: () => draft.value.close() }
}

/** Back the instance's dirty document up with a sidecar .mage, so the next
 *  launch has something to offer. Returns the archive path. */
async function backUp(mgr: SessionManager, name: string): Promise<string> {
    const id = generateSessionDocId()
    let archivePath = ""
    mgr.setBackupCallback((docId, backupStem) => {
        if (docId !== id) return null
        archivePath = `${backupStem}.mage`
        const created = createDocument(archivePath, name)
        if (!created.ok) return null
        created.value.save()
        created.value.close()
        return { document: mockDocument(name), viewport: VIEWPORT, backedUpAt: new Date().toISOString(), archivePath }
    })
    mgr.trackDocument(id, name, null, VIEWPORT, true)
    await mgr._triggerAutoSaveTickForTests()
    if (!archivePath || !magerie.fs.exists(archivePath)) throw new Error("the instance never backed up")
    return archivePath
}

describeIf(hasArchive() && hasNativeFS(), "a draft lives and dies with its session", () => {
    test("the draft is made in the session's drafts dir, and a clean quit removes it", async () => {
        const rootDir = testRoot()
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            const a = await instanceWithDraft(rootDir, "Quit Me")
            const instanceDir = a.mgr.getSessionDir()
            const placed = [
                `in the drafts dir: ${a.draftPath.startsWith(a.mgr.getDraftsDir())}`,
                `drafts dir inside the instance dir: ${a.mgr.getDraftsDir().startsWith(instanceDir)}`,
                `recognised as a draft: ${isDraftPath(a.draftPath)}`,
                `on disk: ${magerie.fs.exists(a.draftPath)}`,
            ]
            // A quit stops the session while the document is still open (the
            // JS runtime outlives Stop), then the handle closes.
            await a.mgr.endSession()
            a.close()
            a.mgr.dispose()
            // Where the open draft could not be deleted (Windows), what is
            // left is an orphan the next launch's crash check removes.
            await next.initialize()
            const crash = await next.checkForCrash()

            expect([
                ...placed,
                `next launch offers a crash: ${crash.crashed}`,
                `draft gone: ${!magerie.fs.exists(a.draftPath)}`,
                `instance dir gone: ${!magerie.fs.exists(instanceDir)}`,
            ]).toEqual([
                "in the drafts dir: true",
                "drafts dir inside the instance dir: true",
                "recognised as a draft: true",
                "on disk: true",
                "next launch offers a crash: false",
                "draft gone: true",
                "instance dir gone: true",
            ])
        } finally {
            next.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a killed instance's draft is kept while its crash is offered, and goes when the recovery is resolved", async () => {
        const rootDir = testRoot()
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        let restoredPath = ""
        try {
            const a = await instanceWithDraft(rootDir, "Crash Me")
            const archivePath = await backUp(a.mgr, "Crash Me")
            // Killed: the OS closes its files and drops its lock, no Stop.
            a.close()
            a.mgr.dispose()

            await next.initialize()
            const crash = await next.checkForCrash()
            const offered = crash.recoverableDocuments.length
            const keptWhileOffered = magerie.fs.exists(a.draftPath)

            // Restore (index.tsx handleCrashRecover): the archive becomes a
            // draft of the RECOVERING instance, then the crash is cleared.
            const opened = openRecoveredArchive(archivePath, getNodeRegistry(), next.getDraftsDir())
            if (!opened.ok) throw new Error(`restore could not open the archive: ${opened.error.message}`)
            restoredPath = opened.value.handle.filePath
            await next.clearCrashState()
            await next.startSession()
            const restoredKept = magerie.fs.exists(restoredPath)
            opened.value.handle.close()
            await next.endSession()

            expect([
                `crash offered: ${offered}`,
                `crashed draft kept while offered: ${keptWhileOffered}`,
                `restored draft in the recovering instance's drafts dir: ${restoredPath.startsWith(next.getDraftsDir())}`,
                `crashed draft gone after the recovery: ${!magerie.fs.exists(a.draftPath)}`,
                `restored draft kept after the recovery: ${restoredKept}`,
                `restored draft gone after a clean quit: ${!magerie.fs.exists(restoredPath)}`,
            ]).toEqual([
                "crash offered: 1",
                "crashed draft kept while offered: true",
                "restored draft in the recovering instance's drafts dir: true",
                "crashed draft gone after the recovery: true",
                "restored draft kept after the recovery: true",
                "restored draft gone after a clean quit: true",
            ])
        } finally {
            next.dispose()
            deleteDraftIfDraftPath(restoredPath)
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a killed instance with nothing to recover: its draft goes at the next launch", async () => {
        const rootDir = testRoot()
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            const a = await instanceWithDraft(rootDir, "Never Backed Up")
            a.close()
            a.mgr.dispose()
            const keptUntilLaunch = magerie.fs.exists(a.draftPath)

            // What useSession's init does with a crash that has nothing to offer.
            await next.initialize()
            const crash = await next.checkForCrash()
            if (crash.crashed && crash.recoverableDocuments.length === 0) await next.clearCrashState()

            expect([
                `kept until the next launch: ${keptUntilLaunch}`,
                `crash seen: ${crash.crashed}`,
                `offered: ${crash.recoverableDocuments.length}`,
                `draft gone: ${!magerie.fs.exists(a.draftPath)}`,
            ]).toEqual([
                "kept until the next launch: true",
                "crash seen: true",
                "offered: 0",
                "draft gone: true",
            ])
        } finally {
            next.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("another instance's launch never touches a live instance's draft", async () => {
        const rootDir = testRoot()
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        let live: Awaited<ReturnType<typeof instanceWithDraft>> | null = null
        try {
            live = await instanceWithDraft(rootDir, "Still Running")
            await next.initialize()
            const crash = await next.checkForCrash()
            await next.clearCrashState()
            await next.startSession()

            expect([
                `crash offered: ${crash.crashed}`,
                `live draft kept: ${magerie.fs.exists(live.draftPath)}`,
            ]).toEqual([
                "crash offered: false",
                "live draft kept: true",
            ])
        } finally {
            next.dispose()
            if (live) { live.close(); live.mgr.dispose() }
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("with no session, a draft falls back to the tempDir root", () => {
        const draft = createDraftDocument("No Session", null)
        if (!draft.ok) throw new Error(`could not create the draft: ${draft.error.message}`)
        const path = draft.value.filePath
        draft.value.close()
        try {
            expect([
                `at the tempDir root: ${magerie.fs.join(magerie.fs.tempDir, magerie.fs.basename(path)) === path}`,
                `recognised as a draft: ${isDraftPath(path)}`,
            ]).toEqual([
                "at the tempDir root: true",
                "recognised as a draft: true",
            ])
        } finally {
            deleteDraftIfDraftPath(path)
        }
    })

    // #956: the default session dir is in the app's data folder, out of temp.
    // A --test process's own default is its temp folder (#922 H9), so the
    // production root comes from the pure rule, and so does the production
    // app data folder: the process's own is in its temp folder (#1403).
    test("a draft in the default session dir is recognised as a draft", async () => {
        const mgr = new SessionManager({ autoSaveInterval: 0 })
        let sessionDir = ""
        try {
            await mgr.initialize()
            sessionDir = mgr.getSessionDir()
            const draft = createDraftDocument("Default Session", mgr.getDraftsDir())
            if (!draft.ok) throw new Error(`could not create the draft: ${draft.error.message}`)
            const path = draft.value.filePath
            draft.value.close()
            const name = magerie.fs.basename(path)
            const production = magerie.fs.join(magerie.session!._defaultRootForTests(false), "instances", "an-instance", "drafts", name)
            // Elsewhere in the app's data folder (the user library) a file of
            // that name is not a draft: a document switch would delete it.
            const appData = magerie.fs._appDataDirForTests(false)
            const elsewhere = magerie.fs.join(appData, "user-library", name)
            const productionDraft = (p: string) => _isDraftPathInForTests(p, magerie.fs.tempDir, appData)
            expect([
                `in the session dir: ${path.startsWith(mgr.getDraftsDir())}`,
                `recognised as a draft: ${isDraftPath(path)}`,
                `in the production session root a draft: ${productionDraft(production)}`,
                `same name in the user library a draft: ${productionDraft(elsewhere)}`,
            ]).toEqual([
                "in the session dir: true",
                "recognised as a draft: true",
                "in the production session root a draft: true",
                "same name in the user library a draft: false",
            ])
        } finally {
            mgr.dispose()
            if (sessionDir) magerie.fs.deleteRecursive(sessionDir)
        }
    })
})
