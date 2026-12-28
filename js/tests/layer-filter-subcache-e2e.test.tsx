// The layer filter sub-cache on the REAL native pipeline engine (#774).
//
// filter-subgraph-cache pins the key logic against a JSON-state mock; this
// runs the real thing: a NativePipelineEngine (instance state as JSON, parsed
// on every read), an Image node whose layer carries an invert filter mirrored
// into a native child GraphCore, executed again and again with nothing
// changed. Before #774's fix every one of those executes re-ran the filter
// and delivered a new filtered texture; now they hit and keep the texture,
// and a paintVersion bump still misses. Each half is timed and logged, so a
// run shows what the hit saves at this canvas size.

import React, { useEffect } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { createGraphNode, installChildGraphSyncProvider } from "../src/node-graph"
import type { GraphNode, SubgraphInternalGraph } from "../src/node-graph"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { mirrorLayerFilterGraphs } from "../src/app"

const FILTER_NODE_ID = "flt-774"
const CANVAS = 2048
const RUNS = 10

const sleep = async (ms: number): Promise<void> => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

function makeFilterNode(): GraphNode {
    const subgraph: SubgraphInternalGraph = {
        nodes: [
            { id: "f-in", type: "image", label: "in", params: {}, exported: true },
            { id: "f-inv", type: "invert", label: "invert", params: { channels: "rgb" } },
            { id: "f-out", type: "image", label: "out", params: {}, exported: true },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [
            { fromNodeId: "f-in", fromPortId: "out-image", toNodeId: "f-inv", toPortId: "in-image" },
            { fromNodeId: "f-inv", fromPortId: "out-image", toNodeId: "f-out", toPortId: "in-image" },
        ],
        layout: { "f-in": { x: 0, y: 0 }, "f-inv": { x: 200, y: 0 }, "f-out": { x: 400, y: 0 } },
    }
    return {
        id: FILTER_NODE_ID, type: "subgraph", x: 700, y: 50,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph,
    } as unknown as GraphNode
}

function PipeHost({ onReady }: { onReady: (pipe: UsePipelineResult) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    useEffect(() => { onReady(pipe) }, [])   // eslint-disable-line react-hooks/exhaustive-deps
    return <View testID="root" />
}

describe("layer filter sub-cache on the native pipeline engine (#774)", () => {
    test("an unchanged re-execute keeps the filtered texture; a paintVersion bump re-runs the filter", async () => {
        if (!magerie.graph || !magerie.pipeline || !magerie.gpu) throw new Error("native bindings not bound")
        let pipe: UsePipelineResult | null = null
        mountTestHarness(<PipeHost onReady={p => { pipe = p }} />)
        advanceFrames(2)
        if (!pipe) throw new Error("pipeline not ready")
        const p: UsePipelineResult = pipe

        const src = createGraphNode({ type: "image", id: "src774", x: 0, y: 0 })
        const params = src.params as { layers: Array<{ id: string; filterNodeId?: string }>; canvasWidth: number; canvasHeight: number }
        params.layers[0].filterNodeId = FILTER_NODE_ID
        params.canvasWidth = CANVAS
        params.canvasHeight = CANVAS
        const layerId = params.layers[0].id
        const flt = makeFilterNode()
        p.setGraph([{ ...src, params: src.params } as unknown as ExecutableNode], [])
        installChildGraphSyncProvider()
        syncGraphToNativeShadow({ nodes: [src, flt], connections: [] })
        mirrorLayerFilterGraphs(src.id, params.layers, id => (id === FILTER_NODE_ID ? flt : undefined),
            { get: p.getNodeInstanceState, set: p.setNodeInstanceState }, null)
        const white = magerie.gpu.createBlankTexture(CANVAS, CANVAS, 1, 1, 1, 1)
        p.setNodeInstanceState(src.id, `paintCanvasTextureId:${layerId}`, white)
        const filteredKey = `filteredTextureId:${layerId}`

        try {
            await p.execute()
            await sleep(40)
            const first = p.getNodeInstanceState<string>(src.id, filteredKey)
            // Liveness: the filter ran and delivered.
            expect(typeof first === "string" && first.length > 0 && magerie.gpu.hasTexture(first)).toBe(true)

            const hitMs: number[] = []
            const changedOn: number[] = []
            for (let i = 0; i < RUNS; i++) {
                p.engine.invalidateNodeOutput(src.id)
                const t0 = Date.now()
                await p.execute()
                hitMs.push(Date.now() - t0)
                if (p.getNodeInstanceState<string>(src.id, filteredKey) !== first) changedOn.push(i)
            }

            const missMs: number[] = []
            let last = first
            let missesDelivered = 0
            for (let i = 0; i < RUNS; i++) {
                p.updateNodeParams(src.id, { paintVersion: 1000 + i } as Record<string, unknown>)
                const t0 = Date.now()
                await p.execute()
                missMs.push(Date.now() - t0)
                const now = p.getNodeInstanceState<string>(src.id, filteredKey)
                if (now && now !== last) missesDelivered++
                last = now
            }
            const avg = (a: number[]) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(2)
            console.log(`[#774] ${CANVAS}x${CANVAS} invert filter, ${RUNS} executes each: unchanged ${avg(hitMs)} ms avg, paintVersion bumped ${avg(missMs)} ms avg`)

            expect(changedOn.length === 0 ? "every unchanged execute kept the filtered texture" : `the filter re-ran on unchanged executes ${changedOn.join(",")}`)
                .toBe("every unchanged execute kept the filtered texture")
            expect(missesDelivered).toBe(RUNS)
        } finally {
            magerie.gpu.releaseTexture(white)
        }
    })
})
