// Frame groups as real parents (#993, docs/frame-hierarchy-design.md,
// Editing): every structural edit keeps every element where it is on screen.
// Group, reparent and ungroup re-express what they move by the change in its
// chain, at the playhead; the result rides the action, so the reducer and
// the board apply the same numbers and undo restores them exactly.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { NodeGraphAction } from "../src/node-graph/types"
import { elementFrameBounds } from "../src/frame-hierarchy"
import type { FrameScene } from "../src/frame-hierarchy"
import {
    applyReparentVectorItem, applyCreateVectorGroup, applyUngroupVectorGroup, reexpressStructure, applyReexpression, applyGraphAction, useGraphActions,
} from "../src/node-graph"
import type { Graph, GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../src/graph-model"
import type { VectorFrameParams } from "../src/node-types"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const STYLE = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const XF = (o: Partial<VectorGroupTransform>): VectorGroupTransform => ({
    pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, ...o,
})

// The Frame sits off the origin, so a missed origin shows.
function frame(params: Partial<VectorFrameParams> = {}): GraphNode {
    return { id: "f", type: "vectorFrame", x: 100, y: 50, width: 200, height: 200, label: "Frame", inputs: [], outputs: [], params: { width: 200, height: 200, ...params } as Record<string, unknown> }
}
/** World-space square, top-left at (x, y). */
function square(id: string, x: number, y: number, size: number, parentId?: string): VectorPath {
    return { id, anchors: [A(x, y), A(x + size, y), A(x + size, y + size), A(x, y + size)], closed: true, style: STYLE, frameId: "f", order: 0, ...(parentId ? { parentId } : {}) }
}
function image(id: string, x: number, y: number, parentId?: string): FrameImageElement {
    return { id, frameId: "f", x, y, width: 30, height: 20, rotation: 0.2, source: { kind: "asset", assetRef: "a" }, order: 0, ...(parentId ? { parentId } : {}) } as FrameImageElement
}
function text(id: string, x: number, y: number, parentId?: string): TextObject {
    return { id, x, y, text: "Hi", fontFamily: "Inter", fontSize: 12, color: "#000000", frameId: "f", rotation: 10, ...(parentId ? { parentId } : {}) } as unknown as TextObject
}

interface World { node: GraphNode; paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] }
const scene = (w: World, time?: number): FrameScene => ({ frame: w.node, paths: w.paths, groups: w.groups, images: w.images, texts: w.texts, time })

/** Every element's drawn box, Frame space, at the playhead (or `time`). */
function boxes(w: World, ids: string[], time?: number) {
    return ids.map(id => elementFrameBounds(scene(w, time), id))
}
function sameBoxes(a: ReturnType<typeof boxes>, b: ReturnType<typeof boxes>, eps = 1e-6) {
    expect(a.length).toBe(b.length)
    a.forEach((ba, i) => {
        const bb = b[i]
        expect(ba !== null && bb !== null).toBe(true)
        if (!ba || !bb) return
        for (const k of ["minX", "minY", "maxX", "maxY"] as const) {
            if (Math.abs(ba[k] - bb[k]) >= eps) console.log(`box ${i} ${k}: ${ba[k]} vs ${bb[k]}`)
            expect(Math.abs(ba[k] - bb[k]) < eps).toBe(true)
        }
    })
}

/** A membership op, then its re-expression, as the reducer runs them. */
function edit(w: World, op: (w: World) => { paths: VectorPath[]; groups: VectorGroup[]; images?: FrameImageElement[]; texts?: TextObject[] }): { after: World; dropped: boolean } {
    const moved = op(w)
    const lists = { paths: moved.paths, groups: moved.groups, images: moved.images ?? w.images, texts: moved.texts ?? w.texts }
    const r = reexpressStructure(w.node, { paths: w.paths, groups: w.groups, images: w.images, texts: w.texts }, lists)
    const out = applyReexpression(lists, r)
    const node = r.frameParams ? { ...w.node, params: r.frameParams as unknown as Record<string, unknown> } : w.node
    return { after: { node, paths: out.paths, groups: out.groups, images: out.images, texts: out.texts }, dropped: !!r.droppedKeys }
}

