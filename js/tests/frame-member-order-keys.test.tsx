// Stacking order from the keyboard, Figma's keys: Cmd+] brings the selected
// members forward one step and Cmd+[ sends them back one; to front / back is
// Cmd+Option+] / [ on the Mac and Ctrl+Shift+] / [ on Windows. Each parent's
// children move on their own, selected neighbours as a block, one undo entry
// (reorderVectorItems), and the board draws the new order.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pressKey, pixelAt, click, getRect, primaryModifier } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import { reorderSelection } from "../src/node-graph/frame/frameMemberOrder"
import { ORDER_TO_FRONT_KEY } from "../src/node-graph/frame/useMemberOrderKeys"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import { isWindowsPlatform } from "../src/utils"

const CMD = primaryModifier()
const ALT = magerie.Modifier.Alt
const SHIFT = magerie.Modifier.Shift
/** To front: Cmd+Option on the Mac, Ctrl+Shift on Windows (Meta stands for the command key on both). */
const TO_FRONT = CMD | (isWindowsPlatform() ? SHIFT : ALT)

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

/** A filled 100x100 square at (x, y). */
function square(id: string, x: number, y: number, fill: string, order: number | undefined, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 100), a(x, y + 100)], closed: true,
        style: { fill, stroke: "none", strokeWidth: 0 }, frameId: "vf1",
        ...(order !== undefined ? { order } : {}), ...(parentId ? { parentId } : {}),
    }
}

describe("frame member order: the math", () => {
    const lists = (paths: VectorPath[], groups: VectorGroup[] = []) => ({ paths, groups, images: [], texts: [] })
    const orderOf = (items: { id: string; order: number }[]) => Object.fromEntries(items.map(i => [i.id, i.order]))
    const abc = () => [square("a", 0, 0, "#f00", 0), square("b", 0, 0, "#0f0", 1), square("c", 0, 0, "#00f", 2)]

    test("forward swaps with the next sibling up; backward with the one below", () => {
        expect(orderOf(reorderSelection(lists(abc()), new Set(["a"]), "forward"))).toEqual({ b: 0, a: 1 })
        expect(orderOf(reorderSelection(lists(abc()), new Set(["c"]), "backward"))).toEqual({ c: 1, b: 2 })
    })

    test("to front and to back go all the way; already there is nothing", () => {
        expect(orderOf(reorderSelection(lists(abc()), new Set(["a"]), "front"))).toEqual({ b: 0, c: 1, a: 2 })
        expect(orderOf(reorderSelection(lists(abc()), new Set(["c"]), "back"))).toEqual({ c: 0, a: 1, b: 2 })
        expect(reorderSelection(lists(abc()), new Set(["c"]), "forward")).toEqual([])
        expect(reorderSelection(lists(abc()), new Set(["a"]), "back")).toEqual([])
    })

    test("selected neighbours move as a block", () => {
        expect(orderOf(reorderSelection(lists(abc()), new Set(["a", "b"]), "forward"))).toEqual({ c: 0, a: 1, b: 2 })
    })

    test("ties (no stored order) still step: the list renumbers, and only what changes is written", () => {
        const tied = [square("a", 0, 0, "#f00", undefined), square("b", 0, 0, "#0f0", undefined)]
        // b reads as 0 already.
        expect(orderOf(reorderSelection(lists(tied), new Set(["a"]), "forward"))).toEqual({ a: 1 })
    })

    test("each parent's children move on their own", () => {
        const g: VectorGroup = { id: "g", frameId: "vf1", order: 0 }
        const paths = [square("a", 0, 0, "#f00", 0, "g"), square("b", 0, 0, "#0f0", 1, "g"), square("c", 0, 0, "#00f", 1)]
        // a goes up inside g; c (top level, above g) has nowhere to go.
        expect(orderOf(reorderSelection(lists(paths, [g]), new Set(["a", "c"]), "forward"))).toEqual({ b: 0, a: 1 })
        // A group moves among its siblings like a member.
        expect(orderOf(reorderSelection(lists(paths, [g]), new Set(["g"]), "front"))).toEqual({ c: 0, g: 1 })
    })
})

