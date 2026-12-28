// A dirty layer's autosave bake runs off the main thread (#317).
//
// After #778 an unchanged layer costs the backup tick nothing; a repainted
// one still paid a synchronous GPU readback and a PNG encode on the main
// thread (gpu.encodeTextureToPng, counted by _getBakeEncodeCountForTests), tens to
// hundreds of ms at 4096^2. writeLayerFiles starts
// magerie.canvas.writeLayerFileFromTexture: the readback is queued behind
// the GPU work (no stall), collected on a later frame, and the encode, hash
// and write run on the task queue. Pinned through the calls the app's backup
// tick makes, as autosave-layer-refs does:
//  - a dirty tick encodes nothing on the main thread, and the archive names
//    the repainted layer's new file;
//  - that file holds exactly the PNG the synchronous encode gives (so its
//    name, the content's SHA-256, matches too);
//  - an unchanged layer starts no readback on later ticks.

import { describe, test, expect, afterEach, wallSleep } from "./framework"
import { createDocument, openDocumentForEdit } from "../src/document"
import { bakePaintedTextures, writeLayerFiles, createBakeLayerCache, type BakeLayerCache } from "../src/app"
import { _getBakeEncodeCountForTests } from "../src/app/testing"
import type { Graph } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"

const NODE = "img-off-main"
const LAYERS = ["layer-a", "layer-b"]
const assetId = (layer: string) => `canvas-${NODE}-${layer}.png`

interface World {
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

describe("a dirty layer's autosave bake runs off the main thread (#317)", () => {
    const instances: string[] = []
    const canvases: string[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        for (const id of canvases.splice(0)) magerie.canvas!.release(id)
        for (const d of instances.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function world(tag: string): World {
        const instance = magerie.fs.join(magerie.fs.tempDir, `magerie-off-main-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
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
                id: NODE, type: "image", x: 0, y: 0, width: 256, height: 200, label: "Off main",
                params: {
                    layers: LAYERS.map(id => ({ id, name: id, visible: true, opacity: 1, blendMode: "normal" })),
                    activeLayerId: LAYERS[0],
                },
            }],
            connections: [],
            annotations: [],
        } as unknown as Graph
        return {
            layers, backups, graph, cache: createBakeLayerCache(), canvasId: canvas.id, nativeLayers,
            getState: <T,>(nid: string, key: string) => (nid === NODE ? state.get(key) : undefined) as T | undefined,
            getStateKeys: (nid: string) => (nid === NODE ? [...state.keys()] : []),
        }
    }

    /** One backup tick as the app runs it with layer files on. Returns the
     *  archive, the refs it names, and the main-thread encodes it did. */
    async function tick(w: World, name: string): Promise<{ archive: string; refs: string[]; encodes: number }> {
        const encodes0 = _getBakeEncodeCountForTests()
        const start = Date.now()
        while (writeLayerFiles(w.graph, w.getState, w.getStateKeys, w.cache) > 0) {
            if (Date.now() - start > 5000) throw new Error("layer files never landed")
            await wallSleep(5)
        }
        const archive = magerie.fs.join(w.backups, `${name}.mage`)
        const refs: string[] = []
        const created = createDocument(archive, "Off main")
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
        return { archive, refs, encodes: _getBakeEncodeCountForTests() - encodes0 }
    }

    function archiveRef(path: string, id: string): { type?: string; text: string | null } {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        try {
            return { type: opened.value.document.assets.find(a => a.id === id)?.type, text: opened.value.readAssetText(id) }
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

    test("a dirty tick encodes nothing on the main thread, and names the repainted layer's new file", async () => {
        const w = world("dirty")
        const first = await tick(w, "doc-1")
        expect(first.refs.length).toBe(2)

        paintDab(w.canvasId, w.nativeLayers[0], 16, { r: 0, g: 1, b: 0 })
        const second = await tick(w, "doc-2")
        expect(second.encodes).toBe(0)
        // Liveness: the repainted layer has a new file, named by the archive.
        const ref = archiveRef(second.archive, assetId(LAYERS[0]))
        expect(ref.type).toBe("canvasDataRef")
        expect(ref.text).not.toBe(archiveRef(first.archive, assetId(LAYERS[0])).text)
        expect(second.refs).toContain(ref.text ?? "")
        expect(magerie.fs.exists(magerie.fs.join(w.layers, `${ref.text}.png`))).toBe(true)
    })

    test("the file holds exactly the PNG the synchronous encode gives", async () => {
        const w = world("identity")
        const { archive, encodes } = await tick(w, "doc-1")
        expect(encodes).toBe(0)
        LAYERS.forEach((layer, i) => {
            const hash = archiveRef(archive, assetId(layer)).text ?? ""
            const file = magerie.fs.readFileBuffer(magerie.fs.join(w.layers, `${hash}.png`))
            expect(file.ok).toBe(true)
            if (file.ok) expect(magerie.crypto!.sha256(file.value)).toBe(hash)
            expect(hash).toBe(syncPngHash(w, i))
        })
    })

    test("an unchanged layer starts no readback on later ticks", async () => {
        const w = world("unchanged")
        const first = await tick(w, "doc-1")
        const written = magerie.canvas!.layerFilesWritten()
        const second = await tick(w, "doc-2")
        expect(second.encodes).toBe(0)
        expect(magerie.canvas!.layerFilesWritten()).toBe(written)
        expect(second.refs).toEqual(first.refs)
    })
})
