// An Alt-drag instance of a Subgraph produces the same picture as its source
// (#877), and follows an edit to the source's inside (the Handbook: "edit the
// inside once and every copy follows").
//
// An instance carries no interior of its own: it points at its source
// (`instanceOf`), whose sidecar is the one interior both run. It produced
// nothing: the child-graph shadow linked only nodes that carry a sidecar.
// Pinned through the real engine, the real child-graph shadow and
// production's instance-state sync: Noise grouped into a Subgraph feeds
// Invert, an instance of that Subgraph feeds a second Invert, and both
// Inverts produce the same image, before and after the Noise inside changes.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing } from "./framework"
import { usePipeline, toExecutableNodes, isGPUAvailable, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

/** Noise grouped into Subgraph S > Invert "inv"; an instance of S > "inv2". */
function sourceAndInstance(): Graph {
    const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 0, params: { width: 32, height: 32, seed: 7 } })
    const inv = createGraphNode({ type: "invert", id: "inv", x: 300, y: 0 })
    const flat: Graph = {
        nodes: [noise, inv],
        connections: [{ id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "inv", toPortId: portOf(inv, "in-image", false) }],
    }
    const grouped = convertSelectionToSubgraph(flat, new Set(["noise"]))
    if (!grouped) throw new Error("group")
    const source = grouped.graph.nodes.find(n => n.id === grouped.wrapperId)!
    // As finishInstanceDrag makes it: the source's type and params, no
    // sidecar, pointing at the source.
    const instance = createGraphNode({ type: "subgraph", x: 0, y: 300, label: source.label, params: source.params ? { ...source.params } : undefined })
    instance.instanceOf = source.id
    const inv2 = createGraphNode({ type: "invert", id: "inv2", x: 300, y: 300 })
    const out = instance.outputs.find(p => p.type === "image")
    if (!out) throw new Error("instance has no image output")
    return {
        nodes: [...grouped.graph.nodes, instance, inv2],
        connections: [...grouped.graph.connections, { id: generateConnectionId(), fromNodeId: instance.id, fromPortId: out.id, toNodeId: "inv2", toPortId: portOf(inv2, "in-image", false) }],
    }
}

interface Api { engine: UsePipelineResult["engine"]; pipe: UsePipelineResult }
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        // Interiors run natively only through the child-graph shadow.
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        // As production does after every full setGraph: a source shares its
        // interior with its instances here.
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        onReady({ engine: pipe.engine, pipe })
    }, [])
    return null
}

describe("a Subgraph instance runs its source's interior", () => {
    test("the instance's picture is its source's, and follows an edit to the source's inside", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const graph = sourceAndInstance()
        let api: Api | null = null
        mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
        flushAll()
        await wallSleep(10)
        if (!api) throw new Error("harness")
        const { engine, pipe } = api as Api
        await engine.execute()
        const pixels = (id: string) => {
            const out = engine.getNodeOutput(id, "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) return null
            const data = magerie.gpu!.readbackTexture(out.handle.textureId)?.data
            return data ? Array.from(data) : null
        }
        const a = pixels("inv")
        const b = pixels("inv2")
        // Liveness: the source's chain produces a picture.
        expect(a !== null).toBe(true)
        expect(b === null ? "no picture from the instance" : "a picture").toBe("a picture")
        expect(JSON.stringify(b) === JSON.stringify(a) ? "the source's picture" : `a different picture (${b!.length} vs ${a!.length} bytes)`).toBe("the source's picture")

        // Edit the Noise inside the source, and push the graph as leaving a
        // Subgraph does (the whole graph, then the instance-state sync).
        let edited = 0
        const nodes = graph.nodes.map(n => {
            const sg = n.subgraph as { nodes: Array<{ type: string; params?: Record<string, unknown> }> } | undefined
            if (!sg || n.instanceOf) return n
            return {
                ...n, subgraph: {
                    ...sg, nodes: sg.nodes.map(i => {
                        if (i.type !== "noise") return i
                        edited++
                        return { ...i, params: { ...i.params, seed: 99 } }
                    }),
                },
            }
        })
        expect(edited).toBe(1)
        const exec = toExecutableNodes(nodes)
        pipe.setGraph(exec, graph.connections)
        syncInstanceSharedState(exec, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        await engine.execute()
        const a2 = pixels("inv")
        const b2 = pixels("inv2")
        // The source follows its own edit (the liveness of the claim below).
        expect(a2 === null ? "no picture after the edit" : JSON.stringify(a2) === JSON.stringify(a) ? "the source kept its old picture" : "the source changed").toBe("the source changed")
        expect(b2 !== null && JSON.stringify(b2) === JSON.stringify(a2) ? "follows" : "the instance kept the old inside").toBe("follows")
    })
})