const turned = (id: string, parentId?: string): VectorGroup => ({ id, frameId: "f", order: 0, ...(parentId ? { parentId } : {}), transform: XF({ pivot: { x: 60, y: 60 }, rotation: 0.7, scale: { x: 1.5, y: 1.5 }, translate: { x: 10, y: -5 } }) })

describe("frame hierarchy reparent (#993): a structural edit keeps every element where it is", () => {
    test("a path, an image and a text dragged out of a turned group stay put", () => {
        const w: World = { node: frame(), paths: [square("p", 140, 90, 20, "g")], groups: [turned("g")], images: [image("i", 150, 120, "g")], texts: [text("t", 130, 80, "g")] }
        const before = boxes(w, ["p", "i"])
        let { after } = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "path", id: "p", parentId: null, frameId: "f", order: 0 }, x.images, x.texts))
        after = edit(after, x => applyReparentVectorItem(x.paths, x.groups, { kind: "image", id: "i", parentId: null, frameId: "f", order: 1 }, x.images, x.texts)).after
        sameBoxes(boxes(after, ["p", "i"]), before)
        // The text's top-left goes where the chain drew it, and it turns and grows by it.
        const t0 = w.texts[0]
        const tAfter = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "text", id: "t", parentId: null, frameId: "f", order: 0 }, x.images, x.texts)).after.texts[0]
        const g = w.groups[0].transform!
        const c = Math.cos(g.rotation), s = Math.sin(g.rotation)
        const lx = t0.x - 100 - g.pivot.x, ly = t0.y - 50 - g.pivot.y
        expect(Math.abs(tAfter.x - (100 + g.pivot.x + g.translate.x + 1.5 * (c * lx - s * ly))) < 1e-6).toBe(true)
        expect(Math.abs(tAfter.y - (50 + g.pivot.y + g.translate.y + 1.5 * (s * lx + c * ly))) < 1e-6).toBe(true)
        expect(Math.abs((tAfter.rotation ?? 0) - (10 + (0.7 * 180) / Math.PI)) < 1e-6).toBe(true)
        expect(Math.abs(tAfter.fontSize - 18) < 1e-6).toBe(true)
    })

    test("a path moved between two transformed groups stays put", () => {
        const w: World = { node: frame(), paths: [square("p", 140, 90, 20, "a"), square("q", 170, 90, 10, "b")], groups: [turned("a"), { id: "b", frameId: "f", order: 1, transform: XF({ pivot: { x: 20, y: 20 }, rotation: -1.1, translate: { x: 30, y: 0 } }) }], images: [], texts: [] }
        const before = boxes(w, ["p", "q"])
        const { after } = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "path", id: "p", parentId: "b", frameId: "f", order: 1 }, x.images, x.texts))
        expect(after.paths[0].parentId).toBe("b")
        sameBoxes(boxes(after, ["p", "q"]), before)
    })

    test("a moved group takes the change in its rest transform, and its children are untouched", () => {
        const w: World = {
            node: frame(),
            paths: [square("p", 140, 90, 20, "inner"), square("q", 120, 120, 10, "inner")],
            groups: [turned("outer"), { id: "inner", frameId: "f", order: 0, parentId: "outer", transform: XF({ pivot: { x: 50, y: 50 }, rotation: 0.3 }) }],
            images: [], texts: [],
        }
        const before = boxes(w, ["p", "q", "inner"])
        const { after } = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "group", id: "inner", parentId: null, frameId: "f", order: 1 }, x.images, x.texts))
        expect(after.paths).toEqual(w.paths)
        expect(after.groups.find(g => g.id === "inner")!.transform !== w.groups[1].transform).toBe(true)
        sameBoxes(boxes(after, ["p", "q", "inner"]), before)
    })

    test("a group made inside a turned parent moves nothing, and children from another parent stay put too", () => {
        const w: World = { node: frame(), paths: [square("p", 140, 90, 20, "g"), square("q", 170, 120, 10, "g"), square("r", 120, 60, 10)], groups: [turned("g")], images: [], texts: [] }
        const before = boxes(w, ["p", "q", "r"])
        const fresh: VectorGroup = { id: "n", frameId: "f", order: 1, parentId: "g" }
        const same = edit(w, x => applyCreateVectorGroup(x.paths, x.groups, { group: fresh, childPathIds: ["p", "q"], childGroupIds: [] })).after
        // Same parent: the geometry is not touched at all.
        expect(same.paths.map(p => p.anchors)).toEqual(w.paths.map(p => p.anchors))
        sameBoxes(boxes(same, ["p", "q", "r"]), before)
        // r comes in from the top level, under the turned g: it is re-expressed.
        const mixed = edit(w, x => applyCreateVectorGroup(x.paths, x.groups, { group: fresh, childPathIds: ["p", "r"], childGroupIds: [] })).after
        sameBoxes(boxes(mixed, ["p", "q", "r"]), before)
    })

    test("an image and a text grouped into a turned parent from the top level stay where they are drawn (Cmd+G)", () => {
        const w: World = { node: frame(), paths: [square("p", 140, 90, 20, "g")], groups: [turned("g")], images: [image("i", 120, 130)], texts: [text("t", 160, 140)] }
        // A text box as the engine lays it out: at the text's origin, sized by its font.
        const withText = (v: World): FrameScene => ({ ...scene(v), textRect: id => { const t = v.texts.find(x => x.id === id)!; return { x: t.x, y: t.y, width: 4 * t.fontSize, height: 1.2 * t.fontSize } } })
        const drawn = (v: World) => ["p", "i", "t"].map(id => elementFrameBounds(withText(v), id))
        const before = drawn(w)
        const fresh: VectorGroup = { id: "n", frameId: "f", order: 1, parentId: "g" }
        const { after } = edit(w, x => applyCreateVectorGroup(x.paths, x.groups, { group: fresh, childPathIds: ["p"], childGroupIds: [], childImageIds: ["i"], childTextIds: ["t"] }, x.images, x.texts))
        expect([after.images[0].parentId, after.texts[0].parentId]).toEqual(["n", "n"])
        // Liveness: the text did move to stay put (it went under the turn).
        expect(after.texts[0].x !== w.texts[0].x).toBe(true)
        sameBoxes(drawn(after), before)
    })

    test("ungroup bakes the group's step at the playhead, drops its keys and says so", () => {
        const params: Partial<VectorFrameParams> = {
            keyframes: {
                fps: 10, duration: 1, playhead: 0.5, tracks: {
                    g: { pivot: { x: 70, y: 70 }, rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 1 }] },
                },
            },
        }
        const w: World = { node: frame(params), paths: [square("p", 140, 90, 20, "g")], groups: [turned("g"), { id: "child", frameId: "f", order: 1, parentId: "g", transform: XF({ pivot: { x: 10, y: 10 }, rotation: 0.2 }) }], images: [image("i", 150, 120, "child")], texts: [] }
        const before = boxes(w, ["p", "i", "child"])
        const { after, dropped } = edit(w, x => applyUngroupVectorGroup(x.paths, x.groups, "g", x.images, x.texts))
        expect(dropped).toBe(true)
        expect(after.groups.map(g => g.id)).toEqual(["child"])
        expect("g" in ((after.node.params as unknown as VectorFrameParams).keyframes!.tracks)).toBe(false)
        sameBoxes(boxes(after, ["p", "i", "child"]), before)
    })

    test("a child's own keys follow it out of a turned group, at every time", () => {
        const params: Partial<VectorFrameParams> = {
            keyframes: {
                fps: 10, duration: 1, playhead: 0, tracks: {
                    // A track records its pivot on its first key, as the editor writes it.
                    p: { pivot: { x: 50, y: 50 }, rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 1.2 }], translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 15, y: 5 } }] },
                },
            },
        }
        const w: World = { node: frame(params), paths: [square("p", 140, 90, 20, "g")], groups: [turned("g")], images: [], texts: [] }
        const { after, dropped } = edit(w, x => applyUngroupVectorGroup(x.paths, x.groups, "g", x.images, x.texts))
        // g had no keys of its own: nothing was dropped.
        expect(dropped).toBe(false)
        for (const t of [0, 0.4, 1]) sameBoxes(boxes(after, ["p"], t), boxes(w, ["p"], t))
    })

    test("a turning group with no stored pivot keeps its other members still when one leaves", () => {
        const params: Partial<VectorFrameParams> = { keyframes: { fps: 10, duration: 1, playhead: 0.5, tracks: { g: { rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 1.5 }] } } } }
        const w: World = { node: frame(params), paths: [square("p", 120, 70, 20, "g"), square("q", 200, 150, 30, "g")], groups: [{ id: "g", frameId: "f", order: 0 }], images: [], texts: [] }
        const { after } = edit(w, x => applyReparentVectorItem(x.paths, x.groups, { kind: "path", id: "p", parentId: null, frameId: "f", order: 1 }, x.images, x.texts))
        // p leaves the turn, so it holds where the playhead showed it; q stays
        // in the group and turns exactly as before, at every time.
        sameBoxes(boxes(after, ["p", "q"], 0.5), boxes(w, ["p", "q"], 0.5))
        for (const t of [0, 0.9]) sameBoxes(boxes(after, ["q"], t), boxes(w, ["q"], t))
    })

    test("a Frame with no transformed group re-expresses nothing", () => {
        const w: World = { node: frame(), paths: [square("p", 140, 90, 20, "g")], groups: [{ id: "g", frameId: "f", order: 0 }], images: [], texts: [] }
        const moved = applyUngroupVectorGroup(w.paths, w.groups, "g", w.images, w.texts)
        expect(reexpressStructure(w.node, w, moved)).toEqual({})
    })
})

