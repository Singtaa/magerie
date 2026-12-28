// Graph-push cost on a deep document: one full push through the App's own
// useGraphPipelineSync (setPipelineGraph), as an open, a level swap or an
// undo of a whole-graph step does. Includes the native setGraph, the
// child-graph shadow, the instance-state syncs and the per-node mirrors:
// since #894 those mirrors walk every Subgraph inside too, and this row is
// what says whether that walk costs an edit anything.
//
// The document: 31 levels, four Subgraphs deep (two per level), each level
// four Images (two with a filtered layer), their filter, and two Blurs. Built
// with Convert to Subgraph, so each inside is stored as the App stores it.

import React, { useEffect, useRef } from "react"
import { bench, benchSuite } from "./runner"
import { mountTestHarness, flushAll } from "../framework/utils"
import { pipelineSyncTestOptions } from "../test-helpers/pipelineSync"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes } from "../../src/pipeline"
import { useGraphPipelineSync } from "../../src/app"
import type { UseGraphPipelineSyncResult } from "../../src/app"
import { createGraphNode, convertSelectionToSubgraph } from "../../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction, SubgraphInternalGraph } from "../../src/node-graph"
import type { DocumentHandle } from "../../src/document"
import "../../src/nodes"

const DEPTH = 4
let seq = 0

function invertSidecar(): SubgraphInternalGraph {
    return {
        nodes: [
            { id: `f-in-${++seq}`, type: "image", label: "in", params: {}, exported: true },
            { id: `f-inv-${seq}`, type: "invert", label: "invert", params: { channels: "rgb" } },
            { id: `f-out-${seq}`, type: "image", label: "out", params: {}, exported: true },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [
            { fromNodeId: `f-in-${seq}`, fromPortId: "out-image", toNodeId: `f-inv-${seq}`, toPortId: "in-image" },
            { fromNodeId: `f-inv-${seq}`, fromPortId: "out-image", toNodeId: `f-out-${seq}`, toPortId: "in-image" },
        ],
        layout: {},
    }
}

/** One level's nodes; below DEPTH 0 each level holds two Subgraphs more. */
function level(depth: number): GraphNode[] {
    const id = (k: string) => `${k}-${++seq}`
    const flt = {
        id: id("flt"), type: "subgraph", x: 0, y: 600,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: invertSidecar(),
    } as unknown as GraphNode
    const nodes: GraphNode[] = [flt]
    for (let i = 0; i < 4; i++) {
        const img = createGraphNode({ type: "image", id: id("img"), x: i * 300, y: 0, params: { canvasWidth: 64, canvasHeight: 64 } })
        if (i < 2) (img.params as { layers: Array<Record<string, unknown>> }).layers[0].filterNodeId = flt.id
        nodes.push(img)
    }
    for (let i = 0; i < 2; i++) nodes.push(createGraphNode({ type: "blur", id: id("blur"), x: i * 300, y: 300 }))
    if (depth > 0) {
        for (let i = 0; i < 2; i++) {
            const inner = level(depth - 1)
            const g = convertSelectionToSubgraph({ nodes: inner, connections: [] }, new Set(inner.map(n => n.id)))
            if (!g) throw new Error("group")
            nodes.push(g.graph.nodes.find(n => n.id === g.wrapperId)!)
        }
    }
    return nodes
}

let push: (() => void) | null = null

function Harness({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(graph)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync: UseGraphPipelineSyncResult = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    const syncRef = useRef(sync)
    syncRef.current = sync
    useEffect(() => {
        const nodes = toExecutableNodes(graph.nodes)
        push = () => syncRef.current.setPipelineGraph(nodes, graph.connections)
    }, [])
    return <View style={{ width: 4, height: 4 }} />
}

benchSuite("graph-push", () => {
    bench(`deep ${DEPTH} (31 levels)`, () => { push!() }, {
        setup: () => {
            seq = 0
            mountTestHarness(<Harness graph={{ nodes: level(DEPTH), connections: [] }} />)
            flushAll()
            push!()
        },
        warmup: 2,
        iterations: 10,
    })
})
