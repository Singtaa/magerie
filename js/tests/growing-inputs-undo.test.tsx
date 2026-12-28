// Growing inputs (capabilities.growingInputs: the Scene's Objects, the
// Skeleton's Meshes, an Effect's Textures and Frames) keep one spare input past the highest wired one. The
// count is derived from the wires, so it lives in the wire's own step: undo
// and redo bring back the wire and the count together.
//
// The fault this pins, seen on main 64d3b1df1 (this file against main's
// js/src: redo gave {count: undefined, wired: [1]}): the app wrote the count
// quietly AFTER the wire had made its undo entry (useGraphPipelineSync's
// syncGrowingInputs, now gone), and the entry restores its own
// after-snapshot, so a redo brought the wire back with the old count. A
// script or an agent may wire past the spare (port review c56d3d51), and
// there the old count would hide the wired input. The reducer now keeps the
// count (applyGraphAction), so the app writes none of its own.
//
// The board path is the production pair: useGraphActions (history) then the
// real useGraphPipelineSync, as GraphContentArea dispatches. The agent path is
// graph_action through the MCP context over that same pair.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, skip, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes, NativePipelineEngine } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import { createGraphNode, useGraphActions, applyGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import type { Connection } from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import type { DocumentHandle } from "../src/document"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { planGraphVerb } from "../src/mcp/graphVerbs"

interface Board {
    dispatch: (action: NodeGraphAction) => void
    undo: () => void
    redo: () => void
    graph: () => Graph
    /** Every action the app itself dispatched (its syncs), in order. */
    appDispatched: NodeGraphAction[]
}

const pipes = new Set<UsePipelineResult>()

function BoardHarness({ initialGraph, onReady }: { initialGraph: Graph; onReady: (b: Board) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    pipes.add(pipe)
    const graphRef = useRef<Graph>(initialGraph)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const appDispatched = useRef<NodeGraphAction[]>([]).current
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({
        graphRef, pipe, dispatchGraphActionRef, docHandleRef,
        // Nothing here needs a run, and a Scene's run reaches native scenes.
        execute: async () => {},
    }))
    const history = useGraphActions(initialGraph, {
        onActionApplied: (_action, newGraph) => { graphRef.current = newGraph },
    })
    // GraphContentArea's order: history first, then the pipeline sync.
    const apply = (action: NodeGraphAction) => {
        history.handleAction(action)
        sync.handleAction(action)
    }
    // What the app's own syncs send comes back through the same door.
    dispatchGraphActionRef.current = (action) => { appDispatched.push(action); apply(action) }
    const ready = useRef(false)
    useEffect(() => {
        if (ready.current) return
        ready.current = true
        sync.setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
        // An undo resets the app's graph (App.tsx handleGraphReset).
        const reset = () => { graphRef.current = history.getGraph() }
        onReady({
            dispatch: apply,
            undo: () => { history.undo(); reset() },
            redo: () => { history.redo(); reset() },
            graph: () => history.getGraph(),
            appDispatched,
        })
    })
    return <View testID="growing-inputs-harness" style={{ width: 4, height: 4 }} />
}

/** The app's grow sync runs a microtask after the action lands. */
async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        await Promise.resolve()
        flushAll()
    }
}

function mountBoard(graph: Graph): Board {
    let board: Board | undefined
    mountTestHarness(<BoardHarness initialGraph={graph} onReady={b => { board = b }} />)
    flushAll()
    if (!board) throw new Error("harness not ready")
    return board
}

function sources(n: number, type: string): GraphNode[] {
    return Array.from({ length: n }, (_, i) => createGraphNode({ type: type as GraphNode["type"], id: `m${i + 1}`, x: 0, y: i * 300 }))
}

function sceneBoard(): Graph {
    return { nodes: [...sources(4, "mesh"), createGraphNode({ type: "scene", id: "s", x: 600, y: 0 })], connections: [] }
}

function skeletonBoard(): Graph {
    return { nodes: [...sources(4, "mesh"), createGraphNode({ type: "skeleton", id: "s", x: 600, y: 0 })], connections: [] }
}

/** Each node whose inputs grow as they are wired (port review B6 added the
 *  last three): its count param, its inputs in order, how many show from the
 *  start, and an input id past its most. */
