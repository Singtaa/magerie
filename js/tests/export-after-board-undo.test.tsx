// A board-level Undo must not hand the Image node's PRE-PAINT output back to
// everything downstream.
//
// The report: an image file dropped on the board, painted over (the
// axolotl painted out in white), exported through an Image Exporter - and the
// file on disk was the original picture. The saved board proved the paint was
// real (the saved layer has it) and the export was a byte-exact render of the
// node from before the first stroke.
//
// Why: a stroke reaches the pipeline as two writes, both outside board
// history (strokes keep their own native paint history):
//   - onRegisterPaintCanvas -> setNodeInstanceState(`paintCanvasTextureId:<layer>`)
//   - onPaintStroke -> a `paintVersion` param pushed to the engine only
//     (GraphContentArea.handlePaintStroke -> useGraphPipelineSync).
// A board Undo restores the history graph and pushes it whole
// (index.tsx handleGraphReset -> setPipelineGraph). The Image node's params
// come back WITHOUT the paintVersion, so its cache key is the pre-paint key
// again, and the native cache - content-addressed, and it keeps old entries so
// param reverts are cheap - serves the pre-paint entry. The canvas on screen
// still shows the paint; the Exporter and every other consumer get the
// original until the next stroke.
//
// Reproduced live on v0.1.29 and on main (a drop, two strokes, add a node,
// Cmd+Z, Export Image: the file is byte-identical to the unpainted render).
// This pins the pipeline contract the bug broke, with the same two writes
// production makes and the same full setGraph an undo makes.

import { test, expect, describeIf } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import { createImportedImageNode, embedAndProbeImage } from "../src/node-graph"
import type { GraphNode } from "../src/node-graph/types"
import { createDocument, embedFileToHandle } from "../src/document"
import type { Layer } from "../src/nodes/io/image/layers"

interface RGBA { r: number; g: number; b: number; a: number }

function pixelOf(textureId: string, x: number, y: number): RGBA {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    const i = (y * tex.width + x) * 4
    return { r: tex.data[i], g: tex.data[i + 1], b: tex.data[i + 2], a: tex.data[i + 3] }
}

/** A pixel of an image FILE on disk, the way a user's viewer would read it. */
function filePixel(path: string, x: number, y: number): RGBA {
    const loaded = magerie.gpu!.loadImageFromFile(path)
    if (!loaded) throw new Error(`could not load ${path}`)
    try { return pixelOf(loaded.textureId, x, y) } finally { magerie.gpu!.releaseTexture(loaded.textureId) }
}

function toExec(n: GraphNode): ExecutableNode {
    return {
        id: n.id, type: n.type, x: n.x, y: n.y, label: n.label ?? n.id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        // A fresh copy, as a history snapshot is: never the engine's object.
        params: JSON.parse(JSON.stringify(n.params)),
    } as ExecutableNode
}

const EXPORT_NODE: ExecutableNode = {
    id: "exp", type: "export", x: 0, y: 0, label: "exp",
    inputs: [{ id: "in-image", name: "Image", type: "image" }],
    outputs: [],
    params: { format: "png", quality: 100 },
} as ExecutableNode

