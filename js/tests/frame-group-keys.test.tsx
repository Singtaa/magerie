// Cmd+G groups the selected Frame members and Cmd+Shift+G ungroups (Figma's
// keys). Every kind joins a group (a picture and its caption), the group
// takes the front-most item's place, children keep their stacking, and the
// new group ends selected; ungroup selects what was inside. The keys run
// ahead of the board's Convert to Subgraph and Export Open Ports and stand
// down only when a board node other than the members' own Frame is selected.
// One press is one undo entry.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, pressKey, pointerSequence, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState, selectNode } from "./node-graph-utils"
import { applyGraphAction, createGraphNode, groupSelection, useGraphActions } from "../src/node-graph"
import type { FrameImageElement, Graph, GraphNode, TextObject, VectorGroup, VectorPath } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import "../src/nodes"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

function frame(id = "vf1", x = 100): GraphNode {
    return { id, type: "vectorFrame", x, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
}
const bar = (id: string, y: number, extra: Partial<VectorPath> = {}): VectorPath =>
    ({ id, anchors: [A(200, y), A(300, y), A(300, y + 20), A(200, y + 20)], closed: true, style: RED, frameId: "vf1", order: 0, ...extra })
const image = (id: string, order: number, extra: Partial<FrameImageElement> = {}): FrameImageElement =>
    ({ id, frameId: "vf1", x: 120, y: 120, width: 30, height: 20, rotation: 0, source: { kind: "asset", assetRef: "a" }, order, ...extra }) as FrameImageElement
const text = (id: string, order: number, extra: Partial<TextObject> = {}): TextObject =>
    ({ id, x: 120, y: 160, text: "Caption", fontFamily: "Inter", fontSize: 12, color: "#000000", frameId: "vf1", order, ...extra }) as unknown as TextObject

type Lists = { paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] }
const lists = (o: Partial<Lists>): Lists => ({ paths: [], groups: [], images: [], texts: [], ...o })
const made = (l: Lists, ids: string[]) => {
    const r = groupSelection(l, new Set(ids), { id: "n", name: "Group" })
    if (!r || r === "frames") throw new Error(`groupSelection gave ${String(r)}`)
    return r
}

describe("frame group keys - what a group takes (groupSelection)", () => {
    test("a picture and its caption group with the path between them, each keeping its place in the stack", () => {
        // Back to front: m1 (0), the image (1), m2 (2), the caption (3).
        const l = lists({ paths: [bar("m1", 200), bar("m2", 240, { order: 2 })], images: [image("i", 1)], texts: [text("t", 3)] })
        const r = made(l, ["t", "m1", "i", "m2"])
        expect([r.childPathIds, r.childImageIds, r.childTextIds, r.childGroupIds]).toEqual([["m1", "m2"], ["i"], ["t"], []])
        const g = applyGraphAction({ nodes: [frame()], connections: [], annotations: { strokes: [], ...l } }, { type: "createVectorGroup", ...r })
        const a = g.annotations!
        const order = (id: string) => [...a.paths!, ...a.images!, ...a.texts!].find(x => x.id === id)
        expect(["m1", "i", "m2", "t"].map(id => [order(id)?.parentId, order(id)?.order])).toEqual([["n", 0], ["n", 1], ["n", 2], ["n", 3]])
        expect(a.groups!.map(x => x.id)).toEqual(["n"])
    })

    test("the group takes the front-most item's parent and place", () => {
        // m1 is loose at the top level; m2 sits in g at order 5, in front.
        const l = lists({ paths: [bar("m1", 200), bar("m2", 240, { parentId: "g", order: 5 })], groups: [{ id: "g", frameId: "vf1", order: 1, name: "G" }] })
        const r = made(l, ["m1", "m2"])
        expect([r.group.parentId, r.group.order, r.group.frameId]).toEqual(["g", 5, "vf1"])
        // m1 is front-most when it sits after g at the top level.
        const r2 = made(lists({ ...l, paths: [bar("m1", 200, { order: 2 }), l.paths[1]] }), ["m1", "m2"])
        expect([r2.group.parentId, r2.group.order]).toEqual([undefined, 2])
    })

    test("an item inside another selected group stays in it", () => {
        const l = lists({ paths: [bar("m1", 200, { parentId: "g" }), bar("m2", 240, { order: 2 })], groups: [{ id: "g", frameId: "vf1", order: 1, name: "G" }] })
        const r = made(l, ["g", "m1", "m2"])
        expect([r.childGroupIds, r.childPathIds]).toEqual([["g"], ["m2"]])
    })

    test("members of two Frames: no group, and the caller says so", () => {
        const l = lists({ paths: [bar("m1", 200), bar("m2", 240, { frameId: "vf2" })] })
        expect(groupSelection(l, new Set(["m1", "m2"]), { id: "n", name: "Group" })).toBe("frames")
        expect(groupSelection(l, new Set(["nothing"]), { id: "n", name: "Group" })).toBe(null)
    })

    test("an older createVectorGroup (paths and groups only) replays as it did", () => {
        const l = lists({ paths: [bar("m1", 200), bar("m2", 240, { order: 1 })], images: [image("i", 2)] })
        const g = applyGraphAction({ nodes: [frame()], connections: [], annotations: { strokes: [], ...l } },
            { type: "createVectorGroup", group: { id: "n", frameId: "vf1", order: 0, name: "Group" }, childPathIds: ["m1", "m2"], childGroupIds: [] })
        const a = g.annotations!
        expect(a.paths!.map(p => [p.parentId, p.order])).toEqual([["n", 0], ["n", 1]])
        expect(a.images![0].parentId).toBe(undefined)
    })
})