interface Kind {
    kind: string
    type: string
    source: string
    out: string
    param: string
    ids: string[]
    always: number
    beyond: string
}

const numbered = (prefix: string, max: number) => Array.from({ length: max }, (_, i) => `${prefix}${i + 1}`)

const KINDS: Kind[] = [
    { kind: "Scene", type: "scene", source: "mesh", out: "out-mesh", param: "objects", ids: numbered("in-object-", 16), always: 1, beyond: "in-object-17" },
    { kind: "Skeleton", type: "skeleton", source: "mesh", out: "out-mesh", param: "meshes", ids: numbered("in-mesh-", 16), always: 1, beyond: "in-mesh-17" },
    { kind: "Multi-Blend", type: "multiBlend", source: "noise", out: "out-image", param: "layerCount", ids: numbered("in-layer", 8), always: 2, beyond: "in-layer9" },
    { kind: "Switch", type: "switch", source: "noise", out: "out-image", param: "inputCount", ids: ["in-a", "in-b", "in-c", "in-d"], always: 2, beyond: "in-e" },
    // The Effect's two families, each its own count (a list of specs).
    { kind: "Effect Textures", type: "effect", source: "noise", out: "out-image", param: "textures", ids: numbered("in-texture-", 8), always: 1, beyond: "in-texture-9" },
    { kind: "Effect Frames", type: "effect", source: "flipbook", out: "out-frames", param: "frames", ids: numbered("in-frames-", 4), always: 1, beyond: "in-frames-5" },
]

function board(k: Kind): Graph {
    return { nodes: [...sources(4, k.source), createGraphNode({ type: k.type as GraphNode["type"], id: "s", x: 600, y: 0 })], connections: [] }
}

function wire(k: Kind, from: string, n: number): Connection {
    return { id: `w-${from}-${n}`, fromNodeId: from, fromPortId: `${from}-${k.out}`, toNodeId: "s", toPortId: `s-${k.ids[n - 1]}` }
}

/** The count stored for inputs wired up to `highest`: one spare past it, at
 *  least `always`, at most the most, absent at `always`. */
function count(k: Kind, highest: number): number | undefined {
    const want = Math.min(Math.max(highest + 1, k.always), k.ids.length)
    return want > k.always ? want : undefined
}

/** The count and the inputs wired, as the board holds them. */
function state(g: Graph, k: Kind): { count: unknown; wired: number[] } {
    const s = g.nodes.find(n => n.id === "s")!
    // Its growing inputs only.
    const wired = g.connections.filter(c => c.toNodeId === "s").map(c => k.ids.indexOf(c.toPortId.replace(/^s-/, "")) + 1).filter(n => n > 0).sort((a, b) => a - b)
    return { count: (s.params as Record<string, unknown> | undefined)?.[k.param], wired }
}