describeIf(isGPUAvailable(), "export after a board-level undo", () => {
    test("a full graph push with history params (no paintVersion) still exports the paint", async () => {
        const W = 64, H = 64
        const tmp = magerie.fs!.tempDir
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
        const sourcePng = `${tmp}/undo-src-${stamp}.png`
        const archive = `${tmp}/undo-${stamp}.mage`
        const exportPng = `${tmp}/undo-export-${stamp}.png`

        // The dropped file: blue.
        const src = magerie.gpu!.createBlankTexture(W, H, 0, 0, 1, 1)
        expect(magerie.gpu!.exportTexture(src, sourcePng, "png", 100)).toBe(true)
        magerie.gpu!.releaseTexture(src)

        const created = createDocument(archive, "Undo")
        if (!created.ok) throw new Error("could not create the test document")
        const doc = created.value
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        let painted: string | null = null
        try {
            engine.setAssetReader((ref) => doc.readAsset(ref))
            const { assetRef, dims } = embedAndProbeImage(sourcePng, {
                embedFile: (p: string) => embedFileToHandle(doc, p),
                readAsset: (ref: string) => doc.readAsset(ref),
            } as never)
            // The node as board history holds it: no paintVersion, ever.
            const node = createImportedImageNode(assetRef, dims, 0, 0)
            const layer = (node.params as { layers: Layer[] }).layers[0]
            const edge = { id: "c1", fromNodeId: node.id, fromPortId: "out-image", toNodeId: "exp", toPortId: "in-image" }

            const outputs = new Map<string, string>()
            engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
                for (const p of r.outputs) {
                    if (p.output.type === "image" && p.output.handle?.textureId) outputs.set(r.nodeId, p.output.handle.textureId)
                }
            })
            engine.setGraph([toExec(node), EXPORT_NODE], [edge])
            // The dropped file decodes on a worker: the first pass parks the
            // node until the decode lands.
            // Real frames, as async-image-decode.test does: the worker decode
            // lands in ProcessCompletions on a real main-thread tick.
            const start = Date.now()
            while (!outputs.has("exp") && Date.now() - start < 4000) {
                await engine.execute()
                await new Promise<void>((r) => setTimeout(r, 3))
            }
            // Liveness: before any paint the export is the dropped file.
            expect(pixelOf(outputs.get("exp")!, W / 2, H / 2).b).toBeGreaterThan(200)

            // A stroke, as production delivers it to the pipeline: the paint
            // session's layer texture is registered, then paintVersion bumps.
            painted = magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1)
            engine.setNodeInstanceState(node.id, `paintCanvasTextureId:${layer.id}`, painted)
            engine.updateNodeParams(node.id, { paintVersion: 1 } as Record<string, unknown>)
            await engine.execute()
            // Liveness: the paint reached the Exporter.
            expect(pixelOf(outputs.get("exp")!, W / 2, H / 2).r).toBeGreaterThan(200)

            // A board Undo (of anything else): handleGraphReset pushes the
            // history graph whole. The Image node's params come back without
            // the transient paintVersion.
            engine.setGraph([toExec(node), EXPORT_NODE], [edge])
            await engine.execute()

            // The paint is still the node's content: the export must carry it.
            expect(magerie.gpu!.exportTexture(outputs.get("exp")!, exportPng, "png", 100)).toBe(true)
            const px = filePixel(exportPng, W / 2, H / 2)
            expect(px.r).toBeGreaterThan(200)
            expect(px.b).toBeLessThan(60)
        } finally {
            engine.dispose()
            if (painted) magerie.gpu!.releaseTexture(painted)
            doc.close()
            for (const p of [sourcePng, archive, exportPng]) magerie.fs.delete(p)
        }
    })

    // The reported sequence (no BOARD action was ever undone): paint, undo a
    // stroke, paint on, THEN add the Exporter and wire it. The undo command
    // (GraphContentArea graphUndoRef) arms `isUndoRedoRef` and expects the
    // graph to change; a PAINT undo leaves the graph as it was, so the flag
    // stays armed and the NEXT board edit - adding the Exporter - runs the
    // undo-reset effect: a full setPipelineGraph of the history graph, without
    // paintVersion. Live-reproduced on v0.1.29 and on main before the fix (the
    // Image node's output dropped every painted pixel at the Tab add).
    test("paint, paint undo, paint, then adding the Exporter (a full push) still exports the paint", async () => {
        const W = 64, H = 64
        const tmp = magerie.fs!.tempDir
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
        const sourcePng = `${tmp}/undo2-src-${stamp}.png`
        const archive = `${tmp}/undo2-${stamp}.mage`
        const exportPng = `${tmp}/undo2-export-${stamp}.png`

        // The dropped file: blue.
        const src = magerie.gpu!.createBlankTexture(W, H, 0, 0, 1, 1)
        expect(magerie.gpu!.exportTexture(src, sourcePng, "png", 100)).toBe(true)
        magerie.gpu!.releaseTexture(src)

        const created = createDocument(archive, "Undo2")
        if (!created.ok) throw new Error("could not create the test document")
        const doc = created.value
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const textures: string[] = []
        try {
            engine.setAssetReader((ref) => doc.readAsset(ref))
            const { assetRef, dims } = embedAndProbeImage(sourcePng, {
                embedFile: (p: string) => embedFileToHandle(doc, p),
                readAsset: (ref: string) => doc.readAsset(ref),
            } as never)
            const node = createImportedImageNode(assetRef, dims, 0, 0)
            const layer = (node.params as { layers: Layer[] }).layers[0]

            const outputs = new Map<string, string>()
            engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
                for (const p of r.outputs) {
                    if (p.output.type === "image" && p.output.handle?.textureId) outputs.set(r.nodeId, p.output.handle.textureId)
                }
            })
            // The board holds only the dropped image: the Exporter comes later.
            engine.setGraph([toExec(node)], [])
            const start = Date.now()
            while (!outputs.has(node.id) && Date.now() - start < 4000) {
                await engine.execute()
                await new Promise<void>((r) => setTimeout(r, 3))
            }
            // Liveness: the unpainted output (the cache entry that goes stale).
            expect(pixelOf(outputs.get(node.id)!, W / 2, H / 2).b).toBeGreaterThan(200)

            // A paint state reaches the pipeline the way production delivers
            // strokes AND paint undos (usePaintingLayerOps): the layer texture
            // is registered, then paintVersion bumps.
            let version = 0
            const paintState = async (r: number, g: number, b: number) => {
                const tex = magerie.gpu!.createBlankTexture(W, H, r, g, b, 1)
                textures.push(tex)
                engine.setNodeInstanceState(node.id, `paintCanvasTextureId:${layer.id}`, tex)
                engine.updateNodeParams(node.id, { paintVersion: ++version } as Record<string, unknown>)
                await engine.execute()
            }
            await paintState(1, 0, 0)  // stroke: red
            await paintState(0, 1, 0)  // stroke: green
            await paintState(1, 0, 0)  // paint undo: back to red
            await paintState(1, 1, 1)  // stroke: white (as in the report)
            // Liveness: the node's output carries the latest paint.
            expect(pixelOf(outputs.get(node.id)!, W / 2, H / 2).b).toBeGreaterThan(200)
            expect(pixelOf(outputs.get(node.id)!, W / 2, H / 2).r).toBeGreaterThan(200)

            // Tab -> Image Exporter with the undo flag still armed: the
            // undo-reset effect pushes the history graph whole (no
            // paintVersion) plus the new Exporter. Then the wire.
            engine.setGraph([toExec(node), EXPORT_NODE], [])
            engine.addConnection({ id: "c1", fromNodeId: node.id, fromPortId: "out-image", toNodeId: "exp", toPortId: "in-image" })
            await engine.execute()

            expect(magerie.gpu!.exportTexture(outputs.get("exp")!, exportPng, "png", 100)).toBe(true)
            const px = filePixel(exportPng, W / 2, H / 2)
            // White paint, not the blue original.
            expect(px.r).toBeGreaterThan(200)
            expect(px.g).toBeGreaterThan(200)
            expect(px.b).toBeGreaterThan(200)
        } finally {
            engine.dispose()
            for (const t of textures) magerie.gpu!.releaseTexture(t)
            doc.close()
            for (const p of [sourcePng, archive, exportPng]) magerie.fs.delete(p)
        }
    })
})
