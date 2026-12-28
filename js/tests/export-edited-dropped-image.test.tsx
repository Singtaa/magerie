// An image file dropped on the board, painted on, then exported through an
// Image Exporter: does the file on disk carry the paint, or the original?
//
// The report: drag an image file on the board, change it, connect an Image
// Exporter and export: the file on disk is the original image.
//
// multilayer-output-downstream pins the same chain for a BLANK Image node.
// What a drop adds is the asset: `embedAndProbeImage` embeds the file into the
// document and `createImportedImageNode` builds an Image node whose bottom
// layer bootstraps from `assetRef`. So this drives that exact node through
// real strokes (`usePainting`, native stroke session) into a real pipeline,
// then writes the Export node's texture to disk with `gpu.exportTexture` (the
// call `useImageExport` makes) and reads the FILE back.

import React, { useCallback, useRef } from "react"
import { View } from "magerie-react"
import { test, expect, describeIf, mountTestHarness, flushAll, flushTimers } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import { usePainting } from "../src/node-graph/hooks"
import { createImportedImageNode, embedAndProbeImage } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { createDocument, embedFileToHandle } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { makeDefaultPaintToolSettings } from "../src/paint-tool-contract"
import type { ExecutableNode } from "../src/pipeline"
import type { GraphNode } from "../src/node-graph/types"
import type { Layer } from "../src/nodes/io/image/layers"


interface RGBA { r: number; g: number; b: number; a: number }

function pixelOf(textureId: string, x: number, y: number): RGBA {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

/** Read a pixel of an image FILE on disk, the way a user's viewer would. */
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
        params: n.params,
    } as ExecutableNode
}

const EXPORT_NODE: ExecutableNode = {
    id: "exp", type: "export", x: 0, y: 0, label: "exp",
    inputs: [{ id: "in-image", name: "Image", type: "image" }],
    outputs: [],
    params: { format: "png", quality: 100 },
} as ExecutableNode

let engine: NativePipelineEngine | null = null
let doc: DocumentHandle | null = null
let harness: { stroke: (color: { r: number; g: number; b: number }) => void; registrations: () => string[]; bumps: () => number } | null = null

function PaintHarness({ node }: { node: GraphNode }) {
    const latestNodesRef = useRef<GraphNode[]>([node])
    const latestConnectionsRef = useRef([])
    const actionLog = useRef(new ActionLog()).current
    const bumps = useRef(0)
    const regs = useRef<string[]>([])
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        // The document the drop embedded the file into: the native session
        // seeds the bottom layer from `assetRef` through it.
        docContext: { readAsset: (ref: string) => doc?.readAsset(ref) ?? null },
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
        // Production wiring (GraphContentArea): register the layer texture in
        // pipeline instance state; a stroke bumps paintVersion.
        onRegisterPaintCanvas: useCallback((nodeId: string, textureId: string, stateKey?: string) => {
            regs.current.push(stateKey ?? "paintCanvasTextureId")
            engine?.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
        }, []),
        onPaintStroke: useCallback((nodeId: string, paintVersion: number) => {
            bumps.current++
            engine?.updateNodeParams(nodeId, { paintVersion })
        }, []),
        getNodeInstanceState: useCallback(<T,>(nodeId: string, key: string): T | undefined =>
            engine?.getNodeInstanceState<T>(nodeId, key), []),
    } as unknown as Parameters<typeof usePainting>[0])

    const params = node.params as { layers: Layer[]; activeLayerId: string; canvasWidth: number; canvasHeight: number }
    painting.getOrCreateBrushEngine(node.id, undefined, params.canvasWidth, params.canvasHeight)
    painting.syncNativeLayersForNode(node.id, params.layers, params.activeLayerId)

    harness = {
        // A horizontal stroke through the middle of the node, in board
        // coordinates (the harness maps screen to world 1:1).
        stroke: (color) => {
            const nw = node.width ?? 0, nh = node.height ?? 0
            const y = node.y + nh / 2
            const settings = { ...makeDefaultPaintToolSettings().brush, size: 12, color, smoothing: 0 }
            painting.beginStroke(node.x + nw * 0.1, y, 1, 1, 0, 0, undefined, "pen", settings)
            for (let f = 0.15; f <= 0.9; f += 0.05) painting.continueStroke(node.x + nw * f, y, 1)
            painting.endStroke()
        },
        registrations: () => regs.current.slice(),
        bumps: () => bumps.current,
    }
    return <View testID="export-dropped-harness" style={{ width: 200, height: 200 }} />
}

interface DropCase {
    /** Build the dropped file's pixels (a texture the caller then releases). */
    source: (W: number, H: number) => string
    color: { r: number; g: number; b: number }
}

const BLUE_RED: DropCase = {
    source: (W, H) => magerie.gpu!.createBlankTexture(W, H, 0, 0, 1, 1),
    color: { r: 255, g: 0, b: 0 },
}

/** The reported case: a white picture with a dark drawing in the middle,
 *  painted over in WHITE. */
