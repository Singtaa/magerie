// Autosave layer references (#778 stages 2-3, docs/archive/design/layer-references-design.md).
// An autosave archive stops carrying unchanged layer pixels: each painted
// layer's PNG lives once in the instance's layer folder, named by its
// SHA-256, and the archive holds a `canvasDataRef` asset naming it. Recovery
// turns every reference back into a `canvasData` asset. Pinned here through
// the same calls the app's backup tick makes (warm, writeLayerFiles, the
// bake with `layerRefs`) and the recovery's openRecoveredArchive:
//  - the archive names each layer's file, which holds exactly its bytes;
//  - an unchanged layer writes no file and encodes nothing on later ticks,
//    and a repainted one writes one file;
//  - recovery restores every layer byte-exact and leaves no reference;
//  - a missing layer file empties only its own layer;
//  - a deferred backup can poll its writes landing (the app then runs it
//    again at once, not an autosave interval later);
//  - a layer whose file has not landed carries its bytes;
//  - the sweep deletes exactly the files no archive on disk names and no
//    live layer has, and never runs while a write is in flight.

import { describe, test, expect, afterEach, wallSleep } from "./framework"
import { createDocument, openDocumentForEdit, openRecoveredArchive, type DocumentHandle } from "../src/document"
import { bakePaintedTextures, writeLayerFiles, layerFilesInFlight, sweepLayerFiles, createBakeLayerCache, type BakeLayerCache } from "../src/app"
import { _getBakeEncodeCountForTests } from "../src/app/testing"
import type { Graph } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"

const NODE = "img-layer-refs"
const LAYERS = ["layer-a", "layer-b"]
const assetId = (layer: string) => `canvas-${NODE}-${layer}.png`

interface World {
    instance: string
    layers: string
    backups: string
    graph: Graph
    cache: BakeLayerCache
    canvasId: string
    nativeLayers: string[]
    getState: <T>(nodeId: string, key: string) => T | undefined
    getStateKeys: (nodeId: string) => string[]
}

function paintDab(canvasId: string, layerId: string, x: number, color: { r: number; g: number; b: number }): void {
    const handle = magerie.canvas!.get(canvasId)!
    handle.beginStroke(layerId, { size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { ...color, a: 1 } })
    handle.dab(x, 16, 5, 1, 0)
    handle.commitStroke()
}

