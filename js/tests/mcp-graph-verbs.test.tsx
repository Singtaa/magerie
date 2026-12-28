// graph_action's graph verbs on both paths (architecture review 2026-10-06,
// R2): the LIVE path (the level the user is viewing, dispatched action by
// action) and the STORED path (a subgraph interior below the user, applied
// purely and committed as one setGraph). Same fixture on both, through the
// public tool, so what an agent sees is what is pinned.
//
// Written as characterisation tests before the two paths were folded into one
// implementation (mcp/graphVerbs.ts): they pin what each verb did, so the
// refactor could not move behaviour except where a test says so by name. Those
// changes are the last describe block: each one is a place MCP skipped a rule
// the board applies, or where the stored path disagreed with the live one.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import { applyActionsToInterior } from "../src/mcp/graphVerbs"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import { applyGraphAction, createGraphNode, runtimeGraphToSubgraph, syncCodeSourceNode, loadSubgraphInternalGraph, NAME_TAG_BAND } from "../src/node-graph"
import type { Graph, GraphNode, Connection } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import type { MCPAppRefs } from "../src/mcp/types"

// Fixture: the same level twice, once at the root (live) and once as the
// interior of subgraph "sg1" (stored)

function level(): Graph {
    const nodes: GraphNode[] = [
        createGraphNode({ type: "noise", x: 0, y: 0, id: "n1" }),
        createGraphNode({ type: "noise", x: 0, y: 300, id: "n2" }),
        createGraphNode({ type: "blur", x: 300, y: 0, id: "b1" }),
        createGraphNode({ type: "blur", x: 600, y: 0, id: "b2" }),
        createGraphNode({ type: "javascript", x: 0, y: 600, id: "js1" }),
        createGraphNode({ type: "markdown", x: 300, y: 600, id: "md1" }),
    ]
    const connections: Connection[] = [
        { id: "c1", fromNodeId: "n1", fromPortId: "n1-out-image", toNodeId: "b1", toPortId: "b1-in-image" },
        { id: "c2", fromNodeId: "b1", fromPortId: "b1-out-image", toNodeId: "b2", toPortId: "b2-in-image" },
    ]
    return { nodes, connections }
}

function rootWithSubgraph(make: () => Graph): Graph {
    const sg = createGraphNode({ type: "subgraph", x: 2000, y: 0, id: "sg1" })
    sg.subgraph = runtimeGraphToSubgraph(make())
    const root = make()
    return { nodes: [...root.nodes, sg], connections: root.connections }
}

type Row = { index: number; action: string; success: boolean; error?: string; id?: string; ids?: string[]; warnings?: string[]; codeSync?: { error: string | null; outputs: Array<{ id: string }> } }

interface Run {
    rows: Row[]
    /** The level the batch targeted, after the batch: its nodes as stored,
     *  its wires with the ids a read reports (stored wires get endpoint ids). */
    level: Graph
    /** What the context dispatched to the app. */
    dispatched: NodeGraphAction[]
    /** The graph resource's read of the level after the batch. */
    read: ReturnType<ReturnType<typeof createMCPContext>["getGraph"]>
}

/** The app side of a live dispatch: the reducer, plus the code-node sync the
 *  app runs for a syncManifest press (useGraphPipelineSync). */
function applyAsApp(graph: Graph, action: NodeGraphAction): Graph {
    if (action.type === "nodeButtonPress" && action.buttonKey === "syncManifest") {
        const r = syncCodeSourceNode(graph.nodes, graph.connections, action.nodeId)
        return r.changed ? { ...graph, nodes: r.nodes, connections: r.connections } : graph
    }
    return applyGraphAction(graph, action)
}

function run(path: "live" | "stored", actions: unknown[], make: () => Graph = level): Run {
    let root = rootWithSubgraph(make)
    const dispatched: NodeGraphAction[] = []
    const refs: MCPAppRefs = {
        getGraph: () => root,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        // The app keeps the native shadow in lockstep with every commit; the
        // live cycle check reads it, as the board's own wire drop does.
        dispatchAction: (a) => { dispatched.push(a); root = applyAsApp(root, a); syncGraphToNativeShadow(root) },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    syncGraphToNativeShadow(root)
    const ctx = createMCPContext(refs)
    const server = createMCPServer(ctx)
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const args = path === "stored" ? { actions, graphPath: ["sg1"] } : { actions }
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: args },
    } as JSONRPCRequest) as JSONRPCResponse
    const rows = (res.result as { structuredContent: { results: Row[] } }).structuredContent.results
    const snap = ctx.getGraph("main", path === "stored" ? ["sg1"] : [])!
    const sg = root.nodes.find(n => n.id === "sg1")!
    const lvl: Graph = {
        nodes: path === "stored" ? loadSubgraphInternalGraph(sg).nodes : root.nodes.filter(n => n.id !== "sg1"),
        connections: snap.connections as unknown as Connection[],
    }
    _resetRootGraphHandleForTests()
    return { rows, level: lvl, dispatched, read: snap }
}

