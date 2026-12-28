// The joint box's model (design in docs/frame-joint-box-design.md): one world
// affine J for two or more selected members, each taking it its own way in
// ONE action. A path bakes it exactly, an image, a text and a group take the
// nearest TRS, and past base each element's animation override takes it
// instead.
import { describe, test, expect } from "./framework"
import { applyGraphAction, isUndoableAction } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import { elementWorldBounds } from "../src/frame-hierarchy"
import { trsAffine, affineApply, restDrawnAnchors, type Affine } from "../src/pipeline-core"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import type { FrameState, VectorFrameParams } from "../src/node-types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const STYLE = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }

function frame(id: string, x: number, y: number, params: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: 400, height: 400, label: id,
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 400, clipContents: false, ...params },
    }
}
const rect = (id: string, frameId: string, x0: number, y0: number, x1: number, y1: number, extra: Partial<VectorPath> = {}): VectorPath =>
    ({ id, anchors: [A(x0, y0), A(x1, y0), A(x1, y1), A(x0, y1)], closed: true, style: STYLE, frameId, ...extra })
const image = (id: string, frameId: string, x: number, y: number, width: number, height: number, extra: Partial<FrameImageElement> = {}): FrameImageElement =>
    ({ id, frameId, x, y, width, height, source: { kind: "asset", assetRef: "assets/x" }, ...extra })
const text = (id: string, frameId: string, x: number, y: number, extra: Partial<TextObject> = {}): TextObject =>
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    ({ id, x, y, text: "Hi", fontFamily: "Inter", fontSize: 20, color: "#000000", frameId, ...extra })

function graphOf(nodes: GraphNode[], lists: { paths?: VectorPath[]; groups?: VectorGroup[]; images?: FrameImageElement[]; texts?: TextObject[] }): Graph {
    return { nodes, connections: [], annotations: { strokes: [], paths: lists.paths ?? [], groups: lists.groups ?? [], images: lists.images ?? [], texts: lists.texts ?? [] } }
}

type Item = { kind: "path" | "image" | "text" | "group"; id: string; m?: Affine }
const joint = (g: Graph, items: Item[], m: Affine) =>
    applyGraphAction(g, { type: "transformFrameMembers", items, m } as NodeGraphAction)

/** Scale (sx, sy) and turn `rot` about (px, py). */
const about = (px: number, py: number, sx: number, sy: number, rot = 0): Affine =>
    trsAffine({ pivot: { x: px, y: py }, translate: { x: 0, y: 0 }, scale: { x: sx, y: sy }, rotation: rot })
const move = (dx: number, dy: number): Affine => [1, 0, 0, 1, dx, dy]

const pathOf = (g: Graph, id: string) => g.annotations!.paths!.find(p => p.id === id)!
const imageOf = (g: Graph, id: string) => g.annotations!.images!.find(p => p.id === id)!
const textOf = (g: Graph, id: string) => g.annotations!.texts!.find(p => p.id === id)!
const groupOf = (g: Graph, id: string) => g.annotations!.groups!.find(p => p.id === id)!
const sceneOf = (g: Graph, frameId: string) => ({
    frame: g.nodes.find(n => n.id === frameId)!,
    paths: g.annotations!.paths!.filter(p => p.frameId === frameId),
    groups: (g.annotations!.groups ?? []).filter(p => p.frameId === frameId),
    images: (g.annotations!.images ?? []).filter(p => p.frameId === frameId),
    texts: (g.annotations!.texts ?? []).filter(p => p.frameId === frameId),
})
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps
const xy = (pts: { x: number; y: number }[]) => pts.map(p => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6])