/** The harness binds no Cmd+Z: tests undo through useGraphActions. */
const host: { undo: () => void; cursor: () => number } = { undo: () => {}, cursor: () => 0 }

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.undo = undo
    host.cursor = () => actionLog.getCursor()
    return (
        <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
    )
}

/** Red (a, bottom), green (b) and blue (c, top) squares, all three
 *  overlapping at (260..300, 260..300). Nothing selected. */
function mountABC(): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [frame()], connections: [],
        annotations: { strokes: [], paths: [square("a", 200, 200, "#ff0000", 0), square("b", 230, 230, "#00ff00", 1), square("c", 260, 260, "#0000ff", 2)] },
    }
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    return log
}

/** A click on a's own corner, outside b and c. */
function selectA(): void {
    magerie.injectPointerEvent("down", 210, 210)
    magerie.injectPointerEvent("up", 210, 210)
    flushAll()
}

/** A click on the Frame's empty body: the selected path's edit chrome draws
 *  it on top, so the stacking reads with nothing selected. */
function deselect(): void {
    magerie.injectPointerEvent("down", 450, 360)
    magerie.injectPointerEvent("up", 450, 360)
    flushAll()
}

/** The colour drawn at the shared corner (where all three overlap). */
function topAt(x: number, y: number): "red" | "green" | "blue" | "other" {
    const p = pixelAt(x, y)
    if (p.r > 200 && p.g < 60 && p.b < 60) return "red"
    if (p.g > 200 && p.r < 60 && p.b < 60) return "green"
    if (p.b > 200 && p.r < 60 && p.g < 60) return "blue"
    return "other"
}

const orders = (log: NodeGraphAction[]) => log.filter(a => a.type === "reorderVectorItems") as Extract<NodeGraphAction, { type: "reorderVectorItems" }>[]

describe("frame member order: the keys", () => {
    test("Cmd+] brings the selected square up one step, and the board draws it there", () => {
        const log = mountABC()
        // Liveness: c is on top where all three overlap, b over a where two do.
        expect(topAt(280, 280)).toBe("blue")
        expect(topAt(250, 250)).toBe("green")
        selectA()
        pressKey("]", "BracketRight", CMD)
        const w = orders(log)
        expect(w.length).toBe(1)
        expect(Object.fromEntries(w[0].items.map(i => [i.id, i.order]))).toEqual({ b: 0, a: 1 })
        deselect()
        // a now covers b where only the two overlap; c still tops all three.
        expect(topAt(250, 250)).toBe("red")
        expect(topAt(280, 280)).toBe("blue")
    })

    test(`to front (${ORDER_TO_FRONT_KEY}) puts it over everything; one undo puts it back`, () => {
        const log = mountABC()
        selectA()
        const c0 = host.cursor()
        pressKey("]", "BracketRight", TO_FRONT)
        expect(orders(log).length).toBe(1)
        expect(host.cursor() - c0).toBe(1)
        deselect()
        expect(topAt(280, 280)).toBe("red")
        host.undo()
        flushAll()
        expect(topAt(280, 280)).toBe("blue")
        expect(topAt(250, 250)).toBe("green")
    })

    test("Cmd+[ on the bottom square writes nothing", () => {
        const log = mountABC()
        selectA()
        pressKey("[", "BracketLeft", CMD)
        // Liveness: the key reached the board (Cmd+] right after does write).
        expect(orders(log).length).toBe(0)
        pressKey("]", "BracketRight", CMD)
        expect(orders(log).length).toBe(1)
    })

    test("Contents lists the new order (its rows run front-most first, as Figma's layers do)", () => {
        const log = mountABC()
        selectA()
        showFrameContents()
        flushAll()
        const rowOrder = () => ["a", "b", "c"].sort((p, q) => getRect(`vfrow-${p}`).y - getRect(`vfrow-${q}`).y)
        expect(rowOrder()).toEqual(["c", "b", "a"])
        pressKey("]", "BracketRight", TO_FRONT)
        expect(orders(log).length).toBe(1)
        expect(rowOrder()).toEqual(["a", "c", "b"])
    })
})
