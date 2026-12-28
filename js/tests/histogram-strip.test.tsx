// Levels histogram (#508): native 256-bin kernel + executor state publish +
// node-body strip.
//
// Three layers pinned:
//   1. gpu.computeHistogram (real GPU, both platforms - integer atomic
//      counts, so the assertions are exact and platform-portable).
//   2. The Levels executor publishes the INPUT's luma bins via instance
//      state key "histogram" on the GPU path, a frame or so after its run
//      (#1308).
//   3. The HistogramStrip renders in the Levels node body, plots when bins
//      exist, and stays an empty well when they don't.

import React, { useRef } from "react"
import {
    describe, describeIf, test, expect, mountTestHarness, elementExists, getElement, dragFromTo, settle,
    skip, missing, flushAll, advanceFrames,
} from "./framework"
import { actionLog, type ActionLog, proxyNode, redVideo, previewPixel } from "./test-helpers"
import { gammaToHandleFraction, handleFractionToGamma } from "../src/node-graph/controls/HistogramStrip"
import { createGPUContext, isGPUAvailable, NativePipelineEngine, usePipeline } from "../src/pipeline"
import type { ExecutableNode, UsePipelineResult } from "../src/pipeline"
import { useLiveFrameService } from "../src/app"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

// 1. Native kernel (real GPU)

describeIf(isGPUAvailable(), "gpu.computeHistogram: real GPU (#508)", () => {
    test("solid mid-gray: every pixel lands in one luma bin", () => {
        const gpu = createGPUContext()!
        const texId = gpu.createBlankTexture(8, 8, 128 / 255, 128 / 255, 128 / 255, 1)
        expect(texId.length > 0).toBe(true)
        const bins = gpu.computeHistogram(texId, 0)
        gpu.releaseTexture(texId)
        expect(bins).toBeTruthy()
        if (!bins) return
        expect(bins.length).toBe(256)
        // Rec.601 luma of (128,128,128) = 128; integer atomic counts are exact.
        expect(bins[128]).toBe(64)
        expect(bins.reduce((a, b) => a + b, 0)).toBe(64)
    })

    test("a texture that is not a multiple of the kernel's tile counts every pixel exactly once", () => {
        // The kernel counts 64-pixel squares per threadgroup (#1308): 150x97
        // leaves partial squares on two edges. Opaque grays (x + y) % 256,
        // so luma bin = gray; every 5th pixel transparent (skipped on 0,
        // bin 0 on 4).
        const gpu = createGPUContext()!
        const w = 150, h = 97
        const bytes = new Uint8Array(w * h * 4)
        const want0 = new Array(256).fill(0)
        const want4 = new Array(256).fill(0)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                if ((x + y * w) % 5 === 0) { want4[0]++; continue }
                const g = (x + y) % 256
                bytes[i] = g; bytes[i + 1] = g; bytes[i + 2] = g; bytes[i + 3] = 255
                want0[g]++
                want4[255]++
            }
        }
        const texId = gpu.createTextureFromRGBA(bytes, w, h)
        const luma = gpu.computeHistogram(texId, 0)
        const alpha = gpu.computeHistogram(texId, 4)
        gpu.releaseTexture(texId)
        // Liveness: the ramp spreads over many bins.
        expect(want0.filter(v => v > 0).length).toBeGreaterThan(200)
        expect(luma).toEqual(want0)
        expect(alpha).toEqual(want4)
    })

    test("channel modes: pure red fills bin 255 on R, bin 0 on B", () => {
        const gpu = createGPUContext()!
        const texId = gpu.createBlankTexture(4, 4, 1, 0, 0, 1)
        const r = gpu.computeHistogram(texId, 1)
        const b = gpu.computeHistogram(texId, 3)
        gpu.releaseTexture(texId)
        expect(r?.[255]).toBe(16)
        expect(b?.[0]).toBe(16)
    })

    test("fully transparent pixels are skipped", () => {
        const gpu = createGPUContext()!
        const texId = gpu.createBlankTexture(4, 4, 0, 0, 0, 0)
        const bins = gpu.computeHistogram(texId, 0)
        gpu.releaseTexture(texId)
        expect(bins).toBeTruthy()
        if (!bins) return
        expect(bins.reduce((a, b) => a + b, 0)).toBe(0)
    })

    test("channel 4 (alpha, #835) counts every pixel, transparent ones in bin 0; channel 0 still skips them", () => {
        const gpu = createGPUContext()!
        // 4x4: 8 transparent, 4 at alpha 128, 4 opaque (gray, so luma is defined).
        const bytes = new Uint8Array(16 * 4)
        for (let i = 0; i < 16; i++) {
            const a = i < 8 ? 0 : i < 12 ? 128 : 255
            bytes.set([a === 0 ? 0 : 128, a === 0 ? 0 : 128, a === 0 ? 0 : 128, a], i * 4)
        }
        const texId = gpu.createTextureFromRGBA(bytes, 4, 4)
        const alpha = gpu.computeHistogram(texId, 4)
        const luma = gpu.computeHistogram(texId, 0)
        gpu.releaseTexture(texId)
        expect(alpha).toBeTruthy()
        expect(luma).toBeTruthy()
        if (!alpha || !luma) return
        expect(alpha[0]).toBe(8)
        expect(alpha[128]).toBe(4)
        expect(alpha[255]).toBe(4)
        expect(alpha.reduce((a, b) => a + b, 0)).toBe(16)
        expect(luma.reduce((a, b) => a + b, 0)).toBe(8)
    })
})

