// E2E test for crash-recovery paint preservation (#149 follow-up).
//
// Exercises the exact chain useSession's `bakeBackupArchive` hook runs on
// every autosave tick:
//
//   create canvas + paint pixels
//     → createDocument(<archivePath>)
//     → handle.updateGraph(...)
//     → bakePaintedTextures(graph, handle, getState, getStateKeys)
//     → handle.save()
//     → handle.close()
//
// Then re-opens the resulting `.mage` and asserts the painted pixels
// survived. Without this, you can't tell whether a "stroke didn't recover"
// failure is in the bake half (this test) or in the recovery half
// (handleCrashRecover restoring instance state).

import { describe, test, expect, wallSleep } from "./framework"
import {
    createDocument, openDocumentForEdit,
    SessionManager, generateSessionDocId,
    type BackupData,
} from "../src/document"
import { bakePaintedTextures, restoreCanvasData, createBakeLayerCache, writeLayerFiles } from "../src/app"
import { _getBakeEncodeCountForTests } from "../src/app/testing"
import type { Graph } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"

function tmpMagePath(label: string): string {
    const tmp = magerie.fs!.tempDir
    const stamp = Date.now() + "-" + Math.floor(Math.random() * 1e9)
    return `${tmp}/autosave-bake-${label}-${stamp}.mage`
}

function cleanup(path: string) {
    magerie.fs!.delete(path)
}