describe("frame hierarchy reparent (#993): one action, the numbers riding it", () => {
    const graphOf = (w: World): Graph => ({ nodes: [w.node], connections: [], annotations: { strokes: [], paths: w.paths, groups: w.groups, images: w.images, texts: w.texts } } as unknown as Graph)

    test("the reducer computes the same re-expression an action carries, and applies a carried one as given", () => {
        const w: World = { node: frame(), paths: [square("p", 140, 90, 20, "g")], groups: [turned("g")], images: [], texts: [] }
        const g = graphOf(w)
        const bare = applyGraphAction(g, { type: "reparentVectorItem", kind: "path", id: "p", parentId: null, frameId: "f", order: 0 })
        const moved = applyReparentVectorItem(w.paths, w.groups, { kind: "path", id: "p", parentId: null, frameId: "f", order: 0 }, w.images, w.texts)
        const reexpressed = reexpressStructure(w.node, w, { ...moved, images: w.images, texts: w.texts })
        const carried = applyGraphAction(g, { type: "reparentVectorItem", kind: "path", id: "p", parentId: null, frameId: "f", order: 0, reexpressed })
        expect(bare.annotations!.paths).toEqual(carried.annotations!.paths)
        // A carried one wins over recomputing: the board's numbers are the document's.
        const nudged = { ...reexpressed, paths: { p: w.paths[0].anchors.map(a => ({ ...a, x: a.x + 1 })) } }
        const asGiven = applyGraphAction(g, { type: "reparentVectorItem", kind: "path", id: "p", parentId: null, frameId: "f", order: 0, reexpressed: nudged })
        expect(asGiven.annotations!.paths![0].anchors[0].x).toBe(141)
    })

    test("ungroup's dropped keys and baked geometry land in one graph, one history entry", () => {
        const params: Partial<VectorFrameParams> = { keyframes: { fps: 10, duration: 1, playhead: 0.5, tracks: { g: { pivot: { x: 70, y: 70 }, rotation: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } } } }
        const w: World = { node: frame(params), paths: [square("p", 140, 90, 20, "g")], groups: [turned("g")], images: [], texts: [] }
        const next = applyGraphAction(graphOf(w), { type: "ungroupVectorGroup", groupId: "g" })
        expect(next.annotations!.groups).toEqual([])
        expect("g" in ((next.nodes[0].params as unknown as VectorFrameParams).keyframes!.tracks)).toBe(false)
        sameBoxes(boxes({ ...w, node: next.nodes[0], paths: next.annotations!.paths ?? [], groups: [] }, ["p"]), boxes(w, ["p"]))
    })
})

