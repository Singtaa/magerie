// Save and reopen must not change an image's colours (8 Oct 2026).
//
// A golden path run: drop a PNG, Save As, quit, reopen, save again. Each
// cycle came back darker and more saturated (red 209 -> 196 -> 181, green
// 147 -> 132 -> 116), compounding. The .mage was right on disk: the PNG
// encoder writes the exact bytes, tagged sRGB. The Mac decoders drew every
// decoded image into an NSCalibratedRGB (Generic RGB) bitmap, so AppKit
// colour-converted sRGB -> Generic RGB on every load, and each save baked the
// converted pixels back.
//
// This drives the production chain three times: bakePaintedTextures (the save
// body) into a real .mage, close, openDocumentForEdit + restoreCanvasData
// (the reopen), then the Image executor's async decode pre-pass (what a
// reopened document runs first), and compares every pixel with the source.

import { describeIf, test, expect, settle } from "./framework"
import { createDocument, openDocumentForEdit } from "../src/document"
import { bakePaintedTextures, restoreCanvasData } from "../src/app"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import type { ImageParams } from "../src/node-types"
import { imageNode } from "../src/nodes/io/image"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"

const W = 32
const H = 32
const NODE_ID = "img-colour"

// Bands of mid-tones (where a colour conversion shows; 0 and 255 survive
// most of them), the reported red and green among them, and one band at half
// alpha. Textures are premultiplied, so its colour is stored premultiplied.
const BANDS: Array<[number, number, number, number]> = [
    [209, 40, 40, 255], [40, 147, 60, 255], [80, 100, 200, 255], [64, 64, 64, 128],
]

function sourcePixels(): Uint8Array {
    const rgba = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        const [r, g, b, a] = BANDS[Math.floor(y / (H / BANDS.length))]
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a
        }
    }
    return rgba
}

function worstChannelDiff(a: Uint8Array, b: Uint8Array): number {
    let worst = 0
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
    return worst
}

describeIf(isGPUAvailable(), "save and reopen keep an image's colours", () => {
    test("three save/reopen cycles through the real bake, open and decode: every pixel as saved", async () => {
        const gpu = createGPUContext()!
        const params = imageNode.getDefaultParams() as ImageParams
        params.canvasWidth = W
        params.canvasHeight = H
        const layerId = params.layers![0].id
        // A node id per cycle, so each cycle's asset is a new name: a real
        // cycle quits the app in between, which empties the decode cache.
        const graphFor = (nodeId: string) => ({
            nodes: [{
                id: nodeId, type: "image", x: 0, y: 0, width: 256, height: 256,
                label: "Colour", params,
            }],
            connections: [], annotations: [],
        } as unknown as Graph)

        // One instance-state map, shared by the bake (save) and the executor
        // (reopen), as the pipeline's is.
        const state = new Map<string, unknown>()
        const getState = <T,>(_nid: string, key: string): T | undefined => state.get(key) as T | undefined
        const getStateKeys = (): string[] => Array.from(state.keys())
        const setState = (_nid: string, key: string, value: unknown) => { state.set(key, value) }

        const source = sourcePixels()
        state.set(`paintCanvasTextureId:${layerId}`, gpu.createTextureFromRGBA(source, W, H))

        const diffs: number[] = []
        for (let cycle = 1; cycle <= 3; cycle++) {
            const graph = graphFor(`${NODE_ID}-${cycle}`)
            const path = `${magerie.fs!.tempDir}/save-reopen-colour-${Date.now()}-${cycle}.mage`
            const created = createDocument(path, "Colour")
            expect(created.ok).toBe(true)
            if (!created.ok) return
            created.value.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            // Each cycle saves into a NEW .mage, which holds nothing yet, so
            // the layer must be encoded: drop the clean stamp the previous
            // decode left (it rightly skips a save into the file it came
            // from, #752; a Save As copies that file's assets across).
            state.delete(`cleanCanvasTextureId:${layerId}`)
            bakePaintedTextures(graph, created.value, getState, getStateKeys, undefined, setState)
            expect(created.value.save().ok).toBe(true)
            created.value.close()

            const opened = openDocumentForEdit(path, getNodeRegistry())
            expect(opened.ok).toBe(true)
            if (!opened.ok) return
            try {
                // A reopen starts with no live texture: the executor decodes
                // the saved asset that restoreCanvasData stages.
                state.delete(`paintCanvasTextureId:${layerId}`)
                restoreCanvasData(opened.value.document, setState)
                expect(typeof state.get(`canvasDataAssetId:${layerId}`)).toBe("string")
                const ctx = createMockContext({
                    nodeId: graph.nodes[0].id,
                    readAsset: (ref: string) => opened.value.readAsset(ref),
                    outputSize: { width: W, height: H },
                    getState: <T,>(key: string): T | undefined => state.get(key) as T | undefined,
                    setState: <T,>(key: string, value: T): void => { state.set(key, value) },
                    gpu,
                })
                let settled = false
                void imageNode.execute(params, ctx).then(() => { settled = true })
                await settle("the image node's execute", () => settled)
            } finally {
                opened.value.close()
                magerie.fs!.delete(path)
            }

            const reopened = state.get(`paintCanvasTextureId:${layerId}`) as string | undefined
            expect(typeof reopened).toBe("string")
            const back = gpu.readbackTexture(reopened!)!
            expect(back.width).toBe(W)
            diffs.push(worstChannelDiff(source, back.data))
        }
        // Every cycle, every channel of every pixel, exactly as the source.
        expect(diffs).toEqual([0, 0, 0])
    })
})
