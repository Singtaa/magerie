// Does a multi-layer Image node's OUTPUT carry every visible layer, or
// only the base?
//
// The existing layer coverage stops one step short of the question a user
// can lose data to: `layers-compositing` proves composeLayers blends with a
// MOCK gpu, and `layers-painting` proves the engine path returns a non-empty
// texture id - neither reads a single pixel of what the pipeline actually
// published. Everything downstream of an Image node consumes that published
// texture: a wired filter, the Image Exporter, and the right-click "Export
// Image..." flow (`useImageExport` reads `playbackStore.nodeOutputTextures`,
// which is the pipeline's out-image verbatim). If the out-image were the base
// layer alone, a two-layer painting would export as one layer, silently.
//
// So: real GPU, real NativePipelineEngine, pixels read back off the published
// texture. The first test is the calibration - a single layer whose exact
// output colour is predictable - so a later "both layers are there" result
// can be trusted to be a measurement rather than a coincidence.

import React, { useCallback, useRef } from "react"
import { View } from "magerie-react"
import { test, expect, beforeEach, describeIf, mountTestHarness, flushAll, flushTimers } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { createDocument, openDocumentForEdit } from "../src/document"
import { bakePaintedTextures, restoreCanvasData } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import { makeDefaultPaintToolSettings } from "../src/paint-tool-contract"
import type { ExecutableNode } from "../src/pipeline"
import type { Connection, Graph } from "../src/graph-model"
import type { GraphNode } from "../src/node-graph/types"
import type { Layer } from "../src/nodes/io/image/layers"

