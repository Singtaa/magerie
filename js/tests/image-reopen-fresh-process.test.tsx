// A saved Image node must come back with its pixels in a FRESH process, and a
// save after that reopen must not overwrite them (Windows data loss found
// 2026-10-08, present since #319 / v0.1.17).
//
// On open, the Image executor decodes each layer's saved canvasData PNG on a
// TaskQueue worker (`gpu.loadImageFromBytesAsync`, #319). On Windows that
// decode goes through WIC, and a thread that never joined a COM apartment can
// create a WIC factory only after SOME thread in the process has joined the
// multithreaded apartment. A freshly launched app had none: every decode
// returned null, the bottom layer bootstrapped WHITE, and the next save baked
// the white layer over the user's art.
//
// Anything that joins the MTA earlier in the process hides the bug (a paint
// stroke's PNG-encode worker does), which is how the suite stayed green while
// the app lost pictures. So this file is imported FIRST in `index.tsx`: it has
// to run before anything else in a fresh test process. Keep it there. Run alone
// (`-Filter image-reopen-fresh-process`) it is a fresh process too.
//
// The flow is the app's own: the save bake (`bakePaintedTextures`) into a real
// `.mage`, close, `openDocumentForEdit`, `restoreCanvasData`, then the Image
// node's real executor, which runs the async decode. Then a second save from
// the reopened state, and a second reopen.

import { describeIf, test, expect, settle } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { bakePaintedTextures, restoreCanvasData } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"
import type { ImageParams } from "../src/node-types"

const W = 64
const H = 32
const NODE_ID = "img-fresh-reopen"

/** The picture: a flat 209,0,0 top half over a grey ramp. A white bootstrap
 *  and a colour-managed decode both miss it. */
function pictureRGBA(): Uint8Array {
    const rgba = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const v = x * 4
            rgba[i] = y < H / 2 ? 209 : v
            rgba[i + 1] = y < H / 2 ? 0 : v
            rgba[i + 2] = y < H / 2 ? 0 : v
            rgba[i + 3] = 255
        }
    }
    return rgba
}

/** Instance state for one node, the shape the bake and the executor share. */
class NodeState {
    readonly map = new Map<string, unknown>()
    get = <T,>(_nodeId: string, key: string): T | undefined => this.map.get(key) as T | undefined
    keys = (_nodeId: string): string[] => Array.from(this.map.keys())
    set = (_nodeId: string, key: string, value: unknown): void => {
        if (value === undefined) this.map.delete(key)
        else this.map.set(key, value)
    }
}

function imageParams(layerId: string): ImageParams {
    const params = getNodeRegistry().get("image")!.getDefaultParams() as ImageParams
    params.canvasWidth = W
    params.canvasHeight = H
    params.layers = [{ ...params.layers![0], id: layerId }]
    params.activeLayerId = layerId
    return params
}

function graphFor(params: ImageParams): Graph {
    return {
        nodes: [{ id: NODE_ID, type: "image", x: 0, y: 0, width: 240, height: 120, label: "Image", params }],
        connections: [],
        annotations: [],
    } as unknown as Graph
}

/** The app's save: bake the paint textures into the archive, then write it. */
function bakeAndSave(handle: DocumentHandle, graph: Graph, state: NodeState): void {
    handle.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
    bakePaintedTextures(graph, handle, state.get, state.keys, undefined, state.set)
    const saved = handle.save()
    expect(saved.ok).toBe(true)
}

/** The app's open: restoreCanvasData stages the asset refs, then the Image
 *  executor's first run decodes them (asynchronously, on a worker). */
