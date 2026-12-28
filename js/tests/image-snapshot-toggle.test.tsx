// An Image node's kept picture after an A/B toggle upstream.
//
// An Image fed from upstream keeps that picture as its snapshot, for when the
// feed goes away (the wire is removed; a Subgraph's input proxy, which is an
// Image, is entered as a level of its own). The snapshot is written only when
// the Image's executor runs, and a cache hit runs nothing, so after an A/B
// toggle upstream (A runs, B runs, A hits) the snapshot is B's while the
// board shows A. Seen inside a Subgraph; the board has it too.
//
//   n1 Noise -> [S: Width] -> i1 Invert      (and n1 Noise -> im Image)
// Width records the width of each input it runs on and fails below 64 px.
// The root edits go in as the App sends them, one param at a time
// (updateNodeParams), and entering S is the App's useSubgraphNavigation with
// the App's seed (seedEnteredInputs).

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing } from "./framework"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { UsePipelineResult, PortOutput, ExecutionContext } from "../src/pipeline"
import { useSubgraphNavigation, seedEnteredInputs } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import type { GraphCommandBridge } from "../src/node-graph"
import { nodeRegistry } from "../src/nodes"
import { passThroughGPUHandle } from "../src/nodes/imageHandles"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

const WIDTH = "test:width-inside"
const widths: number[] = []

nodeRegistry.register({
    type: WIDTH,
    displayName: "Width",
    description: "Records its input's width; fails below 64 px",
    category: "FILTERS",
    ports: { inputs: [{ id: "in-image", name: "Input", type: "image" }], outputs: [{ id: "out-image", name: "Output", type: "image" }] },
    parameters: {},
    getDefaultParams: () => ({}),
    execute: async (_params: Record<string, never>, context: ExecutionContext): Promise<PortOutput[]> => {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image" || !input.handle.isGPU || !context.gpu) {
            return [{ portId: "out-image", output: { type: "error", message: "Missing image input" } }]
        }
        widths.push(input.handle.width)
        if (input.handle.width < 64) throw new Error(`Too narrow: ${input.handle.width}`)
        return [{ portId: "out-image", output: { type: "image", handle: passThroughGPUHandle("width-inside", input.handle, context.gpu) } }]
    },
} as never)

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

function board(): { graph: Graph; sub: string } {
    const n1 = createGraphNode({ type: "noise", id: "n1", x: 0, y: 0, params: { width: 128, height: 128 } })
    const w1 = createGraphNode({ type: WIDTH as never, id: "w1", x: 300, y: 0, label: "Width" })
    const i1 = createGraphNode({ type: "invert", id: "i1", x: 600, y: 0 })
    const grouped = convertSelectionToSubgraph({
        nodes: [n1, w1, i1],
        connections: [
            { id: generateConnectionId(), fromNodeId: "n1", fromPortId: portOf(n1, "out-image", true), toNodeId: "w1", toPortId: portOf(w1, "in-image", false) },
            { id: generateConnectionId(), fromNodeId: "w1", fromPortId: portOf(w1, "out-image", true), toNodeId: "i1", toPortId: portOf(i1, "in-image", false) },
        ],
    }, new Set(["w1"]))
    if (!grouped) throw new Error("group")
    return { graph: grouped.graph, sub: grouped.wrapperId }
}

const nav: { current: UseSubgraphNavigationResult | null } = { current: null }

interface Api { pipe: UsePipelineResult }
/** The engine, and the App's level navigation with the App's seed. */
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const graphRef = useRef<Graph>(graph)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    nav.current = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: useRef<GraphCommandBridge | null>(null), currentActionBarRef,
        setActionBarSeed: () => {}, isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard: () => {},
        setPipelineGraph: (n, c, opts) => pipe.setGraph(n, c, opts),
        setIsDirty: () => {},
        seedEnteredInside: (id, inside) => seedEnteredInputs(pipe.engine, id, inside),
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({ pipe })
    }, [])
    return null
}

async function mount(graph: Graph): Promise<UsePipelineResult> {
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    if (!api) throw new Error("harness")
    await (api as Api).pipe.engine.execute()
    return (api as Api).pipe
}

/** A root edit as the App sends one, then a pass. */
async function setNoiseWidth(pipe: UsePipelineResult, width: number): Promise<void> {
    pipe.updateNodeParams("n1", { width } as never)
    await pipe.engine.execute()
}

/** The App's enter into S, then a pass on the inside. */
async function enter(pipe: UsePipelineResult, sub: string): Promise<void> {
    nav.current!.enterSubgraph(sub)
    flushAll()
    await pipe.engine.execute()
}

/** Back to the root, then a pass there. */
async function leave(pipe: UsePipelineResult): Promise<void> {
    nav.current!.exitSubgraph(0)
    flushAll()
    await pipe.engine.execute()
}