function both(actions: unknown[]): { live: Run; stored: Run } {
    return { live: run("live", actions), stored: run("stored", actions) }
}

const node = (r: Run, id: string) => r.level.nodes.find(n => n.id === id)
const wire = (r: Run, from: string, to: string) =>
    r.level.connections.find(c => c.fromNodeId === from && c.toNodeId === to)
const types = (r: Run) => r.dispatched.map(a => a.type)
const interims = (r: Run) => r.dispatched.map(a => (a as { interim?: boolean }).interim)

// The verbs

describe("graph_action verbs, live and stored: addNode", () => {
    test("adds the node at the position, with the label", () => {
        for (const r of Object.values(both([{ action: "addNode", type: "noise", position: { x: 3010, y: 20 }, label: "Grain" }]))) {
            const id = r.rows[0].id!
            expect([r.rows[0].success, node(r, id)?.x, node(r, id)?.y, node(r, id)?.label]).toEqual([true, 3010, 20, "Grain"])
        }
    })

    test("live dispatches one addNode; stored one setGraph", () => {
        const { live, stored } = both([{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }])
        expect(types(live)).toEqual(["addNode"])
        expect(types(stored)).toEqual(["setGraph"])
    })

    test("an unknown type fails, and nothing is dispatched", () => {
        const { live, stored } = both([{ action: "addNode", type: "nope", position: { x: 0, y: 0 } }])
        for (const r of [live, stored]) {
            expect([r.rows[0].success, r.rows[0].error]).toEqual([false, 'Failed to add node of type "nope"'])
        }
        expect([types(live), types(stored)]).toEqual([[], []])
    })

    // An agent naming a removed type keeps working.
    test("a folded type (composite) adds the node it was folded into, and says which ports are which", () => {
        const { live, stored } = both([{ action: "addNode", type: "composite", position: { x: 6000, y: 0 } }])
        for (const r of [live, stored]) {
            const id = r.rows[0].id!
            expect([r.rows[0].success, node(r, id)?.type]).toEqual([true, "multiBlend"])
            expect(r.rows[0].warnings).toEqual(['"composite" was folded into "multiBlend" (Multi-Blend): added that; name "multiBlend" from now on (its ports: in-base is in-layer1, in-layer1 is in-layer2, in-layer2 is in-layer3, in-layer3 is in-layer4)'])
        }
    })

    test("a folded type (materialLight) adds a Material Preview with its light, in degrees", () => {
        const { live, stored } = both([{ action: "addNode", type: "materialLight", position: { x: 6000, y: 0 }, params: { lightAngle: 200, ambient: 0.4 } }])
        for (const r of [live, stored]) {
            const id = r.rows[0].id!
            const n = node(r, id)
            expect([r.rows[0].success, n?.type, (n?.params as Record<string, unknown>)?.lightAngle, (n?.params as Record<string, unknown>)?.ambient]).toEqual([true, "materialPreview", 200, 0.4])
            // Its ports kept their ids or name them as formerIds: no port list.
            expect(r.rows[0].warnings).toEqual(['"materialLight" was folded into "materialPreview" (Material Preview): added that; name "materialPreview" from now on'])
        }
    })

    test("a script node created with code syncs its ports and reports codeSync", () => {
        const { live, stored } = both([{ action: "addNode", type: "javascript", position: { x: 0, y: 0 }, params: { code: "// @output renderer2d out\n" } }])
        for (const r of [live, stored]) {
            expect(r.rows[0].success).toBe(true)
            expect(r.rows[0].codeSync?.outputs.length).toBe(1)
            expect(node(r, r.rows[0].id!)?.outputs.length).toBe(1)
        }
        expect(types(live)).toEqual(["addNode", "nodeButtonPress"])
    })

    test("$N refers to the node an earlier action created", () => {
        for (const r of Object.values(both([
            { action: "addNode", type: "noise", position: { x: 0, y: 0 } },
            { action: "renameNode", nodeId: "$0", label: "Named" },
        ]))) {
            expect([r.rows[1].success, node(r, r.rows[0].id!)?.label]).toEqual([true, "Named"])
        }
    })
})

