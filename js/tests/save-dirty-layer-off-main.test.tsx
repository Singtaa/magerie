// Cmd+S PNG-encodes no dirty layer on the main thread (#317, the save half).
//
// The autosave writes each dirty layer's PNG into the layer folder off the
// main thread (autosave-dirty-layer-off-main). A person's save used to
// encode every dirty layer again, synchronously (gpu.encodeTextureToPng,
// counted by _getBakeEncodeCountForTests): about half a second per 4096^2 layer on
// every Cmd+S. Now a save reads the bytes of the layer file the autosave
// already wrote, and where none is current it starts the same off-main job
// and waits for it without holding the frame. Pinned through
// useDocumentSave's own entry point (handleSaveDocument, the Cmd+S path):
//  - a Cmd+S of a dirty layer encodes nothing on the main thread, returns at
//    once and lands a frame or more later, and the saved asset is exactly
//    the PNG the synchronous encode gives;
//  - when the autosave already wrote the layer's file, the save starts no
//    readback at all and only reads that file;
//  - a Cmd+S with nothing repainted writes nothing and starts nothing.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, wallSleep } from "./framework"
import { View } from "magerie-react"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { useDocumentSave, writeLayerFiles, createBakeLayerCache, type BakeLayerCache } from "../src/app"
import { _getBakeEncodeCountForTests } from "../src/app/testing"
import type { UseDocumentSaveResult } from "../src/app"
import type { Graph } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"

const NODE = "img-save-off-main"
const LAYERS = ["layer-a", "layer-b"]
const assetId = (layer: string) => `canvas-${NODE}-${layer}.png`

interface World {
    path: string
    layers: string
    graph: Graph
    cache: BakeLayerCache
    canvasId: string
    nativeLayers: string[]
    state: Map<string, unknown>
    getState: <T>(nodeId: string, key: string) => T | undefined
    getStateKeys: (nodeId: string) => string[]
    setState: (nodeId: string, key: string, value: unknown) => void
    save: UseDocumentSaveResult
    /** Every setIsDirty(false) the save flow made: one per landed save. */
    saves: () => number
    handle: { current: DocumentHandle | null }
}

function paintDab(canvasId: string, layerId: string, x: number, color: { r: number; g: number; b: number }): void {
    const handle = magerie.canvas!.get(canvasId)!
    handle.beginStroke(layerId, { size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { ...color, a: 1 } })
    handle.dab(x, 16, 5, 1, 0)
    handle.commitStroke()
}

