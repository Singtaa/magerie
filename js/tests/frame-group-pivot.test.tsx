// A group's pivot, set accurately and easily: on the board the pivot dot
// snaps to the nine points of the group's box (its corners, edge middles and
// centre), turned with the group, as well as to the members' centres. Pivot X
// and Y type it exactly.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. Bar a is x 150..250, y 150..190; bar b x 300..400, y 230..270:
// the group's box is x 150..400, y 150..270 (Frame space 50..300, 50..170),
// its centre (275, 210), a point no member's edge or centre lines up with.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, getPathBounds, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroupTransform } from "../src/graph-model"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const DEG = Math.PI / 180

const FRAME: GraphNode = {
    id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
    inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
    params: { width: 400, height: 300, clipContents: false },
}

const rect = (id: string, x: number, y: number, w: number, h: number): VectorPath => ({
    id, anchors: [A(x, y), A(x + w, y), A(x + w, y + h), A(x, y + h)], closed: true, style: RED, frameId: "vf1", parentId: "g1",
})

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(transform?: VectorGroupTransform): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [FRAME],
        connections: [],
        annotations: {
            strokes: [],
            paths: [rect("a", 150, 150, 100, 40), rect("b", 300, 230, 100, 40)],
            groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group", ...(transform ? { transform } : {}) }],
        },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    return log
}

const groupWrites = (log: NodeGraphAction[]) =>
    log.filter((a): a is Extract<NodeGraphAction, { type: "setVectorGroupProps" }> => a.type === "setVectorGroupProps" && a.transform !== undefined && !("interim" in a && a.interim))

/** Where the group's transform draws a point of its own space. */
function drawn(t: VectorGroupTransform, x: number, y: number) {
    const dx = (x - t.pivot.x) * t.scale.x, dy = (y - t.pivot.y) * t.scale.y
    const c = Math.cos(t.rotation), s = Math.sin(t.rotation)
    return { x: dx * c - dy * s + t.pivot.x + t.translate.x, y: dx * s + dy * c + t.pivot.y + t.translate.y }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

describe("the pivot dot snaps to the group's nine points", () => {
    function selectGroupOnBoard() {
        const b = getPathBounds("vector-path-a")!
        const x = b.x + b.width / 2, y = b.y + b.height / 2
        pointerSequence([{ type: "down", x, y }])
        pointerSequence([{ type: "up", x, y }])
        magerie.forceRender(); flushAll()
    }
    function dragPivot(dx: number, dy: number) {
        const r = getElement("lasso-transform-pivot")!.getScreenRect()
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        // A flush after each sample, as a real drag's frames.
        pointerSequence([{ type: "down", x, y }])
        for (const f of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: x + dx * f, y: y + dy * f }])
        pointerSequence([{ type: "up", x: x + dx, y: y + dy }])
    }
    const placed = (log: NodeGraphAction[]) => {
        const w = groupWrites(log)
        if (w.length === 0) throw new Error(`no group write; actions: ${log.map(a => a.type).join(", ")}`)
        const t = w[w.length - 1].transform!
        return { x: t.pivot.x + t.translate.x, y: t.pivot.y + t.translate.y }
    }

    test("the middle of the box's bottom edge", () => {
        // From the centre (275, 210) down 58 and right 2: 2 off the bottom
        // middle (275, 270) each way. Frame space (175, 170).
        const log = mount()
        selectGroupOnBoard()
        dragPivot(2, 58)
        expect(placed(log)).toEqual({ x: 175, y: 170 })
    })

    test("a turned group's own corner, turned with it", () => {
        // Turned 30 degrees about its centre (Frame space 175, 110): its own
        // top-left (50, 50) is drawn at (175 + (-125 cos 30 + 60 sin 30),
        // 110 + (-125 sin 30 - 60 cos 30)). The dot is dragged to 2 px off it.
        const turned: VectorGroupTransform = { pivot: { x: 175, y: 110 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 30 * DEG, opacity: 1 }
        const corner = drawn(turned, 50, 50)
        const log = mount(turned)
        selectGroupOnBoard()
        dragPivot(Math.round(corner.x - 175) + 2, Math.round(corner.y - 110) - 2)
        const p = placed(log)
        expect(near(p.x, corner.x) && near(p.y, corner.y)).toBe(true)
    })
})
