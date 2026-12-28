// An Image instance inside a Subgraph nobody entered shows its source (#894
// sweep, item 7).
//
// On the board an instance gets its source's pixels through a pipeline-only
// wire (pipelineConnections: the source's out-image into the instance's
// in-image) and the source's paint keys (syncInstanceSharedState). Both were
// written for the level pushed only: the native push of a Subgraph's inside
// took its plain connections, so an instance in there composited its own
// blank canvas, white, at the root.
//
// Mounts the production hook (useGraphPipelineSync) and pushes the root as a
// document open does; nothing enters the Subgraph.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, skip, beforeEach, mountTestHarness, flushAll, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { generateConnectionId } from "../src/document"
import type { DocumentHandle } from "../src/document"

const SIZE = 64
// Channels 0..1 into the GPU, read back as bytes; no default is this colour.
const PAINT = [10, 200, 30]
const PAINT_RGB = PAINT.join(",")

function Harness({ initialGraph, onReady }: { initialGraph: Graph; onReady: (pipe: UsePipelineResult) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(initialGraph)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        // A document open: the root, pushed once.
        sync.setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
        onReady(pipe)
    })
    return <View testID="subgraph-image-instance-harness" style={{ width: 4, height: 4 }} />
}

function mount(graph: Graph): UsePipelineResult {
    let pipe: UsePipelineResult | null = null
    mountTestHarness(<Harness initialGraph={graph} onReady={(p) => { pipe = p }} />)
    flushAll()
    if (!pipe) throw new Error("harness")
    return pipe
}

const portOf = (n: GraphNode, id: string, out: boolean) =>
    (out ? n.outputs : n.inputs).find(p => p.id.endsWith(id))!.id

/** src (painted) -> inst (an instance of src) -> sink. */
function instanceChain(): { graph: Graph; layer: string } {
    const src = createGraphNode({ type: "image", id: "src", x: 0, y: 0, params: { canvasWidth: SIZE, canvasHeight: SIZE } })
    const inst = createGraphNode({ type: "image", id: "inst", x: 200, y: 0, params: { canvasWidth: SIZE, canvasHeight: SIZE } })
    inst.instanceOf = "src"
    const sink = createGraphNode({ type: "image", id: "sink", x: 400, y: 0 })
    const layer = (src.params as { layers: Array<{ id: string }> }).layers[0].id
    return {
        layer,
        graph: {
            nodes: [src, inst, sink],
            connections: [{ id: generateConnectionId(), fromNodeId: "inst", fromPortId: portOf(inst, "out-image", true), toNodeId: "sink", toPortId: portOf(sink, "in-image", false) }],
        },
    }
}

function rgbOf(out: ReturnType<UsePipelineResult["engine"]["getNodeOutput"]>): string {
    if (out?.type !== "image" || !out.handle.isGPU) return "no picture"
    const rb = magerie.gpu!.readbackTexture(out.handle.textureId)
    if (!rb) return "no readback"
    const p = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
    return `${rb.data[p]},${rb.data[p + 1]},${rb.data[p + 2]}`
}

describe("an Image instance inside a Subgraph nobody entered", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
    })

    for (const depth of [0, 1, 2]) {
        test(depth === 0 ? "control, on the board: the instance shows its source" : `${depth} Subgraph${depth > 1 ? "s" : ""} deep: the instance shows its source on the board's pass`, async () => {
            if (!isGPUAvailable()) return skip(missing("gpu"))
            const { graph: chain, layer } = instanceChain()
            let graph = chain
            let ids = ["src", "inst"]
            const path: string[] = []
            for (let d = 0; d < depth; d++) {
                const g = convertSelectionToSubgraph(graph, new Set(ids))
                if (!g) throw new Error("group")
                graph = g.graph
                ids = [g.wrapperId]
                path.unshift(g.wrapperId)
            }
            const pipe = mount(graph)
            // The source's paint, as a stroke leaves it: instance state by bare id.
            pipe.setNodeInstanceState("src", `paintCanvasTextureId:${layer}`,
                magerie.gpu!.createBlankTexture(SIZE, SIZE, PAINT[0] / 255, PAINT[1] / 255, PAINT[2] / 255, 1))
            // The first pass: everything runs fresh.
            await pipe.engine.execute()
            flushAll()
            // Liveness: the source itself, where it sits, shows the paint.
            const source = depth === 0 ? pipe.engine.getNodeOutput("src", "out-image") : pipe.engine.getInteriorOutput(path, "src", "out-image")
            expect("source " + rgbOf(source)).toBe("source " + PAINT_RGB)
            expect("sink " + rgbOf(pipe.engine.getNodeOutput("sink", "out-image"))).toBe("sink " + PAINT_RGB)
        })
    }
})
