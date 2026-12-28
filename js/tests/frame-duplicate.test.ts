// Duplicate Frame members in place (vectorDuplicate.ts): the reducer behind
// Alt-drag and Cmd+D. Copies sit beside their originals in the same parent,
// carry their group's subtree and their keys, and leave everything else.

import { describe, test, expect } from "./framework"
import { applyGraphAction, duplicateIdMap, frameMembersInOrder, isUndoableAction, isMovedCopy } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { VectorPath, VectorGroup, TextObject, FrameImageElement } from "../src/graph-model"

const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const path = (id: string, order: number, parentId?: string): VectorPath => ({
    id, anchors: [a(0, 0), a(10, 0), a(10, 10)], closed: true, style: { fill: "#000000", stroke: "none", strokeWidth: 0 },
    frameId: "vf1", order, ...(parentId ? { parentId } : {}),
})

function graph(opts: { paths?: VectorPath[]; groups?: VectorGroup[]; texts?: TextObject[]; images?: FrameImageElement[]; params?: Record<string, unknown> } = {}): Graph {
    return {
        nodes: [{ id: "vf1", type: "vectorFrame", x: 0, y: 0, width: 100, height: 100, label: "F", inputs: [], outputs: [], params: { width: 100, height: 100, ...opts.params } }],
        connections: [],
        annotations: { strokes: [], paths: opts.paths ?? [], ...(opts.groups ? { groups: opts.groups } : {}), ...(opts.texts ? { texts: opts.texts } : {}), ...(opts.images ? { images: opts.images } : {}) },
    }
}

const mint = (id: string) => `${id}c`
function dup(g: Graph, ids: string[], place: "above" | "below" = "above"): Graph {
    return applyGraphAction(g, { type: "duplicateFrameMembers", ids, newIds: duplicateIdMap(g.annotations, ids, mint), place })
}
const order = (g: Graph) => frameMembersInOrder("vf1", g.annotations!.paths!, g.annotations!.groups ?? [], g.annotations!.images ?? [], false, g.annotations!.texts ?? []).map(m => (m.kind === "path" ? m.path.id : m.kind === "image" ? m.image.id : m.text.id))