describe("joint box model: each kind takes the one affine", () => {
    test("a path and an image stretched together: the path's anchors and the image's rect, exactly", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            paths: [rect("p1", "vf1", 120, 120, 160, 140)],
            images: [image("i1", "vf1", 200, 120, 40, 20)],
        })
        const next = joint(g, [{ kind: "path", id: "p1" }, { kind: "image", id: "i1" }], about(120, 0, 2, 1))
        expect(xy(pathOf(next, "p1").anchors)).toEqual([[120, 120], [200, 120], [200, 140], [120, 140]])
        const i = imageOf(next, "i1")
        expect([i.x, i.y, i.width, i.height]).toEqual([280, 120, 80, 20])
        expect(i.rotation ?? 0).toBe(0)
    })

    test("a turn: the path keeps its box and takes the rotation, the image turns about its moved centre, the text turns about its origin", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            paths: [rect("p1", "vf1", 120, 120, 160, 140)],
            images: [image("i1", "vf1", 200, 120, 40, 20)],
            texts: [text("t1", "vf1", 150, 200)],
        })
        const J = about(180, 160, 1, 1, Math.PI / 2)
        const before = restDrawnAnchors(pathOf(g, "p1")).map(a => affineApply(J, a.x, a.y))
        const next = joint(g, [{ kind: "path", id: "p1" }, { kind: "image", id: "i1" }, { kind: "text", id: "t1" }], J)
        const p = pathOf(next, "p1")
        expect(near(p.rotation ?? 0, Math.PI / 2)).toBe(true)
        expect(xy(restDrawnAnchors(p))).toEqual(xy(before))
        const i = imageOf(next, "i1")
        const c = affineApply(J, 220, 130)
        expect(near(i.x + i.width / 2, c.x) && near(i.y + i.height / 2, c.y)).toBe(true)
        expect([Math.round(i.width), Math.round(i.height)]).toEqual([40, 20])
        expect(near(i.rotation ?? 0, Math.PI / 2)).toBe(true)
        const t = textOf(next, "t1")
        const o = affineApply(J, 150, 200)
        expect(near(t.x, o.x) && near(t.y, o.y)).toBe(true)
        expect(near(t.rotation ?? 0, 90)).toBe(true)
        expect(t.fontSize).toBe(20)
    })

    test("a turned path under a stretch is exact; a turned image takes the nearest", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            paths: [rect("p1", "vf1", 120, 120, 160, 140, { rotation: Math.PI / 6 })],
            images: [image("i1", "vf1", 200, 120, 40, 20, { rotation: Math.PI / 6 })],
        })
        const J = about(220, 130, 2, 1)
        const before = restDrawnAnchors(pathOf(g, "p1")).map(a => affineApply(J, a.x, a.y))
        const next = joint(g, [{ kind: "path", id: "p1" }, { kind: "image", id: "i1" }], J)
        expect(xy(restDrawnAnchors(pathOf(next, "p1")))).toEqual(xy(before))
        const i = imageOf(next, "i1")
        // The centre stays (it is J's pivot) and the area doubles, as the
        // nearest TRS keeps it.
        expect(near(i.x + i.width / 2, 220) && near(i.y + i.height / 2, 130)).toBe(true)
        expect(near(i.width * i.height, 2 * 40 * 20, 1e-3)).toBe(true)
    })

    test("text keeps its font size: a fixed box changes its width and height, a point text only moves", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            texts: [text("t1", "vf1", 150, 150, { maxWidth: 100, boxHeight: 40 }), text("t2", "vf1", 150, 250)],
        })
        const next = joint(g, [{ kind: "text", id: "t1" }, { kind: "text", id: "t2" }], about(150, 150, 2, 1.5))
        const t1 = textOf(next, "t1")
        expect([t1.x, t1.y, t1.maxWidth, t1.boxHeight, t1.fontSize]).toEqual([150, 150, 200, 60, 20])
        const t2 = textOf(next, "t2")
        expect([t2.x, t2.y, t2.fontSize, t2.maxWidth, t2.boxHeight]).toEqual([150, 300, 20, undefined, undefined])
    })

    test("a mirror: the path draws mirrored, an image keeps it as flipX (a flipped one loses it), a text keeps no mirror and no turn", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            paths: [rect("p1", "vf1", 120, 120, 160, 140)],
            images: [image("i1", "vf1", 200, 120, 40, 20), image("i2", "vf1", 200, 200, 40, 20, { flipX: true })],
            texts: [text("t1", "vf1", 150, 250)],
        })
        const J = about(200, 0, -1, 1)
        const before = restDrawnAnchors(pathOf(g, "p1")).map(a => affineApply(J, a.x, a.y))
        const items: Item[] = [{ kind: "path", id: "p1" }, { kind: "image", id: "i1" }, { kind: "image", id: "i2" }, { kind: "text", id: "t1" }]
        const next = joint(g, items, J)
        expect(xy(restDrawnAnchors(pathOf(next, "p1")))).toEqual(xy(before))
        const i1 = imageOf(next, "i1")
        expect([i1.x, i1.y, i1.width, i1.height, i1.flipX]).toEqual([160, 120, 40, 20, true])
        expect(near(i1.rotation ?? 0, 0)).toBe(true)
        const i2 = imageOf(next, "i2")
        expect([i2.x, i2.width, "flipX" in i2]).toEqual([160, 40, false])
        const t1 = textOf(next, "t1")
        expect([t1.x, t1.y, near(t1.rotation ?? 0, 0)]).toEqual([250, 250, true])
    })

    test("a group takes it as its rest transform: its members stay stored, the group draws them there", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            groups: [{ id: "g1", frameId: "vf1", name: "Group" } as VectorGroup],
            paths: [rect("p1", "vf1", 120, 120, 160, 140, { parentId: "g1" }), rect("p2", "vf1", 200, 200, 220, 220)],
        })
        const J = about(120, 120, 2, 2)
        const next = joint(g, [{ kind: "group", id: "g1" }, { kind: "path", id: "p2" }], J)
        expect(xy(pathOf(next, "p1").anchors)).toEqual(xy(pathOf(g, "p1").anchors))
        expect(groupOf(next, "g1").transform).toBeDefined()
        const b = elementWorldBounds(sceneOf(next, "vf1"), "p1")!
        expect([b.minX, b.minY, b.maxX, b.maxY].map(v => Math.round(v * 1e6) / 1e6)).toEqual([120, 120, 200, 160])
        expect(xy(pathOf(next, "p2").anchors)).toEqual([[280, 280], [320, 280], [320, 320], [280, 320]])
    })

    test("a member inside a turned group moves along the board's axes, not the group's", () => {
        const turned = { pivot: { x: 40, y: 30 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 1 }
        const g = graphOf([frame("vf1", 100, 100)], {
            groups: [{ id: "g1", frameId: "vf1", name: "Group", transform: turned } as VectorGroup],
            paths: [rect("p1", "vf1", 120, 120, 160, 140, { parentId: "g1" }), rect("p2", "vf1", 300, 300, 320, 320)],
        })
        const b0 = elementWorldBounds(sceneOf(g, "vf1"), "p1")!
        const next = joint(g, [{ kind: "path", id: "p1" }, { kind: "path", id: "p2" }], move(10, 0))
        const b1 = elementWorldBounds(sceneOf(next, "vf1"), "p1")!
        expect([b1.minX - b0.minX, b1.minY - b0.minY, b1.maxX - b0.maxX, b1.maxY - b0.maxY].map(v => Math.round(v * 1e6) / 1e6)).toEqual([10, 0, 10, 0])
    })

    test("a group and one of its members both selected: the member moves once, with its group", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            groups: [{ id: "g1", frameId: "vf1", name: "Group" } as VectorGroup],
            paths: [rect("p1", "vf1", 120, 120, 160, 140, { parentId: "g1" })],
        })
        const next = joint(g, [{ kind: "group", id: "g1" }, { kind: "path", id: "p1" }], move(10, 0))
        const b = elementWorldBounds(sceneOf(next, "vf1"), "p1")!
        expect([b.minX, b.maxX].map(v => Math.round(v * 1e6) / 1e6)).toEqual([130, 170])
    })

    test("across two Frames, one animated: the animated member writes its state, the other bakes", () => {
        const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        const g = graphOf([frame("vf1", 100, 100, { states, activeState: 1 }), frame("vf2", 600, 100)], {
            paths: [rect("p1", "vf1", 120, 120, 160, 140), rect("p2", "vf2", 620, 120, 660, 140)],
        })
        const next = joint(g, [{ kind: "path", id: "p1" }, { kind: "path", id: "p2" }], move(20, 0))
        // Base geometry untouched where the Frame is animated...
        expect(xy(pathOf(next, "p1").anchors)).toEqual(xy(pathOf(g, "p1").anchors))
        const st = ((next.nodes[0].params as unknown as VectorFrameParams).states ?? [])
        const t = st[1].overrides.p1?.transform
        expect(t).toBeDefined()
        // ...and the state's transform carries the move.
        const p = affineApply(trsAffine(t!), 20, 20)
        expect([Math.round(p.x), Math.round(p.y)]).toEqual([40, 20])
        expect(st[0].overrides.p1).toBeUndefined()
        expect(xy(pathOf(next, "p2").anchors)).toEqual([[640, 120], [680, 120], [680, 140], [640, 140]])
    })

    test("a base edit in an animated Frame: the other states' pivots follow each element", () => {
        // Frame at (100, 100); state 1 turns p1 about its centre and i1 about
        // its centre (Frame-local pivots), and the Frame shows the base state.
        const turn = (x: number, y: number) => ({ pivot: { x, y }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0.5 })
        const states: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: { p1: { transform: turn(40, 30) }, i1: { transform: turn(120, 30) } } },
        ]
        const g = graphOf([frame("vf1", 100, 100, { states, activeState: 0 })], {
            paths: [rect("p1", "vf1", 120, 120, 160, 140)],
            images: [image("i1", "vf1", 200, 120, 40, 20)],
        })
        const next = joint(g, [{ kind: "path", id: "p1" }, { kind: "image", id: "i1" }], move(20, 10))
        // Liveness: base geometry moved.
        expect(xy(pathOf(next, "p1").anchors)[0]).toEqual([140, 130])
        expect(imageOf(next, "i1").x).toBe(220)
        const s1 = ((next.nodes[0].params as unknown as VectorFrameParams).states ?? [])[1]
        expect(s1.overrides.p1?.transform?.pivot).toEqual({ x: 60, y: 40 })
        expect(s1.overrides.i1?.transform?.pivot).toEqual({ x: 140, y: 40 })
        expect(s1.overrides.p1?.transform?.rotation).toBe(0.5)
    })

    test("an item's own affine beats the shared one: a group and a path each turn about their own centre (#994)", () => {
        const g = graphOf([frame("vf1", 100, 100)], {
            groups: [{ id: "g1", frameId: "vf1", name: "Group" } as VectorGroup],
            paths: [rect("p1", "vf1", 120, 120, 160, 140, { parentId: "g1" }), rect("p2", "vf1", 200, 200, 240, 220), rect("p3", "vf1", 300, 300, 320, 320)],
        })
        const next = joint(g, [
            { kind: "group", id: "g1", m: about(140, 130, 1, 1, Math.PI / 2) },
            { kind: "path", id: "p2", m: about(220, 210, 1, 1, Math.PI / 2) },
            { kind: "path", id: "p3" },
        ], move(5, 0))
        const b1 = elementWorldBounds(sceneOf(next, "vf1"), "p1")!
        expect([b1.minX, b1.minY, b1.maxX, b1.maxY].map(v => Math.round(v * 1e6) / 1e6)).toEqual([130, 110, 150, 150])
        expect(near(pathOf(next, "p2").rotation!, Math.PI / 2)).toBe(true)
        const d2 = restDrawnAnchors(pathOf(next, "p2"))
        const xs = d2.map(a => a.x), ys = d2.map(a => a.y)
        expect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(v => Math.round(v * 1e6) / 1e6)).toEqual([210, 190, 230, 230])
        // An item with no affine of its own takes the shared one.
        expect(xy(pathOf(next, "p3").anchors)).toEqual([[305, 300], [325, 300], [325, 320], [305, 320]])
    })

    test("one undoable action", () => {
        expect(isUndoableAction({ type: "transformFrameMembers", items: [{ kind: "path", id: "p1" }], m: move(1, 0) } as NodeGraphAction)).toBe(true)
    })
})