describe("graph_action verbs, live and stored: removeNodes", () => {
    test("removes the nodes and the wires that touched them", () => {
        for (const r of Object.values(both([{ action: "removeNodes", nodeIds: ["b1"] }]))) {
            expect([r.rows[0].success, !!node(r, "b1"), r.level.connections.length]).toEqual([true, false, 0])
        }
    })

    test("ids that name nothing fail with the same text; one known id is enough", () => {
        const { live, stored } = both([
            { action: "removeNodes", nodeIds: ["ghost"] },
            { action: "removeNodes", nodeIds: ["ghost", "n2"] },
        ])
        for (const r of [live, stored]) {
            expect(r.rows[0]).toEqual({ index: 0, action: "removeNodes", success: false, error: "No matching nodes (check nodeIds against the graph resource)" })
            expect([r.rows[1].success, !!node(r, "n2")]).toEqual([true, false])
        }
    })
})

describe("graph_action verbs, live and stored: moveNodes", () => {
    test("sets each node's position; live collapses the moves into one undo step", () => {
        const { live, stored } = both([{ action: "moveNodes", positions: [{ nodeId: "n1", x: 50, y: 60 }, { nodeId: "n2", x: 70, y: 80 }] }])
        for (const r of [live, stored]) {
            expect([r.rows[0].success, node(r, "n1")?.x, node(r, "n1")?.y, node(r, "n2")?.x, node(r, "n2")?.y]).toEqual([true, 50, 60, 70, 80])
        }
        expect([types(live), interims(live)]).toEqual([["moveNodes", "moveNodes"], [true, false]])
    })

    test("unknown ids among known ones are skipped", () => {
        for (const r of Object.values(both([{ action: "moveNodes", positions: [{ nodeId: "ghost", x: 1, y: 1 }, { nodeId: "n1", x: 5, y: 5 }] }]))) {
            expect([r.rows[0].success, node(r, "n1")?.x]).toEqual([true, 5])
        }
    })

    test("only unknown ids: live fails", () => {
        const { live } = both([{ action: "moveNodes", positions: [{ nodeId: "ghost", x: 1, y: 1 }] }])
        expect(live.rows[0]).toEqual({ index: 0, action: "moveNodes", success: false, error: "No matching nodes (check positions[].nodeId against the graph resource)" })
        expect(types(live)).toEqual([])
    })
})

describe("graph_action verbs, live and stored: setParams", () => {
    test("writes every key; live collapses the writes into one undo step", () => {
        const { live, stored } = both([{ action: "setParams", nodeId: "n1", params: { scale: 7, seed: 3 } }])
        for (const r of [live, stored]) {
            const p = node(r, "n1")?.params as Record<string, unknown>
            expect([r.rows[0].success, p.scale, p.seed]).toEqual([true, 7, 3])
        }
        expect([types(live), interims(live)]).toEqual([["paramChange", "paramChange"], [true, false]])
    })

    test("an unknown node fails with the same text", () => {
        for (const r of Object.values(both([{ action: "setParams", nodeId: "ghost", params: { scale: 1 } }]))) {
            expect([r.rows[0].success, r.rows[0].error]).toEqual([false, "Node not found: ghost"])
        }
    })

    test("a code write on a script node re-syncs its ports and reports codeSync", () => {
        const { live, stored } = both([{ action: "setParams", nodeId: "js1", params: { code: "// @output renderer2d out\n" } }])
        for (const r of [live, stored]) {
            expect([r.rows[0].success, r.rows[0].codeSync?.outputs.length, node(r, "js1")?.outputs.length]).toEqual([true, 1, 1])
        }
        expect(types(live)).toEqual(["paramChange", "nodeButtonPress"])
    })

    test("a code key on a node that is not a script node writes, with no codeSync", () => {
        for (const r of Object.values(both([{ action: "setParams", nodeId: "n1", params: { code: "x" } }]))) {
            expect([r.rows[0].success, r.rows[0].codeSync]).toEqual([true, undefined])
        }
    })
})

