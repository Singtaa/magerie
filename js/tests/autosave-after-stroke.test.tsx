// A backup only a stroke held back runs as the stroke ends (#853).
//
// Golden-path B on Windows (2026-10-16) painted, with the kill armed, for an
// autosave that never came. The bake deferred on layer files still writing;
// the retry for them landed mid-stroke and the stroke gate dropped it; every
// 5 s tick after it landed mid-stroke too. The stroke gate has no cap, and
// nothing ran the backup when the stroke ended, so steady painting starved
// crash protection for as long as it went on.
//
// The real useSession hook against a native session: no ticks
// (autoSaveInterval 0), requestAutoSave stands in for each tick and retry,
// and a fake bake counts attempts.

import React, { useEffect } from "react"
import { describe, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import { View } from "magerie-react"
import { generateSessionDocId, useSession, MAX_CONSECUTIVE_BACKUP_DEFERS, BACKUP_QUIET_MS } from "../src/document"
import type { MagerieDocument, UseSessionResult } from "../src/document"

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

async function until(ready: () => boolean, what: string, ms = 3000): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) {
        flushAll()
        if (ready()) return
        await wallSleep(5)
    }
    throw new Error(`timed out waiting for ${what}`)
}

interface Rig {
    docId: string
    /** As the app wires it: a stroke in flight reports "now" as its last interaction. */
    setStroke: (v: boolean) => void
    setBakeResult: (r: boolean | "deferred") => void
    bakes: () => number
    /** One tick, or the layer-file poll's retry: true when a backup was written. */
    tick: () => boolean
    backedUp: () => boolean
}

async function withSession(name: string, fn: (rig: Rig) => Promise<void>): Promise<void> {
    if (!magerie.session) throw new Error("magerie.session not bound")
    const rootDir = testRoot()
    const docId = generateSessionDocId()
    let stroke = false
    let bakeResult: boolean | "deferred" = true
    let bakes = 0
    const lastInteractionAt = Date.now() - 2 * BACKUP_QUIET_MS
    const hook: { api: UseSessionResult | null } = { api: null }
    function Harness() {
        const s = useSession({
            autoSaveInterval: 0,
            rootDir,
            bakeBackupArchive: () => { bakes++; return bakeResult },
            getLastInteractionAt: () => (stroke ? Date.now() : lastInteractionAt),
            isStrokeInFlight: () => stroke,
        })
        hook.api = s
        useEffect(() => {
            if (!s.isReady) return
            s.trackDocument({ sessionId: docId, buildDocument: () => mockDocument(name), name, filePath: null, isDirty: true, viewport: { x: 0, y: 0, scale: 1 } })
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [s.isReady])
        return <View testID="autosave-after-stroke-harness" />
    }
    try {
        mountTestHarness(<Harness />)
        await until(() => !!hook.api?.isReady && hook.api.getTrackedDocuments().length === 1, "the session hook and its document")
        await fn({
            docId,
            setStroke: (v) => { stroke = v },
            setBakeResult: (r) => { bakeResult = r },
            bakes: () => bakes,
            tick: () => hook.api!.retryAutoSave(docId),
            backedUp: () => hook.api!.getTrackedDocuments().some(d => d.id === docId && d.backupPath !== null),
        })
    } finally {
        mountTestHarness(<View />)
        magerie.fs.deleteRecursive(rootDir)
    }
}

describe("autosave: a backup only a stroke held back runs as the stroke ends (#853)", () => {
    test("a layer-file retry that lands mid-stroke bakes at pen-up, not a whole interval later", async () => {
        await withSession("Layer Retry", async (rig) => {
            // The tick bakes, but layer files are still writing: deferred.
            rig.setBakeResult("deferred")
            expect(rig.tick()).toBe(false)
            expect(rig.bakes()).toBe(1)

            // The files land and the poll retries, mid-stroke: the gate holds it.
            rig.setStroke(true)
            expect(rig.tick()).toBe(false)
            expect(rig.bakes()).toBe(1)

            // Pen up: the backup runs with no further tick.
            rig.setBakeResult(true)
            rig.setStroke(false)
            await until(() => rig.bakes() === 2, "the held-back bake at pen-up")
            await until(() => rig.backedUp(), "the backup to be written")
        })
    })

    test("ticks past the quiet-window cap that keep landing mid-stroke bake at the next pen-up", async () => {
        await withSession("Steady Painting", async (rig) => {
            rig.setStroke(true)
            for (let i = 0; i <= MAX_CONSECUTIVE_BACKUP_DEFERS; i++) expect(rig.tick()).toBe(false)
            expect(rig.bakes()).toBe(0)

            rig.setStroke(false)
            await until(() => rig.bakes() === 1, "the overdue bake at pen-up")
            await until(() => rig.backedUp(), "the backup to be written")
        })
    })

    test("under the cap, a tick held back by a stroke waits for the next tick (the quiet window still applies)", async () => {
        await withSession("Under Cap", async (rig) => {
            rig.setStroke(true)
            expect(rig.tick()).toBe(false)
            rig.setStroke(false)
            // Many stroke-end polls' worth: nothing runs at pen-up.
            await wallSleep(200)
            flushAll()
            expect(rig.bakes()).toBe(0)

            // The next tick, past the quiet window, bakes.
            expect(rig.tick()).toBe(true)
            expect(rig.bakes()).toBe(1)
        })
    })
})