describe("autosave layer references (#778)", () => {
    const instances: string[] = []
    const drafts: DocumentHandle[] = []
    const canvases: string[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        for (const id of canvases.splice(0)) magerie.canvas!.release(id)
        for (const h of drafts.splice(0)) {
            h.close()
            if (magerie.fs.exists(h.filePath)) magerie.fs.delete(h.filePath)
        }
        for (const d of instances.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A session instance (backups/ + layers/) and an Image node with two
     *  painted layers, wired as the app's instance state. */
    function world(tag: string): World {
        const instance = magerie.fs.join(magerie.fs.tempDir, `magerie-layer-refs-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        instances.push(instance)
        const backups = magerie.fs.join(instance, "backups")
        const layers = magerie.fs.join(instance, "layers")
        magerie.fs.mkdir(backups, true)
        magerie.canvas!.setLayerFileFolder(layers)
        const canvas = magerie.canvas!.create(32, 32)!
        canvases.push(canvas.id)
        canvas.addLayer({ name: "A" })
        canvas.addLayer({ name: "B" })
        const nativeLayers = canvas.listLayers().slice(0, 2)
        paintDab(canvas.id, nativeLayers[0], 8, { r: 1, g: 0, b: 0 })
        paintDab(canvas.id, nativeLayers[1], 24, { r: 0, g: 0, b: 1 })
        const state = new Map<string, unknown>()
        LAYERS.forEach((l, i) => state.set(`paintCanvasTextureId:${l}`, canvas.layerTextureId(nativeLayers[i])))
        const graph = {
            nodes: [{
                id: NODE, type: "image", x: 0, y: 0, width: 256, height: 200, label: "Refs",
                params: {
                    layers: LAYERS.map(id => ({ id, name: id, visible: true, opacity: 1, blendMode: "normal" })),
                    activeLayerId: LAYERS[0],
                },
            }],
            connections: [],
            annotations: [],
        } as unknown as Graph
        return {
            instance, layers, backups, graph, cache: createBakeLayerCache(), canvasId: canvas.id, nativeLayers,
            getState: <T,>(nid: string, key: string) => (nid === NODE ? state.get(key) : undefined) as T | undefined,
            getStateKeys: (nid: string) => (nid === NODE ? [...state.keys()] : []),
        }
    }

    /** The PNG of a layer as it is now (the encode every path gives). */
    function pngHash(w: World, layer: string): string {
        const png = magerie.gpu!.encodeTextureToPng(w.getState<string>(NODE, `paintCanvasTextureId:${layer}`)!)
        if (!png) throw new Error("encodeTextureToPng failed")
        return magerie.crypto!.sha256(png)
    }

    /** One backup tick as the app runs it: warm, land the layer files, then
     *  build the archive. `files: false` skips the file step. */
    async function tick(w: World, name: string, files = true): Promise<{ archive: string; refs: string[] }> {
        if (files) {
            const start = Date.now()
            while (writeLayerFiles(w.graph, w.getState, w.getStateKeys, w.cache) > 0) {
                if (Date.now() - start > 5000) throw new Error("layer files never landed")
                await wallSleep(5)
            }
        }
        const archive = magerie.fs.join(w.backups, `${name}.mage`)
        const refs: string[] = []
        const created = createDocument(archive, "Refs")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        try {
            handle.updateGraph({ nodes: w.graph.nodes as never, connections: [], annotations: [] } as never)
            bakePaintedTextures(w.graph, handle, w.getState, w.getStateKeys, w.cache, undefined, { freshDocument: true, layerRefs: refs })
            const saved = handle.save()
            if (!saved.ok) throw new Error(saved.error.message)
        } finally {
            handle.close()
        }
        return { archive, refs }
    }

    function recover(archive: string): DocumentHandle {
        const opened = openRecoveredArchive(archive, getNodeRegistry(), null)
        if (!opened.ok) throw new Error(opened.error.message)
        drafts.push(opened.value.handle)
        return opened.value.handle
    }

    /** The asset `id` of the archive at `path` itself (a recovered copy
     *  converts): its type, and the text a reference holds. */
    function archiveAsset(path: string, id: string): { type?: string; text: string | null } {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        try {
            return { type: opened.value.document.assets.find(a => a.id === id)?.type, text: opened.value.readAssetText(id) }
        } finally {
            opened.value.close()
        }
    }

    test("the archive names each layer's file, which holds exactly the layer's PNG", async () => {
        const w = world("names")
        const { archive, refs } = await tick(w, "doc-1")
        expect(refs.length).toBe(2)
        for (const layer of LAYERS) {
            const a = archiveAsset(archive, assetId(layer))
            expect(a.type).toBe("canvasDataRef")
            const hash = a.text ?? ""
            expect(refs).toContain(hash)
            const file = magerie.fs.readFileBuffer(magerie.fs.join(w.layers, `${hash}.png`))
            expect(file.ok).toBe(true)
            if (file.ok) {
                expect(magerie.crypto!.sha256(file.value)).toBe(hash)
                // The PNG of this layer, nothing else.
                expect(hash).toBe(pngHash(w, layer))
            }
        }
        magerie.canvas!.noteArchiveLayerFiles(archive, refs)
        expect(magerie.canvas!.archiveLayerFiles()[archive]).toEqual(refs)
    })

    test("an unchanged layer writes and encodes nothing on later ticks; a repainted one writes one file", async () => {
        const w = world("unchanged")
        const first = await tick(w, "doc-1")
        const written = magerie.canvas!.layerFilesWritten()
        const encodes = _getBakeEncodeCountForTests()
        const second = await tick(w, "doc-2")
        expect(magerie.canvas!.layerFilesWritten()).toBe(written)
        expect(_getBakeEncodeCountForTests()).toBe(encodes)
        expect(second.refs).toEqual(first.refs)

        paintDab(w.canvasId, w.nativeLayers[0], 16, { r: 0, g: 1, b: 0 })
        const third = await tick(w, "doc-3")
        // Liveness: the stroke changed layer A's content.
        expect(archiveAsset(third.archive, assetId(LAYERS[0])).text).not.toBe(archiveAsset(first.archive, assetId(LAYERS[0])).text)
        expect(magerie.canvas!.layerFilesWritten()).toBe(written + 1)
        // Its file is read back, encoded and written off the main thread.
        expect(_getBakeEncodeCountForTests()).toBe(encodes)
        expect(archiveAsset(third.archive, assetId(LAYERS[1])).text).toBe(archiveAsset(first.archive, assetId(LAYERS[1])).text)
    })

    test("recovery turns every reference into the layer's exact PNG", async () => {
        const w = world("recover")
        const { archive } = await tick(w, "doc-1")
        const recovered = recover(archive)
        for (const layer of LAYERS) {
            const asset = recovered.document.assets.find(a => a.id === assetId(layer))
            expect(asset?.type).toBe("canvasData")
            const bytes = recovered.readAsset(assetId(layer))
            expect(bytes ? magerie.crypto!.sha256(bytes) : "none").toBe(pngHash(w, layer))
        }
        expect(recovered.document.assets.some(a => a.type === "canvasDataRef")).toBe(false)
    })

    test("a missing layer file empties only its own layer", async () => {
        const w = world("missing")
        const { archive } = await tick(w, "doc-1")
        const hashA = archiveAsset(archive, assetId(LAYERS[0])).text ?? ""
        expect(magerie.fs.exists(magerie.fs.join(w.layers, `${hashA}.png`))).toBe(true)
        magerie.fs.delete(magerie.fs.join(w.layers, `${hashA}.png`))
        const recovered = recover(archive)
        expect(recovered.hasAsset(assetId(LAYERS[0]))).toBe(false)
        expect(recovered.document.assets.find(a => a.id === assetId(LAYERS[1]))?.type).toBe("canvasData")
        expect(recovered.document.assets.some(a => a.type === "canvasDataRef")).toBe(false)
    })

    test("a deferred backup sees its layer files land without walking the graph", async () => {
        const w = world("poll")
        // The writes run off the main thread: none can land in this turn.
        expect(writeLayerFiles(w.graph, w.getState, w.getStateKeys, w.cache)).toBe(2)
        expect(layerFilesInFlight(w.cache)).toBe(2)
        const start = Date.now()
        while (layerFilesInFlight(w.cache) > 0 && Date.now() - start < 5000) await wallSleep(5)
        expect(layerFilesInFlight(w.cache)).toBe(0)
        for (const layer of LAYERS) {
            const file = w.cache.layerFiles.get(assetId(layer))
            expect(file?.hash ? magerie.canvas!.hasLayerFile(file.hash) : false).toBe(true)
        }
        // Landed: the next tick starts nothing and defers nothing.
        expect(writeLayerFiles(w.graph, w.getState, w.getStateKeys, w.cache)).toBe(0)
    })

    test("the sweep keeps what an archive on disk or a live layer names, and deletes the rest", async () => {
        const w = world("sweep")
        const first = await tick(w, "doc-1")
        magerie.canvas!.noteArchiveLayerFiles(first.archive, first.refs)
        const [oldA, b] = LAYERS.map(l => archiveAsset(first.archive, assetId(l)).text ?? "")
        paintDab(w.canvasId, w.nativeLayers[0], 16, { r: 0, g: 1, b: 0 })
        const second = await tick(w, "doc-2")
        magerie.canvas!.noteArchiveLayerFiles(second.archive, second.refs)
        const newA = archiveAsset(second.archive, assetId(LAYERS[0])).text ?? ""
        expect(newA).not.toBe(oldA)
        // A file nothing names: a write a crash left without its archive.
        const stray = magerie.crypto!.sha256(new Uint8Array([1, 2, 3]).buffer)
        magerie.fs.writeFileBuffer(magerie.fs.join(w.layers, `${stray}.png`), new Uint8Array([1, 2, 3]).buffer)
        const has = (h: string) => magerie.fs.exists(magerie.fs.join(w.layers, `${h}.png`))
        expect(has(stray)).toBe(true)

        // Both archives on disk: only the stray goes.
        expect(sweepLayerFiles(w.cache)).toBe(1)
        expect([has(oldA), has(newA), has(b), has(stray)]).toEqual([true, true, true, false])

        // Rotation deletes the first archive: its old layer A is named by
        // nothing now, and leaves; the second archive and the live layers
        // keep the rest.
        magerie.fs.delete(first.archive)
        expect(sweepLayerFiles(w.cache)).toBe(1)
        expect([has(oldA), has(newA), has(b)]).toEqual([false, true, true])
        expect(Object.keys(magerie.canvas!.archiveLayerFiles())).not.toContain(first.archive)

        // The second archive goes too: the live layers alone keep theirs.
        magerie.fs.delete(second.archive)
        expect(sweepLayerFiles(w.cache)).toBe(0)
        expect([has(newA), has(b)]).toEqual([true, true])
    })

    test("the sweep never runs while a layer file write is in flight", async () => {
        const w = world("sweep-busy")
        expect(writeLayerFiles(w.graph, w.getState, w.getStateKeys, w.cache)).toBe(2)
        const stray = magerie.crypto!.sha256(new Uint8Array([4, 5, 6]).buffer)
        magerie.fs.mkdir(w.layers, true)
        magerie.fs.writeFileBuffer(magerie.fs.join(w.layers, `${stray}.png`), new Uint8Array([4, 5, 6]).buffer)
        expect(sweepLayerFiles(w.cache)).toBe(0)
        expect(magerie.fs.exists(magerie.fs.join(w.layers, `${stray}.png`))).toBe(true)
        const start = Date.now()
        while (layerFilesInFlight(w.cache) > 0 && Date.now() - start < 5000) await wallSleep(5)
        // Landed: now it runs, and keeps the two live files.
        expect(sweepLayerFiles(w.cache)).toBe(1)
        for (const layer of LAYERS) expect(magerie.canvas!.hasLayerFile(w.cache.layerFiles.get(assetId(layer))?.hash ?? "")).toBe(true)
    })

    test("a layer whose file has not landed carries its bytes", async () => {
        const w = world("inline")
        const { archive, refs } = await tick(w, "doc-1", false)
        expect(refs).toEqual([])
        for (const layer of LAYERS) expect(archiveAsset(archive, assetId(layer)).type).toBe("canvasData")
        const recovered = recover(archive)
        const bytes = recovered.readAsset(assetId(LAYERS[1]))
        expect(bytes ? magerie.crypto!.sha256(bytes) : "none").toBe(pngHash(w, LAYERS[1]))
    })
})
