// Save -> paint -> save must persist the SECOND stroke (#492 investigation).
//
// The two dirty gates in paintPersistence.ts skip re-encoding a layer whose
// paint texture id is unchanged, on the stated premise that "a stroke mints a
// new (copy-on-write) texture id". Canvas.cpp only reassigns layer.textureId
// on layer creation, ResizeCanvas, and history restore - a plain stroke paints
// IN PLACE. So once markClean() has stamped cleanCanvasTextureId with the live
// layer texture (which the explicit-save path does on every save), every later
// save compares equal and skips, and the file keeps the pre-repaint pixels.
//
// This drives the exact production sequence from useDocumentSave: ONE doc
// handle reused across both saves, bakePaintedTextures called with
// setInstanceState and no cache, exactly as `save` does.

import { describe, test, expect } from "./framework"
import { createDocument, openDocumentForEdit } from "../src/document"
import { bakePaintedTextures, createBakeLayerCache } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"

const NODE_ID = "img-resave"
const GRAPH_LAYER = "layer-1"
const ASSET = `canvas-${NODE_ID}-${GRAPH_LAYER}.png`
const DIM = 64

function makeGraph(): Graph {
    return {
        nodes: [{
            id: NODE_ID, type: "image", x: 0, y: 0, width: 256, height: 200, label: "Img",
            params: {
                layers: [{ id: GRAPH_LAYER, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" }],
                activeLayerId: GRAPH_LAYER,
            },
        }],
        connections: [], annotations: [],
    } as unknown as Graph
}

describe("save -> paint -> save persists the second stroke (#492)", () => {
    test("the re-save carries pixels painted after the first save", () => {
        const path = `${magerie.fs!.tempDir}/resave-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`

        const canvas = magerie.canvas!.create(DIM, DIM)!
        canvas.addLayer({ name: "Layer 1" })
        const nativeLayer = canvas.listLayers()[0]

        const paint = (color: { r: number; g: number; b: number; a: number }, x: number, y: number) => {
            canvas.beginStroke(nativeLayer, {
                size: 16, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
            })
            canvas.dab(x, y, 8, 1, 0)
            canvas.commitStroke()
        }

        // Instance state exactly as the app keeps it: handleRegisterPaintCanvas
        // stores session.layerTextureId(...) under paintCanvasTextureId:<layer>,
        // and bakePaintedTextures owns cleanCanvasTextureId:<layer>.
        const state = new Map<string, unknown>()
        const getState = <T,>(nid: string, key: string): T | undefined =>
            state.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const p = `${nid}::`
            return Array.from(state.keys()).filter(k => k.startsWith(p)).map(k => k.slice(p.length))
        }
        const setState = (nid: string, key: string, v: unknown) => {
            if (v === undefined) state.delete(`${nid}::${key}`)
            else state.set(`${nid}::${key}`, v)
        }
        const registerPaint = () => {
            setState(NODE_ID, `paintCanvasTextureId:${GRAPH_LAYER}`, canvas.layerTextureId(nativeLayer))
        }

        const graph = makeGraph()
        const created = createDocument(path, "Resave Doc")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value

        // The production `save` body, minus the surfaces this bug does not touch.
        const runSave = () => {
            handle.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            handle.updateMeta({ name: "Resave Doc" })
            bakePaintedTextures(graph, handle, getState, getStateKeys, undefined, setState)
            const saved = handle.save()
            expect(saved.ok).toBe(true)
        }

        try {
            // Save #1 with a RED dab top-left.
            paint({ r: 1, g: 0, b: 0, a: 1 }, 16, 16)
            registerPaint()
            runSave()

            // Paint a BLUE dab bottom-right, then save again through the same
            // handle - the real Cmd+S-twice sequence.
            paint({ r: 0, g: 0, b: 1, a: 1 }, 46, 46)
            registerPaint()
            runSave()
        } finally {
            handle.close()
        }

        // Re-open and decode the persisted layer.
        const opened = openDocumentForEdit(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) { magerie.fs!.delete(path); return }
        const reopened = opened.value
        let redAlpha = -1, blueAlpha = -1
        try {
            expect(reopened.hasAsset(ASSET)).toBe(true)
            const bytes = reopened.readAsset(ASSET)
            expect(bytes).not.toBeNull()
            const loaded = magerie.gpu!.loadImageFromBytes(bytes!)
            expect(loaded !== undefined).toBe(true)
            const rb = magerie.gpu!.readbackTexture(loaded!.textureId)!
            const at = (x: number, y: number) => rb.data[(y * rb.width + x) * 4 + 3]
            redAlpha = at(16, 16)
            blueAlpha = at(46, 46)
            magerie.gpu!.releaseTexture(loaded!.textureId)
        } finally {
            reopened.close()
            magerie.fs!.delete(path)
            canvas.release()
        }

        // The first stroke is the control: if this fails the bake never worked.
        expect(redAlpha).toBeGreaterThan(0)
        // The regression: the post-save stroke must be in the file.
        expect(blueAlpha).toBeGreaterThan(0)
    })

    // The autosave path never passes setInstanceState (so markClean never
    // runs) but DOES pass a BakeLayerCache, which keys cached PNG bytes by
    // the same stable texture id. Same flaw, different gate, worse blast
    // radius: this is the crash-recovery archive.
    test("autosave bake cache does not serve stale bytes after a repaint", () => {
        const path1 = `${magerie.fs!.tempDir}/resave-cache-a-${Date.now()}.mage`
        const path2 = `${magerie.fs!.tempDir}/resave-cache-b-${Date.now()}.mage`

        const canvas = magerie.canvas!.create(DIM, DIM)!
        canvas.addLayer({ name: "Layer 1" })
        const nativeLayer = canvas.listLayers()[0]
        const paint = (color: { r: number; g: number; b: number; a: number }, x: number, y: number) => {
            canvas.beginStroke(nativeLayer, {
                size: 16, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
            })
            canvas.dab(x, y, 8, 1, 0)
            canvas.commitStroke()
        }

        const state = new Map<string, unknown>()
        const getState = <T,>(nid: string, key: string): T | undefined =>
            state.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] => {
            const p = `${nid}::`
            return Array.from(state.keys()).filter(k => k.startsWith(p)).map(k => k.slice(p.length))
        }
        const registerPaint = () => {
            state.set(`${NODE_ID}::paintCanvasTextureId:${GRAPH_LAYER}`, canvas.layerTextureId(nativeLayer))
        }

        const graph = makeGraph()
        const cache = createBakeLayerCache()
        // Exactly index.tsx's bakeBackupArchive call shape: cache, no setState.
        const bakeArchive = (p: string) => {
            const created = createDocument(p, "Autosave Doc")
            expect(created.ok).toBe(true)
            if (!created.ok) return
            const h = created.value
            try {
                h.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
                bakePaintedTextures(graph, h, getState, getStateKeys, cache)
                h.save()
            } finally { h.close() }
        }

        paint({ r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        registerPaint()
        bakeArchive(path1)

        paint({ r: 0, g: 0, b: 1, a: 1 }, 46, 46)
        registerPaint()
        bakeArchive(path2)

        let blue = -1
        const opened = openDocumentForEdit(path2, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (opened.ok) {
            try {
                const bytes = opened.value.readAsset(ASSET)
                expect(bytes).not.toBeNull()
                const loaded = magerie.gpu!.loadImageFromBytes(bytes!)
                expect(loaded !== undefined).toBe(true)
                const rb = magerie.gpu!.readbackTexture(loaded!.textureId)!
                blue = rb.data[(46 * rb.width + 46) * 4 + 3]
                magerie.gpu!.releaseTexture(loaded!.textureId)
            } finally { opened.value.close() }
        }
        magerie.fs!.delete(path1); magerie.fs!.delete(path2)
        canvas.release()

        expect(blue).toBeGreaterThan(0)
    })
})
