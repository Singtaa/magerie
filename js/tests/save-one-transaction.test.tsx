// A save commits as one transaction (#791).
//
// A layer asset keeps its id from save to save (`canvas-<node>-<layer>.png`),
// and the bake's writes and the GC's deletes each committed on their own,
// before the manifest's transaction began. A kill between them (a crash, a
// power cut, a force quit during a long save) left the old manifest over the
// new layer bytes, without the assets the GC had already deleted: layers from
// two saves, and data the old manifest still needs gone.
//
// `handle.save(writes)` runs the save's writes inside the manifest's
// transaction. The kill itself is pinned by `./golden-path.sh --crash`
// (scenario T: a real File > Save killed with its manifest written). These
// pin what a kill relies on, without killing the suite: until the commit,
// another connection reads the last save; a throw rolls everything back; and
// a rolled-back bake puts its clean stamp back, so the next save writes the
// layer again instead of skipping it over the old bytes.

import { describe, test, expect } from "./framework"
import { createDocument, openDocumentForEdit } from "../src/document"
import { bakePaintedTextures } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"

const bytes = (...v: number[]) => new Uint8Array(v).buffer
const listOf = (b: ArrayBuffer | null) => (b ? Array.from(new Uint8Array(b)) : null)
/** An asset as the file on disk holds it now (an immutable read-only open:
 *  no lock, no journal), which is what a kill at this moment leaves. */
function readAssetFromPath(path: string, id: string): ArrayBuffer | null {
    const store = magerie.blobstore!.openReadOnly(path)
    if (!store) throw new Error(`cannot open ${path}`)
    try {
        return store.readAsset(id)
    } finally {
        store.close()
    }
}
const tempPath = (tag: string) =>
    `${magerie.fs!.tempDir}/save-one-txn-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`

/** A document whose last save holds `layer.png` = [1, 2, 3] and `old.png`. */
function lastSave(path: string): void {
    const created = createDocument(path, "One Transaction")
    if (!created.ok) throw new Error(created.error.message)
    const h = created.value
    try {
        const saved = h.save(() => {
            h.writeAsset("layer.png", "canvasData", bytes(1, 2, 3))
            h.writeAsset("old.png", "importedImage", bytes(9))
        })
        if (!saved.ok) throw new Error(saved.error.message)
    } finally {
        h.close()
    }
}

function openForEdit(path: string) {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    if (!opened.ok) throw new Error(opened.error.message)
    return opened.value
}

