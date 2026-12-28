// Tests for the JS-side `SessionManager` wrapper (#145 S5).
//
// The native binding is covered by native-session.test.tsx. This file
// covers the thin JS wrapper that translates between JS types
// (BackupData / ViewportState) and the binding's opaque-payload
// contract — and verifies that the dirty-flag → autosave → backup
// → crash-recovery flow works end-to-end through the wrapper, which
// is what the React integration in `useSession.ts` depends on.

import { describe, test, expect } from "./framework"
import {
    SessionManager,
    generateSessionDocId,
    type BackupData,
} from "../src/document"
import type { MagerieDocument, ViewportState } from "../src/document"

function makeMockDocument(name: string): MagerieDocument {
    return {
        schemaVersion: "1.0.0",
        meta: {
            name,
            author: null,
            createdAt: new Date().toISOString(),
            modifiedAt: new Date().toISOString(),
        },
        graph: { nodes: [], connections: [] },
        assets: [],
    }
}

function makeViewport(): ViewportState {
    return { x: 0, y: 0, scale: 1 }
}

/** A private session root (#734): a test never scans or wipes the real one,
 *  and nothing an earlier run left behind is offered. */
function testRoot(): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-session-test-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)
}

async function withManager(fn: (mgr: SessionManager) => Promise<void>): Promise<void> {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const rootDir = testRoot()
    const mgr = new SessionManager({ autoSaveInterval: 0, rootDir })
    try {
        await mgr.initialize()
        await fn(mgr)
    } finally {
        if (mgr.isSessionRunning()) await mgr.endSession()
        mgr.dispose()
        magerie.fs.deleteRecursive(rootDir)
    }
}

describe("SessionManager (JS wrapper) — dirty propagation", () => {
    test("trackDocument(clean) then updateDocumentState({isDirty: true}) flips the flag in native state", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            mgr.trackDocument(id, "Test", "/tmp/test.mage", makeViewport(), false)

            let docs = mgr.getTrackedDocuments()
            expect(docs.length).toBe(1)
            expect(docs[0].isDirty).toBe(false)

            mgr.updateDocumentState(id, { isDirty: true })
            docs = mgr.getTrackedDocuments()
            expect(docs[0].isDirty).toBe(true)
        })
    })

    test("updateDocumentState passes through name + filePath + viewport changes", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            mgr.trackDocument(id, "Original", null, makeViewport(), false)

            mgr.updateDocumentState(id, {
                name: "Renamed",
                filePath: "/tmp/saved.mage",
                viewport: { x: 100, y: 200, scale: 2.5 },
            })

            const doc = mgr.getTrackedDocuments()[0]
            expect(doc.name).toBe("Renamed")
            expect(doc.filePath).toBe("/tmp/saved.mage")
            expect(doc.viewport).toEqual({ x: 100, y: 200, scale: 2.5 })
        })
    })
})