describe("growing inputs: the count is in the wire's undo step (board)", () => {
    beforeEach(() => { _resetRootGraphHandleForTests() })
    afterEach(() => { for (const p of pipes) p.dispose(); pipes.clear() })

    for (const k of KINDS) {
        // The last input shown from the start: wiring it shows a spare.
        const a = k.always

        test(`${k.kind}: wire the last shown input, undo, redo: the count comes back with the wire`, async () => {
            const b = mountBoard(board(k))
            b.dispatch({ type: "addConnection", connection: wire(k, "m1", a) })
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: a + 1, wired: [a] })
            b.undo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: undefined, wired: [] })
            b.redo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: a + 1, wired: [a] })
        })

        test(`${k.kind}: unwire a middle input: the count holds; undo and redo`, async () => {
            const b = mountBoard(board(k))
            for (const n of [a, a + 1, a + 2]) b.dispatch({ type: "addConnection", connection: wire(k, `m${n}`, n) })
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 2), wired: [a, a + 1, a + 2] })
            b.dispatch({ type: "removeConnections", connectionIds: [wire(k, `m${a + 1}`, a + 1).id] })
            await settle()
            // The gap stays: the input past it is still wired, so the spare shows.
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 2), wired: [a, a + 2] })
            b.dispatch({ type: "removeConnections", connectionIds: [wire(k, `m${a + 2}`, a + 2).id] })
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a), wired: [a] })
            b.undo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 2), wired: [a, a + 2] })
            b.undo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 2), wired: [a, a + 1, a + 2] })
            b.redo()
            b.redo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a), wired: [a] })
        })

        test(`${k.kind}: replace the wire on the highest input: the count holds; undo and redo`, async () => {
            const b = mountBoard(board(k))
            for (const n of [a, a + 1]) b.dispatch({ type: "addConnection", connection: wire(k, `m${n}`, n) })
            await settle()
            b.dispatch({ type: "replaceConnection", removeConnectionId: wire(k, `m${a + 1}`, a + 1).id, connection: wire(k, "m4", a + 1) })
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 1), wired: [a, a + 1] })
            b.undo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 1), wired: [a, a + 1] })
            b.redo()
            await settle()
            const g = b.graph()
            expect([state(g, k).count, g.connections.find(c => c.toPortId === `s-${k.ids[a]}`)?.fromNodeId]).toEqual([count(k, a + 1), "m4"])
        })

        test(`${k.kind}: the app writes no count of its own (the reducer's is the only one)`, async () => {
            const b = mountBoard(board(k))
            for (const n of [a, a + 1, a + 2]) b.dispatch({ type: "addConnection", connection: wire(k, `m${n}`, n) })
            b.dispatch({ type: "removeConnections", connectionIds: [wire(k, `m${a + 2}`, a + 2).id] })
            await settle()
            // Liveness: the board did change the count.
            expect(state(b.graph(), k)).toEqual({ count: count(k, a + 1), wired: [a, a + 1] })
            expect(b.appDispatched.filter(x => x.type === "paramChange" && x.paramKey === k.param)).toEqual([])
        })

        test(`${k.kind}: a write to the count takes what the wires ask for, so no wired input hides`, async () => {
            const b = mountBoard(board(k))
            const top = Math.min(5, k.ids.length)
            b.dispatch({ type: "addConnection", connection: wire(k, "m1", top) })
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, top), wired: [top] })
            // An older script's dropdown value, a string, and a number below the wired input.
            for (const value of ["2", 1, String(k.ids.length), undefined]) {
                b.dispatch({ type: "paramChange", nodeId: "s", paramKey: k.param, value, interim: false })
                await settle()
                expect(state(b.graph(), k)).toEqual({ count: count(k, top), wired: [top] })
            }
        })
    }

    test("Effect: its two families grow apart, each count in its own wire's step", async () => {
        const [tex, frames] = KINDS.filter(k => k.type === "effect")
        const g: Graph = { nodes: [...board(tex!).nodes, createGraphNode({ type: "flipbook", id: "f1", x: 0, y: 1400 })], connections: [] }
        const b = mountBoard(g)
        b.dispatch({ type: "addConnection", connection: wire(tex!, "m1", 3) })
        await settle()
        expect([state(b.graph(), tex!), state(b.graph(), frames!)]).toEqual([{ count: 4, wired: [3] }, { count: undefined, wired: [] }])
        b.dispatch({ type: "addConnection", connection: wire(frames!, "f1", 2) })
        await settle()
        expect([state(b.graph(), tex!), state(b.graph(), frames!)]).toEqual([{ count: 4, wired: [3] }, { count: 3, wired: [2] }])
        b.undo()
        await settle()
        expect([state(b.graph(), tex!), state(b.graph(), frames!)]).toEqual([{ count: 4, wired: [3] }, { count: undefined, wired: [] }])
        b.redo()
        await settle()
        // A write to one count leaves the other alone, and takes the wires' value.
        b.dispatch({ type: "paramChange", nodeId: "s", paramKey: "frames", value: 1, interim: false })
        await settle()
        expect([state(b.graph(), tex!), state(b.graph(), frames!)]).toEqual([{ count: 4, wired: [3] }, { count: 3, wired: [2] }])
    })
})

// The agent path: graph_action over the same production pair.

function mcpOver(b: Board) {
    const refs: MCPAppRefs = {
        getGraph: () => b.graph(),
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (x) => b.dispatch(x),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => b.undo(),
        redo: () => b.redo(),
        getCanUndo: () => true,
        getCanRedo: () => true,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    return (actions: unknown[]) => {
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: { actions } },
        } as JSONRPCRequest) as JSONRPCResponse
        return (res.result as { structuredContent: { results: Array<{ success: boolean; error?: string; warnings?: string[] }> } }).structuredContent.results
    }
}

