// Align and distribute on board nodes, Frames included (#852). The Arrange
// commands (Alt+A/H/D/W/V/S, Shift+Alt+H/V) act on the selected Frame members
// when there are any (frame-align-e2e.test.tsx), and otherwise on the selected
// nodes: each node by its own delta, a Frame carrying its members, as ONE
// undo entry. The board's own round trip: NodeGraph emits, useGraphActions
// applies and keeps the history, the graph flows back. The commands reach the
// bridge as frame-align-e2e pins ("each command calls the bridge").

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, getPathBounds } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

const anchor = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false },
    }
}

/** A filled square member of `frameId`, world anchors. */
function square(id: string, x: number, y: number, size: number, frameId: string): VectorPath {
    return {
        id, anchors: [anchor(x, y), anchor(x + size, y), anchor(x + size, y + size), anchor(x, y + size)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId,
    }
}

const blur = (id: string, x: number, y: number) => createGraphNode({ type: "blur", id, x, y, width: 100 })

interface Host { graph: Graph; undo: () => void; cursor: () => number; bridge: GraphCommandBridge | null }

function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    host.current = { graph, undo, cursor: () => actionLog.getCursor(), bridge: bridgeRef.current }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(nodes: GraphNode[], paths: VectorPath[] = []): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes, connections: [], annotations: { strokes: [], paths } }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

function select(host: { current: Host | null }, ...ids: string[]) {
    expect(host.current!.bridge).toBeTruthy()
    host.current!.bridge!.setSelection(ids)
    flushAll()
    expect(host.current!.bridge!.hasSelection()).toBe(true)
    expect(host.current!.bridge!.hasMemberSelection()).toBe(false)
}

const at = (host: { current: Host | null }, id: string) => {
    const n = host.current!.graph.nodes.find(m => m.id === id)!
    return { x: n.x, y: n.y }
}
const pathMin = (host: { current: Host | null }, id: string) => {
    const p = host.current!.graph.annotations!.paths!.find(q => q.id === id)!
    return { x: Math.min(...p.anchors.map(a => a.x)), y: Math.min(...p.anchors.map(a => a.y)) }
}

// An image-sized blur, a blur further right and lower, and a Frame lower
// still with one member: nothing lined up.
const N1 = blur("n1", 100, 100)
const N2 = blur("n2", 450, 160)
const VF = frame("vf1", 300, 450, 300, 200)
const P1 = square("p1", 330, 480, 60, "vf1")

describe("board arrange: nodes align to their joint box (#852)", () => {
    test("Align Left: every node's left edge lands on the leftmost, the Frame's member rides along; one undo entry puts them back", () => {
        const host = mount([N1, N2, VF], [P1])
        const drawnBefore = getPathBounds("vector-path-p1")
        expect(drawnBefore).toBeTruthy()
        select(host, "n1", "n2", "vf1")
        const before = host.current!.cursor()

        host.current!.bridge!.alignMembers("left")
        flushAll()

        expect(at(host, "n1")).toEqual({ x: 100, y: 100 })
        expect(at(host, "n2")).toEqual({ x: 100, y: 160 })
        expect(at(host, "vf1")).toEqual({ x: 100, y: 450 })
        // The member moved with its Frame, in the graph and where it draws.
        expect(pathMin(host, "p1")).toEqual({ x: 130, y: 480 })
        const drawn = getPathBounds("vector-path-p1")!
        expect(Math.round(drawn.x - drawnBefore!.x)).toBe(-200)
        expect(Math.round(drawn.y - drawnBefore!.y)).toBe(0)
        expect(host.current!.cursor()).toBe(before + 1)

        host.current!.undo()
        flushAll()
        expect(at(host, "n2")).toEqual({ x: 450, y: 160 })
        expect(at(host, "vf1")).toEqual({ x: 300, y: 450 })
        expect(pathMin(host, "p1")).toEqual({ x: 330, y: 480 })
    })

    test("Align Top lines the top edges up on the highest", () => {
        const host = mount([N1, N2, VF], [P1])
        select(host, "n1", "n2", "vf1")
        host.current!.bridge!.alignMembers("top")
        flushAll()
        expect(at(host, "n1").y).toBe(100)
        expect(at(host, "n2").y).toBe(100)
        expect(at(host, "vf1").y).toBe(100)
        expect(pathMin(host, "p1")).toEqual({ x: 330, y: 130 })
        // Left edges untouched.
        expect(at(host, "n2").x).toBe(450)
    })

    test("a selection already aligned writes nothing and leaves no undo entry", () => {
        const host = mount([blur("a", 100, 100), blur("b", 100, 300)])
        select(host, "a", "b")
        const before = host.current!.cursor()
        host.current!.bridge!.alignMembers("left")
        flushAll()
        expect(at(host, "b")).toEqual({ x: 100, y: 300 })
        expect(host.current!.cursor()).toBe(before)
    })

    test("one node selected is a no-op: the board has no container to align it to", () => {
        const host = mount([N1, N2])
        select(host, "n2")
        const before = host.current!.cursor()
        host.current!.bridge!.alignMembers("left")
        flushAll()
        expect(at(host, "n2")).toEqual({ x: 450, y: 160 })
        expect(host.current!.cursor()).toBe(before)
    })
})

describe("board arrange: distribute evens the gaps between 3+ nodes (#852)", () => {
    test("Distribute Horizontal: the ends stay, the middle node lands at the equal gap; one undo entry", () => {
        // Widths 100: spans 0..100, 150..250, 500..600, so 300 of gap in two.
        const host = mount([blur("a", 0, 100), blur("b", 150, 300), blur("c", 500, 200)])
        select(host, "a", "b", "c")
        const before = host.current!.cursor()
        host.current!.bridge!.distributeMembers("horizontal")
        flushAll()
        expect(at(host, "a")).toEqual({ x: 0, y: 100 })
        expect(at(host, "b")).toEqual({ x: 250, y: 300 })
        expect(at(host, "c")).toEqual({ x: 500, y: 200 })
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        flushAll()
        expect(at(host, "b")).toEqual({ x: 150, y: 300 })
    })

    test("two nodes do not distribute (no entry)", () => {
        const host = mount([blur("a", 0, 100), blur("b", 150, 300)])
        select(host, "a", "b")
        const before = host.current!.cursor()
        host.current!.bridge!.distributeMembers("horizontal")
        flushAll()
        expect(at(host, "b")).toEqual({ x: 150, y: 300 })
        expect(host.current!.cursor()).toBe(before)
    })
})