// On the board.

const host: { undo: () => void; graph: () => Graph } = { undo: () => {}, graph: () => ({ nodes: [], connections: [] }) }

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.undo = undo
    host.graph = () => graph
    return (
        <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
    )
}

/** m1 (y 200..220) and m2 (y 240..260) loose in vf1; with `other`, an
 *  Invert node to the right of the Frame; with `grouped`, m1 alone in g1
 *  and m2 alone in g2. */
function mount(other = false, grouped = false): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const nodes = [frame(), ...(other ? [{ ...createGraphNode({ type: "invert", x: 700, y: 120 }), id: "other" }] : [])]
    const paths = grouped ? [bar("m1", 200, { parentId: "g1" }), bar("m2", 240, { parentId: "g2" })] : [bar("m1", 200), bar("m2", 240, { order: 1 })]
    const groups: VectorGroup[] = grouped ? [{ id: "g1", name: "A", frameId: "vf1", order: 0 }, { id: "g2", name: "B", frameId: "vf1", order: 1 }] : []
    const graph: Graph = { nodes, connections: [], annotations: { strokes: [], paths, groups } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    return log
}
function tap(x: number, y: number, modifiers = 0) {
    pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
    magerie.forceRender(); flushAll()
}
const groupKey = () => pressKey("g", "KeyG", CMD)
const ungroupKey = () => pressKey("g", "KeyG", CMD | SHIFT)
type Create = Extract<NodeGraphAction, { type: "createVectorGroup" }>
const creates = (log: NodeGraphAction[]) => log.filter((a): a is Create => a.type === "createVectorGroup")
const ungroups = (log: NodeGraphAction[]) => log.filter(a => a.type === "ungroupVectorGroup")
const parentOf = (id: string) => host.graph().annotations?.paths?.find(p => p.id === id)?.parentId
const selectedNodes = () => getNodeGraphDebugState().selectedNodeIds
/** Both bars, as members (Cmd picks the member itself). */
const pickBars = () => { tap(220, 210, CMD); tap(220, 250, CMD | SHIFT) }
const barsSelected = () => ["m1", "m2"].map(id => elementExists(`vector-path-selection-${id}`))

describe("frame group keys - on the board", () => {
    test("Cmd+G groups the selected members into one new group, which ends selected; one undo takes it back", () => {
        const log = mount()
        pickBars()
        groupKey()
        expect(creates(log).map(a => [a.childPathIds, a.childGroupIds])).toEqual([[["m1", "m2"], []]])
        const id = creates(log)[0].group.id
        expect([parentOf("m1"), parentOf("m2")]).toEqual([id, id])
        // The board did not take the key as Convert to Subgraph.
        expect(host.graph().nodes.map(n => n.type)).toEqual(["vectorFrame"])
        // Selected: the group's own box is up.
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        host.undo(); flushAll()
        expect([parentOf("m1"), parentOf("m2")]).toEqual([undefined, undefined])
    })

    test("Cmd+Shift+G ungroups the selected group and selects what was inside: Cmd+G groups the same members again", () => {
        const log = mount()
        pickBars()
        groupKey()
        const first = creates(log)[0]
        ungroupKey()
        expect(ungroups(log)).toEqual([{ type: "ungroupVectorGroup", groupId: first.group.id }])
        expect([parentOf("m1"), parentOf("m2")]).toEqual([undefined, undefined])
        expect(barsSelected()).toEqual([true, true])
        groupKey()
        expect(creates(log).map(a => a.childPathIds)).toEqual([["m1", "m2"], ["m1", "m2"]])
    })

    test("Cmd+Shift+G on two selected groups ungroups both, and one undo brings both back", () => {
        const log = mount(false, true)
        tap(220, 210)
        tap(220, 250, SHIFT)
        ungroupKey()
        // Liveness: both groups were selected, and the key ungrouped each.
        expect(ungroups(log).map(a => (a as { groupId: string }).groupId).sort()).toEqual(["g1", "g2"])
        expect([parentOf("m1"), parentOf("m2"), host.graph().annotations?.groups?.length]).toEqual([undefined, undefined, 0])
        expect(barsSelected()).toEqual([true, true])
        host.undo(); flushAll()
        expect([parentOf("m1"), parentOf("m2"), host.graph().annotations?.groups?.map(g => g.id)]).toEqual(["g1", "g2", ["g1", "g2"]])
    })

    test("with the members' own Frame node selected too, Cmd+G still groups them", () => {
        const log = mount()
        selectNode("vf1")
        pickBars()
        // The Frame node stays selected beside its picked members (decision 1).
        expect([selectedNodes(), barsSelected()]).toEqual([["vf1"], [true, true]])
        groupKey()
        expect(creates(log).map(a => a.childPathIds)).toEqual([["m1", "m2"]])
    })

    test("with another board node selected, the keys stand down for the board's own commands", () => {
        const log = mount(true)
        pickBars()
        selectNode("other", { shiftKey: true })
        // The members stay selected beside the other node.
        expect([selectedNodes(), barsSelected()]).toEqual([["other"], [true, true]])
        groupKey()
        ungroupKey()
        expect(creates(log).length).toBe(0)
        expect(ungroups(log).length).toBe(0)
        // Liveness: the same members alone, and the same key groups them.
        tap(1000, 700)
        pickBars()
        expect([selectedNodes(), barsSelected()]).toEqual([[], [true, true]])
        groupKey()
        expect(creates(log).map(a => a.childPathIds)).toEqual([["m1", "m2"]])
    })
})
