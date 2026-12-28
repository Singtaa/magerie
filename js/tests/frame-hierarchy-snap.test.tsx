// Snapping with groups as real parents (#993 with frame alignment): a drag
// that moves a group snaps the group's box, not the pressed member's; and
// on Windows, where Ctrl both picks a grouped member and drops snapping, the
// Ctrl that started a deep drag is deep's until it is let go.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getPathBounds, getElement, stubNative } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const CTRL = magerie.Modifier.Ctrl

// The Frame's centre is (300, 250).
const FRAME: GraphNode = { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
const bar = (id: string, y: number, parentId?: string): VectorPath =>
    ({ id, anchors: [A(150, y), A(250, y), A(250, y + 10), A(150, y + 10)], closed: true, style: RED, frameId: "vf1", ...(parentId ? { parentId } : {}) })
const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Pair" }

function mount(paths: VectorPath[], groups: VectorGroup[] = [G1]): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [FRAME], connections: [], annotations: { strokes: [], paths, groups } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    return log
}

/** Press at the bar's centre, then move by (dx, dy) in steps. */
function dragBy(id: string, dx: number, dy: number, modifiers = 0) {
    const b = getPathBounds(`vector-path-${id}`)!
    const x = b.x + b.width / 2, y = b.y + b.height / 2
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    for (const f of [0.25, 0.5, 0.75, 1]) { magerie.injectPointerEvent("move", x + dx * f, y + dy * f, { modifiers }); flushAll() }
    magerie.injectPointerEvent("up", x + dx, y + dy, { modifiers }); flushAll()
}

const lastGroupTranslate = (log: NodeGraphAction[]) => {
    const w = log.filter((a): a is Extract<NodeGraphAction, { type: "setVectorGroupProps" }> => a.type === "setVectorGroupProps" && a.transform !== undefined)
    if (w.length === 0) throw new Error(`no group move; actions: ${log.map(a => a.type).join(", ")}`)
    return w[w.length - 1].transform!.translate
}
const lastPathMove = (log: NodeGraphAction[], id: string) => {
    const w = log.filter((a): a is Extract<NodeGraphAction, { type: "updateVectorPath" }> => a.type === "updateVectorPath" && a.pathId === id)
    if (w.length === 0) throw new Error(`no move of ${id}; actions: ${log.map(a => a.type).join(", ")}`)
    return w[w.length - 1].anchors[0]
}

/** The runner restores the platform after the test, even one that throws. */
function onWindows(body: () => void) {
    stubNative(magerie, "platform", "windows")
    body()
}

describe("frame hierarchy snap: a group drag snaps the group's box", () => {
    test("the group's centre snaps to the Frame's centre, not the pressed bar's", () => {
        // Bars at y 180..190 and 280..290: the group's box centre is y 235.
        // Moved 13 down it is 248, 2 off the Frame's centre, so it lands on
        // 15. The pressed bar alone (y 193..203) has nothing near.
        const log = mount([bar("a", 180, "g1"), bar("b", 280, "g1")])
        dragBy("a", 40, 13)
        expect(lastGroupTranslate(log).y).toBe(15)
    })
})

describe("frame hierarchy snap: Ctrl on Windows", () => {
    test("a Ctrl-drag on a grouped bar moves it alone, and snaps", () => {
        onWindows(() => {
            // The bar's centre (200, 185) moved (98, 63) is (298, 248), 2 off
            // the Frame's centre each way: snapped, it moves (100, 65).
            const log = mount([bar("a", 180, "g1"), bar("b", 280, "g1")])
            dragBy("a", 98, 63, CTRL)
            const p = lastPathMove(log, "a")
            expect(p.x).toBe(250)
            expect(p.y).toBe(245)
        })
    })

    test("a Ctrl-drag on a bar in no group drops snapping, as before", () => {
        onWindows(() => {
            const log = mount([bar("a", 180)], [])
            dragBy("a", 98, 63, CTRL)
            const p = lastPathMove(log, "a")
            expect(p.x).toBe(248)
            expect(p.y).toBe(243)
        })
    })
})