describe("graph_action verbs, live and stored: addConnection", () => {
    test("wires two nodes with short or full port ids, storing the full ids", () => {
        // c2 freed first, so b2's input is open: short ids, then full ids.
        // c2 by its live id and its stored id: one known id is enough on either path.
        const C2 = ["c2", "sconn-b1:b1-out-image->b2:b2-in-image"]
        const { live, stored } = both([
            { action: "removeConnections", connectionIds: C2 },
            { action: "addConnection", fromNode: "n2", fromPort: "out-image", toNode: "b2", toPort: "in-image" },
        ])
        const full = both([
            { action: "removeConnections", connectionIds: C2 },
            { action: "addConnection", fromNode: "n2", fromPort: "n2-out-image", toNode: "b2", toPort: "b2-in-image" },
        ])
        for (const r of [live, stored, full.live]) {
            const w = wire(r, "n2", "b2")
            expect([r.rows[1].success, w?.fromPortId, w?.toPortId, w?.id === r.rows[1].id]).toEqual([true, "n2-out-image", "b2-in-image", true])
        }
        expect(types(live)).toEqual(["removeConnections", "addConnection"])
        // Ids: a fresh one live; a deterministic endpoint id stored.
        expect(live.rows[1].id!.startsWith("sconn-")).toBe(false)
        expect(stored.rows[1].id).toBe("sconn-n2:n2-out-image->b2:b2-in-image")
    })

    test("a wire into an occupied input replaces the old one in one step", () => {
        const { live, stored } = both([{ action: "addConnection", fromNode: "n2", fromPort: "out-image", toNode: "b1", toPort: "in-image" }])
        for (const r of [live, stored]) {
            expect([r.rows[0].success, !!wire(r, "n1", "b1"), !!wire(r, "n2", "b1")]).toEqual([true, false, true])
        }
        expect(types(live)).toEqual(["replaceConnection"])
    })

    test("a self-wire, a missing port and a cycle fail; nothing is dispatched", () => {
        const { live, stored } = both([
            { action: "addConnection", fromNode: "b1", fromPort: "out-image", toNode: "b1", toPort: "in-image" },
            { action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "b2", toPort: "in-ghost" },
            { action: "addConnection", fromNode: "n1", fromPort: "out-ghost", toNode: "b2", toPort: "in-image" },
        ])
        for (const r of [live, stored]) {
            expect(r.rows.map(x => x.error)).toEqual([
                "Connection failed (type mismatch, cycle, or invalid ports)",
                // The missing port is named, with the ids the node has (a cold
                // agent wired a Shader by its port name, "image").
                "Connection failed: \"Blur\" (b2) has no input \"in-ghost\". Its inputs: in-image, in-param-radius.",
                "Connection failed: \"Noise\" (n1) has no output \"out-ghost\". Its outputs: out-image.",
            ])
        }
        expect([types(live), types(stored)]).toEqual([[], []])
    })

})

describe("graph_action verbs, live and stored: removeConnections", () => {
    test("removes the wire; ids that name nothing fail with the same text", () => {
        const { live, stored } = both([
            { action: "removeConnections", connectionIds: ["c1"] },
            { action: "removeConnections", connectionIds: ["ghost"] },
        ])
        expect([live.rows[0].success, !!wire(live, "n1", "b1")]).toEqual([true, false])
        for (const r of [live, stored]) {
            expect(r.rows[1]).toEqual({ index: 1, action: "removeConnections", success: false, error: "No matching connections (check connectionIds against the graph resource)" })
        }
    })

    test("stored: a wire is addressed by the id a stored read reports", () => {
        const { stored } = both([{ action: "removeConnections", connectionIds: ["sconn-n1:n1-out-image->b1:b1-in-image"] }])
        expect([stored.rows[0].success, !!wire(stored, "n1", "b1")]).toEqual([true, false])
    })
})