describe("a save commits as one transaction (#791)", () => {
    test("until the commit, the file is the last save: a kill there loses the new save whole", () => {
        const path = tempPath("reader")
        lastSave(path)
        const h = openForEdit(path)
        let midLayer = null as number[] | null
        let midOld = null as number[] | null
        try {
            const saved = h.save(() => {
                h.writeAsset("layer.png", "canvasData", bytes(4, 5, 6))
                h.deleteAsset("old.png")
                // What survives a kill now: the file as another connection reads it.
                midLayer = listOf(readAssetFromPath(path, "layer.png"))
                midOld = listOf(readAssetFromPath(path, "old.png"))
            })
            expect(saved.ok).toBe(true)
        } finally {
            h.close()
        }
        try {
            // Liveness: the save did rewrite the layer and drop the old asset.
            expect(listOf(readAssetFromPath(path, "layer.png"))).toEqual([4, 5, 6])
            expect(readAssetFromPath(path, "old.png")).toBeNull()
            // Mid-save, neither had reached the file.
            expect(midLayer).toEqual([1, 2, 3])
            expect(midOld).toEqual([9])
        } finally {
            magerie.fs!.delete(path)
        }
    })

    test("a save whose writes throw leaves the file, the asset list and the marks as the last save left them", () => {
        const path = tempPath("throw")
        lastSave(path)
        const h = openForEdit(path)
        let undone = 0
        try {
            const failed = h.save(() => {
                h.writeAsset("layer.png", "canvasData", bytes(4, 5, 6))
                h.deleteAsset("old.png")
                h.writeAsset("new.png", "canvasData", bytes(7))
                h.onSaveRollback(() => { undone++ })
                throw new Error("bake failed")
            })
            expect(failed.ok).toBe(false)
            if (!failed.ok) expect(failed.error.message.includes("bake failed")).toBe(true)
            expect(undone).toBe(1)
            expect(h.isDirty).toBe(true)
            const ids = h.document.assets.map(a => a.id).sort()
            expect(ids).toEqual(["layer.png", "old.png"])
            expect(listOf(readAssetFromPath(path, "layer.png"))).toEqual([1, 2, 3])
            expect(listOf(readAssetFromPath(path, "old.png"))).toEqual([9])
            expect(readAssetFromPath(path, "new.png")).toBeNull()

            // The handle saves again after a rollback.
            const retried = h.save(() => { h.writeAsset("layer.png", "canvasData", bytes(4, 5, 6)) })
            expect(retried.ok).toBe(true)
            expect(undone).toBe(1)
            expect(listOf(readAssetFromPath(path, "layer.png"))).toEqual([4, 5, 6])
        } finally {
            h.close()
            magerie.fs!.delete(path)
        }
    })

    test("a rolled-back bake puts the layer's clean stamp back, so the next save writes the layer", () => {
        const NODE_ID = "img-one-txn"
        const LAYER = "layer-1"
        const ASSET = `canvas-${NODE_ID}-${LAYER}.png`
        const DIM = 64
        const graph = {
            nodes: [{
                id: NODE_ID, type: "image", x: 0, y: 0, width: 256, height: 200, label: "Img",
                params: {
                    layers: [{ id: LAYER, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" }],
                    activeLayerId: LAYER,
                },
            }],
            connections: [], annotations: {},
        } as unknown as Graph
        const path = tempPath("stamp")
        const canvas = magerie.canvas!.create(DIM, DIM)!
        canvas.addLayer({ name: "Layer 1" })
        const nativeLayer = canvas.listLayers()[0]
        const paint = (color: { r: number; g: number; b: number; a: number }, x: number, y: number) => {
            canvas.beginStroke(nativeLayer, { size: 16, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color })
            canvas.dab(x, y, 8, 1, 0)
            canvas.commitStroke()
        }
        // Instance state as the app keeps it (save-after-save-repaint.test).
        const state = new Map<string, unknown>()
        const getState = <T,>(nid: string, key: string): T | undefined => state.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] =>
            Array.from(state.keys()).filter(k => k.startsWith(`${nid}::`)).map(k => k.slice(nid.length + 2))
        const setState = (nid: string, key: string, v: unknown) => {
            if (v === undefined) state.delete(`${nid}::${key}`)
            else state.set(`${nid}::${key}`, v)
        }
        const register = () => setState(NODE_ID, `paintCanvasTextureId:${LAYER}`, canvas.layerTextureId(nativeLayer))
        const stamp = () => getState<unknown>(NODE_ID, `cleanCanvasTextureId:${LAYER}`)

        const created = createDocument(path, "Stamp")
        if (!created.ok) throw new Error(created.error.message)
        const h = created.value
        const bake = () => bakePaintedTextures(graph, h, getState, getStateKeys, undefined, setState)
        let alphaAt: (x: number, y: number) => number = () => -1
        try {
            paint({ r: 1, g: 0, b: 0, a: 1 }, 16, 16)
            register()
            h.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: {} } as never)
            expect(h.save(bake).ok).toBe(true)
            const savedStamp = stamp()
            expect(savedStamp !== undefined).toBe(true)

            paint({ r: 0, g: 0, b: 1, a: 1 }, 46, 46)
            register()
            const failed = h.save(() => {
                bake()
                // Liveness: the bake did write the layer and stamp it clean.
                expect(stamp() !== savedStamp).toBe(true)
                throw new Error("killed")
            })
            expect(failed.ok).toBe(false)
            expect(stamp()).toBe(savedStamp)

            expect(h.save(bake).ok).toBe(true)
        } finally {
            h.close()
        }
        try {
            const reopened = openForEdit(path)
            try {
                const loaded = magerie.gpu!.loadImageFromBytes(reopened.readAsset(ASSET)!)!
                const rb = magerie.gpu!.readbackTexture(loaded.textureId)!
                alphaAt = (x, y) => rb.data[(y * rb.width + x) * 4 + 3]
                expect(alphaAt(16, 16)).toBeGreaterThan(0)
                // The stroke the rolled-back save carried is in the file.
                expect(alphaAt(46, 46)).toBeGreaterThan(0)
                magerie.gpu!.releaseTexture(loaded.textureId)
            } finally {
                reopened.close()
            }
        } finally {
            magerie.fs!.delete(path)
            canvas.release()
        }
    })
})