describe("growing inputs: a script or an agent wires past the spare (MCP)", () => {
    beforeEach(() => { _resetRootGraphHandleForTests() })
    afterEach(() => { for (const p of pipes) p.dispose(); pipes.clear() })

    for (const k of KINDS) {
        // Input 5, or the last when there are fewer: hidden on a fresh node.
        const top = Math.min(5, k.ids.length)

        test(`${k.kind}: one wire into hidden input ${k.ids[top - 1]} grows the count to ${count(k, top)}; undo and redo`, async () => {
            const b = mountBoard(board(k))
            const rows = mcpOver(b)([{ action: "addConnection", fromNode: "m1", fromPort: k.out, toNode: "s", toPort: k.ids[top - 1] }])
            await settle()
            expect(rows.map(r => [r.success, r.error])).toEqual([[true, undefined]])
            expect(state(b.graph(), k)).toEqual({ count: count(k, top), wired: [top] })
            b.undo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: undefined, wired: [] })
            b.redo()
            await settle()
            expect(state(b.graph(), k)).toEqual({ count: count(k, top), wired: [top] })
        })

        test(`${k.kind}: past the most inputs (${k.beyond}) the wire is refused in words`, async () => {
            const b = mountBoard(board(k))
            const rows = mcpOver(b)([{ action: "addConnection", fromNode: "m1", fromPort: k.out, toNode: "s", toPort: k.beyond }])
            expect(rows.map(r => r.success)).toEqual([false])
            expect(rows[0].error).toContain(`takes ${k.ids.length} of these inputs at most, ${k.ids[0]} to ${k.ids[k.ids.length - 1]}, and has no "${k.beyond}"`)
            expect(state(b.graph(), k)).toEqual({ count: undefined, wired: [] })
        })

        test(`${k.kind}: setParams on the count is ignored, says so, and the rest of the write lands`, async () => {
            const b = mountBoard(board(k))
            const act = mcpOver(b)
            act([{ action: "addConnection", fromNode: "m1", fromPort: k.out, toNode: "s", toPort: k.ids[top - 1] }])
            await settle()
            const rows = act([
                { action: "setParams", nodeId: "s", params: { [k.param]: "2" } },
                { action: "setParams", nodeId: "s", params: { [k.param]: 1, probe: 7 } },
            ])
            await settle()
            expect(rows.map(r => r.success)).toEqual([true, true])
            for (const r of rows) expect((r.warnings ?? []).join(" ")).toContain(`"${k.param}" is set from the wires`)
            const s = b.graph().nodes.find(n => n.id === "s")!
            expect([state(b.graph(), k), (s.params as Record<string, unknown>).probe]).toEqual([{ count: count(k, top), wired: [top] }, 7])
        })

        test(`${k.kind}: a stored interior gets the same count through the reducer`, () => {
            const g = board(k)
            const plan = planGraphVerb(g, { action: "addConnection", fromNode: "m2", fromPort: k.out, toNode: "s", toPort: k.ids[top - 1] }, { connectionId: () => "w" })
            if (!plan.ok) throw new Error(plan.error)
            const after = plan.actions.reduce(applyGraphAction, g)
            expect(state(after, k)).toEqual({ count: count(k, top), wired: [top] })
        })

        test(`${k.kind}: an added node's count follows its wires, whatever it carries`, () => {
            const g: Graph = { nodes: sources(1, k.source), connections: [] }
            const node = createGraphNode({ type: k.type as GraphNode["type"], id: "s", x: 600, y: 0 })
            const after = applyGraphAction(g, { type: "addNode", node: { ...node, params: { ...node.params, [k.param]: String(k.ids.length) } } })
            expect(state(after, k)).toEqual({ count: undefined, wired: [] })
        })
    }
})