describe("entering a Subgraph after an A/B toggle on the root", () => {
    test("the inside runs on the root's current input, not the last one it ran on", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, sub } = board()
        widths.length = 0
        const pipe = await mount(graph)
        // Liveness: the inside ran at 128.
        expect(widths.join(",")).toBe("128")
        await setNoiseWidth(pipe, 32)
        expect(pipe.engine.getState().errors.get(sub)?.includes("Too narrow") ? "S fails at 32" : "no error").toBe("S fails at 32")
        await setNoiseWidth(pipe, 128)
        expect(pipe.engine.getState().errors.get(sub) ?? "none").toBe("none")
        const before = widths.length
        await enter(pipe, sub)
        const inside = widths.slice(before)
        // The root's Noise is 128 again: the inside, run or served, is 128.
        expect(inside.every(w => w === 128) ? "128 inside" : `inside ran on ${inside.join(",")} (all runs: ${widths.join(",")})`).toBe("128 inside")
        expect(pipe.engine.getState().errors.get("w1") ?? "none").toBe("none")
    })

    // An entered proxy's key carries no input, so a second visit hits the
    // first visit's entry whatever the root feeds now, unless the seed makes
    // it run.
    test("a second visit, after the root changed, runs on the new input", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, sub } = board()
        widths.length = 0
        const pipe = await mount(graph)
        await enter(pipe, sub)
        await leave(pipe)
        // Liveness: the first visit ran on 128.
        expect(widths.length > 0 && widths.every(w => w === 128)).toBe(true)
        await setNoiseWidth(pipe, 96)
        const before = widths.length
        await enter(pipe, sub)
        const second = widths.slice(before)
        expect(second.length > 0 && second.every(w => w === 96) ? "96 inside" : `second visit ran on ${second.join(",") || "nothing"} (all runs: ${widths.join(",")})`).toBe("96 inside")
    })

    // Only an untouched bootstrap is replaced: what a person painted on the
    // entered input stays.
    test("paint on the entered input stays on a later visit", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, sub } = board()
        const pipe = await mount(graph)
        const proxy = (graph.nodes.find(n => n.id === sub)!.subgraph as { nodes: GraphNode[] }).nodes.find(n => n.type === "image")!
        const bottom = (proxy.params as { layers?: Array<{ id: string }> }).layers?.[0]?.id
        expect(bottom ? "layered" : "no layers").toBe("layered")
        await enter(pipe, sub)
        // A stroke, as the paint session registers it.
        const painted = magerie.gpu!.createBlankTexture(40, 40, 1, 0, 0, 1)
        pipe.engine.setNodeInstanceState(proxy.id, `paintCanvasTextureId:${bottom}`, painted)
        await leave(pipe)
        await setNoiseWidth(pipe, 96)
        await enter(pipe, sub)
        // Liveness: the seed ran (its mark is the new feed, kept as the picture).
        const kept = pipe.engine.getNodeInstanceState<string>(proxy.id, "snapshotTextureId")
        expect(kept ? magerie.gpu!.getTextureSize(kept)?.width : -1).toBe(96)
        expect(pipe.engine.getNodeInstanceState<string>(proxy.id, "enteredFeedTextureId") === kept ? "seeded" : "not seeded").toBe("seeded")
        expect(pipe.engine.getNodeInstanceState<string>(proxy.id, `paintCanvasTextureId:${bottom}`) === painted ? "paint kept" : "paint dropped").toBe("paint kept")
        pipe.engine.setNodeInstanceState(proxy.id, `paintCanvasTextureId:${bottom}`, undefined)
        magerie.gpu!.releaseTexture(painted)
    })
})

describe("an Image's kept picture after an A/B toggle upstream", () => {
    test("on the board, the picture kept when the wire goes is the one it showed", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const n1 = createGraphNode({ type: "noise", id: "n1", x: 0, y: 0, params: { width: 128, height: 128 } })
        const im = createGraphNode({ type: "image", id: "im", x: 300, y: 0 })
        const c = { id: generateConnectionId(), fromNodeId: "n1", fromPortId: portOf(n1, "out-image", true), toNodeId: "im", toPortId: portOf(im, "in-image", false) }
        const g: Graph = { nodes: [n1, im], connections: [c] }
        const pipe = await mount(g)
        const shown = () => { const o = pipe.engine.getNodeOutput("im", portOf(im, "out-image", true)); return o?.type === "image" ? o.handle.width : -1 }
        await setNoiseWidth(pipe, 32)
        // Liveness: the Image followed the narrowing.
        expect(shown()).toBe(32)
        await setNoiseWidth(pipe, 128)
        expect(shown()).toBe(128)
        pipe.setGraph(toExecutableNodes(g.nodes), [])
        await pipe.engine.execute()
        expect(shown()).toBe(128)
    })
})
