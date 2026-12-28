// An edit inside a Subgraph stales the bake it feeds (#867), and leaving one
// with no edit does not (#868).
//
// A bake's stale dot compares the live upstream signature against the one
// recorded at bake time. A Subgraph's interior is a sidecar, not a param, so a
// signature built on params alone never saw an edit inside one: the Image to
// Video kept showing its old video as up to date. Every graph hash now signs a
// node through nodeContentSignature (video/graphHash), which reaches into an
// interior at any depth.
//
// Pinned here:
//   - on the board, baked straight after grouping as a person would: leaving
//     the Subgraph with an edit inside (commitSubgraph, the write that leaving
//     one makes) shows the Image to Video's stale dot, beside the same edit
//     made flat as the control; leaving it with no edit shows none. Grouping
//     writes a port slot's keys in a different order than leaving does, so
//     before #868 that first no-edit exit showed a false dot, and the edit
//     test could pass on the reorder alone
//   - equal params sign equal whatever order their keys were written in
//   - a filter chain hash moves on an edit two Subgraphs deep
//   - a graph with no Subgraph hashes exactly as it did before, so a bake
//     saved earlier is not turned stale by this change

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, settle, wallSleep } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph, loadSubgraphInternalGraph, commitSubgraph } from "../src/node-graph"
import { computeUpstreamGraphHash, computeFilterChainHash } from "../src/video"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { signingPortId } from "../src/nodes"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const STALE_DOT = "video-render-stale-dot-vr1"
const RENDER_BUTTON = "video-render-button-vr1"

/** Noise > Image to Video, baked against the graph as it stands. `grouped`
 *  puts Noise inside a Subgraph first. */
function bakedBoard(grouped: boolean): { graph: Graph; noiseHolder: string } {
    const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 0, params: { width: 32, height: 32, seed: 1 } })
    const vr = createGraphNode({ type: "videoRender", id: "vr1", x: 500, y: 0 })
    let graph: Graph = {
        nodes: [noise, vr],
        connections: [{ id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "vr1", toPortId: portOf(vr, "in-image", false) }],
    }
    let noiseHolder = "noise"
    if (grouped) {
        const r = convertSelectionToSubgraph(graph, new Set(["noise"]))
        if (!r) throw new Error("group")
        noiseHolder = r.wrapperId
        graph = r.graph
    }
    const feed = graph.connections.find(c => c.toNodeId === "vr1")!
    const bakeGraphHash = computeUpstreamGraphHash("vr1", graph.nodes, graph.connections, signingPortId)
    graph = {
        ...graph,
        nodes: graph.nodes.map(n => n.id !== "vr1" ? n : {
            ...n,
            params: {
                ...n.params, durationSec: 3, fps: 30, bakeMatteRef: "",
                assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72,
                bakeDurationSec: 3, bakeFps: 30, bakeUpstreamId: feed.fromNodeId, bakeGraphHash, lastBakeAt: 1,
            },
        }),
    }
    return { graph, noiseHolder }
}

/** Noise's seed set to `seed`, flat or inside its Subgraph, the way leaving
 *  the Subgraph writes it back. The bake used seed 1. */
function withNoiseSeed(graph: Graph, noiseHolder: string, seed: number): Graph {
    if (noiseHolder === "noise") {
        return { ...graph, nodes: graph.nodes.map(n => n.id === "noise" ? { ...n, params: { ...n.params, seed } } : n) }
    }
    const wrapper = graph.nodes.find(n => n.id === noiseHolder)!
    const interior = loadSubgraphInternalGraph(wrapper)
    const edited: Graph = { ...interior, nodes: interior.nodes.map(n => n.type === "noise" ? { ...n, params: { ...n.params, seed } } : n) }
    return commitSubgraph(graph, noiseHolder, edited)
}

let setBoardGraph: ((g: Graph) => void) | null = null
function Host({ initial }: { initial: Graph }) {
    const [graph, setGraph] = useState(initial)
    setBoardGraph = setGraph
    return <ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>
}

/** Mounts the baked board, writes Noise's seed back. */
async function writeSeed(grouped: boolean, seed: number): Promise<void> {
    const { graph, noiseHolder } = bakedBoard(grouped)
    mountTestHarness(<Host initial={graph} />)
    await settle("elementExists(RENDER_BUTTON)", () => elementExists(RENDER_BUTTON), { budgetMs: 3000 })
    // Liveness: freshly baked, so no dot before the write.
    expect(elementExists(STALE_DOT)).toBe(false)
    const next = withNoiseSeed(graph, noiseHolder, seed)
    // Liveness: the write reached the board (a new graph object went in).
    expect(next !== graph).toBe(true)
    setBoardGraph!(next)
}

