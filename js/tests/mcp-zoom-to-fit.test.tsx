// MCP zoomToFit — the graph_action "zoomToFit" action frames the viewport via
// the graph bridge.
//
// Key subtlety (the reason this routes through frameBounds, not a node-id
// lookup): when an agent builds nodes and frames them in ONE batch, the React
// node state the framing hook reads has not re-rendered yet, so a bridge-side
// id lookup finds nothing and resets the view. frameNodes therefore resolves
// world bounds from the authoritative graph (refs.getGraph(), which reflects
// the dispatched mutations synchronously) and hands explicit bounds to the
// bridge. These tests assert that bounds math + routing.

import { describe, test, expect } from "./framework"
import { createMCPContext } from "../src/mcp"
import { graphActionTool } from "../src/mcp/tools"
import type { NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { NODE_WIDTH, NODE_HEIGHT } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

interface BridgeCalls {
    bounds: Bounds[]
    zoomAll: number
}

// Minimal bridge stub recording frameBounds bounds and no-arg zoomToFit calls.
function makeBridge(calls: BridgeCalls): GraphCommandBridge {
    return {
        zoomToFit: () => { calls.zoomAll++ },
        frameBounds: (b: Bounds) => { calls.bounds.push(b) },
    } as unknown as GraphCommandBridge
}

function node(id: string, x: number, y: number, width?: number, height?: number): GraphNode {
    return { id, type: "Image", x, y, width, height, inputs: [], outputs: [], params: {} }
}

function makeRefs(graph: Graph, bridge: GraphCommandBridge | null): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (_a: NodeGraphAction) => {},
        getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

describe("MCP frameNodes — bounds resolved from the authoritative graph", () => {
    const graph: Graph = {
        nodes: [
            node("a", 100, 200, 220, 100),
            node("b", 500, 200, 200, 100),
            node("c", 0, 0, 240, 240),
        ],
        connections: [],
    }

    test("frames the union bounding box of the given nodes", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        const ok = ctx.frameNodes("main", ["a", "b"])
        expect(ok).toBe(true)
        // a: 100..320, b: 500..700  => x 100..700; both y 200..300
        expect(calls.bounds).toEqual([{ minX: 100, minY: 200, maxX: 700, maxY: 300 }])
        expect(calls.zoomAll).toBe(0)
    })

    test("single node uses its own rect", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        ctx.frameNodes("main", ["a"])
        expect(calls.bounds).toEqual([{ minX: 100, minY: 200, maxX: 320, maxY: 300 }])
    })

    test("falls back to default node size when width/height are unset", () => {
        const g: Graph = { nodes: [node("x", 10, 20)], connections: [] }
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(g, makeBridge(calls)))
        ctx.frameNodes("main", ["x"])
        expect(calls.bounds).toEqual([{ minX: 10, minY: 20, maxX: 10 + NODE_WIDTH, maxY: 20 + NODE_HEIGHT }])
    })

    test("no nodeIds frames selection/all via zoomToFit", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        expect(ctx.frameNodes("main")).toBe(true)
        expect(calls.zoomAll).toBe(1)
        expect(calls.bounds.length).toBe(0)
    })

    test("returns false when none of the ids match a node (no frame issued)", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        expect(ctx.frameNodes("main", ["ghost"])).toBe(false)
        expect(calls.bounds.length).toBe(0)
        expect(calls.zoomAll).toBe(0)
    })

    test("returns false when no bridge is available", () => {
        const ctx = createMCPContext(makeRefs(graph, null))
        expect(ctx.frameNodes("main", ["a"])).toBe(false)
    })

    test("returns false for an unknown window", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        expect(ctx.frameNodes("nope", ["a"])).toBe(false)
        expect(calls.bounds.length).toBe(0)
    })
})

describe("MCP graph_action — zoomToFit routing", () => {
    const graph: Graph = { nodes: [node("a", 100, 200, 220, 100)], connections: [] }

    test("zoomToFit action routes nodeIds through to frameBounds", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        const res = graphActionTool.handle({ actions: [{ action: "zoomToFit", nodeIds: ["a"] }] }, ctx)
        const structured = res.structuredContent as { success: boolean; results: Array<{ action: string; success: boolean }> }
        expect(structured.success).toBe(true)
        expect(structured.results[0].action).toBe("zoomToFit")
        expect(structured.results[0].success).toBe(true)
        expect(calls.bounds).toEqual([{ minX: 100, minY: 200, maxX: 320, maxY: 300 }])
    })

    test("zoomToFit with no nodeIds frames selection/all", () => {
        const calls: BridgeCalls = { bounds: [], zoomAll: 0 }
        const ctx = createMCPContext(makeRefs(graph, makeBridge(calls)))
        const res = graphActionTool.handle({ actions: [{ action: "zoomToFit" }] }, ctx)
        const structured = res.structuredContent as { success: boolean }
        expect(structured.success).toBe(true)
        expect(calls.zoomAll).toBe(1)
    })
})

// vp.x/vp.y are screen-space pan offsets (screen = world*scale + offset), so
// the visible world span must be mapped back through the transform. This bug
// surfaced right after a zoomToFit: the framed nodes are clearly on screen, but
// the snapshot reported isInViewport:false because the bounds math only worked
// at the default {0,0,scale:1} view.
type Viewport = { x: number; y: number; scale: number; width: number; height: number }
function makeViewBridge(viewport: Viewport): GraphCommandBridge {
    return {
        getViewport: () => viewport,
        getSelectedNodeIds: () => [],
    } as unknown as GraphCommandBridge
}

describe("MCP getGraph — viewport bounds (world-space mapping)", () => {
    const graph: Graph = {
        nodes: [
            node("a", 1600, 600, 220, 100),
            node("b", 1950, 600, 200, 100),
            node("c", 2300, 600, 200, 100),
            node("far", 5000, 5000, 200, 100),
        ],
        connections: [],
    }

    test("a panned + zoomed viewport reports the framed nodes as in-viewport", () => {
        // Viewport that frames a,b,c (world center ~2050,650 at scale 1.728).
        const ctx = createMCPContext(makeRefs(graph, makeViewBridge({
            x: -2678.4, y: -596.2, scale: 1.728, width: 1728, height: 998,
        })))
        const snap = ctx.getGraph("main")!
        const inVp = (id: string) => snap.nodes.find(n => n.id === id)!.isInViewport
        expect(inVp("a")).toBe(true)
        expect(inVp("b")).toBe(true)
        expect(inVp("c")).toBe(true)
        expect(inVp("far")).toBe(false)
        expect(snap.visibleNodeIds.sort()).toEqual(["a", "b", "c"])
    })

    test("default {0,0,scale:1} view still maps screen-space directly", () => {
        const ctx = createMCPContext(makeRefs(graph, makeViewBridge({
            x: 0, y: 0, scale: 1, width: 1728, height: 998,
        })))
        const snap = ctx.getGraph("main")!
        const inVp = (id: string) => snap.nodes.find(n => n.id === id)!.isInViewport
        // a at x1600 is within 0..1728; the rest are off-screen at scale 1.
        expect(inVp("a")).toBe(true)
        expect(inVp("b")).toBe(false)
        expect(inVp("far")).toBe(false)
    })
})
