// Autosave archives rotate with their manifests (#769).
//
// Each autosave writes a manifest (<backups>/<docId>-<ms>.json) and the JS
// bake writes a sidecar archive (.mage) holding the whole board. Rotation
// keeps `maxBackupsPerDocument` manifests and deletes the archive with each
// dropped manifest's stem. Before #769 the bake named its archive from its
// own clock, before the bake ran, and native named the manifest after it: the
// stems never matched, rotation deleted no archive, and every autosave left a
// whole board on disk until a clean exit. Now native picks the stem once and
// hands it to the callback.
//
// Pinned here:
//  - N autosaves through the PRODUCTION callback (createBackupCallback) leave
//    at most the rotation limit of archives, each named by a manifest;
//  - the stem the callback is handed is the manifest's own;
//  - a crashed instance's archives that no manifest names (what installs
//    before the fix collected) go when the next launch claims it, and the
//    archive its manifest names stays, still offered for recovery.

import { describe, test, expect } from "./framework"
import {
    SessionManager,
    generateSessionDocId,
    createBackupCallback,
    type BackupData,
    type TrackedDocument,
} from "../src/document"
import type { MagerieDocument } from "../src/document"

const VIEWPORT = { x: 0, y: 0, scale: 1 }
const CAP = 3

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

/** Busy-wait past the current millisecond: each backup gets its own stem. */
function nextMillisecond(): void {
    const t = Date.now()
    while (Date.now() <= t + 1) { /* spin */ }
}

function backupFiles(dir: string, ext: string): string[] {
    const r = magerie.fs.readDir(dir)
    if (!r.ok) return []
    return r.value.filter(e => e.name.endsWith(ext)).map(e => magerie.fs.join(dir, e.name))
}

/** The archive each manifest names (BackupData.archivePath). */
function namedArchives(dir: string): string[] {
    const out: string[] = []
    for (const json of backupFiles(dir, ".json")) {
        const text = magerie.fs.readFile(json)
        if (!text.ok) continue
        const archive = (JSON.parse(text.value) as BackupData).archivePath
        if (archive) out.push(archive)
    }
    return out
}

describe("autosave archives rotate with their manifests (#769)", () => {
    test("N autosaves leave at most the rotation limit of archives, each named by a manifest", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        const mgr = new SessionManager({ autoSaveInterval: 0, rootDir, maxBackupsPerDocument: CAP })
        try {
            await mgr.initialize()
            await mgr.startSession()
            const id = generateSessionDocId()
            const tracked: TrackedDocument = { sessionId: id, buildDocument: () => mockDocument("Rotate"), name: "Rotate", filePath: null, isDirty: true, viewport: VIEWPORT }
            let bakes = 0
            const callback = createBackupCallback({
                getTracked: (docId) => (docId === id ? tracked : undefined),
                // No interaction signal: the quiet-window gate and the
                // no-change skip stand aside, so every tick bakes.
                getLastInteractionAt: () => undefined,
                isStrokeInFlight: () => false,
                consecutiveDefers: { current: 0 },
                consecutiveChunkDefers: { current: 0 },
                lastBackup: new Map(),
                pendingBackup: new Map(),
                // A real file at the path the callback chose, and a bake that
                // takes time, as the board's PNG encode does.
                bakeBackupArchive: (_docId, archivePath) => {
                    bakes++
                    nextMillisecond()
                    return magerie.fs.writeFile(archivePath, `archive ${bakes}`).ok
                },
            })
            mgr.setBackupCallback(callback)
            mgr.trackDocument(id, "Rotate", null, VIEWPORT, true)

            const N = CAP + 4
            for (let i = 0; i < N; i++) {
                nextMillisecond()
                await mgr._triggerAutoSaveTickForTests()
            }
            // Liveness: every tick baked an archive and wrote its manifest.
            expect(bakes).toBe(N)
            const dir = mgr.getBackupsDir()
            const archives = backupFiles(dir, ".mage")
            const named = namedArchives(dir)
            expect(backupFiles(dir, ".json").length).toBe(CAP)
            expect(archives.length).toBe(CAP)
            expect(named.every(a => magerie.fs.exists(a))).toBe(true)
            expect(archives.every(a => named.includes(a))).toBe(true)
        } finally {
            if (mgr.isSessionRunning()) await mgr.endSession()
            mgr.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("the stem the callback is handed is the manifest's own", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await mgr.initialize()
            await mgr.startSession()
            const id = generateSessionDocId()
            let stem = ""
            mgr.setBackupCallback((docId, backupStem): BackupData | null => {
                if (docId !== id) return null
                stem = backupStem
                nextMillisecond()   // a later clock must not rename anything
                return { document: mockDocument("Stem"), viewport: VIEWPORT, backedUpAt: new Date().toISOString() }
            })
            mgr.trackDocument(id, "Stem", null, VIEWPORT, true)
            await mgr._triggerAutoSaveTickForTests()
            expect(stem.startsWith(magerie.fs.join(mgr.getBackupsDir(), `${id}-`))).toBe(true)
            expect(mgr.getTrackedDocuments()[0].backupPath).toBe(`${stem}.json`)
        } finally {
            if (mgr.isSessionRunning()) await mgr.endSession()
            mgr.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("a crashed instance's unnamed archives go at the next launch; the named one stays and is offered", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()
        const crashed = new SessionManager({ autoSaveInterval: 0, rootDir })
        const next = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await crashed.initialize()
            await crashed.startSession()
            const id = generateSessionDocId()
            let archivePath = ""
            crashed.setBackupCallback((docId, backupStem): BackupData | null => {
                if (docId !== id) return null
                archivePath = `${backupStem}.mage`
                magerie.fs.writeFile(archivePath, "named")
                return { document: mockDocument("Crash"), viewport: VIEWPORT, backedUpAt: new Date().toISOString(), archivePath }
            })
            crashed.trackDocument(id, "Crash", null, VIEWPORT, true)
            await crashed._triggerAutoSaveTickForTests()
            // What a build before #769 left: archives under a clock no
            // manifest names.
            const dir = crashed.getBackupsDir()
            const leaked = [1, 2, 3].map(i => magerie.fs.join(dir, `${id}-${Date.now() - i * 30000}.mage`))
            for (const l of leaked) magerie.fs.writeFile(l, "leaked")
            crashed.dispose()   // dies: the lock goes, the dir stays

            // Liveness: the case under test is on disk.
            expect(leaked.every(l => magerie.fs.exists(l)) && magerie.fs.exists(archivePath)).toBe(true)

            await next.initialize()
            const crash = await next.checkForCrash()
            expect(crash.recoverableDocuments.length).toBe(1)
            expect(leaked.filter(l => magerie.fs.exists(l))).toEqual([])
            expect(magerie.fs.exists(archivePath)).toBe(true)
            const data = await next.readBackup(crash.recoverableDocuments[0].backupPath!)
            expect(data?.archivePath).toBe(archivePath)
        } finally {
            next.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })
})