describe("graph_action verbs, live and stored: setHidden, renameNode, resizeNode", () => {
    test("setHidden hides; unknown ids fail with the same text", () => {
        for (const r of Object.values(both([
            { action: "setHidden", nodeIds: ["n1"], hidden: true },
            { action: "setHidden", nodeIds: ["ghost"], hidden: true },
        ]))) {
            expect([r.rows[0].success, node(r, "n1")?.hidden]).toEqual([true, true])
            expect(r.rows[1]).toEqual({ index: 1, action: "setHidden", success: false, error: "No matching nodes (check nodeIds against the graph resource)" })
        }
    })

    test("setExported turns a node's export badge on and off; a node with no badge, or an unknown id, is refused", () => {
        for (const r of Object.values(both([
            { action: "setExported", nodeIds: ["js1"], exported: true },
            { action: "setExported", nodeIds: ["b1"], exported: true },
            { action: "setExported", nodeIds: ["ghost"], exported: true },
        ]))) {
            expect([r.rows[0].success, node(r, "js1")?.exported]).toEqual([true, true])
            // The graph read says so, as the badge does; a node without it says nothing.
            expect(r.read?.nodes.find(n => n.id === "js1")?.exported).toBe(true)
            expect(r.read?.nodes.find(n => n.id === "n1")?.exported).toBeUndefined()
            expect(r.rows[1].success).toBe(false)
            expect(r.rows[1].error).toContain("b1 (blur) has no export badge")
            expect(node(r, "b1")?.exported).toBeUndefined()
            expect(r.rows[2]).toEqual({ index: 2, action: "setExported", success: false, error: "No matching nodes (check nodeIds against the graph resource)" })
        }
        for (const r of Object.values(both([
            { action: "setExported", nodeIds: ["js1"], exported: true },
            { action: "setExported", nodeIds: ["js1"], exported: false },
        ]))) expect([r.rows[1].success, node(r, "js1")?.exported]).toEqual([true, undefined])
        // Live, it is the board's own action, so undo and the library see a click on the badge.
        expect(types(run("live", [{ action: "setExported", nodeIds: ["js1"], exported: true }]))).toEqual(["setNodeExported"])
    })

    test("renameNode renames; an unknown node or an empty label fails", () => {
        for (const r of Object.values(both([
            { action: "renameNode", nodeId: "n1", label: "Base" },
            { action: "renameNode", nodeId: "ghost", label: "x" },
            { action: "renameNode", nodeId: "n1", label: "" },
        ]))) {
            expect([r.rows[0].success, node(r, "n1")?.label]).toEqual([true, "Base"])
            expect(r.rows.slice(1).map(x => x.error)).toEqual(["Node not found, or `label` missing/empty", "Node not found, or `label` missing/empty"])
        }
    })

    test("resizeNode sizes a user-sized node, clamped to its minimum; others fail", () => {
        const fail = "Node not found, not user-sizable, or width/height not numbers"
        for (const r of Object.values(both([
            // A Markdown node: user-sized.
            { action: "resizeNode", nodeId: "md1", width: 520.4, height: 10 },
            { action: "resizeNode", nodeId: "n1", width: 500, height: 400 },
            { action: "resizeNode", nodeId: "md1", width: "wide", height: 400 },
        ]))) {
            const md = node(r, "md1")!
            expect([r.rows[0].success, md.width, (md.height ?? 0) > 10]).toEqual([true, 520, true])
            expect(r.rows.slice(1).map(x => x.error)).toEqual([fail, fail])
        }
    })
})

describe("graph_action verbs, live and stored: convertToSubgraph, exportOpenPorts", () => {
    test("stored runs the pure Cmd+G: one wrapper replaces the nodes", () => {
        const { stored } = both([{ action: "convertToSubgraph", nodeIds: ["b1", "b2"] }])
        const id = stored.rows[0].id!
        expect([stored.rows[0].success, node(stored, id)?.type, !!node(stored, "b1")]).toEqual([true, "subgraph", false])
    })

    test("live runs the UI's bridge; without one it says so", () => {
        const { live } = both([{ action: "convertToSubgraph", nodeIds: ["b1"] }, { action: "exportOpenPorts", nodeIds: ["b1"] }])
        expect(live.rows.map(r => r.error)).toEqual(["No graph bridge available", "No graph bridge available"])
    })

    test("stored exportOpenPorts creates the interface nodes", () => {
        const { stored } = both([{ action: "exportOpenPorts", nodeIds: ["n2"] }])
        expect([stored.rows[0].success, (stored.rows[0].ids ?? []).length > 0]).toEqual([true, true])
    })
})

describe("graph_action verbs: a stored batch commits once", () => {
    test("several edits below the user land as ONE setGraph; a batch that changes nothing commits nothing", () => {
        const { stored } = both([
            { action: "renameNode", nodeId: "n1", label: "A" },
            { action: "setHidden", nodeIds: ["n2"], hidden: true },
        ])
        expect(types(stored)).toEqual(["setGraph"])
        const none = both([{ action: "removeNodes", nodeIds: ["ghost"] }])
        expect(types(none.stored)).toEqual([])
    })
})

// Behaviour changes, each named: where MCP skipped the board's rules, or the
// stored path disagreed with the live one

/** The level plus the managed and special items the board's rules are about:
 *  a satellite "sat" managed by n1, an instance "inst" of b1, a blur "hid"
 *  whose input is hidden by its settings, a blur "mb" whose input a managed
 *  wire holds, and a Video Timeline "tl" with a managed clip wire from "src". */