describe("SessionManager (JS wrapper) — autosave + backup flow", () => {
    test("_triggerAutoSaveTickForTests on a dirty doc writes a backup file via the registered callback", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const docPayload = makeMockDocument("Backup Me")

            let callbackCalls = 0
            mgr.setBackupCallback((docId): BackupData | null => {
                callbackCalls++
                expect(docId).toBe(id)
                return {
                    document: docPayload,
                    viewport: makeViewport(),
                    backedUpAt: new Date().toISOString(),
                }
            })

            mgr.trackDocument(id, "Backup Me", "/tmp/x.mage", makeViewport(), true)
            await mgr._triggerAutoSaveTickForTests()

            expect(callbackCalls).toBe(1)
            const doc = mgr.getTrackedDocuments()[0]
            expect(doc.backupPath).not.toBeNull()
            expect((doc.backupPath ?? "").length).toBeGreaterThan(0)
        })
    })

    test("_triggerAutoSaveTickForTests skips clean docs", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()

            let callbackCalls = 0
            mgr.setBackupCallback(() => {
                callbackCalls++
                return {
                    document: makeMockDocument("Clean"),
                    viewport: makeViewport(),
                    backedUpAt: new Date().toISOString(),
                }
            })
            mgr.trackDocument(id, "Clean", "/tmp/x.mage", makeViewport(), false)
            await mgr._triggerAutoSaveTickForTests()

            expect(callbackCalls).toBe(0)
            expect(mgr.getTrackedDocuments()[0].backupPath).toBeNull()
        })
    })

    test("readBackup round-trips the BackupData through JSON", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const docPayload = makeMockDocument("Roundtrip")
            const viewport = { x: 42, y: -7, scale: 1.5 }

            mgr.setBackupCallback(() => ({
                document: docPayload,
                viewport,
                backedUpAt: "2026-05-15T00:00:00.000Z",
            }))
            mgr.trackDocument(id, "Roundtrip", null, viewport, true)
            await mgr._triggerAutoSaveTickForTests()
            const path = mgr.getTrackedDocuments()[0].backupPath
            expect(path).not.toBeNull()

            const data = await mgr.readBackup(path!)
            expect(data).not.toBeNull()
            expect(data?.document.meta.name).toBe("Roundtrip")
            expect(data?.viewport).toEqual(viewport)
            expect(data?.backedUpAt).toBe("2026-05-15T00:00:00.000Z")
        })
    })

    test("backupDocument bypasses the registered callback for the supplied data", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            mgr.trackDocument(id, "Forced", null, makeViewport(), true)

            // Register a callback that would return DIFFERENT data than what we
            // supply to backupDocument. The supplied data should win for this
            // one write.
            mgr.setBackupCallback(() => ({
                document: makeMockDocument("From callback"),
                viewport: makeViewport(),
                backedUpAt: "2026-01-01T00:00:00.000Z",
            }))

            const supplied: BackupData = {
                document: makeMockDocument("Supplied to backupDocument"),
                viewport: { x: 999, y: 999, scale: 9 },
                backedUpAt: "2026-12-31T00:00:00.000Z",
            }
            const path = await mgr.backupDocument(id, supplied)
            expect(path).not.toBeNull()

            const data = await mgr.readBackup(path!)
            expect(data?.document.meta.name).toBe("Supplied to backupDocument")
            expect(data?.viewport).toEqual({ x: 999, y: 999, scale: 9 })
        })
    })
})

describe("SessionManager (JS wrapper) — sidecar archivePath round-trip (crash-recovery-paint-preservation)", () => {
    test("BackupData.archivePath round-trips through write + read", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            mgr.trackDocument(id, "Pixel Survivor", null, makeViewport(), true)

            const archivePath = "/tmp/test-archive-" + Date.now() + ".mage"
            mgr.setBackupCallback(() => ({
                document: makeMockDocument("Pixel Survivor"),
                viewport: makeViewport(),
                backedUpAt: "2026-05-16T00:00:00.000Z",
                archivePath,
            }))
            await mgr._triggerAutoSaveTickForTests()
            const path = mgr.getTrackedDocuments()[0].backupPath
            expect(path).not.toBeNull()

            const data = await mgr.readBackup(path!)
            expect(data).not.toBeNull()
            expect(data?.archivePath).toBe(archivePath)
            expect(data?.document.meta.name).toBe("Pixel Survivor")
        })
    })
})