const DOT_MS = 1500

describe("bake stale dot: an edit inside a Subgraph", () => {
    test("control: the same edit made flat shows the stale dot", async () => {
        await writeSeed(false, 2)
        await settle("the stale dot", () => elementExists(STALE_DOT), { budgetMs: DOT_MS })
    })

    test("leaving a Subgraph with an edit inside shows the Image to Video's stale dot", async () => {
        await writeSeed(true, 2)
        await settle("the stale dot", () => elementExists(STALE_DOT), { budgetMs: DOT_MS })
    })

    test("leaving a Subgraph with no edit, the first time after grouping, shows no stale dot (#868)", async () => {
        // The seed written back is the baked one. Its pair above proves the
        // same write path does reach the dot.
        await writeSeed(true, 1)
        await wallSleep(DOT_MS)
        flushAll()
        expect(elementExists(STALE_DOT)).toBe(false)
    })
})

describe("bake signatures reach every interior", () => {
    /** A filter Subgraph whose interior holds another Subgraph with Noise. */
    function nestedFilter(seed: number) {
        return {
            id: "f1", type: "subgraph", params: {},
            subgraph: {
                nodes: [
                    { id: "in", type: "image", params: {}, exported: true },
                    { id: "inner", type: "subgraph", params: {}, subgraph: { nodes: [{ id: "n", type: "noise", params: { seed } }], connections: [] } },
                ],
                connections: [{ fromNodeId: "inner", fromPortId: "out-n", toNodeId: "in", toPortId: "in-image" }],
            },
        }
    }

    test("a filter chain hash moves on an edit two Subgraphs deep", () => {
        expect(computeFilterChainHash(["f1"], [nestedFilter(2)], signingPortId)).not.toBe(computeFilterChainHash(["f1"], [nestedFilter(1)], signingPortId))
    })

    test("equal params sign equal whatever order their keys were written in (#868)", () => {
        const conns = [{ fromNodeId: "w", fromPortId: "o", toNodeId: "vr", toPortId: "i" }]
        const signed = (slot: Record<string, unknown>) =>
            computeUpstreamGraphHash("vr", [{ id: "w", type: "subgraph", params: { portSlots: [slot] } }], conns, signingPortId)
        // The two orders grouping and leaving write.
        const grouped = signed({ nodeId: "x", label: "Out 1", type: "image", direction: "output" })
        expect(signed({ nodeId: "x", type: "image", direction: "output", label: "Out 1" })).toBe(grouped)
        // Liveness: a real change still moves it.
        expect(signed({ nodeId: "x", type: "image", direction: "output", label: "Out 2" })).not.toBe(grouped)
    })

    test("a graph with no Subgraph hashes as it did before (bakes saved earlier stay fresh)", () => {
        // Recorded on main 0abb8e7b4, before the shared signature.
        const nodes = [
            { id: "t", type: "time", params: { speed: 1 } },
            { id: "n", type: "noise", params: { seed: 7, scale: 4, _internal: 1 } },
            { id: "b", type: "blur", params: { radius: 3 } },
            { id: "vr", type: "videoRender", params: { durationSec: 3 } },
        ]
        const conns = [
            { fromNodeId: "t", fromPortId: "out-value", toNodeId: "n", toPortId: "in-offset-y" },
            { fromNodeId: "n", fromPortId: "out-image", toNodeId: "b", toPortId: "in-image" },
            { fromNodeId: "b", fromPortId: "out-image", toNodeId: "vr", toPortId: "in-image" },
        ]
        expect(computeUpstreamGraphHash("vr", nodes, conns, signingPortId)).toBe("9223d094")
        const filters = [
            { id: "f1", type: "subgraph", subgraph: { nodes: [{ id: "a", type: "image", params: {} }, { id: "c", type: "curve", params: { duration: 2 } }], connections: [{ fromNodeId: "a", fromPortId: "out-image", toNodeId: "c", toPortId: "in" }] } },
            { id: "f2", type: "addon:upscale", params: { factor: 2 } },
        ]
        expect(computeFilterChainHash(["f1", "f2"], filters, signingPortId)).toBe("2856b96")
    })
})