// 2. PRODUCTION wiring: the engine publishes the bins after settle
//
// The publish deliberately lives in NativePipelineEngine (batch settle
// callback), NOT in the levels JS executor: levels runs its NATIVE executor
// in production (ExecutorRegistry.cpp), so an executor-side compute never
// fires there. Found the hard way — the strip rendered empty with a wired
// Image while every executor-level unit test stayed green. This suite
// drives the REAL engine so the production path is what's pinned.

describeIf(isGPUAvailable(), "levels histogram: production pipeline wiring (#508)", () => {
    test("solidColor -> levels: fresh execute publishes the input's bins to instance state", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const solid = createGraphNode({ type: "solidColor", x: 0, y: 0, id: "s1" })
        solid.params = { color: "#808080", width: 8, height: 8 }
        const levels = createGraphNode({ type: "levels", x: 200, y: 0, id: "lv1" })
        engine.setGraph(
            [solid, levels] as Parameters<typeof engine.setGraph>[0],
            [{
                id: "w1",
                fromNodeId: "s1", fromPortId: "s1-out-image",
                toNodeId: "lv1", toPortId: "lv1-in-image",
            }],
        )
        await engine.execute()
        // The bins land on a later frame (#1308).
        await settle("lv1's input bins land", () => Array.isArray(engine.getNodeInstanceState<number[]>("lv1", "histogram")), { pump: "frames" })

        const bins = engine.getNodeInstanceState<number[]>("lv1", "histogram")
        expect(Array.isArray(bins)).toBe(true)
        if (!Array.isArray(bins)) return
        expect(bins.length).toBe(256)
        // Solid mid-gray: every pixel in the luma-128 bin, exact counts.
        expect(bins[128]).toBe(64)
        expect(bins.reduce((a, b) => a + b, 0)).toBe(64)
    })
})

// 3. Node-body strip