describe("frame duplicate: in place", () => {
    test("Cmd+D: the copy sits right above its original, same geometry and parent", () => {
        const g = dup(graph({ paths: [path("p1", 0), path("p2", 1)] }), ["p1"])
        expect(order(g)).toEqual(["p1", "p1c", "p2"])
        const c = g.annotations!.paths!.find(p => p.id === "p1c")!
        expect(c.anchors).toEqual(path("p1", 0).anchors)
        expect(c.frameId).toBe("vf1")
    })

    test("Alt-drag: the copy sits right below, so the original moves on over it", () => {
        const g = dup(graph({ paths: [path("p1", 0), path("p2", 1)] }), ["p2"], "below")
        expect(order(g)).toEqual(["p1", "p2c", "p2"])
    })

    test("members without an order keep their paint order around the copy", () => {
        const loose = (id: string): VectorPath => { const { order: _o, ...p } = path(id, 0); return p as VectorPath }
        const g = dup(graph({ paths: [loose("p1"), loose("p2"), loose("p3")] }), ["p2"])
        expect(order(g)).toEqual(["p1", "p2", "p2c", "p3"])
    })

    test("a member inside a group: the copy stays in that group, beside it", () => {
        const g0 = graph({ groups: [{ id: "g", frameId: "vf1", order: 0 }], paths: [path("p1", 0, "g"), path("p2", 1, "g"), path("p3", 1)] })
        const g = dup(g0, ["p1"])
        expect(g.annotations!.paths!.find(p => p.id === "p1c")!.parentId).toBe("g")
        expect(order(g)).toEqual(["p1", "p1c", "p2", "p3"])
    })

    test("a group: its whole subtree, texts and images too, under the copy; transform kept", () => {
        const tf = { pivot: { x: 5, y: 5 }, translate: { x: 3, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5, opacity: 1 }
        const g0 = graph({
            groups: [{ id: "g", frameId: "vf1", order: 0, transform: tf }, { id: "h", frameId: "vf1", parentId: "g", order: 1 }],
            paths: [path("p1", 0, "g"), path("p2", 0, "h")],
            texts: [{ id: "t1", x: 1, y: 2, text: "Hi", fontFamily: "Helvetica", fontSize: 12, color: "#000000", frameId: "vf1", parentId: "h", order: 1 }],
            images: [{ id: "i1", frameId: "vf1", x: 0, y: 0, width: 4, height: 4, source: { kind: "asset", assetRef: "a1" }, parentId: "g", order: 2 }],
        })
        const g = dup(g0, ["g"])
        const groups = g.annotations!.groups!
        expect(groups.find(x => x.id === "gc")!.transform).toEqual(tf)
        expect(groups.find(x => x.id === "hc")!.parentId).toBe("gc")
        expect(g.annotations!.paths!.find(p => p.id === "p1c")!.parentId).toBe("gc")
        expect(g.annotations!.paths!.find(p => p.id === "p2c")!.parentId).toBe("hc")
        expect(g.annotations!.texts!.find(t => t.id === "t1c")!.parentId).toBe("hc")
        expect(g.annotations!.images!.find(i => i.id === "i1c")!.parentId).toBe("gc")
        expect(order(g)).toEqual(["p1", "p2", "t1", "i1", "p1c", "p2c", "t1c", "i1c"])
    })

    test("a member and its own group both asked: copied once, through the group", () => {
        const g0 = graph({ groups: [{ id: "g", frameId: "vf1", order: 0 }], paths: [path("p1", 0, "g")] })
        const ids = duplicateIdMap(g0.annotations, ["p1", "g"], mint)
        expect(Object.keys(ids).sort()).toEqual(["g", "p1"])
        expect(dup(g0, ["p1", "g"]).annotations!.paths!.filter(p => p.id.startsWith("p1")).length).toBe(2)
    })

    test("state overrides and key tracks are copied under the new ids", () => {
        const g0 = graph({
            groups: [{ id: "g", frameId: "vf1", order: 0 }],
            paths: [path("p1", 0, "g")],
            params: {
                states: [{ id: "s0", holdSec: 1, overrides: {} }, { id: "s1", holdSec: 1, overrides: { p1: { opacity: 0.5 }, g: { visible: false } } }],
                keyframes: { tracks: { p1: { opacity: [{ t: 0, v: 1 }, { t: 1, v: 0 }] } } },
            },
        })
        const p = dup(g0, ["g"]).nodes[0].params as { states: Array<{ overrides: Record<string, unknown> }>; keyframes: { tracks: Record<string, unknown> } }
        expect(p.states[1].overrides.p1c).toEqual({ opacity: 0.5 })
        expect(p.states[1].overrides.gc).toEqual({ visible: false })
        expect(p.keyframes.tracks.p1c).toEqual({ opacity: [{ t: 0, v: 1 }, { t: 1, v: 0 }] })
        expect(p.states[1].overrides.p1).toEqual({ opacity: 0.5 })
    })

    test("nothing to copy, or a taken new id: the graph as it was", () => {
        const g0 = graph({ paths: [path("p1", 0), path("p1c", 1)] })
        expect(dup(g0, ["nope"])).toBe(g0)
        expect(dup(g0, ["p1"])).toBe(g0)
    })

    test("a kind the document never had stays absent; one the copy left alone keeps its array", () => {
        // The text sits in a group, so the new sibling order leaves it be.
        const texts: TextObject[] = [{ id: "t1", x: 1, y: 2, text: "Hi", fontFamily: "Helvetica", fontSize: 12, color: "#000000", frameId: "vf1", parentId: "g", order: 0 }]
        const g0 = graph({ paths: [path("p1", 0)], groups: [{ id: "g", frameId: "vf1", order: 1 }], texts })
        const g = dup(g0, ["p1"])
        expect("images" in g.annotations!).toBe(false)
        expect(g.annotations!.texts).toBe(texts)
        expect(g.annotations!.paths).not.toBe(g0.annotations!.paths)
    })

    test("an offset moves the copies only, by world units", () => {
        const g0 = graph({ paths: [path("p1", 0)], images: [{ id: "i1", frameId: "vf1", x: 1, y: 2, width: 4, height: 4, source: { kind: "asset", assetRef: "a1" }, order: 1 }] })
        const g = applyGraphAction(g0, { type: "duplicateFrameMembers", ids: ["p1", "i1"], newIds: { p1: "p1c", i1: "i1c" }, place: "above", offset: { dx: 5, dy: -3 } })
        expect(g.annotations!.paths!.find(p => p.id === "p1c")!.anchors.map(a => [a.x, a.y])).toEqual([[5, -3], [15, -3], [15, 7]])
        expect(g.annotations!.paths!.find(p => p.id === "p1")!.anchors).toEqual(path("p1", 0).anchors)
        const i = g.annotations!.images!.find(e => e.id === "i1c")!
        expect([i.x, i.y]).toEqual([6, -1])
    })

    test("an offset moves a transformed group by its translate, a folder by its members", () => {
        const tf = { pivot: { x: 0, y: 0 }, translate: { x: 3, y: 4 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1 }
        const g0 = graph({
            groups: [{ id: "g", frameId: "vf1", order: 0, transform: tf }, { id: "f", frameId: "vf1", order: 1 }],
            paths: [path("p1", 0, "g"), path("p2", 0, "f")],
        })
        const g = applyGraphAction(g0, { type: "duplicateFrameMembers", ids: ["g", "f"], newIds: duplicateIdMap(g0.annotations, ["g", "f"], mint), place: "above", offset: { dx: 10, dy: 0 } })
        expect(g.annotations!.groups!.find(x => x.id === "gc")!.transform!.translate).toEqual({ x: 13, y: 4 })
        expect(g.annotations!.paths!.find(p => p.id === "p1c")!.anchors).toEqual(path("p1", 0).anchors)
        expect(g.annotations!.groups!.find(x => x.id === "fc")!.transform).toBe(undefined)
        expect(g.annotations!.paths!.find(p => p.id === "p2c")!.anchors[0]).toEqual({ ...path("p2", 0).anchors[0], x: 10 })
    })

    test("inside a turned group, a world offset moves the copy along the screen", () => {
        const tf = { pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 1 }
        const g0 = graph({ groups: [{ id: "g", frameId: "vf1", order: 0, transform: tf }], paths: [path("p1", 0, "g")] })
        const g = applyGraphAction(g0, { type: "duplicateFrameMembers", ids: ["p1"], newIds: { p1: "p1c" }, place: "above", offset: { dx: 10, dy: 0 } })
        const a = g.annotations!.paths!.find(p => p.id === "p1c")!.anchors[0]
        // Stored values sit before the quarter turn: x on screen is y here.
        expect([Math.round(a.x), Math.abs(Math.round(a.y))]).toEqual([0, 10])
    })

    test("an Alt-drag's interim copy is no undo entry of its own", () => {
        const act = (interim: boolean): NodeGraphAction => ({ type: "duplicateFrameMembers", ids: ["p1"], newIds: { p1: "p1c" }, place: "below", interim })
        expect(isUndoableAction(act(true))).toBe(false)
        expect(isUndoableAction(act(false))).toBe(true)
    })
})

describe("frame duplicate: what a Cmd+D repeats (isMovedCopy)", () => {
    const moved = (g0: Graph, ids: string[], dx: number, dy: number) =>
        applyGraphAction(g0, { type: "duplicateFrameMembers", ids, newIds: duplicateIdMap(g0.annotations, ids, mint), place: "above", offset: { dx, dy } })

    test("a copy moved and nothing else is a step", () => {
        const g = moved(graph({ paths: [path("p1", 0)] }), ["p1"], 10, -4)
        expect(isMovedCopy(g, "p1", "p1c", { dx: 10, dy: -4 })).toBe(true)
    })

    test("held out: a copy moved and reshaped is no step", () => {
        const g = moved(graph({ paths: [path("p1", 0)] }), ["p1"], 10, 0)
        const paths = g.annotations!.paths!.map(p => (p.id === "p1c" ? { ...p, anchors: p.anchors.map((q, i) => (i === 1 ? { ...q, x: q.x + 5 } : q)) } : p))
        expect(isMovedCopy({ ...g, annotations: { ...g.annotations!, paths } }, "p1", "p1c", { dx: 10, dy: 0 })).toBe(false)
    })

    test("held out: a folder group moved by its members is a step; one member changed is not", () => {
        const g0 = graph({ groups: [{ id: "f", frameId: "vf1", order: 0 }], paths: [path("p1", 0, "f"), path("p2", 1, "f")] })
        const g = moved(g0, ["f"], 0, 7)
        expect(isMovedCopy(g, "f", "fc", { dx: 0, dy: 7 })).toBe(true)
        const paths = g.annotations!.paths!.map(p => (p.id === "p2c" ? { ...p, closed: false } : p))
        expect(isMovedCopy({ ...g, annotations: { ...g.annotations!, paths } }, "f", "fc", { dx: 0, dy: 7 })).toBe(false)
    })
})
