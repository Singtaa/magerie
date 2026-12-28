// A selected Frame member's keys, the OS's way (#926 A10 step 6b): Delete,
// an arrow nudge and Cmd+D each do the member action exactly once, and the
// node keys under them never run. The member keys register in effects, a
// later registration first while both are live, so this pins their order
// while the late Frame hooks move below NodeGraph
// (docs/frame-member-store-design.md, "Key order"). Three ways in: a plain
// selection; a tool switch with the selection up, after which every member
// handler goes live in one commit; and a remount (a Subgraph step or a
// document switch bumps NodeGraph's key), after which no handler of the old
// board may still run.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; two squares in it.
import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence, wallSleep, primaryModifier, elementExists } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { DesignTool } from "../src/components"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

const MUST = { mustRun: "the OS key path: a broken sender must fail, not skip" }
const CMD = primaryModifier()

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        // Snapping off: the nudge lands exactly.
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function square(id: string, x: number, y: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 60, y), a(x + 60, y + 60), a(x, y + 60)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", order: 0,
    }
}

interface Host {
    graph: Graph
    setTool: (tool: DesignTool) => void
    remount: () => void
}

function Board({ host }: { host: { current: Host | null } }) {
    const initial: Graph = {
        nodes: [frame()], connections: [],
        annotations: { strokes: [], paths: [square("p1", 130, 140), square("p2", 330, 140)], groups: [] },
    }
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const [tool, setTool] = React.useState<DesignTool>("pointer")
    const [mount, setMount] = React.useState(0)
    host.current = { graph, setTool, remount: () => setMount(m => m + 1) }
    return (
        <NodeGraphTestWrapper
            key={mount}
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool={tool}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function settle(): void {
    advanceFrames(2)
    flushAll()
    hideFrameContents()
    magerie.setFocusByTestId("node-graph")
    flushAll()
}

function mount(): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board host={host} />)
    settle()
    return host
}

/** One key the OS's way; fails the test if the platform could not send it. */
function osKey(code: string, modifiers = 0) {
    expect(magerie._sendOSKeyForTests(code, modifiers, "press")).toBe(true)
    flushAll()
}

/** Until everything posted to the OS main queue before now has run (a menu
 *  item's action is posted there), or 2 s. */
async function drainOSMainQueue() {
    let ran = false
    expect(magerie._postToOSMainQueueForTests(() => { ran = true })).toBe(true)
    const t0 = Date.now()
    while (!ran && Date.now() - t0 < 2000) await wallSleep(1)
    expect(ran).toBe(true)
    flushAll()
}

const paths = (host: { current: Host | null }) => host.current!.graph.annotations?.paths ?? []
const left = (host: { current: Host | null }, id: string) => Math.min(...paths(host).find(p => p.id === id)!.anchors.map(q => q.x))
const hasFrame = (host: { current: Host | null }) => host.current!.graph.nodes.some(n => n.id === "vf1")
// The selected member's box: up while one is selected under the Pointer.
const boxUp = () => elementExists("lasso-transform-bbox")

function select(x: number, y: number): void {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    flushAll()
    magerie.setFocusByTestId("node-graph")
    flushAll()
}

/** With p1 selected: a nudge moves it 1, Cmd+D adds one copy, Delete takes
 *  one member; the Frame and p2 stay. */
async function eachKeyOnce(host: { current: Host | null }): Promise<void> {
    const x0 = left(host, "p1")
    osKey("ArrowRight")
    await drainOSMainQueue()
    expect(left(host, "p1")).toBe(x0 + 1)

    osKey("KeyD", CMD)
    await drainOSMainQueue()
    expect(paths(host)).toHaveLength(3)

    osKey("Backspace")
    await drainOSMainQueue()
    expect(paths(host)).toHaveLength(2)
    expect(paths(host).some(p => p.id === "p2")).toBe(true)
    expect(left(host, "p2")).toBe(330)
    expect(hasFrame(host)).toBe(true)
}

describe("frame member keys, the OS's way: each acts once", () => {
    test("a selected member: Delete, an arrow nudge and Cmd+D", MUST, async () => {
        const host = mount()
        expect(boxUp()).toBe(false)
        select(160, 170)
        expect(boxUp()).toBe(true)
        await eachKeyOnce(host)
    })

    test("the Pointer off and back on with the member selected: every member handler goes live in one commit", MUST, async () => {
        const host = mount()
        select(160, 170)
        expect(boxUp()).toBe(true)
        host.current!.setTool("pen")
        flushAll()
        // Liveness: the Pen took the Pointer's member chrome down.
        expect(boxUp()).toBe(false)
        host.current!.setTool("pointer")
        settle()
        expect(boxUp()).toBe(true)
        await eachKeyOnce(host)
    })

    test("after the board remounts, Delete removes the one member selected on the new board", MUST, async () => {
        const host = mount()
        // The old board's selection: a handler left from it would take p2.
        select(360, 170)
        expect(boxUp()).toBe(true)
        host.current!.remount()
        settle()
        // A fresh board: its store starts empty.
        expect(boxUp()).toBe(false)
        select(160, 170)
        expect(boxUp()).toBe(true)

        osKey("Backspace")
        await drainOSMainQueue()
        expect(paths(host).map(p => p.id)).toEqual(["p2"])
        expect(hasFrame(host)).toBe(true)
    })
})
