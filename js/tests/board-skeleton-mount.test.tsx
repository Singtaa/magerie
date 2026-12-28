// Skeleton-first mount (#917): a board of SKELETON_MIN_NODES or more paints
// its first frame as placeholders (each node's frame and name where it
// lands) and hydrates the real nodes a batch per frame. Each batch renders
// its own slots, never NodeGraph. A smaller board mounts whole, and a node
// added after the mount renders at once.
//
// The first frame of a 112-node real board went from 540 ms to the
// placeholders' cost (bench-app --board, numbers on #917).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getRect, expectElement, getPathBounds } from "./framework"
import { NodeGraph, createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import { SKELETON_MIN_NODES, _hydrateBoardsForTests } from "../src/node-graph/testing"
import type { Graph, GraphNode } from "../src/node-graph/types"
import "../src/nodes"

/** Chains of noise -> blur -> invert, ten to a row, as the open bench's. */
function board(count: number, prefix: string): Graph {
    const nodes: GraphNode[] = []
    const connections: Graph["connections"] = []
    for (let i = 0; i < count; i++) {
        const type = i % 3 === 0 ? "noise" : i % 3 === 1 ? "blur" : "invert"
        nodes.push(createGraphNode({ type, id: `${prefix}${i}`, x: (i % 10) * 250, y: Math.floor(i / 10) * 220 }))
        if (type !== "noise") {
            const a = nodes[i - 1], b = nodes[i]
            connections.push({ id: `${prefix}w${i}`, fromNodeId: a.id, fromPortId: a.outputs[0].id, toNodeId: b.id, toPortId: b.inputs.find(p => p.type === "image")!.id })
        }
    }
    return { nodes, connections }
}

const ids = (g: Graph) => g.nodes.map(n => n.id)
const placeholders = (g: Graph) => ids(g).filter(id => elementExists(`node-placeholder-${id}`)).length
const hydrated = (g: Graph) => ids(g).filter(id => elementExists(`node-${id}`)).length

/** One timer step: each fires the next hydration batch, in its own frame. */
function nextFrame(): void {
    magerie.advanceTime(1)
    flushAll()
}

describe("skeleton-first mount for a large board (#917)", () => {
    test("the first frame is placeholders; they hydrate a batch a frame, and NodeGraph renders none of it", () => {
        magerie.setWindowSize(1280, 800)
        const g = board(SKELETON_MIN_NODES + 10, "sk")
        const before = getNodeGraphRenderCount()
        mountTestHarness(<NodeGraph initialGraph={g} />)
        flushAll()
        const mountRenders = getNodeGraphRenderCount() - before
        expect(placeholders(g)).toBe(g.nodes.length)
        expect(hydrated(g)).toBe(0)
        expectElement("node-placeholder-sk0").toBeVisible()
        expectElement("node-placeholder-label-sk0").toBeVisible()
        expectElement("node-placeholder-label-sk0").toBeInsideOf("node-placeholder-sk0")
        expectElement("node-placeholder-label-sk0").toMeetWCAG("AA")
        expect(mountRenders).toBeGreaterThan(0)

        const afterMount = getNodeGraphRenderCount()
        const shown: number[] = []
        for (let frame = 0; frame < 200 && placeholders(g) > 0; frame++) {
            nextFrame()
            shown.push(hydrated(g))
        }
        console.log(`[#917] ${g.nodes.length} nodes: mount renders ${mountRenders}, hydrated per frame ${shown.join(",")}`)
        expect(placeholders(g)).toBe(0)
        expect(hydrated(g)).toBe(g.nodes.length)
        // Progressive: some frame showed a part of the board.
        expect(shown.some(n => n > 0 && n < g.nodes.length)).toBe(true)
        expect(getNodeGraphRenderCount() - afterMount).toBe(0)
    })

    test("a placeholder stands where its node lands, at its width", () => {
        magerie.setWindowSize(1280, 800)
        const g = board(SKELETON_MIN_NODES, "sp")
        mountTestHarness(<NodeGraph initialGraph={g} initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        const ph = getRect("node-placeholder-sp1")
        _hydrateBoardsForTests()
        flushAll()
        expect(elementExists("node-placeholder-sp1")).toBe(false)
        const real = getRect("node-sp1")
        expect(Math.abs(ph.x - real.x)).toBeLessThanOrEqual(1)
        expect(Math.abs(ph.y - real.y)).toBeLessThanOrEqual(1)
        expect(Math.abs(ph.width - real.width)).toBeLessThanOrEqual(1)
    })

    test("a wire to a placeholder draws where it will stay once both ends are real", () => {
        magerie.setWindowSize(1280, 800)
        const g = board(SKELETON_MIN_NODES, "sw")
        mountTestHarness(<NodeGraph initialGraph={g} initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        expect(elementExists("node-placeholder-sw1")).toBe(true)
        const during = getPathBounds("connection-sww1")
        expect(during).not.toBeNull()
        expect(during!.width).toBeGreaterThan(0)
        _hydrateBoardsForTests()
        flushAll()
        expect(elementExists("node-sw1")).toBe(true)
        const real = getPathBounds("connection-sww1")!
        for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(during![k] - real[k])).toBeLessThanOrEqual(1)
    })

    test("a board under the threshold mounts whole", () => {
        const g = board(SKELETON_MIN_NODES - 1, "sm")
        mountTestHarness(<NodeGraph initialGraph={g} />)
        flushAll()
        expect(placeholders(g)).toBe(0)
        expect(hydrated(g)).toBe(g.nodes.length)
    })

    test("skeletonMount={false} mounts a large board whole", () => {
        const g = board(SKELETON_MIN_NODES + 5, "so")
        mountTestHarness(<NodeGraph initialGraph={g} skeletonMount={false} />)
        flushAll()
        expect(placeholders(g)).toBe(0)
        expect(hydrated(g)).toBe(g.nodes.length)
    })

    test("a node added after the mount renders at once, while the rest still hydrate", () => {
        const g = board(SKELETON_MIN_NODES + 10, "sa")
        let setGraph: ((g: Graph) => void) | null = null
        function Host() {
            const [graph, set] = React.useState(g)
            setGraph = set
            return <NodeGraph initialGraph={graph} />
        }
        mountTestHarness(<Host />)
        flushAll()
        expect(placeholders(g)).toBe(g.nodes.length)
        const added = createGraphNode({ type: "noise", id: "sa-new", x: 0, y: 2000 })
        setGraph!({ ...g, nodes: [...g.nodes, added] })
        flushAll()
        expect(elementExists("node-sa-new")).toBe(true)
        expect(elementExists("node-placeholder-sa-new")).toBe(false)
        expect(placeholders(g)).toBeGreaterThan(0)
        _hydrateBoardsForTests()
        flushAll()
        expect(hydrated(g)).toBe(g.nodes.length)
    })
})