describe("frame hierarchy reparent (#993): the board's Ungroup", () => {
    // The app's round trip (frame-contents-delete.test.tsx): NodeGraph emits,
    // useGraphActions applies, the graph flows back in.
    interface Host { graph: Graph; undo: () => void; log: NodeGraphAction[] }
    function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
        const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
        const log = useRef<NodeGraphAction[]>([])
        host.current = { graph, undo, log: log.current }
        return (
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => { log.current.push(a); handleAction(a) }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        )
    }

    test("bakes the turned group into its member, drops its keys with a toast, and one undo restores all of it", () => {
        const node: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            params: { width: 400, height: 300, clipContents: false, keyframes: { fps: 10, duration: 1, playhead: 0, tracks: { g1: { pivot: { x: 150, y: 100 }, rotation: [{ t: 0, v: 0.4 }, { t: 1, v: 1 }] } } } },
        }
        const m1: VectorPath = { ...square("m1", 200, 150, 60, "g1"), frameId: "vf1" }
        const g1: VectorGroup = { id: "g1", name: "Group", frameId: "vf1", order: 0, transform: XF({ pivot: { x: 150, y: 100 }, rotation: 0.5, translate: { x: 20, y: 0 } }) }
        const initial = { nodes: [node], connections: [], annotations: { strokes: [], paths: [m1], groups: [g1] } } as unknown as Graph
        const progress = magerie.progress as unknown as { start: (label: string, total: number) => number }
        const realStart = progress.start
        const toasts: string[] = []
        progress.start = (label: string, total: number) => { toasts.push(label); return realStart.call(magerie.progress, label, total) }
        try {
            const host: { current: Host | null } = { current: null }
            magerie.setWindowSize(1100, 900)
            mountTestHarness(<RoundTrip initial={initial} host={host} />)
            flushAll()
            showFrameContents()
            flushAll()
            click("vfrow-g1")
            flushAll()
            click("vector-frame-ungroup-btn-vf1")
            flushAll()
            const sent = host.current!.log.find(a => a.type === "ungroupVectorGroup") as Extract<NodeGraphAction, { type: "ungroupVectorGroup" }> | undefined
            expect(sent?.reexpressed?.droppedKeys).toBe(true)
            // The document is what the pure reducer makes of the same press.
            const expected = applyGraphAction(initial, { type: "ungroupVectorGroup", groupId: "g1" })
            const graph = host.current!.graph
            expect(graph.annotations?.groups ?? []).toEqual([])
            expect(graph.annotations!.paths![0].anchors).toEqual(expected.annotations!.paths![0].anchors)
            expect(graph.annotations!.paths![0].anchors).not.toEqual(m1.anchors)
            expect("g1" in ((graph.nodes[0].params as unknown as VectorFrameParams).keyframes!.tracks)).toBe(false)
            expect(toasts).toEqual(["Ungrouped. Its animation was dropped."])
            host.current!.undo()
            flushAll()
            const back = host.current!.graph
            expect(back.annotations!.paths![0].anchors).toEqual(m1.anchors)
            expect(back.annotations!.groups).toEqual([g1])
            expect(back.nodes[0].params).toEqual(node.params)
        } finally {
            progress.start = realStart
        }
    })
})