describe("SessionManager (JS wrapper) — crash recovery flow", () => {
    test("dirty doc + autosave + simulated crash → next checkForCrash returns recoverable", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()

        // Run 1 — track + dirty + autosave + skip endSession (simulated crash).
        const mgr1 = new SessionManager({ autoSaveInterval: 0, rootDir })
        await mgr1.initialize()
        await mgr1.startSession()
        const id = generateSessionDocId()
        mgr1.setBackupCallback(() => ({
            document: makeMockDocument("RecoverMe"),
            viewport: makeViewport(),
            backedUpAt: new Date().toISOString(),
        }))
        mgr1.trackDocument(id, "RecoverMe", null, makeViewport(), true)
        await mgr1._triggerAutoSaveTickForTests()
        const trackedAfterBackup = mgr1.getTrackedDocuments()[0]
        expect(trackedAfterBackup.backupPath).not.toBeNull()
        // Skip endSession() to simulate a crash. mgr1.dispose() releases
        // the native handle, and with it the instance's OS lock, but leaves
        // its dir behind: what a crash looks like to the next launch (#734).
        mgr1.dispose()

        // Run 2 — the next launch finds a dead instance's dir.
        const mgr2 = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await mgr2.initialize()
            const crash = await mgr2.checkForCrash()
            expect(crash.crashed).toBe(true)
            expect(crash.previousSession).not.toBeNull()
            expect(crash.recoverableDocuments.length).toBe(1)
            expect(crash.recoverableDocuments[0].id).toBe(id)
            expect(crash.recoverableDocuments[0].isDirty).toBe(true)
            expect(crash.recoverableDocuments[0].name).toBe("RecoverMe")

            const data = await mgr2.readBackup(crash.recoverableDocuments[0].backupPath!)
            expect(data?.document.meta.name).toBe("RecoverMe")
        } finally {
            await mgr2.clearCrashState()
            mgr2.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("clean shutdown (endSession called) → next checkForCrash returns crashed=false", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")
        const rootDir = testRoot()

        const mgr1 = new SessionManager({ autoSaveInterval: 0, rootDir })
        await mgr1.initialize()
        await mgr1.startSession()
        mgr1.trackDocument(generateSessionDocId(), "Clean shutdown", null, makeViewport(), true)
        mgr1.setBackupCallback(() => ({
            document: makeMockDocument("X"),
            viewport: makeViewport(),
            backedUpAt: new Date().toISOString(),
        }))
        await mgr1._triggerAutoSaveTickForTests()
        await mgr1.endSession()  // Removes the instance's dir.
        mgr1.dispose()

        const mgr2 = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await mgr2.initialize()
            const crash = await mgr2.checkForCrash()
            expect(crash.crashed).toBe(false)
            expect(crash.recoverableDocuments.length).toBe(0)
        } finally {
            await mgr2.clearCrashState()
            mgr2.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })
})

describe("SessionManager (JS wrapper) — events", () => {
    test("onEvent fires on document state change", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const events: { kind: string; docId: string }[] = []
            const unsub = mgr.onEvent(ev => events.push({ kind: ev.kind, docId: ev.docId }))

            const id = generateSessionDocId()
            mgr.trackDocument(id, "Watch me", null, makeViewport(), false)
            mgr.updateDocumentState(id, { isDirty: true })
            mgr.untrackDocument(id)

            expect(events.some(e => e.kind === "documentTracked"      && e.docId === id)).toBe(true)
            expect(events.some(e => e.kind === "documentStateChanged" && e.docId === id)).toBe(true)
            expect(events.some(e => e.kind === "documentUntracked"    && e.docId === id)).toBe(true)

            unsub()
            const beforeUnsub = events.length
            mgr.trackDocument(generateSessionDocId(), "After unsub", null, makeViewport(), false)
            expect(events.length).toBe(beforeUnsub)
        })
    })
})

// backup interactivity gate (#311/#488)
// The autosave payload build (graph serialize + per-layer GPU readback +
// PNG encode) stalls the main thread 1-2 s in heavy docs, so ticks landing
// inside the quiet window after a user interaction defer, and ticks landing
// while a stroke is IN FLIGHT always defer (#488: a mid-stroke bake against
// the uncoalesced pointer backlog smears the stroke into slow motion). The
// cap bounds how long continuous painting can starve crash protection, but
// overrides ONLY the quiet window — never an in-flight stroke.

import {
    shouldDeferBackup,
    backupIsCurrent,
    createBackupCallback,
    BACKUP_QUIET_MS,
    MAX_CONSECUTIVE_BACKUP_DEFERS,
    MAX_CONSECUTIVE_CHUNK_DEFERS,
    type BakeBackupOptions,
    type TrackedDocument,
} from "../src/document"