async function reopenAndLoad(path: string, params: ImageParams, gpu: GPUContext): Promise<{ handle: DocumentHandle; state: NodeState }> {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    expect(opened.ok).toBe(true)
    if (!opened.ok) throw new Error("reopen failed")
    const handle = opened.value
    const state = new NodeState()
    restoreCanvasData(handle.document, (nodeId, key, value) => { if (nodeId === NODE_ID) state.set(nodeId, key, value) })
    const ctx = createMockContext({
        nodeId: NODE_ID,
        readAsset: (ref: string) => handle.readAsset(ref),
        outputSize: { width: W, height: H },
        getState: <T,>(key: string): T | undefined => state.get<T>(NODE_ID, key),
        setState: <T,>(key: string, value: T): void => state.set(NODE_ID, key, value),
        gpu,
    })
    let settled = false
    void getNodeRegistry().get("image")!.execute(params as never, ctx).then(() => { settled = true })
    await settle("the image node's execute", () => settled)
    return { handle, state }
}

function readback(textureId: string): Uint8Array {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    return tex.data
}

/** First mismatching pixel as a readable string, or "" when identical. */
function firstDiff(actual: Uint8Array, expected: Uint8Array): string {
    if (actual.length !== expected.length) return `length ${actual.length} vs ${expected.length}`
    for (let i = 0; i < expected.length; i += 4) {
        if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) {
            const p = i / 4
            return `pixel (${p % W}, ${Math.floor(p / W)}): got ${Array.from(actual.subarray(i, i + 4)).join(",")}, want ${Array.from(expected.subarray(i, i + 4)).join(",")}`
        }
    }
    return ""
}

describeIf(isGPUAvailable(), "Image pixels survive save, a fresh-process reopen, and a save after it", () => {
    test("reopen shows the saved picture, and saving again keeps it on disk", async () => {
        const gpu = createGPUContext()!
        const layerId = "layer-fresh-1"
        const params = imageParams(layerId)
        const graph = graphFor(params)
        const assetId = `canvas-${NODE_ID}-${layerId}.png`
        const path = `${magerie.fs!.tempDir}/image-reopen-fresh-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`

        const srcTex = gpu.createTextureFromRGBA(pictureRGBA(), W, H)
        const want = readback(srcTex)
        // Liveness: the picture is not white, so a white load cannot pass.
        expect(want[0]).toBe(209)
        expect(want[1]).toBe(0)

        const handles: DocumentHandle[] = []
        try {
            // Save 1: a painted layer baked into a new document.
            const created = createDocument(path, "Fresh Reopen")
            expect(created.ok).toBe(true)
            if (!created.ok) return
            const first = new NodeState()
            first.set(NODE_ID, `paintCanvasTextureId:${layerId}`, srcTex)
            bakeAndSave(created.value, graph, first)
            created.value.close()

            // Reopen 1: the executor's async decode must give back the picture.
            const r1 = await reopenAndLoad(path, params, gpu)
            handles.push(r1.handle)
            const tex1 = r1.state.get<string>(NODE_ID, `paintCanvasTextureId:${layerId}`)
            expect(typeof tex1).toBe("string")
            expect(firstDiff(readback(tex1!), want)).toBe("")

            // Save 2, from the reopened state with no edits: the layer on disk
            // must still be the picture (the bug baked the white bootstrap here).
            bakeAndSave(r1.handle, graph, r1.state)
            r1.handle.close()
            handles.pop()

            // Reopen 2: the asset on disk, decoded on this (main) thread, and the
            // executor's load both still match.
            const r2 = await reopenAndLoad(path, params, gpu)
            handles.push(r2.handle)
            const onDisk = r2.handle.readAsset(assetId)
            expect(onDisk).not.toBe(null)
            const diskTex = gpu.loadImageFromBytes(onDisk!)
            expect(!!diskTex).toBe(true)
            expect(firstDiff(readback(diskTex!.textureId), want)).toBe("")
            gpu.releaseTexture(diskTex!.textureId)
            const tex2 = r2.state.get<string>(NODE_ID, `paintCanvasTextureId:${layerId}`)
            expect(typeof tex2).toBe("string")
            expect(firstDiff(readback(tex2!), want)).toBe("")
        } finally {
            for (const h of handles) h.close()
            gpu.releaseTexture(srcTex)
            magerie.fs!.delete(path)
        }
    })
})
