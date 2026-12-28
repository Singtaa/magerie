// Delete on a selected group removes it and everything in it, one undo step
// (hotkeys review, K2 and K3). The arrow key is the liveness gate:
// it moves the group only when the group really is selected.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. p1 loose; p2, p3 in g1; p4 in g2.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, pressKey, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath, VectorGroup } from "../src/graph-model"

const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
const G2: VectorGroup = { id: "g2", frameId: "vf1", order: 2 }
const PATHS = [
    rect("p1", 130, 140, 60, 60, 0),
    rect("p2", 230, 140, 40, 40, 0, "g1"),
    rect("p3", 290, 140, 40, 40, 1, "g1"),
    rect("p4", 230, 260, 40, 40, 0, "g2"),
]

interface Host { graph: Graph; bridge: GraphCommandBridge | null; undo: () => void }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host } }) {
    const { graph, handleAction, actionLog, undo } = useGraphActions(initial)
    host.current.graph = graph
    host.current.undo = undo
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.current.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, bridge: null, undo: () => {} } }
    magerie.setWindowSize(1200, 900)
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: PATHS, groups: [G1, G2] } }
    mountTestHarness(<RoundTrip initial={initial} host={host} />)
    flushAll()
    advanceFrames(2)
    hideFrameContents()
    return host
}

function tap(x: number, y: number, modifiers = 0) {
    clickAt(x, y, modifiers ? { modifiers } : undefined)
    advanceFrames(1)
}

function key(k: string, code: string) {
    pressKey(k, code)
    advanceFrames(1)
}

const groupIds = (h: { current: Host }) => (h.current.graph.annotations?.groups ?? []).map(g => g.id)
const pathIds = (h: { current: Host }) => (h.current.graph.annotations?.paths ?? []).map(p => p.id)
/** Drawn left edge: a lone selected group nudges by its rest translate. */
const left = (h: { current: Host }, id: string) => {
    const a = h.current.graph.annotations!
    const p = a.paths!.find(q => q.id === id)!
    const tx = a.groups?.find(g => g.id === p.parentId)?.transform?.translate.x ?? 0
    return Math.min(...p.anchors.map(q => q.x)) + tx
}

/** Arrow right, then left: true when the press moved `probe`, i.e. its group
 *  is selected. Leaves the board as it was. */
function selectedGate(h: { current: Host }, probe: string): boolean {
    const x0 = left(h, probe)
    key("ArrowRight", "ArrowRight")
    const moved = left(h, probe) !== x0
    key("ArrowLeft", "ArrowLeft")
    return moved
}

describe("frame group delete: a selected group owns Delete", () => {
    test("K2 a group alone: Delete removes it and its shapes, one undo step", () => {
        const host = mount()
        tap(250, 160)
        expect(selectedGate(host, "p2")).toBe(true)
        key("Backspace", "Backspace")
        expect({ groups: groupIds(host), paths: pathIds(host) }).toEqual({ groups: ["g2"], paths: ["p1", "p4"] })
        host.current.undo()
        flushAll()
        expect({ groups: groupIds(host), paths: pathIds(host) }).toEqual({ groups: ["g1", "g2"], paths: ["p1", "p2", "p3", "p4"] })
    })

    test("K3 Frame title clicked, then a group: Delete takes the group, keeps the Frame", () => {
        const host = mount()
        const t = magerie.findElementByTestId("node-title-vf1")!.getScreenRect()
        tap(t.x + t.width / 2, t.y + t.height / 2)
        const afterTitle = host.current.bridge!.getSelectedNodeIds()
        tap(250, 160)
        expect({ afterTitle, gate: selectedGate(host, "p2") }).toEqual({ afterTitle: ["vf1"], gate: true })
        key("Delete", "Delete")
        expect({ nodes: host.current.graph.nodes.map(n => n.id), groups: groupIds(host) }).toEqual({ nodes: ["vf1"], groups: ["g2"] })
    })

    test("two groups and a loose shape: all go; the groups are one undo step", () => {
        const host = mount()
        tap(250, 160)
        tap(250, 280, SHIFT)
        tap(160, 170, SHIFT)
        expect(selectedGate(host, "p4")).toBe(true)
        key("Backspace", "Backspace")
        expect({ groups: groupIds(host), paths: pathIds(host) }).toEqual({ groups: [], paths: [] })
        host.current.undo() // the loose shape
        flushAll()
        host.current.undo() // both groups
        flushAll()
        expect({ groups: groupIds(host), paths: pathIds(host) }).toEqual({ groups: ["g1", "g2"], paths: ["p1", "p2", "p3", "p4"] })
    })

    test("a group and a shape inside it: one undo step brings both back", () => {
        const host = mount()
        tap(250, 160)
        tap(310, 160, SHIFT | primaryModifier())
        expect(selectedGate(host, "p2")).toBe(true)
        key("Backspace", "Backspace")
        expect({ groups: groupIds(host), paths: pathIds(host) }).toEqual({ groups: ["g2"], paths: ["p1", "p4"] })
        host.current.undo()
        flushAll()
        expect({ groups: groupIds(host), paths: pathIds(host) }).toEqual({ groups: ["g1", "g2"], paths: ["p1", "p2", "p3", "p4"] })
    })
})