const WHITE_OVER_DARK: DropCase = {
    source: (W, H) => {
        const tex = magerie.gpu!.createBlankTexture(W, H, 1, 1, 1, 1)
        const mark = magerie.gpu!.createBlankTexture(Math.floor(W / 2), Math.floor(H / 4), 0, 0, 0, 1)
        magerie.gpu!.blitTexture(tex, mark, Math.floor(W / 4), Math.floor(H * 3 / 8), 0, 0, Math.floor(W / 2), Math.floor(H / 4), 0, 1.0)
        magerie.gpu!.releaseTexture(mark)
        return tex
    },
    color: { r: 255, g: 255, b: 255 },
}

/** Drop a W x H file, paint a stroke across its middle, export, and return the
 *  exported FILE's pixel on the stroke and one well off it. */
async function dropPaintExport(W: number, H: number, dropCase: DropCase = BLUE_RED): Promise<{ sourceMiddle: RGBA; onStroke: RGBA; offStroke: RGBA }> {
        const tmp = magerie.fs!.tempDir
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
        const sourcePng = `${tmp}/dropped-src-${stamp}.png`
        const exportPng = `${tmp}/dropped-export-${stamp}.png`
        const archive = `${tmp}/dropped-export-${stamp}.mage`

        // The file the user drops.
        const src = dropCase.source(W, H)
        expect(magerie.gpu!.exportTexture(src, sourcePng, "png", 100)).toBe(true)
        magerie.gpu!.releaseTexture(src)
        const sourceMiddle = filePixel(sourcePng, Math.floor(W / 2), Math.floor(H / 2))

        const created = createDocument(archive, "Dropped")
        if (!created.ok) throw new Error("could not create the test document")
        doc = created.value
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setAssetReader((ref) => doc?.readAsset(ref) ?? null)

            // The drop, through the production helpers.
            const { assetRef, dims } = embedAndProbeImage(sourcePng, {
                embedFile: (p: string) => embedFileToHandle(doc, p),
                readAsset: (ref: string) => doc?.readAsset(ref) ?? null,
            } as never)
            expect(assetRef.startsWith("assets/")).toBe(true)
            const node = createImportedImageNode(assetRef, dims, 0, 0)
            expect((node.params as { canvasWidth: number }).canvasWidth).toBe(W)

            engine.setGraph([toExec(node), EXPORT_NODE], [{
                id: "c1", fromNodeId: node.id, fromPortId: "out-image", toNodeId: "exp", toPortId: "in-image",
            }])
            const exported = new Map<string, string>()
            engine.on("nodeComplete", (result: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
                for (const p of result.outputs) {
                    if (p.output.type === "image" && p.output.handle?.textureId) exported.set(result.nodeId, p.output.handle.textureId)
                }
            })
            // First execute: the bottom layer bootstraps from the dropped file.
            await engine.execute()

            mountTestHarness(<PaintHarness node={node} />)
            flushAll()
            if (!harness) throw new Error("paint harness not ready")
            harness.stroke(dropCase.color)
            await flushTimers()
            // Liveness: the stroke really landed in the paint system.
            expect(harness.bumps()).toBeGreaterThan(0)
            expect(harness.registrations().length).toBeGreaterThan(0)

            await engine.execute()
            const tex = exported.get("exp")
            if (!tex) throw new Error("Export node published no image texture")

            // What useImageExport does with it: write the file.
            expect(magerie.gpu!.exportTexture(tex, exportPng, "png", 100)).toBe(true)

            return {
                sourceMiddle,
                onStroke: filePixel(exportPng, Math.floor(W / 2), Math.floor(H / 2)),
                offStroke: filePixel(exportPng, Math.floor(W / 2), 2),
            }
        } finally {
            engine?.dispose()
            engine = null
            harness = null
            doc?.close()
            doc = null
            for (const p of [sourcePng, exportPng, archive]) magerie.fs.delete(p)
        }
}

function expectStrokeExported(px: { onStroke: RGBA; offStroke: RGBA }): void {
    // The stroke is in the FILE...
    expect(px.onStroke.r).toBeGreaterThan(180)
    expect(px.onStroke.b).toBeLessThan(90)
    // ...and so is the dropped image around it.
    expect(px.offStroke.b).toBeGreaterThan(180)
    expect(px.offStroke.r).toBeLessThan(90)
}

describeIf(isGPUAvailable(), "export of an edited dropped image", () => {
    test("a small dropped image: the exported FILE carries the stroke", async () => {
        expectStrokeExported(await dropPaintExport(64, 64))
    })
    test("a photo-sized dropped image (4032x3024): the exported FILE carries the stroke", async () => {
        expectStrokeExported(await dropPaintExport(4032, 3024))
    })
    test("a portrait dropped image (1200x1800): the exported FILE carries the stroke", async () => {
        expectStrokeExported(await dropPaintExport(1200, 1800))
    })
    test("WHITE paint over a dark mark on a white picture is in the exported FILE", async () => {
        const px = await dropPaintExport(1672, 941, WHITE_OVER_DARK)
        // Liveness: the dropped file really is black where the stroke goes.
        expect(px.sourceMiddle.r).toBeLessThan(40)
        // The middle was black; the white stroke covers it.
        expect(px.onStroke.r).toBeGreaterThan(200)
        expect(px.onStroke.g).toBeGreaterThan(200)
        expect(px.onStroke.b).toBeGreaterThan(200)
    })
})
