// A JavaScript node inside a Subgraph keeps its arm across a graph push
// (#894 sweep, item 8).
//
// An arm is a script's live setup: its closures, its onFrame and what it
// holds. useGraphPipelineSync prunes the arms of nodes that left the graph on
// every full push (open, undo/redo, navigation), and it named the live nodes
// by the level pushed only, so a script inside a Subgraph lost its arm on
// every undo at the root: its setup ran again, and a stateful script started
// over.
//
// Observed by value: the script's setup picks a random number once. With the
// arm kept, an upstream change after the push updates the inputs and keeps
// that number; a re-armed script picks a new one.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll } from "./framework"
import { pipelineSyncTestOptions, requestRunsInGraph } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { convertSelectionToSubgraph } from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { clearAllJavaScriptArms, hasActiveOnFrame } from "../src/nodes"
import { clearPendingTimelapses } from "../src/canvas"
import type { DocumentHandle } from "../src/document"

interface Api { sync: UseGraphPipelineSyncResult; pipe: UsePipelineResult; graphRef: { current: Graph } }

function Harness({ initialGraph, onReady, getDocumentGraph }: { initialGraph: Graph; onReady: (api: Api) => void; getDocumentGraph?: () => Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(initialGraph)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef, getDocumentGraph }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        requestRunsInGraph(initialGraph.nodes)
        sync.setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
        onReady({ sync, pipe, graphRef })
    })
    return <View testID="subgraph-javascript-arm-harness" style={{ width: 4, height: 4 }} />
}

function mount(graph: Graph, getDocumentGraph?: () => Graph): Api {
    let api: Api | null = null
    mountTestHarness(<Harness initialGraph={graph} onReady={(a) => { api = a }} getDocumentGraph={getDocumentGraph} />)
    flushAll()
    if (!api) throw new Error("harness")
    return api
}

/** num -> js (setup picks a random number once) -> out, as the pipeline e2e
 *  suite builds a wired script node: production-style prefixed port ids. */
function scriptChain(): Graph {
    const number = (id: string, value: number) => ({
        id, type: "number", x: 0, y: 0, label: id,
        inputs: [{ id: `${id}-in-value`, name: "Value", type: "number" }],
        outputs: [{ id: `${id}-out-value`, name: "Value", type: "number" }],
        params: { mode: "scalar", value, x: 0, y: 0, z: 0, w: 0 },
    }) as unknown as GraphNode
    const js = {
        id: "js", type: "javascript", x: 200, y: 0, label: "js",
        inputs: [{ id: "js-in-a", name: "a", type: "number" }],
        outputs: [{ id: "js-out-x", name: "x", type: "number" }],
        params: {
            code: "//@input float a = 0\n//@output float x\nx.value = Math.random()",
            _runNonce: 1,
            portManifest: [{ name: "a", type: "float", default: 0 }],
            outputManifest: [{ name: "x", type: "float" }],
        },
    } as unknown as GraphNode
    const num = number("num", 1)
    const out = { ...number("out", 0), x: 400 } as GraphNode
    return {
        nodes: [num, js, out],
        connections: [
            { id: "num->js", fromNodeId: "num", fromPortId: "num-out-value", toNodeId: "js", toPortId: "js-in-a" },
            { id: "js->out", fromNodeId: "js", fromPortId: "js-out-x", toNodeId: "out", toPortId: "out-in-value" },
        ],
    }
}

function outValue(pipe: UsePipelineResult): string {
    const o = pipe.engine.getNodeOutput("out", "out-value")
    return o?.type === "number" ? String(o.value) : "no value"
}

describe("a JavaScript node inside a Subgraph keeps its arm across a graph push", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
        clearAllJavaScriptArms()
    })

    for (const inside of [false, true]) {
        test(inside ? "inside a Subgraph: an undo at the root does not re-run its setup" : "control, on the board: an undo does not re-run its setup", async () => {
            let graph = scriptChain()
            if (inside) {
                const g = convertSelectionToSubgraph(graph, new Set(["js"]))
                if (!g) throw new Error("group")
                graph = g.graph
            }
            const { sync, pipe, graphRef } = mount(graph)
            await pipe.engine.execute()
            flushAll()
            const first = outValue(pipe)
            // Liveness: the script ran and its value reached the root.
            expect(first === "no value" || first === "0" ? `not run (${first})` : "ran").toBe("ran")

            // An undo at the root pushes the whole level again.
            sync.setPipelineGraph(toExecutableNodes(graphRef.current.nodes), graphRef.current.connections)
            // Then an upstream change: the script's inputs update.
            sync.handleAction({ type: "paramChange", nodeId: "num", paramKey: "value", value: 2, interim: false } as NodeGraphAction)
            await pipe.engine.execute()
            flushAll()
            expect("after the push " + outValue(pipe)).toBe("after the push " + first)
        })
    }

    /** One script with an onFrame, so its arm is observable (hasActiveOnFrame). */
    function onFrameBoard(): Graph {
        const g = scriptChain()
        const js = g.nodes.find(n => n.id === "js")!
        ;(js.params as { code: string }).code = "//@input float a = 0\n//@output float x\nx.value = 1\nonFrame(() => {})"
        return g
    }

    test("inside a Subgraph: a script on the level you left keeps its arm", async () => {
        const root = onFrameBoard()
        let document = root
        const { sync, pipe, graphRef } = mount(root, () => document)
        await pipe.engine.execute()
        flushAll()
        // Liveness: the script armed with its onFrame.
        expect(hasActiveOnFrame("js") ? "armed" : "not armed").toBe("armed")
        // Into a Subgraph: the level pushed is its inside; the document is the root.
        const inside: Graph = { nodes: [], connections: [] }
        graphRef.current = inside
        document = root
        sync.setPipelineGraph(toExecutableNodes(inside.nodes), inside.connections)
        expect(hasActiveOnFrame("js") ? "armed" : "pruned").toBe("armed")
    })

    test("another document: the arm goes, whatever the document graph says", async () => {
        const root = onFrameBoard()
        const { sync, pipe, graphRef } = mount(root, () => root)
        await pipe.engine.execute()
        flushAll()
        expect(hasActiveOnFrame("js") ? "armed" : "not armed").toBe("armed")
        // An open: the document epoch moves, then the new level is pushed.
        clearPendingTimelapses()
        const next: Graph = { nodes: [], connections: [] }
        graphRef.current = next
        sync.setPipelineGraph(toExecutableNodes([{ id: "other", type: "number", x: 0, y: 0, label: "n", inputs: [], outputs: [], params: { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 } } as unknown as GraphNode]), [])
        expect(hasActiveOnFrame("js") ? "kept" : "pruned").toBe("pruned")
    })
})