const W = 64
const H = 64

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id,
        name: `Layer ${id}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

function imageNodeWith(id: string, params: Record<string, unknown>): ExecutableNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { assetRef: "", canvasWidth: W, canvasHeight: H, ...params },
    } as ExecutableNode
}

function exportNode(id: string): ExecutableNode {
    return {
        id,
        type: "export",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [],
        params: { format: "png", quality: 100 },
    } as ExecutableNode
}

function connect(fromId: string, toId: string, toPortId = "in-image"): Connection {
    return {
        id: `${fromId}->${toId}`,
        fromNodeId: fromId,
        fromPortId: "out-image",
        toNodeId: toId,
        toPortId,
    }
}

interface RGBA { r: number; g: number; b: number; a: number }

function pixelOf(textureId: string, x: number, y: number): RGBA {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

/** The texture the pipeline PUBLISHED for a node port - what every
 *  downstream consumer and the export flow read. */
function outputTexture(engine: NativePipelineEngine, nodeId: string, portId = "out-image"): string {
    const out = engine.getNodeOutput(nodeId, portId)
    if (!out) throw new Error(`no output for ${nodeId}.${portId}`)
    if (out.type !== "image") throw new Error(`${nodeId}.${portId} is ${out.type}, not image`)
    if (!out.handle.isGPU) throw new Error(`${nodeId}.${portId} published a CPU handle, not a texture`)
    return out.handle.textureId
}

/** A transparent layer texture with an opaque patch of `colour` covering
 *  x in [0, half). Models a second layer painted on part of the canvas. */
function halfCoveredLayer(r: number, g: number, b: number): string {
    const layer = magerie.gpu!.createBlankTexture(W, H, 0, 0, 0, 0)
    const patch = magerie.gpu!.createBlankTexture(W / 2, H, r, g, b, 1)
    magerie.gpu!.blitTexture(layer, patch, 0, 0, 0, 0, W / 2, H, 0, 1.0)
    magerie.gpu!.releaseTexture(patch)
    return layer
}

describeIf(isGPUAvailable(), "multi-layer Image node output (pixels on the published texture)", () => {
    let engine: NativePipelineEngine
    let owned: string[] = []

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        owned = []
    })

    const own = (texId: string): string => { owned.push(texId); return texId }
    const cleanup = () => {
        for (const t of owned) magerie.gpu!.releaseTexture(t)
        owned = []
        engine.dispose()
    }

    test("calibration: a single-layer node publishes that layer's exact pixels", async () => {
        try {
            engine.setGraph([imageNodeWith("img", { layers: [makeLayer("layer-1")], activeLayerId: "layer-1" })], [])
            // Solid mid-blue, fully opaque: the expected output is knowable
            // to the byte before the pipeline runs.
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-1",
                own(magerie.gpu!.createBlankTexture(W, H, 0, 0, 1, 1)))

            await engine.execute()

            const px = pixelOf(outputTexture(engine, "img"), 32, 32)
            expect(px.r).toBe(0)
            expect(px.g).toBe(0)
            expect(px.b).toBe(255)
            expect(px.a).toBe(255)
        } finally { cleanup() }
    })

    test("calibration: the measurement can SEE a second layer's colour (both halves differ)", async () => {
        try {
            engine.setGraph([imageNodeWith("img", { layers: [makeLayer("layer-1")], activeLayerId: "layer-1" })], [])
            // One layer that already carries both colours. If the reader
            // could not distinguish left from right, the two-layer test
            // below would be vacuous.
            const base = own(magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1))
            const patch = magerie.gpu!.createBlankTexture(W / 2, H, 0, 1, 0, 1)
            magerie.gpu!.blitTexture(base, patch, 0, 0, 0, 0, W / 2, H, 0, 1.0)
            magerie.gpu!.releaseTexture(patch)
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", base)

            await engine.execute()

            const tex = outputTexture(engine, "img")
            expect(pixelOf(tex, 16, 32).g).toBeGreaterThan(200)
            expect(pixelOf(tex, 48, 32).r).toBeGreaterThan(200)
        } finally { cleanup() }
    })

    test("two layers: the published out-image carries the TOP layer, not the base alone", async () => {
        try {
            engine.setGraph([imageNodeWith("img", {
                layers: [makeLayer("layer-1"), makeLayer("layer-2")],
                activeLayerId: "layer-2",
            })], [])
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-1",
                own(magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1)))   // base: red
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-2",
                own(halfCoveredLayer(0, 1, 0)))                            // top: green, left half

            await engine.execute()

            const tex = outputTexture(engine, "img")
            const left = pixelOf(tex, 16, 32)
            const right = pixelOf(tex, 48, 32)
            // Left half: the top layer covers the base.
            expect(left.g).toBeGreaterThan(200)
            expect(left.r).toBeLessThan(60)
            // Right half: the top layer is transparent there, base shows.
            expect(right.r).toBeGreaterThan(200)
            expect(right.g).toBeLessThan(60)
        } finally { cleanup() }
    })

    test("a downstream node reading the image sees both layers", async () => {
        try {
            engine.setGraph([
                imageNodeWith("img", { layers: [makeLayer("layer-1"), makeLayer("layer-2")], activeLayerId: "layer-2" }),
                // A second Image node with upstream wired is the plainest
                // downstream consumer there is: it passes the input through.
                imageNodeWith("down", {}),
            ], [connect("img", "down")])
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-1",
                own(magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1)))
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-2",
                own(halfCoveredLayer(0, 1, 0)))

            await engine.execute()

            const tex = outputTexture(engine, "down")
            expect(pixelOf(tex, 16, 32).g).toBeGreaterThan(200)
            expect(pixelOf(tex, 48, 32).r).toBeGreaterThan(200)
        } finally { cleanup() }
    })

    test("the Image Exporter writes both layers (the texture the Export button hands to gpu.exportTexture)", async () => {
        try {
            // The Export node declares no output port; it emits its owned
            // copy on an internal `result` port that only the nodeComplete
            // event surfaces. `usePipeline` takes the first image output per
            // node into `nodeOutputTextures`, and `useImageExport` reads
            // exactly that map before calling `gpu.exportTexture`. Mirror
            // that selection rule rather than inventing a cheaper readout.
            const exported = new Map<string, string>()
            engine.on("nodeComplete", (result: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
                for (const p of result.outputs) {
                    if (p.output.type === "image" && p.output.handle?.textureId && !exported.has(result.nodeId)) {
                        exported.set(result.nodeId, p.output.handle.textureId)
                    }
                }
            })
            engine.setGraph([
                imageNodeWith("img", { layers: [makeLayer("layer-1"), makeLayer("layer-2")], activeLayerId: "layer-2" }),
                exportNode("exp"),
            ], [connect("img", "exp")])
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-1",
                own(magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1)))
            engine.setNodeInstanceState("img", "paintCanvasTextureId:layer-2",
                own(halfCoveredLayer(0, 1, 0)))

            await engine.execute()

            // Liveness: the sink really did publish a texture this run.
            const tex = exported.get("exp")
            if (!tex) throw new Error("Export node published no image texture")
            expect(pixelOf(tex, 16, 32).g).toBeGreaterThan(200)
            expect(pixelOf(tex, 48, 32).r).toBeGreaterThan(200)
        } finally { cleanup() }
    })
})

// The same question through the path a person actually uses: REAL strokes
// from `usePainting` (native stroke session, per-layer registration, the
// paint-version fan-out) into a REAL pipeline engine. The block above proves
// the composite is right ONCE the per-layer textures are in instance state;
// this proves painting on a non-base layer is what puts them there.

const PAINT_NODE = "img-paint"

let paintEngine: NativePipelineEngine | null = null

interface PaintE2E {
    /** Paint a horizontal stroke at `y` on the CURRENT active layer. */
    stroke: (y: number, color: { r: number; g: number; b: number }) => void
    /** Switch the active layer the way the layers popover does: params +
     *  a native sync. */
    setActiveLayer: (layerId: string) => void
    paintVersionBumps: () => number
    registrations: () => string[]
}

let paintE2E: PaintE2E | null = null

function PaintHarness() {
    const latestNodesRef = useRef<GraphNode[]>([{
        id: PAINT_NODE, type: "image",
        x: 0, y: 0, width: W, height: H,
        params: {
            canvasWidth: W, canvasHeight: H,
            layers: [makeLayer("layer-1"), makeLayer("layer-2")],
            activeLayerId: "layer-1",
        },
    } as unknown as GraphNode])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const bumps = useRef(0)
    const regs = useRef<string[]>([])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
        // The production wiring, verbatim from GraphContentArea:
        // handleRegisterPaintCanvas writes the per-layer key into pipeline
        // instance state, handlePaintStroke dispatches a paintVersion
        // paramChange that re-dirties the node.
        onRegisterPaintCanvas: useCallback((nodeId: string, textureId: string, stateKey?: string) => {
            regs.current.push(stateKey ?? "paintCanvasTextureId")
            paintEngine?.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
        }, []),
        onPaintStroke: useCallback((nodeId: string, paintVersion: number) => {
            bumps.current++
            paintEngine?.updateNodeParams(nodeId, { paintVersion })
        }, []),
        getNodeInstanceState: useCallback(<T,>(nodeId: string, key: string): T | undefined =>
            paintEngine?.getNodeInstanceState<T>(nodeId, key), []),
    } as unknown as Parameters<typeof usePainting>[0])

    painting.getOrCreateBrushEngine(PAINT_NODE, undefined, W, H)
    painting.syncNativeLayersForNode(
        PAINT_NODE,
        latestNodesRef.current[0].params!.layers as Layer[],
        latestNodesRef.current[0].params!.activeLayerId as string,
    )

    paintE2E = {
        stroke: (y, color) => {
            const settings = { ...makeDefaultPaintToolSettings().brush, size: 9, color, smoothing: 0 }
            painting.beginStroke(8, y, 1, 1, 0, 0, undefined, "pen", settings)
            for (let x = 12; x <= 56; x += 4) painting.continueStroke(x, y, 1)
            painting.endStroke()
        },
        setActiveLayer: (layerId) => {
            const params = latestNodesRef.current[0].params as Record<string, unknown>
            params.activeLayerId = layerId
            painting.syncNativeLayersForNode(PAINT_NODE, params.layers as Layer[], layerId)
        },
        paintVersionBumps: () => bumps.current,
        registrations: () => regs.current.slice(),
    }

    return <View testID="paint-out-harness" style={{ width: 200, height: 200 }} />
}

describeIf(isGPUAvailable(), "multi-layer output — real strokes through usePainting", () => {
    test("a stroke on the SECOND layer reaches the published out-image (and the base stroke survives)", async () => {
        paintEngine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        paintE2E = null
        try {
            paintEngine.setGraph([{
                id: PAINT_NODE, type: "image", x: 0, y: 0, label: PAINT_NODE,
                inputs: [{ id: "in-image", name: "Image", type: "image" }],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: {
                    assetRef: "", canvasWidth: W, canvasHeight: H,
                    layers: [makeLayer("layer-1"), makeLayer("layer-2")],
                    activeLayerId: "layer-1",
                },
            } as ExecutableNode], [])
            // First execute bootstraps the bottom layer to white, exactly as
            // opening a document does — the native session then seeds from it.
            await paintEngine.execute()

            mountTestHarness(<PaintHarness />)
            flushAll()
            const api = paintE2E as unknown as PaintE2E
            if (!api) throw new Error("paint harness not ready")

            // Stroke one: red, on the base layer (L1), upper third.
            api.stroke(20, { r: 255, g: 0, b: 0 })
            await flushTimers()
            // Stroke two: green, on the TOP layer (L2), lower third.
            api.setActiveLayer("layer-2")
            api.stroke(44, { r: 0, g: 255, b: 0 })
            await flushTimers()

            // Liveness, before any claim about pixels: both strokes really
            // registered, and each registered its OWN layer key. Without
            // this an all-green assert could mean "nothing painted at all".
            const regs = api.registrations()
            expect(regs).toContain("paintCanvasTextureId:layer-1")
            expect(regs).toContain("paintCanvasTextureId:layer-2")
            expect(api.paintVersionBumps()).toBeGreaterThan(0)

            await paintEngine.execute()

            const tex = outputTexture(paintEngine, PAINT_NODE)
            const onBase = pixelOf(tex, 32, 20)
            const onTop = pixelOf(tex, 32, 44)
            // The base layer's red stroke is there.
            expect(onBase.r).toBeGreaterThan(180)
            expect(onBase.g).toBeLessThan(90)
            // ...and so is the SECOND layer's green stroke. If the output
            // carried the base alone, this pixel would still be the
            // bootstrap white (r ~ 255), which `r < 90` rules out.
            expect(onTop.g).toBeGreaterThan(180)
            expect(onTop.r).toBeLessThan(90)
            // Unpainted canvas stays the bootstrap white.
            const clean = pixelOf(tex, 32, 4)
            expect(clean.r).toBeGreaterThan(200)
            expect(clean.g).toBeGreaterThan(200)
        } finally {
            paintEngine?.dispose()
            paintEngine = null
            paintE2E = null
        }
    })
})

// Leg three: save, then reload. A composite that is right in RAM is no use if
// the archive keeps one layer. This runs the real bake (`bakePaintedTextures`,
// the same call the autosave hook makes), re-opens the `.mage`, restores it
// through `restoreCanvasData`, and reads the pixels back off the PUBLISHED
// out-image of a fresh engine - not off the layer textures, which is the
// thing the in-RAM tests above already cover.

describeIf(isGPUAvailable(), "multi-layer output — save, reload, re-execute", () => {
    test("both layers survive the archive round-trip and land in the published out-image", async () => {
        const tmp = magerie.fs!.tempDir
        const archivePath = `${tmp}/multilayer-out-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`
        const nodeId = "img-roundtrip"
        const texL1 = magerie.gpu!.createBlankTexture(W, H, 1, 0, 0, 1)        // base: red
        const texL2 = halfCoveredLayer(0, 1, 0)                                 // top: green, left half

        const stateMap = new Map<string, unknown>()
        stateMap.set(`${nodeId}::paintCanvasTextureId:layer-1`, texL1)
        stateMap.set(`${nodeId}::paintCanvasTextureId:layer-2`, texL2)
        const getState = <T,>(nid: string, key: string): T | undefined =>
            stateMap.get(`${nid}::${key}`) as T | undefined
        const getStateKeys = (nid: string): string[] =>
            Array.from(stateMap.keys()).filter(k => k.startsWith(`${nid}::`)).map(k => k.slice(`${nid}::`.length))

        const graph = {
            nodes: [{
                id: nodeId, type: "image", x: 0, y: 0, width: W, height: H, label: "Two Layers",
                params: {
                    canvasWidth: W, canvasHeight: H,
                    layers: [makeLayer("layer-1"), makeLayer("layer-2")],
                    activeLayerId: "layer-2",
                },
            }],
            connections: [],
            annotations: [],
        } as unknown as Graph

        const created = createDocument(archivePath, "Two Layers")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        try {
            handle.updateGraph({ nodes: graph.nodes as never, connections: [], annotations: [] } as never)
            handle.updateMeta({ name: "Two Layers" })
            bakePaintedTextures(graph, handle, getState, getStateKeys)
            expect(handle.save().ok).toBe(true)
        } finally {
            handle.close()
        }
        // The in-RAM textures are gone from here on - whatever the reopened
        // document produces has to come out of the archive.
        magerie.gpu!.releaseTexture(texL1)
        magerie.gpu!.releaseTexture(texL2)

        const opened = openDocumentForEdit(archivePath, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) { magerie.fs!.delete(archivePath); return }
        const doc = opened.value
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            // Liveness: the archive really carries a canvasData asset per
            // layer. A one-asset archive would make the pixel assert below
            // a test of the bootstrap, not of the round-trip.
            expect(doc.hasAsset(`canvas-${nodeId}-layer-1.png`)).toBe(true)
            expect(doc.hasAsset(`canvas-${nodeId}-layer-2.png`)).toBe(true)

            engine.setAssetReader((ref: string) => doc.readAsset(ref))
            engine.setGraph([imageNodeWith(nodeId, {
                layers: [makeLayer("layer-1"), makeLayer("layer-2")],
                activeLayerId: "layer-2",
            })], [])
            restoreCanvasData(doc.document, (nid: string, key: string, value: unknown) =>
                engine.setNodeInstanceState(nid, key, value))

            // The layered executor decodes each saved layer asset OFF the
            // frame budget and parks the node until they land (#319, AGR
            // P4.4b), so real frames have to run. Settle on the DECODE -
            // each layer's asset landing in `paintCanvasTextureId:<layer>` -
            // rather than on the pixels this test is about to claim.
            const decoded = (layerId: string) =>
                !!engine.getNodeInstanceState<string>(nodeId, `paintCanvasTextureId:${layerId}`)
            const deadline = Date.now() + 4000
            await engine.execute()
            while (!(decoded("layer-1") && decoded("layer-2")) && Date.now() < deadline) {
                await new Promise<void>(r => setTimeout(r, 3))
                await engine.execute()
            }
            // Liveness: if a layer's asset never decoded, say THAT rather
            // than reporting a pixel colour downstream of it.
            expect(decoded("layer-1")).toBe(true)
            expect(decoded("layer-2")).toBe(true)
            // The executor resumes from the park and only THEN publishes,
            // so wait for the node to leave the executing state.
            while (engine.getNodeOutput(nodeId, "out-image") === null && Date.now() < deadline) {
                await new Promise<void>(r => setTimeout(r, 3))
                await engine.execute()
            }

            const tex = outputTexture(engine, nodeId)
            // Left: the reloaded TOP layer. Right: the reloaded base.
            expect(pixelOf(tex, 16, 32).g).toBeGreaterThan(200)
            expect(pixelOf(tex, 16, 32).r).toBeLessThan(60)
            expect(pixelOf(tex, 48, 32).r).toBeGreaterThan(200)
            expect(pixelOf(tex, 48, 32).g).toBeLessThan(60)
        } finally {
            engine.dispose()
            doc.close()
            magerie.fs!.delete(archivePath)
        }
    })
})
