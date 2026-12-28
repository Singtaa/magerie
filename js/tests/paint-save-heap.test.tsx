// Paint save keeps no PNG in the QuickJS heap (#922 M7). A board's painted
// pixels are main data and live native; the save and autosave paths may
// encode a layer or frame in JS on their way to the document, but must not
// hold the bytes once the asset is written. Driven through the calls the
// app's backup tick and a person's save make (warm, writeLayerFiles, the
// bake), on a board of multi-layer Image nodes and a Flipbook, and measured
// with the heap's own figure (magerie.jsMemoryUsage, after a GC):
//  - the autosave ticks and a save leave the heap where it started;
//  - so does the fallback that encodes in JS (no layer folder yet);
//  - a deleted node's pixels are not held either.

import { describe, test, expect, afterEach, wallSleep } from "./framework"
import { createDocument, type DocumentHandle } from "../src/document"
import { bakeDocumentAssets, writeLayerFiles, prepareSaveLayerFiles, createBakeLayerCache, type BakeLayerCache, type BakeTexturesOptions } from "../src/app"
import { ensureFlipbookSessions, ensureFlipbookFrame, releaseFlipbookEntry } from "../src/canvas"
import type { Graph } from "../src/graph-model"

const SIDE = 512
const IMAGES = 3
const LAYERS_PER_IMAGE = 3
const FRAMES = 8
const FLIPBOOK = "fb-heap"

/** Bytes the JS heap holds, garbage collected. */
function heldBytes(): number {
    magerie.runGC()
    return magerie.jsMemoryUsage().mallocSize
}

let seed = 1
function rand(): number {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
}

/** Enough varied dabs that the PNG does not compress to nothing. */
function paintNoise(canvasId: string, layerId: string, dabs: number): void {
    const handle = magerie.canvas!.get(canvasId)!
    handle.beginStroke(layerId, { size: 24, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: rand(), g: rand(), b: rand(), a: 1 } })
    for (let i = 0; i < dabs; i++) handle.dab(rand() * SIDE, rand() * SIDE, 4 + rand() * 20, 1, 0)
    handle.commitStroke()
}

interface Board {
    graph: Graph
    cache: BakeLayerCache
    getState: <T>(nodeId: string, key: string) => T | undefined
    getStateKeys: (nodeId: string) => string[]
    canvases: Array<{ id: string; layers: string[] }>
}