describe("levels histogram strip UI (#508)", () => {
    test("levels declares the capability and spawns taller than the strip-less shape", () => {
        const withStrip = calculateNodeMinSize("levels")
        // The capability adds the 56px well + 6px margin to the min height.
        expect(withStrip.height >= 56 + 6).toBe(true)
    })

    test("strip renders in the node body; plot appears when bins exist", async () => {
        const levels = createGraphNode({ type: "levels", x: 200, y: 100, id: "lv1" })
        const graph: Graph = { nodes: [levels], connections: [] }
        const bins = new Array<number>(256).fill(0)
        bins[10] = 500
        bins[200] = 120
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                getNodeInstanceState={(<T,>(nodeId: string, key: string) =>
                    (nodeId === "lv1" && key === "histogram" ? bins : undefined) as T | undefined)}
            />,
        )
        await settle("elementExists('histogram-strip-lv1')", () => elementExists("histogram-strip-lv1"))
        expect(elementExists("histogram-plot-lv1")).toBe(true)
    })

    test("no bins: the well renders empty (no plot path)", async () => {
        const levels = createGraphNode({ type: "levels", x: 200, y: 100, id: "lv2" })
        const graph: Graph = { nodes: [levels], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        await settle("elementExists('histogram-strip-lv2')", () => elementExists("histogram-strip-lv2"))
        expect(elementExists("histogram-plot-lv2")).toBe(false)
    })
})

// 4. Draggable handles

describe("levels histogram handles (#508)", () => {
    test("gamma <-> handle-fraction mapping round-trips and matches the formula", () => {
        // gamma handle marks the input mapping to 0.5 output: t = 0.5^gamma.
        expect(gammaToHandleFraction(1)).toBe(0.5)
        expect(Math.abs(gammaToHandleFraction(2) - 0.25) < 1e-9).toBe(true)
        expect(Math.abs(handleFractionToGamma(0.25) - 2) < 1e-9).toBe(true)
        for (const g of [0.1, 0.5, 1, 2.2, 7, 10]) {
            expect(Math.abs(handleFractionToGamma(gammaToHandleFraction(g)) - g) < 1e-6).toBe(true)
        }
        // Clamped to the levels param range.
        expect(handleFractionToGamma(0.0000001)).toBe(10)
    })

    function mountLevels(connections: Graph["connections"] = [], extraNodes: Graph["nodes"] = []) {
        const levels = createGraphNode({ type: "levels", x: 200, y: 100, id: "lv1" })
        const graph: Graph = { nodes: [levels, ...extraNodes], connections }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        return actions
    }

    function laneRect() {
        return getElement("histogram-lane-lv1")!.getScreenRect()
    }

    function finalChanges(actions: ActionLog<NodeGraphAction>, key: string) {
        return actions.ofType("paramChange").filter(a => a.paramKey === key && !a.interim)
    }

    test("dragging near the black handle writes inputBlack (interim stream + final)", async () => {
        const actions = mountLevels()
        await settle("elementExists('histogram-lane-lv1')", () => elementExists("histogram-lane-lv1"))
        expect(elementExists("histogram-handle-black-lv1")).toBe(true)
        const r = laneRect()
        // Start at 3% (black handle sits at 0), release at 25%.
        dragFromTo(r.x + r.width * 0.03, r.y + r.height / 2, r.x + r.width * 0.25, r.y + r.height / 2)
        const finals = finalChanges(actions, "inputBlack")
        expect(finals.length).toBe(1)
        expect(Math.abs((finals[0].value as number) - 0.25) <= 0.03).toBe(true)
        // The interim stream preceded the final commit.
        expect(actions.ofType("paramChange").some(a => a.paramKey === "inputBlack" && a.interim)).toBe(true)
    })

    test("dragging the mid handle to 25% sets gamma = 2 (brighter)", async () => {
        const actions = mountLevels()
        await settle("elementExists('histogram-lane-lv1')", () => elementExists("histogram-lane-lv1"))
        const r = laneRect()
        // Defaults black=0/white=1: gamma handle sits at 0.5. Drag to 0.25.
        dragFromTo(r.x + r.width * 0.5, r.y + r.height / 2, r.x + r.width * 0.25, r.y + r.height / 2)
        const finals = finalChanges(actions, "gamma")
        expect(finals.length).toBe(1)
        expect(Math.abs((finals[0].value as number) - 2) <= 0.15).toBe(true)
    })

    test("dragging near the white handle writes inputWhite and clamps above black", async () => {
        const actions = mountLevels()
        await settle("elementExists('histogram-lane-lv1')", () => elementExists("histogram-lane-lv1"))
        const r = laneRect()
        dragFromTo(r.x + r.width * 0.97, r.y + r.height / 2, r.x + r.width * 0.75, r.y + r.height / 2)
        const finals = finalChanges(actions, "inputWhite")
        expect(finals.length).toBe(1)
        expect(Math.abs((finals[0].value as number) - 0.75) <= 0.03).toBe(true)
    })

    test("aligned diamond ports spawn at their param rows (estimator knows the strip)", async () => {
        // User report: Levels' diamonds spawned a strip-height too high and
        // only snapped into place after a drag re-render. The pre-measurement
        // estimator (calculateParameterPortY) must account for the histogram
        // strip above the param rows.
        mountLevels()
        await settle("elementExists('port-lv1-lv1-in-param-inputBlack')", () => elementExists("port-lv1-lv1-in-param-inputBlack"))
        const port = getElement("port-lv1-lv1-in-param-inputBlack")!.getScreenRect()
        const row = getElement("param-track-lv1-inputBlack")!.getScreenRect()
        const portCy = port.y + port.height / 2
        const rowCy = row.y + row.height / 2
        // Same row, not one strip (62px) above it. Generous band: the port
        // centers on the full control row, the track is its bottom half.
        expect(Math.abs(portCy - rowCy) < 30).toBe(true)
    })

    test("a wired (non-curve) param renders its handle read-only", async () => {
        const math = createGraphNode({ type: "math", x: 20, y: 100, id: "m1" })
        const actions = mountLevels(
            [{
                id: "w1",
                fromNodeId: "m1", fromPortId: "m1-out-result",
                toNodeId: "lv1", toPortId: "lv1-in-param-inputBlack",
            }],
            [math],
        )
        await settle("elementExists('histogram-lane-lv1')", () => elementExists("histogram-lane-lv1"))
        const r = laneRect()
        dragFromTo(r.x + r.width * 0.03, r.y + r.height / 2, r.x + r.width * 0.25, r.y + r.height / 2)
        expect(finalChanges(actions, "inputBlack").length).toBe(0)
    })
})