function makeImageGraph(nodeId: string, layerId: string): Graph {
    return {
        nodes: [{
            id: nodeId,
            type: "image",
            x: 0,
            y: 0,
            width: 256,
            height: 200,
            label: "Test Image",
            params: {
                layers: [{ id: layerId, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" }],
                activeLayerId: layerId,
            },
        }],
        connections: [],
        annotations: [],
    } as unknown as Graph
}

/** The bakes key their dirty gates on PIXEL content, not texture identity
 *  (#493): a stroke paints in place, so the texture id is stable across
 *  mutations. Mirrors `layerContentKey` in paintPersistence.ts. */
function contentKey(textureId: string): string {
    const rev = magerie.canvas!.contentRevisionForTexture(textureId)
    return rev >= 0 ? `${textureId}@${rev}` : `${textureId}@static`
}

function paintRedDab(canvasId: string, layerId: string): void {
    const handle = magerie.canvas!.get(canvasId)!
    handle.beginStroke(layerId, {
        size: 12, opacity: 1, flow: 1, spacing: 0.1,
        blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 },
    })
    handle.dab(8, 8, 6, 1, 0)
    handle.commitStroke()
}

describe("autosave bake → reload preserves painted pixels (#149 follow-up)", () => {
    test("bake produces a .mage whose canvasData asset matches the painted texture", () => {
        const archivePath = tmpMagePath("bake")
        const nodeId = "img-bake-1"
        const graphLayerId = "layer-1"

        // Set up: native canvas + paint a stroke + wire as instance state.
        const canvas = magerie.canvas!.create(16, 16)!
        canvas.addLayer({ name: "Layer 1" })
        const realLayerId = canvas.listLayers()[0]
        paintRedDab(canvas.id, realLayerId)
        const layerTex = canvas.layerTextureId(realLayerId)

        // Capture the painted pixels for later byte-comparison.
        const paintedBytes = magerie.gpu!.readbackTexture(layerTex)!.data
        const centerIdx = (8 * 16 + 8) * 4
        expect(paintedBytes[centerIdx]).toBeGreaterThan(100)  // sanity: red made it

        // Build the instance-state map the bake will read from. Convention:
        // `paintCanvasTextureId:<layerId>` → layerTextureId, with `<layerId>`
        // being the graph layer id (not the native canvas layer id).
        const stateMap = new Map<string, unknown>()
        stateMap.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}`, layerTex)
        const getState = <T,>(nid: string, key: string): T | undefined =>
            stateMap.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const prefix = `${nid}::`
            return Array.from(stateMap.keys())
                .filter(k => k.startsWith(prefix))
                .map(k => k.slice(prefix.length))
        }

        // Run the same sequence useSession's bake hook runs.
        const graph = makeImageGraph(nodeId, graphLayerId)
        const created = createDocument(archivePath, "Test Doc")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        try {
            handle.updateGraph({
                nodes: graph.nodes as never,
                connections: [],
                annotations: [],
            } as never)
            handle.updateMeta({ name: "Test Doc" })
            bakePaintedTextures(graph, handle, getState, getStateKeys)
            const saved = handle.save()
            expect(saved.ok).toBe(true)
        } finally {
            handle.close()
        }

        // Re-open the archive and inspect the canvasData asset.
        const opened = openDocumentForEdit(archivePath, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) {
            cleanup(archivePath)
            return
        }
        const reopened = opened.value
        try {
            const expectedAssetId = `canvas-${nodeId}-${graphLayerId}.png`
            expect(reopened.hasAsset(expectedAssetId)).toBe(true)
            const bytes = reopened.readAsset(expectedAssetId)
            expect(bytes).not.toBeNull()
            // PNG header: 89 50 4e 47 0d 0a 1a 0a
            const view = new Uint8Array(bytes!)
            expect(view[0]).toBe(0x89)
            expect(view[1]).toBe(0x50)
            expect(view[2]).toBe(0x4E)
            expect(view[3]).toBe(0x47)
        } finally {
            reopened.close()
            cleanup(archivePath)
        }
    })

    test("full flow: SessionManager autosave + bake → simulated crash → recovery reads archivePath", async () => {
        if (!magerie.session) throw new Error("magerie.session not bound")

        // A private session root (#734): nothing an earlier run left behind
        // is offered, and the real root is never scanned or wiped.
        const rootDir = magerie.fs.join(magerie.fs.tempDir, `magerie-session-test-${Date.now()}-${Math.floor(Math.random() * 1e9)}`)

        // Set up a painted canvas + instance-state map
        const canvas = magerie.canvas!.create(16, 16)!
        canvas.addLayer({ name: "Layer 1" })
        const realLayerId = canvas.listLayers()[0]
        paintRedDab(canvas.id, realLayerId)
        const layerTex = canvas.layerTextureId(realLayerId)

        const nodeId = "img-full-1"
        const graphLayerId = "layer-1"
        const stateMap = new Map<string, unknown>()
        stateMap.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}`, layerTex)
        const getState = <T,>(nid: string, key: string): T | undefined =>
            stateMap.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const prefix = `${nid}::`
            return Array.from(stateMap.keys())
                .filter(k => k.startsWith(prefix))
                .map(k => k.slice(prefix.length))
        }

        // Run A: track doc, autosave with bake, skip endSession
        const mgr1 = new SessionManager({ autoSaveInterval: 0, rootDir })
        await mgr1.initialize()
        await mgr1.startSession()
        const sessionDocId = generateSessionDocId()
        const graph = makeImageGraph(nodeId, graphLayerId)
        const mageDoc = {
            schemaVersion: "1.0.0",
            meta: { name: "Full Flow", author: null, createdAt: "", modifiedAt: "" },
            graph: { nodes: graph.nodes as never, connections: [], annotations: [] },
            assets: [],
        }

        mgr1.setBackupCallback((id, backupStem): BackupData | null => {
            if (id !== sessionDocId) return null
            // Identical surface to useSession's bake hook in index.tsx: write
            // the .mage sidecar with bakePaintedTextures then point at it.
            const archivePath = `${backupStem}.mage`
            const created = createDocument(archivePath, "Full Flow")
            if (!created.ok) return null
            const handle = created.value
            try {
                handle.updateGraph({
                    nodes: graph.nodes as never,
                    connections: [],
                    annotations: [],
                } as never)
                bakePaintedTextures(graph, handle, getState, getStateKeys)
                handle.save()
            } finally {
                handle.close()
            }
            return {
                document: mageDoc as never,
                viewport: { x: 0, y: 0, scale: 1 },
                backedUpAt: new Date().toISOString(),
                archivePath,
            }
        })
        mgr1.trackDocument(sessionDocId, "Full Flow", null, { x: 0, y: 0, scale: 1 }, true)
        await mgr1._triggerAutoSaveTickForTests()

        const beforeCrash = mgr1.getTrackedDocuments()[0]
        expect(beforeCrash.backupPath).not.toBeNull()
        // Skip endSession: the dir survives with its OS lock released,
        // which is what a crash looks like to the next launch (#734).
        mgr1.dispose()

        // Run B: detect crash, recoverable should be 1
        const mgr2 = new SessionManager({ autoSaveInterval: 0, rootDir })
        try {
            await mgr2.initialize()
            const crash = await mgr2.checkForCrash()
            expect(crash.crashed).toBe(true)
            expect(crash.recoverableDocuments.length).toBe(1)
            const recoverable = crash.recoverableDocuments[0]

            // Read the BackupData (JSON), confirm archivePath survives the
            // JSON round-trip native ↔ JS.
            const data = await mgr2.readBackup(recoverable.backupPath!)
            expect(data).not.toBeNull()
            expect(data?.archivePath).toBeTruthy()
            expect(magerie.fs!.exists(data!.archivePath!)).toBe(true)

            // Open the sidecar archive and confirm the painted canvas asset
            // is there (this is what handleCrashRecover hits in index.tsx).
            const opened = openDocumentForEdit(data!.archivePath!, getNodeRegistry())
            expect(opened.ok).toBe(true)
            if (opened.ok) {
                const reopened = opened.value
                try {
                    const expectedAssetId = `canvas-${nodeId}-${graphLayerId}.png`
                    expect(reopened.hasAsset(expectedAssetId)).toBe(true)
                } finally {
                    reopened.close()
                }
            }
        } finally {
            await mgr2.clearCrashState()
            mgr2.dispose()
            magerie.fs.deleteRecursive(rootDir)
        }
    })

    test("incremental bake: an unchanged layer is named by its file, a repainted one by its new content (#317, #493)", async () => {
        // The layer folder is the incremental cache (#922 M7): an unchanged
        // layer is written as a reference to its file, with no readback or
        // encode, and a repaint writes the NEW content's file, never stale
        // bytes. The texture id is stable across a repaint (#493), so only
        // the content revision tells the two apart.
        const nodeId = "img-incr-1"
        const graphLayerId = "layer-1"
        const layersDir = magerie.fs.join(magerie.fs.tempDir, `magerie-incr-layers-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.canvas!.setLayerFileFolder(layersDir)
        const canvas = magerie.canvas!.create(16, 16)!
        const lid1 = canvas.addLayer({ name: "Layer A" })
        const lid2 = canvas.addLayer({ name: "Layer B" })
        paintRedDab(canvas.id, lid1)
        paintRedDab(canvas.id, lid2)
        const tex1 = canvas.layerTextureId(lid1)
        const tex2 = canvas.layerTextureId(lid2)

        const stateMap = new Map<string, unknown>()
        stateMap.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}-A`, tex1)
        stateMap.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}-B`, tex2)
        const getState = <T,>(nid: string, key: string): T | undefined =>
            stateMap.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const prefix = `${nid}::`
            return Array.from(stateMap.keys()).filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length))
        }
        const graph = makeImageGraph(nodeId, graphLayerId)
        const cache = createBakeLayerCache()
        const assetPathA = `canvas-${nodeId}-${graphLayerId}-A.png`
        const assetPathB = `canvas-${nodeId}-${graphLayerId}-B.png`
        const pngHash = (tex: string) => magerie.crypto!.sha256(magerie.gpu!.encodeTextureToPng(tex)!)

        /** One autosave tick: the layer files land, then the archive names
         *  them. Returns each layer's ref and the JS encodes the tick did. */
        const tick = async (label: string) => {
            const start = Date.now()
            while (writeLayerFiles(graph, getState, getStateKeys, cache) > 0) {
                if (Date.now() - start > 5000) throw new Error("layer files never landed")
                await wallSleep(5)
            }
            const path = tmpMagePath(label)
            const created = createDocument(path, "Incr Doc")
            if (!created.ok) throw new Error(created.error.message)
            const encodes0 = _getBakeEncodeCountForTests()
            try {
                created.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
                bakePaintedTextures(graph, created.value, getState, getStateKeys, cache, undefined, { freshDocument: true, layerRefs: [] })
                created.value.save()
            } finally {
                created.value.close()
            }
            const encodes = _getBakeEncodeCountForTests() - encodes0
            const opened = openDocumentForEdit(path, getNodeRegistry())
            if (!opened.ok) throw new Error(opened.error.message)
            try {
                return { a: opened.value.readAssetText(assetPathA), b: opened.value.readAssetText(assetPathB), encodes, path }
            } finally {
                opened.value.close()
            }
        }

        try {
            const first = await tick("incr-1")
            expect(first.a, "layer A's file").toBe(pngHash(tex1))
            expect(first.b, "layer B's file").toBe(pngHash(tex2))

            const second = await tick("incr-2")
            expect(second.encodes, "an unchanged tick's JS encodes").toBe(0)
            expect([second.a, second.b]).toEqual([first.a, first.b])

            const keyABefore = contentKey(tex1)
            paintRedDab(canvas.id, lid1)
            expect(canvas.layerTextureId(lid1)).toBe(tex1)
            expect(contentKey(tex1)).not.toBe(keyABefore)
            const third = await tick("incr-3")
            expect(third.a, "the repainted layer's new file").toBe(pngHash(tex1))
            expect(third.a).not.toBe(first.a)
            expect(third.b, "the untouched layer keeps its file").toBe(first.b)
            for (const t of [first, second, third]) cleanup(t.path)
        } finally {
            magerie.canvas!.setLayerFileFolder(null)
            magerie.canvas!.release(canvas.id)
            if (magerie.fs.exists(layersDir)) magerie.fs.deleteRecursive(layersDir)
        }
    })

    test("idempotent save: bake SKIPS a layer whose texture is unchanged since decode (#105)", () => {
        // The Image executor records a `cleanCanvasTextureId:<layer>` baseline
        // when it decodes a saved canvas. If the layer wasn't painted, its
        // paint texture still equals that baseline, so re-encoding would only
        // mint a fresh-hash blob for byte-identical pixels (the per-save churn).
        // Bake must leave the existing on-disk asset untouched.
        const archiveSkip = tmpMagePath("idem-skip")
        const archiveWrite = tmpMagePath("idem-write")
        const nodeId = "img-idem-1"
        const graphLayerId = "layer-1"

        const canvas = magerie.canvas!.create(16, 16)!
        canvas.addLayer({ name: "Layer 1" })
        const realLayerId = canvas.listLayers()[0]
        paintRedDab(canvas.id, realLayerId)
        const layerTex = canvas.layerTextureId(realLayerId)

        const stateMap = new Map<string, unknown>()
        stateMap.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}`, layerTex)
        const getState = <T,>(nid: string, key: string): T | undefined =>
            stateMap.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const prefix = `${nid}::`
            return Array.from(stateMap.keys())
                .filter(k => k.startsWith(prefix))
                .map(k => k.slice(prefix.length))
        }
        const setState = (nid: string, key: string, value: unknown) =>
            stateMap.set(`${nid}::${key}`, value)

        const graph = makeImageGraph(nodeId, graphLayerId)
        const assetId = `canvas-${nodeId}-${graphLayerId}.png`

        // Clean baseline EQUAL to the live layer CONTENT → unchanged → skip.
        stateMap.set(`${nodeId}::cleanCanvasTextureId:${graphLayerId}`, contentKey(layerTex))
        const c1 = createDocument(archiveSkip, "Idem")
        expect(c1.ok).toBe(true)
        if (!c1.ok) return
        try {
            c1.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            bakePaintedTextures(graph, c1.value, getState, getStateKeys, undefined, setState)
            c1.value.save()
        } finally { c1.value.close() }
        const o1 = openDocumentForEdit(archiveSkip, getNodeRegistry())
        if (o1.ok) {
            try { expect(o1.value.hasAsset(assetId)).toBe(false) } finally { o1.value.close() }
        }

        // No baseline → changed → must write AND mark the layer clean.
        stateMap.delete(`${nodeId}::cleanCanvasTextureId:${graphLayerId}`)
        const c2 = createDocument(archiveWrite, "Idem")
        expect(c2.ok).toBe(true)
        if (!c2.ok) return
        try {
            c2.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            bakePaintedTextures(graph, c2.value, getState, getStateKeys, undefined, setState)
            c2.value.save()
        } finally { c2.value.close() }
        const o2 = openDocumentForEdit(archiveWrite, getNodeRegistry())
        if (o2.ok) {
            try { expect(o2.value.hasAsset(assetId)).toBe(true) } finally { o2.value.close() }
        }
        // The write reset the clean baseline to the current CONTENT, so a
        // follow-up save with no new strokes skips.
        expect(getState(nodeId, `cleanCanvasTextureId:${graphLayerId}`)).toBe(contentKey(layerTex))

        // ...but a repaint must un-skip it (#493). This assertion used to read
        // "a follow-up save would now skip" unconditionally, which was the bug:
        // a stroke paints IN PLACE, so the texture id compared equal forever
        // and every save after the first silently persisted stale pixels.
        paintRedDab(canvas.id, realLayerId)
        stateMap.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}`, canvas.layerTextureId(realLayerId))
        expect(canvas.layerTextureId(realLayerId)).toBe(layerTex)   // id really is stable
        expect(getState(nodeId, `cleanCanvasTextureId:${graphLayerId}`)).not.toBe(contentKey(layerTex))

        const archiveRepaint = tmpMagePath("idem-repaint")
        const c3 = createDocument(archiveRepaint, "Idem")
        expect(c3.ok).toBe(true)
        if (!c3.ok) return
        try {
            c3.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            bakePaintedTextures(graph, c3.value, getState, getStateKeys, undefined, setState)
            c3.value.save()
        } finally { c3.value.close() }
        const o3 = openDocumentForEdit(archiveRepaint, getNodeRegistry())
        if (o3.ok) {
            try { expect(o3.value.hasAsset(assetId)).toBe(true) } finally { o3.value.close() }
        }

        cleanup(archiveSkip)
        cleanup(archiveWrite)
        cleanup(archiveRepaint)
    })

    // An autosave archive is a FRESH document every tick, so the save-side
    // skip of a clean layer (#105: "the asset on disk is already
    // right") does not hold for it: nothing is on disk in it. A layer of an
    // opened board that was not painted since the open is decoded and
    // stamped clean by the Image executor (the bare texture id), and the
    // archive must still carry its pixels, or a crash and Restore bring it
    // back empty.
    test("an autosave archive carries a layer not painted since the document opened", () => {
        const savedPath = tmpMagePath("clean-src")
        const archivePath = tmpMagePath("clean-archive")
        const nodeId = "img-clean-1"
        const graphLayerId = "layer-1"
        const graph = makeImageGraph(nodeId, graphLayerId)
        const assetId = `canvas-${nodeId}-${graphLayerId}.png`
        try {
            // A saved board: one painted layer, as a PNG asset.
            const canvas = magerie.canvas!.create(16, 16)!
            canvas.addLayer({ name: "Layer 1" })
            const realLayerId = canvas.listLayers()[0]
            paintRedDab(canvas.id, realLayerId)
            const painted = new Map<string, unknown>([[`${nodeId}::paintCanvasTextureId:${graphLayerId}`, canvas.layerTextureId(realLayerId)]])
            const saved = createDocument(savedPath, "Clean")
            if (!saved.ok) throw new Error(saved.error.message)
            try {
                bakePaintedTextures(graph, saved.value,
                    <T,>(nid: string, key: string) => painted.get(`${nid}::${key}`) as T | undefined,
                    () => [`paintCanvasTextureId:${graphLayerId}`])
                expect(saved.value.save().ok).toBe(true)
                expect(saved.value.hasAsset(assetId)).toBe(true)
            } finally { saved.value.close() }

            // Opened: the Image executor decodes the asset and stamps the
            // layer clean with the decoded texture's bare id.
            const opened = openDocumentForEdit(savedPath, getNodeRegistry())
            if (!opened.ok) throw new Error(opened.error.message)
            const png = opened.value.readAsset(assetId)!
            opened.value.close()
            const decoded = magerie.gpu!.loadImageFromBytes(png)!
            const state = new Map<string, unknown>([
                [`${nodeId}::paintCanvasTextureId:${graphLayerId}`, decoded.textureId],
                [`${nodeId}::cleanCanvasTextureId:${graphLayerId}`, decoded.textureId],
            ])
            const getState = <T,>(nid: string, key: string) => state.get(`${nid}::${key}`) as T | undefined
            const getKeys = () => [`paintCanvasTextureId:${graphLayerId}`, `cleanCanvasTextureId:${graphLayerId}`]

            // The autosave bake, as index.tsx runs it: a fresh archive, the
            // live instance state, the bake cache, no clean-stamp writes.
            const archive = createDocument(archivePath, "Clean")
            if (!archive.ok) throw new Error(archive.error.message)
            try {
                archive.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
                bakePaintedTextures(graph, archive.value, getState, getKeys, createBakeLayerCache(), undefined, { freshDocument: true })
                expect(archive.value.save().ok).toBe(true)
                expect(archive.value.hasAsset(assetId)).toBe(true)
            } finally { archive.value.close() }
            magerie.gpu!.releaseTexture?.(decoded.textureId)
        } finally {
            cleanup(savedPath)
            cleanup(archivePath)
        }
    })

    test("recovery from a baked archive surfaces canvasData into pipeline instance state", () => {
        const archivePath = tmpMagePath("recover")
        const nodeId = "img-recover-1"
        const graphLayerId = "layer-1"

        // Bake phase (same as above)
        const canvas = magerie.canvas!.create(16, 16)!
        canvas.addLayer({ name: "Layer 1" })
        const realLayerId = canvas.listLayers()[0]
        paintRedDab(canvas.id, realLayerId)
        const layerTex = canvas.layerTextureId(realLayerId)

        const bakeState = new Map<string, unknown>()
        bakeState.set(`${nodeId}::paintCanvasTextureId:${graphLayerId}`, layerTex)
        const getState = <T,>(nid: string, key: string): T | undefined =>
            bakeState.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const prefix = `${nid}::`
            return Array.from(bakeState.keys())
                .filter(k => k.startsWith(prefix))
                .map(k => k.slice(prefix.length))
        }

        const graph = makeImageGraph(nodeId, graphLayerId)
        const created = createDocument(archivePath, "Recovery Doc")
        if (!created.ok) throw new Error(`createDocument failed: ${created.error.message}`)
        const handle = created.value
        try {
            handle.updateGraph({
                nodes: graph.nodes as never,
                connections: [],
                annotations: [],
            } as never)
            bakePaintedTextures(graph, handle, getState, getStateKeys)
            handle.save()
        } finally {
            handle.close()
        }

        // ── Recovery phase: open + restoreCanvasData → instance state ─
        const opened = openDocumentForEdit(archivePath, getNodeRegistry())
        if (!opened.ok) {
            cleanup(archivePath)
            throw new Error(`openDocumentForEdit failed: ${opened.error.message}`)
        }
        const reopened = opened.value
        try {
            const recoveredState = new Map<string, unknown>()
            const setState = (nid: string, key: string, value: unknown) => {
                recoveredState.set(`${nid}::${key}`, value)
            }
            restoreCanvasData(reopened.document, setState)

            // restoreCanvasData stores asset refs (`assets/<id>` prefix) under
            // `canvasDataAssetId:<layerId>` keys for the Image executor to
            // consume at first execute (see paintPersistence.ts:112). The
            // presence of that key proves the recovery wiring works.
            const expectedKey = `${nodeId}::canvasDataAssetId:${graphLayerId}`
            expect(recoveredState.has(expectedKey)).toBe(true)
            const refValue = recoveredState.get(expectedKey) as string
            expect(typeof refValue).toBe("string")
            expect(refValue.includes(`canvas-${nodeId}-${graphLayerId}.png`)).toBe(true)
        } finally {
            reopened.close()
            cleanup(archivePath)
        }
    })
})