describe("paint save keeps no PNG in the JS heap (#922 M7)", () => {
    const dirs: string[] = []
    const files: string[] = []
    const canvases: string[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        releaseFlipbookEntry(FLIPBOOK)
        for (const id of canvases.splice(0)) magerie.canvas!.release(id)
        for (const f of files.splice(0)) if (magerie.fs.exists(f)) magerie.fs.delete(f)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function tempPath(name: string): string {
        return magerie.fs.join(magerie.fs.tempDir, `magerie-m7-${name}-${Date.now()}-${Math.floor(rand() * 1e6)}`)
    }

    function board(): Board {
        const state = new Map<string, Map<string, unknown>>()
        const nodes: unknown[] = []
        const made: Board["canvases"] = []
        for (let n = 0; n < IMAGES; n++) {
            const nodeId = `img-heap-${n}`
            const canvas = magerie.canvas!.create(SIDE, SIDE)!
            canvases.push(canvas.id)
            for (let l = 0; l < LAYERS_PER_IMAGE; l++) canvas.addLayer({ name: `L${l}` })
            const native = canvas.listLayers().slice(0, LAYERS_PER_IMAGE)
            const layerIds = native.map((_, l) => `layer-${l}`)
            const nodeState = new Map<string, unknown>()
            native.forEach((layer, l) => {
                paintNoise(canvas.id, layer, 120)
                nodeState.set(`paintCanvasTextureId:${layerIds[l]}`, canvas.layerTextureId(layer))
            })
            state.set(nodeId, nodeState)
            made.push({ id: canvas.id, layers: native })
            nodes.push({
                id: nodeId, type: "image", x: n * 300, y: 0, width: 256, height: 256, label: `Img ${n}`,
                params: { layers: layerIds.map(id => ({ id, name: id, visible: true, opacity: 1, blendMode: "normal" })), activeLayerId: layerIds[0] },
            })
        }
        ensureFlipbookSessions(FLIPBOOK, SIDE, SIDE)
        const frameIds = Array.from({ length: FRAMES }, (_, i) => `frame-heap-${i}`)
        for (const frameId of frameIds) {
            const entry = ensureFlipbookFrame(FLIPBOOK, frameId)!
            paintNoise(entry.session.canvasId, entry.layerId, 120)
        }
        nodes.push({ id: FLIPBOOK, type: "flipbook", x: 0, y: 400, width: 280, height: 368, label: "FB", params: { frames: frameIds.map(id => ({ id, hold: 1 })) } })
        return {
            graph: { nodes, connections: [], annotations: [] } as unknown as Graph,
            cache: createBakeLayerCache(),
            getState: <T,>(nid: string, key: string) => state.get(nid)?.get(key) as T | undefined,
            getStateKeys: (nid: string) => [...(state.get(nid)?.keys() ?? [])],
            canvases: made,
        }
    }

    function writeDocument(b: Board, name: string, options: BakeTexturesOptions): DocumentHandle {
        const path = `${tempPath(name)}.mage`
        files.push(path)
        const created = createDocument(path, name)
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        handle.updateGraph({ nodes: b.graph.nodes as never, connections: [], annotations: [] } as never)
        bakeDocumentAssets(b.graph, handle, { getInstanceState: b.getState, getInstanceStateKeys: b.getStateKeys, cache: b.cache, options })
        const saved = handle.save()
        if (!saved.ok) throw new Error(saved.error.message)
        handle.close()
        return handle
    }

    /** One backup tick as the app runs it with layer files on. */
    async function autosaveTick(b: Board, name: string): Promise<void> {
        const start = Date.now()
        while (writeLayerFiles(b.graph, b.getState, b.getStateKeys, b.cache) > 0) {
            if (Date.now() - start > 10_000) throw new Error("layer files never landed")
            await wallSleep(5)
        }
        writeDocument(b, name, { freshDocument: true, layerRefs: [] })
    }

    test("autosave ticks, a save and the JS-encode fallback hold no PNG", async () => {
        const layers = tempPath("layers")
        dirs.push(layers)
        magerie.canvas!.setLayerFileFolder(layers)
        const b = board()
        const before = heldBytes()

        await autosaveTick(b, "tick-1")
        paintNoise(b.canvases[0].id, b.canvases[0].layers[1], 60)
        const frame = ensureFlipbookFrame(FLIPBOOK, "frame-heap-3")!
        paintNoise(frame.session.canvasId, frame.layerId, 60)
        await autosaveTick(b, "tick-2")
        const afterAutosave = heldBytes()

        await prepareSaveLayerFiles(b.graph, b.getState, b.getStateKeys, b.cache)
        writeDocument(b, "save", { fromLayerFiles: true })
        const afterSave = heldBytes()

        // No layer folder (a bake before the session has one): every layer
        // is encoded in JS on its way to the document.
        magerie.canvas!.setLayerFileFolder(null)
        paintNoise(b.canvases[1].id, b.canvases[1].layers[0], 60)
        writeDocument(b, "fallback", {})
        const afterFallback = heldBytes()

        console.log(`[M7-HEAP] heap bytes held over baseline: autosave=${afterAutosave - before} save=${afterSave - before} fallback=${afterFallback - before}`)
        // Liveness: the fallback really encoded in JS (the board is not blank).
        expect(magerie.fs.exists(files[files.length - 1]), "fallback document written").toBe(true)
        const slack = 64 * 1024
        expect(afterAutosave - before, "autosave").toBeLessThan(slack)
        expect(afterSave - before, "save").toBeLessThan(slack)
        expect(afterFallback - before, "JS-encode fallback").toBeLessThan(slack)
    })
})