// 4. A filter fed a video (#1060): no executor runs on the board, so no
// instance state; the strip plots the frame entering it at the preview's
// moment (usability pass item 13).

let fedPipe: UsePipelineResult | null = null
/** The board over a live pipeline, as fed-preview-position's rig. */
function FedBoardRig({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    fedPipe = pipe
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} playbackStore={pipe.playbackStore} getNodeInstanceState={pipe.getNodeInstanceState} />
        </ContextMenuProvider>
    )
}

describeIf(isGPUAvailable(), "levels histogram strip on a filter fed a video (#1060)", () => {
    test("a Levels fed a clip plots the frame entering it", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 60, params: { ...proxyNode(await redVideo()).params } }),
                createGraphNode({ type: "levels", id: "levels", x: 400, y: 60 }),
            ],
            connections: [{ id: "c1", fromNodeId: "proxy", fromPortId: "proxy-out-video", toNodeId: "levels", toPortId: "levels-in-image" }],
        }
        mountTestHarness(<FedBoardRig graph={graph} />)
        flushAll()
        await fedPipe!.execute()
        advanceFrames(2)
        // Liveness: the strip is in the body and the preview shows the clip's red frame.
        expect(elementExists("histogram-strip-levels")).toBe(true)
        await settle("the fed preview shows the red frame", () => {
            const px = previewPixel("levels")
            return !!px && px[0] > 120 && px[1] < 80
        }, { budgetMs: 10000, intervalMs: 16 })
        await settle("the strip plots the frame entering Levels", () => elementExists("histogram-plot-levels"), { budgetMs: 5000, intervalMs: 16 })
    })
})