function managedLevel(): Graph {
    const base = level()
    const sat = { ...createGraphNode({ type: "noise", x: 0, y: 900, id: "sat" }), managedBy: "n1" }
    const inst = { ...createGraphNode({ type: "blur", x: 300, y: 900, id: "inst" }), instanceOf: "b1" }
    const hidBase = createGraphNode({ type: "blur", x: 600, y: 900, id: "hid", params: { mode: "off" } })
    const hid = { ...hidBase, inputs: hidBase.inputs.map(p => ({ ...p, visibleWhen: { param: "mode", values: ["on"] } })) }
    const mb = createGraphNode({ type: "blur", x: 900, y: 900, id: "mb" })
    const src = createGraphNode({ type: "noise", x: 0, y: 1200, id: "src", params: { sourceGuid: "g1" } })
    const tl: GraphNode = {
        id: "tl", type: "videoTimeline", label: "Timeline", x: 300, y: 1200,
        inputs: [
            { id: "tl-in-video-1", name: "Video", type: "video", side: "left" },
            { id: "tl-in-image-1", name: "Still", type: "image", side: "left" },
        ],
        outputs: [],
        params: { tracks: [{ clips: [{ sourceGuid: "g1" }, { sourceGuid: "g2" }] }] },
    }
    return {
        nodes: [...base.nodes, sat, inst, hid, mb, src, tl],
        connections: [
            ...base.connections,
            { id: "cm", fromNodeId: "n2", fromPortId: "n2-out-image", toNodeId: "mb", toPortId: "mb-in-image", managed: true },
            { id: "ct", fromNodeId: "src", fromPortId: "src-out-image", toNodeId: "tl", toPortId: "tl-in-video-1", managed: true },
        ],
    }
}

const live = (actions: unknown[]) => run("live", actions, managedLevel)
const REFUSED_PORT = "Connection refused: the board does not wire that port"

describe("graph_action verbs: behaviour changes (each named)", () => {
    test("stored path: a wire that closes a cycle is refused, and one that skips past a node lands (graph-model wouldCreateCycle walked the wrong way)", () => {
        const closes = { action: "addConnection", fromNode: "b2", fromPort: "out-image", toNode: "b1", toPort: "in-image" }
        const skips = { action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "b2", toPort: "in-image" }
        for (const path of ["live", "stored"] as const) {
            expect(run(path, [closes]).rows[0].error).toBe("Connection failed (type mismatch, cycle, or invalid ports)")
            const r = run(path, [skips])
            expect([r.rows[0].success, !!wire(r, "n1", "b2"), !!wire(r, "b1", "b2")]).toEqual([true, true, false])
        }
    })

    test("stored path: error text is the live path's (addNode, addConnection)", () => {
        const r = run("stored", [
            { action: "addNode", type: "nope", position: { x: 0, y: 0 } },
            { action: "addConnection", fromNode: "b1", fromPort: "out-image", toNode: "b1", toPort: "in-image" },
        ])
        expect(r.rows.map(x => x.error)).toEqual(['Failed to add node of type "nope"', "Connection failed (type mismatch, cycle, or invalid ports)"])
    })

    test("stored path: moveNodes naming no node fails, and commits nothing", () => {
        const r = run("stored", [{ action: "moveNodes", positions: [{ nodeId: "ghost", x: 1, y: 1 }] }])
        expect(r.rows[0]).toEqual({ index: 0, action: "moveNodes", success: false, error: "No matching nodes (check positions[].nodeId against the graph resource)" })
        expect(types(r)).toEqual([])
    })

    test("removeNodes: a managed satellite goes only with the node that manages it", () => {
        const alone = live([{ action: "removeNodes", nodeIds: ["sat"] }])
        expect([alone.rows[0].success, alone.rows[0].error?.startsWith("Managed nodes go only with the node that manages them"), !!node(alone, "sat")]).toEqual([false, true, true])
        expect(types(alone)).toEqual([])
        // Mixed: the rest goes, the satellite stays, and the row says so.
        const mixed = live([{ action: "removeNodes", nodeIds: ["sat", "n2"] }])
        expect([mixed.rows[0].success, !!node(mixed, "n2"), !!node(mixed, "sat"), (mixed.rows[0].warnings ?? []).length]).toEqual([true, false, true, 1])
        // With its owner: both go.
        const both2 = live([{ action: "removeNodes", nodeIds: ["sat", "n1"] }])
        expect([both2.rows[0].success, !!node(both2, "sat"), !!node(both2, "n1")]).toEqual([true, false, false])
    })

    test("removeConnections: a managed wire stays", () => {
        const r = live([{ action: "removeConnections", connectionIds: ["cm"] }])
        expect([r.rows[0].success, r.rows[0].error?.startsWith("Managed wires belong to the app"), !!wire(r, "n2", "mb")]).toEqual([false, true, true])
        expect(types(r)).toEqual([])
        const mixed = live([{ action: "removeConnections", connectionIds: ["cm", "c1"] }])
        expect([mixed.rows[0].success, !!wire(mixed, "n2", "mb"), !!wire(mixed, "n1", "b1")]).toEqual([true, true, false])
    })

    test("removeConnections: a managed clip wire into a Video Timeline takes its clips with it, clips first", () => {
        const r = live([{ action: "removeConnections", connectionIds: ["ct"] }])
        const clips = ((node(r, "tl")?.params as { tracks: Array<{ clips: Array<{ sourceGuid: string }> }> }).tracks[0].clips).map(c => c.sourceGuid)
        expect([r.rows[0].success, !!wire(r, "src", "tl"), clips]).toEqual([true, false, ["g2"]])
        expect(types(r)).toEqual(["paramChange", "removeConnections"])
    })

    test("addConnection: a wire never replaces a managed input", () => {
        const r = live([{ action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "mb", toPort: "in-image" }])
        expect([r.rows[0].success, r.rows[0].error?.startsWith(REFUSED_PORT), !!wire(r, "n2", "mb")]).toEqual([false, true, true])
        expect(types(r)).toEqual([])
    })

    test("addConnection: no wire into an instance's input, a hidden port, or a Video Timeline media port", () => {
        const r = live([
            { action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "inst", toPort: "in-image" },
            { action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "hid", toPort: "in-image" },
            { action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "tl", toPort: "tl-in-image-1" },
        ])
        expect(r.rows.map(x => x.error?.startsWith(REFUSED_PORT))).toEqual([true, true, true])
        expect(types(r)).toEqual([])
        // Liveness: an ordinary input on the same kind of node still takes the wire.
        expect(live([{ action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "b2", toPort: "in-image" }]).rows[0].success).toBe(true)
    })

    test("stored interiors apply the same rules (one planner)", () => {
        const { rows, mutated } = applyActionsToInterior(managedLevel(), [
            { action: "removeNodes", nodeIds: ["sat"] },
            { action: "removeConnections", connectionIds: ["cm"] },
            { action: "addConnection", fromNode: "n1", fromPort: "out-image", toNode: "inst", toPort: "in-image" },
        ])
        expect(rows.map(r => r.success)).toEqual([false, false, false])
        expect(mutated).toBe(false)
    })
})