describe("backup interactivity gate (#311/#488)", () => {
    const T0 = 1_000_000

    test("defers a tick inside the quiet window after an interaction", () => {
        expect(shouldDeferBackup(T0, 0, T0 + BACKUP_QUIET_MS - 1, false)).toBe(true)
        expect(shouldDeferBackup(T0, 0, T0, false)).toBe(true)       // pen-lift instant
    })

    test("runs once the quiet window has passed", () => {
        expect(shouldDeferBackup(T0, 0, T0 + BACKUP_QUIET_MS, false)).toBe(false)
        expect(shouldDeferBackup(T0, 0, T0 + BACKUP_QUIET_MS * 10, false)).toBe(false)
    })

    test("never-interacted session (timestamp 0) does not defer", () => {
        expect(shouldDeferBackup(0, 0, T0, false)).toBe(false)
    })

    test("deferral cap overrides the quiet window (no stroke in flight)", () => {
        // Repeated interactions kept every tick inside the quiet window;
        // once the cap is exceeded the backup runs anyway so a crash can't
        // lose the whole session.
        expect(shouldDeferBackup(T0, MAX_CONSECUTIVE_BACKUP_DEFERS - 1, T0 + 1, false)).toBe(true)
        expect(shouldDeferBackup(T0, MAX_CONSECUTIVE_BACKUP_DEFERS, T0 + 1, false)).toBe(false)
        expect(shouldDeferBackup(T0, MAX_CONSECUTIVE_BACKUP_DEFERS + 3, T0 + 1, false)).toBe(false)
    })

    test("a stroke in flight ALWAYS defers - even past the cap (#488)", () => {
        // The old punch-through: cap exceeded -> bake mid-stroke. Never again.
        expect(shouldDeferBackup(T0, 0, T0 + 1, true)).toBe(true)
        expect(shouldDeferBackup(T0, MAX_CONSECUTIVE_BACKUP_DEFERS, T0 + 1, true)).toBe(true)
        expect(shouldDeferBackup(T0, MAX_CONSECUTIVE_BACKUP_DEFERS + 100, T0 + 1, true)).toBe(true)
        // Stroke dominates regardless of the quiet window's state...
        expect(shouldDeferBackup(T0, 0, T0 + BACKUP_QUIET_MS * 10, true)).toBe(true)
        // ...and regardless of the interaction signal.
        expect(shouldDeferBackup(0, MAX_CONSECUTIVE_BACKUP_DEFERS, T0, true)).toBe(true)
    })

    test("cap exceeded + no stroke -> proceeds even inside the quiet window", () => {
        // Crash protection at the first pen-up tick: the quiet window is
        // ignored once the cap is exceeded, so a marathon session backs up
        // at the first stroke-free tick instead of waiting out 5 s of quiet.
        expect(shouldDeferBackup(T0, MAX_CONSECUTIVE_BACKUP_DEFERS, T0 + 1, false)).toBe(false)
    })
})

// backup no-change skip
// Autosave ticks fire for every "dirty" doc, and dirty means unsaved-to-FILE —
// it stays true between user saves. Without this gate every 30 s tick re-runs
// the full sidecar bake (GPU readback + PNG encode per painted layer + a
// synchronous .mage save: the 73 ms [BACKUP] cb= spikes in the 2026-06
// Windows captures) even when nothing changed since the last successful
// backup.

describe("backup no-change skip", () => {
    const T0 = 1_000_000
    const at = (builtAt: number, position?: string) => ({ builtAt, position })

    test("skips when no interaction happened since the last successful backup", () => {
        expect(backupIsCurrent(T0, at(T0 + 1))).toBe(true)
    })

    test("bakes when an interaction is newer than the last backup snapshot", () => {
        expect(backupIsCurrent(T0 + 2, at(T0 + 1))).toBe(false)
    })

    test("same-millisecond interaction is conservative (bakes)", () => {
        expect(backupIsCurrent(T0, at(T0))).toBe(false)
    })

    test("never skips before the first successful backup", () => {
        expect(backupIsCurrent(T0, undefined)).toBe(false)
        expect(backupIsCurrent(T0, at(0))).toBe(false)
    })

    test("never skips without an interaction signal", () => {
        expect(backupIsCurrent(undefined, at(T0))).toBe(false)
    })

    test("never-interacted session (timestamp 0) skips once backed up", () => {
        expect(backupIsCurrent(0, at(T0))).toBe(true)
    })

    // A pan is no graph action: only the position stales the backup.
    test("bakes when the board moved since the last backup, with no interaction", () => {
        expect(backupIsCurrent(T0, at(T0 + 1, "view A"), "view A")).toBe(true)
        expect(backupIsCurrent(T0, at(T0 + 1, "view A"), "view B")).toBe(false)
    })
})

