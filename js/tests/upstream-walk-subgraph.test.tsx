// Upstream walks go into Subgraphs (#870).
//
// Two questions about what feeds a node stopped at a Subgraph's edge: a
// script's //@duration inside one never reached the Image to Video it feeds,
// and a moving Subgraph dropped on a Timeline declared no length of its own
// (the wrapper counted as one time seed with none, so the clip ran to the end
// of the edit). Both now ask one walk (video/upstreamWalk) that continues
// inside a Subgraph from the exported node a wire reads, at any depth.
//
// Pinned, each beside the same chain flat as the control:
//   - on the board: the script-length chip on an Image to Video fed by a
//     Subgraph holding the script
//   - the Timeline drop: a looping Particles inside a Subgraph keeps its loop
//     length, two Subgraphs deep too
//   - the drop asks about the output dragged: a Subgraph's static output lands
//     as a still while its moving output renders

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getText, settle, wallSleep } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import { planTimelineDrop } from "../src/node-graph/videoNodeShared"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const wire = (from: GraphNode, fromSuffix: string, to: GraphNode, toSuffix: string) => ({
    id: generateConnectionId(), fromNodeId: from.id, fromPortId: portOf(from, fromSuffix, true), toNodeId: to.id, toPortId: portOf(to, toSuffix, false),
})
function group(graph: Graph, ids: string[]): { graph: Graph; wrapperId: string } {
    const r = convertSelectionToSubgraph(graph, new Set(ids))
    if (!r) throw new Error("group")
    return { graph: r.graph, wrapperId: r.wrapperId }
}

// The script-length chip

/** Script (4 s) > Renderer > Image to Video (3 s). */
function scriptChain(): Graph {
    const code = "//@output renderer2d out 64x48\n//@duration 4\nout.draw(() => {})"
    const js: GraphNode = {
        id: "js1", type: "javascript", x: 20, y: 80, width: 160, height: 160, label: "Script",
        inputs: [], outputs: [{ id: "js1-out-out", name: "out", type: "renderer2d" }],
        params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] },
    }
    const r2d = createGraphNode({ type: "renderer2d", id: "r2d", x: 220, y: 80 })
    const vr = createGraphNode({ type: "videoRender", id: "vr1", x: 520, y: 80, params: { durationSec: 3, fps: 30 } })
    return {
        nodes: [js, r2d, vr],
        connections: [
            { id: generateConnectionId(), fromNodeId: "js1", fromPortId: "js1-out-out", toNodeId: "r2d", toPortId: portOf(r2d, "in-renderer2d", false) },
            wire(r2d, "out-image", vr, "in-image"),
        ],
    }
}

async function scriptChip(graph: Graph): Promise<string | null> {
    mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
    // Liveness: the Image to Video is on the board.
    await settle("elementExists('video-render-button-vr1')", () => elementExists("video-render-button-vr1"), { budgetMs: 3000 })
    await settle("the duration chip", () => elementExists("video-render-duration-chip-label-vr1"), { budgetMs: 500 })
    return getText("video-render-duration-chip-label-vr1")
}

describe("upstream walks: a script's length inside a Subgraph", () => {
    test("control: the flat chain offers the script's 4 s", async () => {
        expect((await scriptChip(scriptChain()))?.includes("4")).toBe(true)
    })

    test("the same script inside a Subgraph offers its 4 s too", async () => {
        const { graph } = group(scriptChain(), ["js1", "r2d"])
        expect((await scriptChip(graph))?.includes("4")).toBe(true)
    })
})

// The Timeline drop's length

/** Particles looping every 3 s > Invert. */
function particlesChain(): Graph {
    const p = createGraphNode({ type: "particles", id: "p", x: 0, y: 0, params: { motion: "flow", loop: 3 } })
    const inv = createGraphNode({ type: "invert", id: "inv", x: 400, y: 0 })
    return { nodes: [p, inv], connections: [wire(p, "out-image", inv, "in-image")] }
}

/** The plan for dropping `nodeId`'s image output that feeds `toNodeId`. */
function dropOf(graph: Graph, nodeId: string, toNodeId: string) {
    const out = graph.connections.find(c => c.fromNodeId === nodeId && c.toNodeId === toNodeId)!
    return planTimelineDrop(nodeId, "image", graph.nodes, graph.connections, out.fromPortId)
}

describe("upstream walks: a moving Subgraph dropped on a Timeline", () => {
    test("control: flat looping Particles keep their 3 s loop", () => {
        const plan = dropOf(particlesChain(), "p", "inv")
        expect(plan?.kind).toBe("make")
        expect(plan?.kind === "make" && plan.durationSec === 3 && !plan.fillsComposition).toBe(true)
    })

    test("inside a Subgraph, and two deep, they keep it too", () => {
        const one = group(particlesChain(), ["p"])
        const p1 = dropOf(one.graph, one.wrapperId, "inv")
        expect(p1?.kind === "make" ? `${p1.durationSec}/${p1.fillsComposition}` : p1?.kind).toBe("3/false")
        const two = group(one.graph, [one.wrapperId])
        const p2 = dropOf(two.graph, two.wrapperId, "inv")
        expect(p2?.kind === "make" ? `${p2.durationSec}/${p2.fillsComposition}` : p2?.kind).toBe("3/false")
    })

    test("a Subgraph's static output lands as a still while its moving one renders", () => {
        const base = particlesChain()
        const noise = createGraphNode({ type: "noise", id: "n", x: 0, y: 300, params: { width: 32, height: 32 } })
        const inv2 = createGraphNode({ type: "invert", id: "inv2", x: 400, y: 300 })
        const both: Graph = { nodes: [...base.nodes, noise, inv2], connections: [...base.connections, wire(noise, "out-image", inv2, "in-image")] }
        const g = group(both, ["p", "n"])
        // Liveness: two outputs, one per picture.
        expect(g.graph.connections.filter(c => c.fromNodeId === g.wrapperId).length).toBe(2)
        expect(dropOf(g.graph, g.wrapperId, "inv")?.kind).toBe("make")
        expect(dropOf(g.graph, g.wrapperId, "inv2")?.kind).toBe("still")
    })
})