// A script's one wire into a hidden layer (port review B6) blends there
// as the same image wired into the first spare does: the executor stacks the
// wired layers in order, whatever their numbers. (Composite ran this on its
// native executor; it was folded into Multi-Blend, which runs its JS one.)
describe("growing inputs: a hidden input a script wired draws as a shown one", () => {
    beforeEach(() => { _resetRootGraphHandleForTests() })
    afterEach(() => { for (const p of pipes) p.dispose(); pipes.clear() })

    async function blended(g: Graph): Promise<string> {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setGraph(toExecutableNodes(g.nodes), g.connections)
            await engine.execute()
            const out = engine.getNodeOutput("s", "out-image")
            if (out?.type !== "image") throw new Error(`multiBlend output is ${out?.type ?? "null"}`)
            const tex = magerie.gpu!.readbackTexture((out.handle as { textureId: string }).textureId) as { width: number; height: number; data: Uint8Array } | null
            if (!tex) throw new Error("no readback")
            let h = 0x811c9dc5
            for (let i = 0; i < tex.data.length; i++) { h ^= tex.data[i]; h = Math.imul(h, 0x01000193) }
            return `${tex.width}x${tex.height}:${h >>> 0}`
        } finally {
            engine.dispose()
        }
    }

    test("Multi-Blend: base + a gradient into hidden Layer 4 equals the gradient in Layer 2", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const k = KINDS.find(x => x.kind === "Multi-Blend")!
        const start = (): Graph => ({
            nodes: [
                createGraphNode({ type: "noise", id: "m1", x: 0, y: 0 }),
                createGraphNode({ type: "gradient", id: "g", x: 0, y: 300 }),
                createGraphNode({ type: "multiBlend", id: "s", x: 600, y: 0 }),
            ],
            connections: [],
        })
        const wired = async (layer: string): Promise<Graph> => {
            const b = mountBoard(start())
            const rows = mcpOver(b)([
                { action: "addConnection", fromNode: "m1", fromPort: "out-image", toNode: "s", toPort: "in-layer1" },
                { action: "addConnection", fromNode: "g", fromPort: "out-image", toNode: "s", toPort: layer },
            ])
            await settle()
            expect(rows.map(r => [r.success, r.error])).toEqual([[true, undefined], [true, undefined]])
            return b.graph()
        }
        const viaHidden = await wired("in-layer4")
        // Liveness: the wire went into the input a fresh Multi-Blend hides, and the count grew.
        expect(state(viaHidden, k)).toEqual({ count: 5, wired: [1, 4] })
        const viaShown = await wired("in-layer2")
        const baseOnly = { ...viaShown, connections: viaShown.connections.filter(c => c.toPortId.endsWith("in-layer1")) }
        const [hidden, shown, base] = [await blended(viaHidden), await blended(viaShown), await blended(baseOnly)]
        expect(hidden).toBe(shown)
        expect(hidden).not.toBe(base)
    })
})

// Found by board-wearing.test.tsx once the count lived in the reducer: the
// paramChange case pruned wires to hidden ports by comparing the node's
// prefixed port ids with the wire's, so a stored wire naming its port bare
// ("in-mesh-1", "out-value": old documents, tests, a stored interior) was
// cut by any param write on a node with gated ports.
describe("a param write keeps a wire that names its port bare", () => {
    test("Number: a value write keeps its bare out-value wire; a mode switch still cuts it", () => {
        const g: Graph = {
            nodes: [createGraphNode({ type: "number", id: "num", x: 0, y: 0 }), createGraphNode({ type: "noise", id: "n", x: 300, y: 0 })],
            connections: [{ id: "c", fromNodeId: "num", fromPortId: "out-value", toNodeId: "n", toPortId: "in-param-scale" }],
        }
        const written = applyGraphAction(g, { type: "paramChange", nodeId: "num", paramKey: "value", value: 3, interim: false })
        const switched = applyGraphAction(g, { type: "paramChange", nodeId: "num", paramKey: "mode", value: "vec2", interim: false })
        expect([written.connections.map(c => c.id), switched.connections.map(c => c.id)]).toEqual([["c"], []])
    })

    test("Skeleton: a bare in-mesh-1 wire stays through the count's own write", () => {
        const g = skeletonBoard()
        const after = applyGraphAction(g, { type: "addConnection", connection: { id: "w", fromNodeId: "m1", fromPortId: "out-mesh", toNodeId: "s", toPortId: "in-mesh-1" } })
        expect([after.connections.map(c => c.id), (after.nodes.find(n => n.id === "s")!.params as Record<string, unknown>).meshes]).toEqual([["w"], 2])
    })
})