describe("frame hierarchy snap: the group box snaps", () => {
    /** Tap a bar: its group is selected and its box comes up. */
    function selectGroup() {
        const b = getPathBounds("vector-path-a")!
        const x = b.x + b.width / 2, y = b.y + b.height / 2
        magerie.injectPointerEvent("down", x, y); flushAll()
        magerie.injectPointerEvent("up", x, y); flushAll()
        magerie.forceRender(); flushAll()
    }
    function dragHandle(testId: string, dx: number, dy: number) {
        const r = getElement(testId)!.getScreenRect()
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        magerie.injectPointerEvent("down", x, y); flushAll()
        for (const f of [0.25, 0.5, 0.75, 1]) { magerie.injectPointerEvent("move", x + dx * f, y + dy * f); flushAll() }
        magerie.injectPointerEvent("up", x + dx, y + dy); flushAll()
    }
    const lastGroupTransform = (log: NodeGraphAction[]) => {
        const w = log.filter((a): a is Extract<NodeGraphAction, { type: "setVectorGroupProps" }> => a.type === "setVectorGroupProps" && a.transform !== undefined)
        if (w.length === 0) throw new Error(`no group write; actions: ${log.map(a => a.type).join(", ")}`)
        return w[w.length - 1].transform!
    }

    test("its pivot drag snaps to the Frame's centre", () => {
        // The pivot starts at the group's centre, world (200, 235). Moved
        // (98, 13) it is 2 off the Frame's centre (300, 250): Frame-local (200, 150).
        const log = mount([bar("a", 180, "g1"), bar("b", 280, "g1")])
        selectGroup()
        dragHandle("lasso-transform-pivot", 98, 13)
        const t = lastGroupTransform(log)
        expect(t.pivot.x + t.translate.x).toBe(200)
        expect(t.pivot.y + t.translate.y).toBe(150)
    })

    test("its pivot snaps to the group's own corner", () => {
        // The group's box is x 150..250, y 180..290. The pivot moved from the
        // centre (200, 235) by (-48, -53) is 2 off the top-left corner: it
        // lands on (150, 180), Frame-local (50, 80).
        const log = mount([bar("a", 180, "g1"), bar("b", 280, "g1")])
        selectGroup()
        dragHandle("lasso-transform-pivot", -48, -53)
        const t = lastGroupTransform(log)
        expect(t.pivot.x + t.translate.x).toBe(50)
        expect(t.pivot.y + t.translate.y).toBe(80)
    })

    test("its pivot snaps to a member's centre inside the group", () => {
        // Bar a's centre is (200, 185). The pivot moved from (200, 235) by
        // (3, -48) is 3 and 2 off it: it lands there, Frame-local (100, 85).
        const log = mount([bar("a", 180, "g1"), bar("b", 280, "g1")])
        selectGroup()
        dragHandle("lasso-transform-pivot", 3, -48)
        const t = lastGroupTransform(log)
        expect(t.pivot.x + t.translate.x).toBe(100)
        expect(t.pivot.y + t.translate.y).toBe(85)
    })

    test("in the disk setup, its pivot snaps to the Frame's centre", () => {
        // frame-hierarchy-select's "Disk": bars x 200..300 at y 200..210 and
        // 240..250, centre (250, 225). Moved (48, 23) the pivot is 2 off the
        // Frame's centre (300, 250): Frame-local (200, 150).
        const disk = (id: string, y: number): VectorPath => ({ id, anchors: [A(200, y), A(300, y), A(300, y + 10), A(200, y + 10)], closed: true, style: RED, frameId: "vf1", parentId: "g1" })
        const log = mount([disk("a", 200), disk("b", 240)], [{ ...G1, name: "Disk" }])
        selectGroup()
        dragHandle("lasso-transform-pivot", 48, 23)
        const t = lastGroupTransform(log)
        expect(t.pivot.x + t.translate.x).toBe(200)
        expect(t.pivot.y + t.translate.y).toBe(150)
    })

    test("its corner resize snaps to the Frame's centre", () => {
        // The box is x 150..250; its right edge dragged 48 right is 2 off the
        // centre line x = 300, so it lands there: 150 wide, scale 1.5.
        const log = mount([bar("a", 180, "g1"), bar("b", 280, "g1")])
        selectGroup()
        dragHandle("lasso-transform-handle-corner-br", 48, 0)
        expect(lastGroupTransform(log).scale.x).toBe(1.5)
    })
})