// backup gate integration (#488): the REAL callback through native ticks
// Installs the exact production closure (createBackupCallback - the same
// factory useSession registers) on a SessionManager and drives it through
// native autosave ticks, so the gate logic can't fork between production
// and tests. A thin recording wrapper only observes the return values.

describe("backup gate integration (#488): production callback via native autosave ticks", () => {
    const T0 = 1_000_000

    interface GateRig {
        results: (BackupData | null)[]
        consecutiveDefers: { current: number }
        consecutiveChunkDefers: { current: number }
        setStroke: (v: boolean) => void
        setInteractionAt: (t: number) => void
        setNow: (t: number) => void
        bakeAttempts: () => number
        /** Fake bake's return for subsequent ticks (default false = manifest-only). */
        setBakeResult: (r: boolean | "deferred") => void
        /** Opts the fake bake received, one entry per attempt. */
        bakeOpts: (BakeBackupOptions | undefined)[]
        setBoardPosition: (p: string) => void
        /** useSession's backupComplete handler: the staged backup is the last. */
        promote: () => void
    }

    function installGatedCallback(mgr: SessionManager, id: string, tracked: TrackedDocument): GateRig {
        let strokeInFlight = false
        let lastInteractionAt = 0
        let nowMs = T0
        let bakes = 0
        let bakeResult: boolean | "deferred" = false
        let boardPosition = "start"
        const bakeOpts: (BakeBackupOptions | undefined)[] = []
        const consecutiveDefers = { current: 0 }
        const consecutiveChunkDefers = { current: 0 }
        const lastBackup = new Map<string, { builtAt: number; position?: string }>()
        const pendingBackup = new Map<string, { builtAt: number; position?: string }>()
        const realCallback = createBackupCallback({
            getTracked: (docId) => (docId === id ? tracked : undefined),
            getLastInteractionAt: () => lastInteractionAt,
            isStrokeInFlight: () => strokeInFlight,
            getBoardPosition: () => boardPosition,
            consecutiveDefers,
            consecutiveChunkDefers,
            lastBackup,
            pendingBackup,
            bakeBackupArchive: (_docId, _path, opts) => { bakes++; bakeOpts.push(opts); return bakeResult },
            now: () => nowMs,
        })
        const results: (BackupData | null)[] = []
        mgr.setBackupCallback((docId, backupStem) => {
            const r = realCallback(docId, backupStem)
            results.push(r)
            return r
        })
        return {
            results,
            consecutiveDefers,
            consecutiveChunkDefers,
            setStroke: (v) => { strokeInFlight = v },
            setInteractionAt: (t) => { lastInteractionAt = t },
            setNow: (t) => { nowMs = t },
            bakeAttempts: () => bakes,
            setBakeResult: (r) => { bakeResult = r },
            bakeOpts,
            setBoardPosition: (p) => { boardPosition = p },
            promote: () => {
                const stamp = pendingBackup.get(id)
                if (stamp) lastBackup.set(id, stamp)
                pendingBackup.delete(id)
            },
        }
    }

    // A pan-only rebake is 100-400 ms on a large board: it waits for a still
    // board, two ticks that agree.
    test("a pan or zoom alone backs the board up again once it holds still; an unmoved board skips", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const tracked: TrackedDocument = {
                sessionId: id,
                buildDocument: () => makeMockDocument("Panned"),
                name: "Panned",
                filePath: null,
                isDirty: true,
                viewport: makeViewport(),
            }
            const rig = installGatedCallback(mgr, id, tracked)
            mgr.trackDocument(id, "Panned", null, makeViewport(), true)
            rig.setInteractionAt(T0)
            rig.setNow(T0 + BACKUP_QUIET_MS)
            const tick = async (label: string) => {
                await mgr._triggerAutoSaveTickForTests()
                rig.promote()
                return `${label}: ${rig.results[rig.results.length - 1] ? "backed up" : "skipped"}`
            }
            const ticks = [await tick("first"), await tick("unmoved")]
            for (const at of ["pan 1", "pan 2", "pan 3"]) {
                rig.setBoardPosition(at)
                ticks.push(await tick(at))
            }
            ticks.push(await tick("still"), await tick("unmoved since"))
            // An edit mid-pan backs up as any edit does.
            rig.setNow(T0 + 3 * BACKUP_QUIET_MS)
            rig.setInteractionAt(T0 + 2 * BACKUP_QUIET_MS)
            rig.setBoardPosition("pan 4")
            ticks.push(await tick("edit mid-pan"))
            expect(ticks).toEqual([
                "first: backed up", "unmoved: skipped",
                "pan 1: skipped", "pan 2: skipped", "pan 3: skipped",
                "still: backed up", "unmoved since: skipped",
                "edit mid-pan: backed up",
            ])
        })
    })

    test("mid-stroke ticks defer past the cap; the first stroke-free tick bakes inside the quiet window", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const tracked: TrackedDocument = {
                sessionId: id,
                buildDocument: () => makeMockDocument("Stroke Guard"),
                name: "Stroke Guard",
                filePath: null,
                isDirty: true,
                viewport: makeViewport(),
            }
            const rig = installGatedCallback(mgr, id, tracked)
            mgr.trackDocument(id, "Stroke Guard", null, makeViewport(), true)

            // Continuous painting: every tick lands mid-stroke with the
            // interaction stamp "right now" (the production wiring reports
            // Date.now while activePaintingNodeIds is non-empty). Even well
            // past the defer cap, the backup must never run.
            rig.setStroke(true)
            let now = T0
            for (let tick = 0; tick < MAX_CONSECUTIVE_BACKUP_DEFERS + 3; tick++) {
                now += 1_000
                rig.setNow(now)
                rig.setInteractionAt(now)
                await mgr._triggerAutoSaveTickForTests()
            }
            expect(rig.results.length).toBe(MAX_CONSECUTIVE_BACKUP_DEFERS + 3)
            expect(rig.results.every(r => r === null)).toBe(true)
            expect(rig.consecutiveDefers.current).toBe(MAX_CONSECUTIVE_BACKUP_DEFERS + 3)
            expect(rig.bakeAttempts()).toBe(0)
            expect(mgr.getTrackedDocuments()[0].backupPath).toBeNull()

            // Pen up, 1 ms later: deep inside the 5 s quiet window, but the
            // cap is exceeded, so the very next tick bakes (quiet window
            // ignored) - crash protection at the first pen-up tick instead
            // of mid-line.
            rig.setStroke(false)
            rig.setNow(now + 1)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.results[rig.results.length - 1]).not.toBe(null)
            expect(rig.bakeAttempts()).toBe(1)
            expect(rig.consecutiveDefers.current).toBe(0)
            expect(mgr.getTrackedDocuments()[0].backupPath).not.toBeNull()
        })
    })

    test("quiet-window deferral still works through the real wiring (no stroke)", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const tracked: TrackedDocument = {
                sessionId: id,
                buildDocument: () => makeMockDocument("Quiet Window"),
                name: "Quiet Window",
                filePath: null,
                isDirty: true,
                viewport: makeViewport(),
            }
            const rig = installGatedCallback(mgr, id, tracked)
            mgr.trackDocument(id, "Quiet Window", null, makeViewport(), true)

            // Under the cap, inside the quiet window: defer.
            rig.setInteractionAt(T0)
            rig.setNow(T0 + 1)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.results[rig.results.length - 1]).toBe(null)
            expect(rig.consecutiveDefers.current).toBe(1)
            expect(mgr.getTrackedDocuments()[0].backupPath).toBeNull()

            // Quiet window elapsed: proceed.
            rig.setNow(T0 + BACKUP_QUIET_MS)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.results[rig.results.length - 1]).not.toBe(null)
            expect(rig.consecutiveDefers.current).toBe(0)
            expect(mgr.getTrackedDocuments()[0].backupPath).not.toBeNull()
        })
    })

    test("chunked bake (#512): 'deferred' keeps the doc dirty and the retry punches the quiet window", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const tracked: TrackedDocument = {
                sessionId: id,
                buildDocument: () => makeMockDocument("Chunked"),
                name: "Chunked",
                filePath: null,
                isDirty: true,
                viewport: makeViewport(),
            }
            const rig = installGatedCallback(mgr, id, tracked)
            mgr.trackDocument(id, "Chunked", null, makeViewport(), true)

            // Outside the quiet window, gate proceeds, but the bake reports
            // a warm slice in progress: the WHOLE backup defers (no manifest
            // write either — a manifest-only backup would let the no-change
            // skip strand the retry).
            rig.setBakeResult("deferred")
            rig.setInteractionAt(T0 - BACKUP_QUIET_MS)
            rig.setNow(T0)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.results[rig.results.length - 1]).toBe(null)
            expect(rig.bakeAttempts()).toBe(1)
            expect(rig.bakeOpts[0]?.mustComplete).toBe(false)
            expect(rig.consecutiveChunkDefers.current).toBe(1)
            // Quiet-window counter pinned at the cap so a mid-drawing retry
            // isn't re-deferred for a full quiet cycle between warm slices.
            expect(rig.consecutiveDefers.current).toBe(MAX_CONSECUTIVE_BACKUP_DEFERS)
            expect(mgr.getTrackedDocuments()[0].backupPath).toBeNull()

            // Next tick lands 1ms after a fresh interaction (user still
            // drawing, pen momentarily up): the pinned counter punches the
            // quiet window and the warm continues immediately.
            rig.setInteractionAt(T0 + 1_000)
            rig.setNow(T0 + 1_001)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.bakeAttempts()).toBe(2)
            expect(rig.consecutiveChunkDefers.current).toBe(2)
            expect(rig.results[rig.results.length - 1]).toBe(null)

            // A stroke in flight still always defers — warming never lands
            // mid-line.
            rig.setStroke(true)
            rig.setNow(T0 + 2_000)
            rig.setInteractionAt(T0 + 2_000)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.bakeAttempts()).toBe(2)   // no attempt this tick
            rig.setStroke(false)

            // Warm completes: the backup lands with an archive and both
            // counters reset.
            rig.setBakeResult(true)
            rig.setNow(T0 + 3_000)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.bakeAttempts()).toBe(3)
            expect(rig.results[rig.results.length - 1]).not.toBe(null)
            expect(rig.consecutiveChunkDefers.current).toBe(0)
            expect(rig.consecutiveDefers.current).toBe(0)
            expect(mgr.getTrackedDocuments()[0].backupPath).not.toBeNull()
        })
    })

    test("chunked bake (#512): the chunk-defer cap forces an unbudgeted mustComplete bake", async () => {
        await withManager(async mgr => {
            await mgr.startSession()
            const id = generateSessionDocId()
            const tracked: TrackedDocument = {
                sessionId: id,
                buildDocument: () => makeMockDocument("Chunk Cap"),
                name: "Chunk Cap",
                filePath: null,
                isDirty: true,
                viewport: makeViewport(),
            }
            const rig = installGatedCallback(mgr, id, tracked)
            mgr.trackDocument(id, "Chunk Cap", null, makeViewport(), true)

            rig.setBakeResult("deferred")
            rig.setInteractionAt(T0 - BACKUP_QUIET_MS)
            let now = T0
            for (let tick = 0; tick < MAX_CONSECUTIVE_CHUNK_DEFERS; tick++) {
                now += 1_000
                rig.setNow(now)
                await mgr._triggerAutoSaveTickForTests()
            }
            expect(rig.bakeAttempts()).toBe(MAX_CONSECUTIVE_CHUNK_DEFERS)
            expect(rig.bakeOpts.every(o => o?.mustComplete === false)).toBe(true)
            expect(rig.consecutiveChunkDefers.current).toBe(MAX_CONSECUTIVE_CHUNK_DEFERS)

            // Cap exceeded: the next attempt must be told to complete.
            rig.setBakeResult(true)
            rig.setNow(now + 1_000)
            await mgr._triggerAutoSaveTickForTests()
            expect(rig.bakeAttempts()).toBe(MAX_CONSECUTIVE_CHUNK_DEFERS + 1)
            expect(rig.bakeOpts[rig.bakeOpts.length - 1]?.mustComplete).toBe(true)
            expect(rig.results[rig.results.length - 1]).not.toBe(null)
            expect(rig.consecutiveChunkDefers.current).toBe(0)
        })
    })
})
