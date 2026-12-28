// State the board's pass reads, written for every level, not only the one
// shown (#894).
//
// An Image's layer filter reaches its executor through instance state
// (`filterGraph:<layer>`, `filterGraphId:<layer>`), and a Timeline's clip
// signal graphs through SIGNAL_GRAPHS_STATE_KEY. useGraphPipelineSync writes
// both on each graph push. If it writes them only for the level pushed, a
// Subgraph nobody entered since the open runs its inside without them: a
// filtered layer composites unfiltered, and a clip's signals do not drive.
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
import type { UseGraphPipelineSyncResult } from "../src/app"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode, NodeGraphAction, SubgraphInternalGraph } from "../src/node-graph"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { SIGNAL_GRAPHS_STATE_KEY } from "../src/video"
import { generateConnectionId } from "../src/document"
import type { DocumentHandle } from "../src/document"

interface Api { sync: UseGraphPipelineSyncResult; pipe: UsePipelineResult }

/** The production hook, as graph-pipeline-sync-actions.test.tsx mounts it. */
function Harness({ initialGraph, onReady }: { initialGraph: Graph; onReady: (api: Api) => void }) {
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
        onReady({ sync, pipe })
    })
    return <View testID="depth-mirror-harness" style={{ width: 4, height: 4 }} />
}

function mount(graph: Graph): Api {
    let api: Api | null = null
    mountTestHarness(<Harness initialGraph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    if (!api) throw new Error("harness")
    return api
}

const portOf = (n: GraphNode, id: string, out: boolean) =>
    (out ? n.outputs : n.inputs).find(p => p.id.endsWith(id))!.id

/** Wrap `ids` into a Subgraph, as Convert to Subgraph does. */
function group(graph: Graph, ids: string[]): { graph: Graph; wrapperId: string } {
    const g = convertSelectionToSubgraph(graph, new Set(ids))
    if (!g) throw new Error("group")
    return { graph: g.graph, wrapperId: g.wrapperId }
}

// A layer filter

/** image-in (exported) -> invert -> image-out (exported). */
function invertSidecar(): SubgraphInternalGraph {
    return {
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
}

/** imF (one white layer, inverted by flt) -> sink. Inverted white is black. */
function filteredChain(): Graph {
    const flt = {
        id: "flt", type: "subgraph", x: 0, y: 300,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: invertSidecar(),
    } as unknown as GraphNode
    const imF = createGraphNode({ type: "image", id: "imF", x: 0, y: 0, params: { canvasWidth: 64, canvasHeight: 64 } })
    const params = imF.params as { layers: Array<Record<string, unknown>> }
    params.layers[0].filterNodeId = "flt"
    const sink = createGraphNode({ type: "image", id: "sink", x: 400, y: 0 })
    return {
        nodes: [imF, flt, sink],
        connections: [{ id: generateConnectionId(), fromNodeId: "imF", fromPortId: portOf(imF, "out-image", true), toNodeId: "sink", toPortId: portOf(sink, "in-image", false) }],
    }
}

/** The sink's centre, 0..255 red. */
function sinkRed(pipe: UsePipelineResult): number {
    const out = pipe.engine.getNodeOutput("sink", "out-image")
    if (out?.type !== "image" || !out.handle.isGPU) return -1
    const rb = magerie.gpu!.readbackTexture(out.handle.textureId)
    if (!rb) return -2
    const p = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
    return rb.data[p]
}

describe("a layer filter inside a Subgraph nobody entered", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
    })

    for (const depth of [0, 1, 2]) {
        test(depth === 0 ? "control, on the board: the layer is filtered" : `${depth} Subgraph${depth > 1 ? "s" : ""} deep: the layer is filtered on the board's pass`, async () => {
            if (!isGPUAvailable()) return skip(missing("gpu"))
            let graph = filteredChain()
            let ids = ["imF", "flt"]
            for (let d = 0; d < depth; d++) {
                const g = group(graph, ids)
                graph = g.graph
                ids = [g.wrapperId]
            }
            const { pipe } = mount(graph)
            await pipe.engine.execute()
            flushAll()
            const red = sinkRed(pipe)
            // Liveness: the sink shows a picture.
            expect(red >= 0 ? "picture" : `no picture (${red})`).toBe("picture")
            expect(red < 40 ? "filtered (black)" : `unfiltered (red ${red})`).toBe("filtered (black)")
        })
    }
})

// A Timeline clip's signal graph

/** A Timeline whose clip is gated by a signal graph beside it. */
function gatedTimeline(): Graph {
    const preset = buildSpeechGateSubgraph(0, 400) as unknown as GraphNode
    const vt = createGraphNode({
        type: "videoTimeline", id: "vt1", x: 400, y: 0,
        params: {
            width: 64, height: 64, fps: 30,
            tracks: [{ clips: [{ id: "a1", sourceGuid: "gAudio", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, kind: "audio", signalGraph: { ref: preset.id } }] }],
        },
    })
    return { nodes: [preset, vt], connections: [] }
}

describe("a Timeline's clip signal graphs inside a Subgraph nobody entered", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
    })

    for (const depth of [0, 1]) {
        test(depth === 0 ? "control, on the board: the Timeline has its signal graph" : "inside a Subgraph: the Timeline has its signal graph", () => {
            let graph = gatedTimeline()
            const presetId = graph.nodes[0].id
            if (depth === 1) graph = group(graph, [presetId, "vt1"]).graph
            const { pipe } = mount(graph)
            const resolved = pipe.engine.getNodeInstanceState<Record<string, unknown>>("vt1", SIGNAL_GRAPHS_STATE_KEY) ?? {}
            expect(Object.keys(resolved).join(",") || "none").toBe(presetId)
        })
    }
})
