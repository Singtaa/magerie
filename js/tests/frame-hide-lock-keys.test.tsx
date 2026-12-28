// Cmd+Shift+H hides and Cmd+Shift+L locks, Figma's keys: a group's own
// visible / locked, a still Frame's member's own (#1009,
// frame-member-eye-lock.test.tsx), and a member's eye in an animated Frame
// (the state's or the playhead's key, as the Contents eye writes it). Like
// Figma, the key hides when anything selected shows, and shows when all of it
// is hidden. One press is one action and one undo entry
// (hideLockVectorItems), however many groups and Frames it writes.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, pressKey, pixelAt, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { FrameKeyframes } from "../src/node-types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

function frame(params: Record<string, unknown> = {}): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
/** Bars m1 (y 200..220) and m2 (y 240..260): both in g1, or m2 in g2 (or
 *  in no group) for the multi-write presses. */
type Layout = "oneGroup" | "twoGroups" | "groupAndLoose"
const bars = (layout: Layout): VectorPath[] => [
    { id: "m1", anchors: [A(200, 200), A(300, 200), A(300, 220), A(200, 220)], closed: true, style: RED, frameId: "vf1", parentId: "g1" },
    { id: "m2", anchors: [A(200, 240), A(300, 240), A(300, 260), A(200, 260)], closed: true, style: RED, frameId: "vf1", ...(layout === "oneGroup" ? { parentId: "g1" } : layout === "twoGroups" ? { parentId: "g2" } : {}) },
]
const groupsFor = (layout: Layout): VectorGroup[] => [
    { id: "g1", frameId: "vf1", order: 0, name: "Bars" },
    ...(layout === "twoGroups" ? [{ id: "g2", frameId: "vf1", order: 1, name: "More" }] : []),
]

/** The harness binds no Cmd+Z: tests undo through useGraphActions. */
const host: { undo: () => void; cursor: () => number; graph: () => Graph | null } = { undo: () => {}, cursor: () => 0, graph: () => null }

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.undo = undo
    host.graph = () => graph
    host.cursor = () => actionLog.getCursor()
    return (
        <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
    )
}

function mount(params: Record<string, unknown> = {}, layout: Layout = "oneGroup"): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [frame(params)], connections: [], annotations: { strokes: [], paths: bars(layout), groups: groupsFor(layout) } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    return log
}
function tap(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}
const isRed = (x: number, y: number) => { const p = pixelAt(x, y); return p.r > 200 && p.g < 80 && p.b < 80 }
const hideKey = () => pressKey("h", "KeyH", CMD | SHIFT)
const lockKey = () => pressKey("l", "KeyL", CMD | SHIFT)
type HideLock = Extract<NodeGraphAction, { type: "hideLockVectorItems" }>
const presses = (log: NodeGraphAction[]) => log.filter((a): a is HideLock => a.type === "hideLockVectorItems")
/** Each press's group writes, flattened, one per group. */
const groupProps = (log: NodeGraphAction[]) => presses(log).flatMap(a => a.items.filter(i => i.kind === "group").map(i => ({ groupId: i.id, visible: a.visible, locked: a.locked })))
/** The Frame's keys as the presses left them. */
const keyTracks = () => ((host.graph()!.nodes[0].params!.keyframes ?? { tracks: {} }) as FrameKeyframes).tracks
/** Any write outside the one action: a second undo entry per press. */
const strays = (log: NodeGraphAction[]) => log.filter(a => a.type === "setVectorGroupProps" || (a.type === "paramChange" && !a.interim))