// The cold agent runs of 3 Dec 2026 labelled a node, then named it by that
// label in the next action and lost a round to "Node not found". A label
// names a node wherever an action names one, on both paths.
describe("graph_action names a node by its label, live and stored", () => {
    function labelled(): Graph {
        const g = level()
        const label = (id: string, l: string) => { g.nodes.find(n => n.id === id)!.label = l }
        label("n1", "Height")
        label("b1", "Soften")
        label("b2", "Soften twice")
        label("js1", "Twin")
        label("md1", "Twin")
        return g
    }

    test("setParams, addConnection, moveNodes and removeNodes take a label", () => {
        for (const path of ["live", "stored"] as const) {
            const r = run(path, [
                { action: "setParams", nodeId: "Height", params: { scale: 7 } },
                { action: "addConnection", fromNode: "Height", fromPort: "out-image", toNode: "Soften twice", toPort: "in-image" },
                { action: "moveNodes", positions: [{ nodeId: "Soften", x: 50, y: 60 }] },
                { action: "removeNodes", nodeIds: ["n2"] },
            ], labelled)
            expect(r.rows.map(x => x.success)).toEqual([true, true, true, true])
            expect((node(r, "n1")?.params as Record<string, unknown>).scale).toBe(7)
            expect(wire(r, "n1", "b2") !== undefined).toBe(true)
            expect([node(r, "b1")?.x, node(r, "b1")?.y]).toEqual([50, 60])
            expect(node(r, "n2")).toBe(undefined)
        }
    })

    test("a node labelled earlier in the same batch is named by that label", () => {
        for (const path of ["live", "stored"] as const) {
            const r = run(path, [
                { action: "addNode", type: "noise", position: { x: 900, y: 0 }, label: "Grain" },
                { action: "addConnection", fromNode: "Grain", fromPort: "out-image", toNode: "b2", toPort: "in-image" },
            ], labelled)
            expect(r.rows.map(x => x.success)).toEqual([true, true])
            expect(wire(r, r.rows[0].id!, "b2") !== undefined).toBe(true)
        }
    })

    test("an id wins over a label that spells it", () => {
        const g = labelled
        const r = run("live", [{ action: "setParams", nodeId: "b1", params: { radius: 3 } }], () => {
            const x = g()
            x.nodes.find(n => n.id === "b2")!.label = "b1"
            return x
        })
        expect(r.rows[0].success).toBe(true)
        expect((node(r, "b1")?.params as Record<string, unknown>).radius).toBe(3)
    })

    test("a label two nodes share is refused, naming both ids; nothing lands", () => {
        for (const path of ["live", "stored"] as const) {
            const r = run(path, [{ action: "removeNodes", nodeIds: ["Twin"] }], labelled)
            expect([r.rows[0].success, r.rows[0].error]).toEqual([false, '2 nodes are labelled "Twin": js1, md1. Give one\'s id.'])
            expect([node(r, "js1") !== undefined, node(r, "md1") !== undefined]).toEqual([true, true])
        }
        // Liveness: the same verb with an id removes the node.
        expect(run("live", [{ action: "removeNodes", nodeIds: ["js1"] }], labelled).rows[0].success).toBe(true)
    })
})