describe("Cmd+S encodes no dirty layer on the main thread (#317)", () => {
    const dirs: string[] = []
    const canvases: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        for (const h of handles.splice(0)) h.close()
        for (const id of canvases.splice(0)) magerie.canvas!.release(id)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function world(tag: string): World {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-save-off-main-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const layers = magerie.fs.join(dir, "layers")
        magerie.fs.mkdir(dir, true)
        const state = new Map<string, unknown>()
        const graph = {
            nodes: [{
                id: NODE, type: "image", x: 0, y: 0, width: 256, height: 200, label: "Save off main",
                params: {
                    layers: LAYERS.map(id => ({ id, name: id, visible: true, opacity: 1, blendMode: "normal" })),
                    activeLayerId: LAYERS[0],
                },
            }],
            connections: [],
        } as unknown as Graph
        const path = magerie.fs.join(dir, "doc.mage")
        const created = createDocument(path, "Save off main")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        const handle = { current: created.value as DocumentHandle | null }
        const cache = createBakeLayerCache()
        let saves = 0
        let save: UseDocumentSaveResult | undefined
        const getState = <T,>(nid: string, key: string) => (nid === NODE ? state.get(key) : undefined) as T | undefined
        const getStateKeys = (nid: string) => (nid === NODE ? [...state.keys()] : [])
        const setState = (nid: string, key: string, value: unknown) => { if (nid === NODE) state.set(key, value) }
        function Harness() {
            save = useDocumentSave({
                graphRef: { current: graph },
                reconstructRootGraph: () => graph,
                subgraphPathRef: { current: [] },
                docHandleRef: handle,
                setDocHandle: (h) => { handle.current = h },
                documentNameRef: { current: "Save off main" },
                filePathRef: { current: path },
                setFilePath: () => {},
                setIsDirty: (dirty) => { if (!dirty) saves++ },
                addRecentDocument: () => {},
                markGraphSavedRef: { current: null },
                getNodeInstanceState: getState,
                getNodeInstanceStateKeys: getStateKeys,
                setNodeInstanceState: setState,
                // The app's autosave cache and its layer folder (index.tsx).
                bakeCache: cache,
                layerFilesReady: () => true,
            })
            return <View />
        }
        mountTestHarness(<Harness />)
        flushAll()
        if (!save) throw new Error("useDocumentSave never ran")
        // After the mount: mounting releases every native canvas.
        magerie.canvas!.setLayerFileFolder(layers)
        const canvas = magerie.canvas!.create(32, 32)!
        canvases.push(canvas.id)
        canvas.addLayer({ name: "A" })
        canvas.addLayer({ name: "B" })
        const nativeLayers = canvas.listLayers().slice(0, 2)
        paintDab(canvas.id, nativeLayers[0], 8, { r: 1, g: 0, b: 0 })
        paintDab(canvas.id, nativeLayers[1], 24, { r: 0, g: 0, b: 1 })
        LAYERS.forEach((l, i) => state.set(`paintCanvasTextureId:${l}`, canvas.layerTextureId(nativeLayers[i])))
        return {
            path, layers, graph, cache, canvasId: canvas.id, nativeLayers, state, getState, getStateKeys, setState,
            save, saves: () => saves, handle,
        }
    }

    /** Cmd+S, then wait for it to land. Returns the main-thread encodes it
     *  made and whether it had landed when handleSaveDocument returned. */
    async function cmdS(w: World): Promise<{ encodes: number; landedAtOnce: boolean }> {
        const encodes0 = _getBakeEncodeCountForTests()
        const saves0 = w.saves()
        w.save.handleSaveDocument()
        const landedAtOnce = w.saves() > saves0
        const start = Date.now()
        while (w.saves() === saves0) {
            if (Date.now() - start > 5000) throw new Error("the save never landed")
            await wallSleep(5)
        }
        return { encodes: _getBakeEncodeCountForTests() - encodes0, landedAtOnce }
    }

    function savedHash(w: World, layer: string): string {
        const opened = openDocumentForEdit(w.path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        try {
            const bytes = opened.value.readAsset(assetId(layer))
            if (!bytes) throw new Error(`no ${assetId(layer)} in the saved document`)
            return magerie.crypto!.sha256(bytes)
        } finally {
            opened.value.close()
        }
    }

    /** The PNG the synchronous path gives for this layer now. */
    function syncPngHash(w: World, i: number): string {
        const tex = magerie.canvas!.get(w.canvasId)!.layerTextureId(w.nativeLayers[i])
        const png = magerie.gpu!.encodeTextureToPng(tex)
        if (!png) throw new Error("encodeTextureToPng failed")
        return magerie.crypto!.sha256(png)
    }

    test("a Cmd+S of dirty layers encodes nothing on the main thread and saves the exact PNGs", async () => {
        const w = world("dirty")
        const readbacks0 = magerie.canvas!.layerFileReadbacks()
        const first = await cmdS(w)
        expect(first.encodes).toBe(0)
        // The off-main job lands on a later frame, so the save waited for it
        // instead of finishing inside the keypress.
        expect(first.landedAtOnce).toBe(false)
        expect(magerie.canvas!.layerFileReadbacks() - readbacks0).toBe(2)
        LAYERS.forEach((layer, i) => expect(savedHash(w, layer)).toBe(syncPngHash(w, i)))

        // Repaint one layer: the next Cmd+S encodes nothing either, and saves
        // the new pixels.
        paintDab(w.canvasId, w.nativeLayers[0], 16, { r: 0, g: 1, b: 0 })
        const second = await cmdS(w)
        expect(second.encodes).toBe(0)
        expect(savedHash(w, LAYERS[0])).toBe(syncPngHash(w, 0))
    })

    test("a layer file the autosave already wrote is read, not read back again", async () => {
        const w = world("from-autosave")
        // The autosave's tick wrote both layers' files for this content.
        const start = Date.now()
        while (writeLayerFiles(w.graph, w.getState, w.getStateKeys, w.cache) > 0) {
            if (Date.now() - start > 5000) throw new Error("layer files never landed")
            await wallSleep(5)
        }
        const readbacks0 = magerie.canvas!.layerFileReadbacks()
        const r = await cmdS(w)
        expect(r.encodes).toBe(0)
        expect(magerie.canvas!.layerFileReadbacks()).toBe(readbacks0)
        LAYERS.forEach((layer, i) => expect(savedHash(w, layer)).toBe(syncPngHash(w, i)))
    })

    test("a Cmd+S with nothing repainted starts nothing and encodes nothing", async () => {
        const w = world("clean")
        await cmdS(w)
        const readbacks0 = magerie.canvas!.layerFileReadbacks()
        const r = await cmdS(w)
        // Liveness: both saves landed.
        expect(w.saves()).toBe(2)
        expect(r.encodes).toBe(0)
        expect(magerie.canvas!.layerFileReadbacks()).toBe(readbacks0)
    })
})