describe("hide and lock keys - a group", () => {
    test("Cmd+Shift+H hides the selected group and shows it again", () => {
        const log = mount()
        // Liveness: drawn.
        expect(isRed(280, 250)).toBe(true)
        tap(220, 210)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        hideKey()
        expect(groupProps(log).map(a => a.visible)).toEqual([false])
        // Inside the box, off its handles: the art is gone.
        expect(isRed(280, 250)).toBe(false)
        hideKey()
        expect(groupProps(log).map(a => a.visible)).toEqual([false, true])
        expect(isRed(280, 250)).toBe(true)
    })

    test("Cmd+Shift+L locks the selected group: its box goes; again unlocks", () => {
        const log = mount()
        tap(220, 210)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        lockKey()
        expect(groupProps(log).map(a => a.locked)).toEqual([true])
        expect(elementExists("lasso-transform-bbox")).toBe(false)
        lockKey()
        expect(groupProps(log).map(a => a.locked)).toEqual([true, false])
        expect(elementExists("lasso-transform-bbox")).toBe(true)
    })
})

describe("hide and lock keys - members", () => {
    test("in an animated Frame, Cmd+Shift+H keys the selected members hidden at the playhead, one entry", () => {
        const log = mount({ keyframes: { playhead: 0.5, tracks: {} } })
        tap(220, 210, CMD)
        tap(220, 250, CMD | SHIFT)
        hideKey()
        expect(presses(log).length).toBe(1)
        const tracks = keyTracks()
        for (const id of ["m1", "m2"]) expect([id, tracks[id]?.visible?.find(k => k.t === 0.5)?.v]).toEqual([id, false])
        expect(strays(log).length).toBe(0)
        // The board draws it hidden.
        tap(450, 360)
        expect(isRed(280, 250)).toBe(false)
    })

    test("in a still Frame Cmd+Shift+H hides the member itself, not its group (#1009)", () => {
        const log = mount()
        tap(220, 210, CMD)
        // Liveness: the member itself is selected.
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        hideKey()
        const p = presses(log)
        expect(p.length).toBe(1)
        expect(p[0].items).toEqual([{ kind: "path", id: "m1" }])
        expect(p[0].visible).toBe(false)
        expect(strays(log).length).toBe(0)
        expect(host.graph()!.annotations!.paths!.find(x => x.id === "m1")!.visible).toBe(false)
        expect(isRed(280, 250)).toBe(true)
    })
})

describe("hide and lock keys - one press, one undo entry", () => {
    test("two groups selected: one press hides both, one undo shows both", () => {
        const log = mount({}, "twoGroups")
        tap(220, 210)
        tap(220, 250, SHIFT)
        // Both groups selected (no joint box yet): the press's write names both.
        const before = host.cursor()
        hideKey()
        expect(presses(log).length).toBe(1)
        expect(groupProps(log).map(g => `${g.groupId}:${g.visible}`).sort()).toEqual(["g1:false", "g2:false"])
        expect(strays(log).length).toBe(0)
        expect(host.cursor()).toBe(before + 1)
        expect(isRed(280, 210) || isRed(280, 250)).toBe(false)
        host.undo(); flushAll(); magerie.forceRender(); flushAll()
        expect(host.cursor()).toBe(before)
        expect(isRed(280, 210) && isRed(280, 250)).toBe(true)
    })

    test("two groups selected: one press locks both, one undo unlocks both", () => {
        const log = mount({}, "twoGroups")
        tap(220, 210)
        tap(220, 250, SHIFT)
        const before = host.cursor()
        lockKey()
        expect(groupProps(log).map(g => `${g.groupId}:${g.locked}`).sort()).toEqual(["g1:true", "g2:true"])
        expect(host.cursor()).toBe(before + 1)
        host.undo(); flushAll()
        expect(host.cursor()).toBe(before)
    })

    test("a group and a keyed member in an animated Frame: one press, one entry", () => {
        const log = mount({ keyframes: { playhead: 0.5, tracks: {} } }, "groupAndLoose")
        tap(220, 210)
        tap(220, 250, CMD | SHIFT)
        const before = host.cursor()
        hideKey()
        const p = presses(log)
        expect(p.length).toBe(1)
        expect(p[0].items.map(i => `${i.kind}:${i.id}`)).toEqual(["group:g1", "path:m2"])
        expect(p[0].visible).toBe(false)
        expect(keyTracks().m2?.visible?.find(k => k.t === 0.5)?.v).toBe(false)
        expect(strays(log).length).toBe(0)
        expect(host.cursor()).toBe(before + 1)
    })
})