// An agent cannot see how tall a node will be: the hero runs of 3 Dec 2026
// landed a batch of eight in piles. A node asked onto another moves to the
// nearest clear spot, the row says where, and every add returns its rect.
describe("graph_action addNode lands clear of the nodes there, live and stored", () => {
    type Rect = { x: number; y: number; width: number; height: number }
    const rectOf = (r: Run, id: string): Rect => {
        const n = node(r, id)!
        return { x: n.x, y: n.y, width: n.width!, height: n.height! }
    }
    const overlap = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

    test("a clear spot is kept, with no warning, and the row carries the rect", () => {
        for (const path of ["live", "stored"] as const) {
            const r = run(path, [{ action: "addNode", type: "noise", position: { x: 5000, y: 5000 } }])
            const row = r.rows[0] as Row & { rect?: Rect }
            expect([row.success, row.warnings]).toEqual([true, undefined])
            expect(row.rect).toEqual(rectOf(r, row.id!))
            expect([row.rect!.x, row.rect!.y]).toEqual([5000, 5000])
        }
    })

    test("a spot on another node moves to the nearest clear one and says so", () => {
        for (const path of ["live", "stored"] as const) {
            const r = run(path, [{ action: "addNode", type: "blur", position: { x: 0, y: 0 } }])
            const row = r.rows[0] as Row & { rect?: Rect }
            const placed = rectOf(r, row.id!)
            expect(row.success).toBe(true)
            expect(row.rect).toEqual(placed)
            expect(r.level.nodes.filter(n => n.id !== row.id).some(n => overlap(placed, rectOf(r, n.id)))).toBe(false)
            expect(row.warnings?.[0]).toBe(`Moved to (${placed.x}, ${placed.y}): the spot asked overlapped "Noise" (n1). rect is where it is and how big.`)
        }
    })

    // The name tag under a node is part of it: an add just below a node, clear
    // of its body, still lands under its name.
    test("an add just below a node lands clear of its name tag too", () => {
        const b2 = level().nodes.find(n => n.id === "b2")!
        const tag = { x: b2.x, y: b2.y + b2.height!, width: b2.width!, height: NAME_TAG_BAND }
        for (const path of ["live", "stored"] as const) {
            const r = run(path, [{ action: "addNode", type: "blur", position: { x: b2.x, y: tag.y + 14 } }])
            const row = r.rows[0] as Row & { rect?: Rect }
            expect(row.success).toBe(true)
            const placed = rectOf(r, row.id!)
            // Liveness: the asked spot clears the body, so only the tag decides.
            expect(overlap({ ...placed, y: tag.y + 14 }, rectOf(r, "b2"))).toBe(false)
            expect(overlap(placed, tag), `${path}: the add at y ${placed.y} lies on b2's name tag (${tag.y} to ${tag.y + tag.height})`).toBe(false)
        }
    })

    test("a batch asked onto one spot fans out: no two of its nodes overlap", () => {
        for (const path of ["live", "stored"] as const) {
            const add = { action: "addNode", type: "gradient", position: { x: 4000, y: 0 } }
            const r = run(path, [add, add, add])
            const ids = r.rows.map(x => x.id!)
            expect(r.rows.map(x => x.success)).toEqual([true, true, true])
            expect(rectOf(r, ids[0]).x).toBe(4000)
            for (let i = 0; i < ids.length; i++) {
                for (let j = i + 1; j < ids.length; j++) expect(overlap(rectOf(r, ids[i]), rectOf(r, ids[j]))).toBe(false)
            }
        }
    })
})
