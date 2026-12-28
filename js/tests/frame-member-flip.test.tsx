// Flip by dragging a handle past the opposite edge, as in Figma and as the
// lasso's Free Transform already does. An image stores the mirror as flipX
// (a vertical flip is flipX plus a half turn: one field, one rule); text's
// corners are uniform, so its flip is a half turn; a state or a group keeps
// the negative scale in its transform. Paths at the design wait for their box.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, getElement, pixelAt, assertGPUPixel, pointerSequence } from "./framework"
import { NodeGraphWithProviders, hideFrameContents } from "./node-graph-utils"
import { applyUngroupVectorGroup, reexpressStructure, applyReexpression, applyGraphAction } from "../src/node-graph"
import { textMemberPlacement } from "../src/node-graph/frame/frameMemberPlacement"
import { frameElementsFrameBounds } from "../src/frame-hierarchy"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, FrameImageElement, TextObject, VectorPath, VectorAnchor, VectorGroup } from "../src/graph-model"
import type { FrameState } from "../src/node-types"
import { PlaybackStore, createGPUContext, isGPUAvailable } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext, createGPUImageInput } from "./test-helpers"

const CTRL = magerie.Modifier.Ctrl

// The Frame is world 100..400 on both axes.
function frame(extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "vf1",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: 300, height: 300, params: { width: 300, height: 300, clipContents: false, ...extraParams },
    }
}

/** 80 × 40 at (150, 150). */
const image = (extra: Partial<FrameImageElement> = {}): FrameImageElement =>
    ({ id: "i1", frameId: "vf1", x: 150, y: 150, width: 80, height: 40, source: { kind: "node", nodeId: "src1" }, ...extra })

/** Quarters: top-left red, top-right blue, bottom-left green, bottom-right white. */
function quarters(n: number): Uint8Array {
    const px = new Uint8Array(n * n * 4)
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const c = y < n / 2 ? (x < n / 2 ? [255, 0, 0] : [0, 0, 255]) : (x < n / 2 ? [0, 255, 0] : [255, 255, 255])
        px.set([c[0], c[1], c[2], 255], (y * n + x) * 4)
    }
    return px
}

function quartersStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createTextureFromRGBA(quarters(64), 64, 64)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

/** The board's colour at a world point (scale 1, no pan). */
function colourAt(x: number, y: number): string {
    const p = pixelAt(x, y)
    if (p.r > 200 && p.g > 200 && p.b > 200) return "white"
    if (p.r > 200 && p.g < 80 && p.b < 80) return "red"
    if (p.b > 200 && p.r < 80 && p.g < 80) return "blue"
    if (p.g > 200 && p.r < 80 && p.b < 80) return "green"
    return `rgb(${p.r}, ${p.g}, ${p.b})`
}

function mount(graph: Graph, store?: PlaybackStore): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    magerie.setWindowSize?.(1000, 800)
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" {...(store ? { playbackStore: store } : {})} />)
    flushAll()
    // Contents, left of a Frame this near the board's edge, would cover it.
    hideFrameContents()
    return log
}

function tapAt(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }])
    pointerSequence([{ type: "up", x, y }])
    magerie.forceRender(); flushAll()
}

function handleAt(testId: string) {
    const r = getElement(testId)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

function dragHandle(testId: string, dx: number, dy: number, modifiers = 0) {
    const { x, y } = handleAt(testId)
    // One event per call: each flushes, as the drag would frame by frame.
    pointerSequence([{ type: "down", x, y, modifiers }])
    for (const f of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: x + dx * f, y: y + dy * f, modifiers }])
    pointerSequence([{ type: "up", x: x + dx, y: y + dy, modifiers }])
}

function last<T extends NodeGraphAction["type"]>(log: NodeGraphAction[], type: T): Extract<NodeGraphAction, { type: T }> {
    const w = log.filter((a): a is Extract<NodeGraphAction, { type: T }> => a.type === type)
    if (w.length === 0) throw new Error(`no ${type}; actions: ${log.map(a => a.type).join(", ")}`)
    return w[w.length - 1]
}

const imageGraph = (extra: Partial<FrameImageElement> = {}, frameParams: Record<string, unknown> = {}): Graph =>
    ({ nodes: [frame(frameParams)], connections: [], annotations: { strokes: [], images: [image(extra)] } })

describe("frame member flip: an image at the design", () => {
    test("its right edge dragged past the left one mirrors it: flipX, and the board draws it mirrored", () => {
        const log = mount(imageGraph(), quartersStore())
        tapAt(190, 170)
        expect(colourAt(170, 160)).toBe("red")
        // The right edge, 230, to 113: the box is now 113..150.
        dragHandle("lasso-transform-handle-edge-right", -117, 0)
        const w = last(log, "updateFrameImage")
        expect(w.x).toBeCloseTo(113, 6)
        expect(w.width).toBeCloseTo(37, 6)
        expect(w.y).toBeCloseTo(150, 6)
        expect(w.height).toBeCloseTo(40, 6)
        expect(w.flipX).toBe(true)
        expect(Math.cos(w.rotation ?? 0)).toBeCloseTo(1, 9)
        expect(colourAt(122, 160)).toBe("blue")
        expect(colourAt(141, 160)).toBe("red")
    })

    test("its bottom edge dragged past the top one: flipX plus a half turn, drawn upside down", () => {
        const log = mount(imageGraph(), quartersStore())
        tapAt(190, 170)
        // The bottom edge, 190, to 130: the box is now 130..150.
        dragHandle("lasso-transform-handle-edge-bottom", 0, -60)
        const w = last(log, "updateFrameImage")
        expect(w.y).toBeCloseTo(130, 6)
        expect(w.height).toBeCloseTo(20, 6)
        expect(w.x).toBeCloseTo(150, 6)
        expect(w.width).toBeCloseTo(80, 6)
        expect(w.flipX).toBe(true)
        expect(Math.cos(w.rotation ?? 0)).toBeCloseTo(-1, 9)
        expect(colourAt(170, 135)).toBe("green")
        expect(colourAt(170, 145)).toBe("red")
    })

    test("a flipped image dragged back past the edge is unflipped", () => {
        const log = mount(imageGraph({ flipX: true }), quartersStore())
        tapAt(190, 170)
        expect(colourAt(170, 160)).toBe("blue")
        // Its box is seeded mirrored: the handle for its own right edge sits
        // on the left. Back past the other one, the same width.
        const right = handleAt("lasso-transform-handle-edge-right")
        const left = handleAt("lasso-transform-handle-edge-left")
        dragHandle("lasso-transform-handle-edge-right", 2 * (left.x - right.x), 0, CTRL)
        const w = last(log, "updateFrameImage")
        expect(w.flipX).toBe(false)
        expect(w.width).toBeCloseTo(80, 6)
        expect(w.x).toBeCloseTo(right.x < left.x ? 230 : 70, 6)
    })
})

describe("frame member flip: states and groups keep the negative scale", () => {
    const TWO_STATES: FrameState[] = [
        { id: "s0", holdSec: 0.5, overrides: {} },
        { id: "s1", holdSec: 0.5, overrides: {} },
    ]

    test("in a state, an image's edge dragged past the other writes a negative scale", () => {
        const log = mount(imageGraph({}, { states: TWO_STATES, activeState: 1 }), quartersStore())
        tapAt(190, 170)
        dragHandle("lasso-transform-handle-edge-right", -117, 0)
        const w = last(log, "paramChange")
        const sc = (w.value as FrameState[])[1].overrides.i1?.transform?.scale
        if (!sc) throw new Error("no state scale")
        expect(sc.x).toBeCloseTo(-37 / 80, 6)
    })

    test("a state's negative scale draws the image mirrored, where its box is", () => {
        // About the image's left edge, Frame-local x = 50: it lands on 13..50.
        const flipped: FrameState[] = [TWO_STATES[0], { id: "s1", holdSec: 0.5, overrides: { i1: { transform: { pivot: { x: 50, y: 70 }, translate: { x: 0, y: 0 }, scale: { x: -37 / 80, y: 1 }, rotation: 0 } } } }]
        mount(imageGraph({}, { states: flipped, activeState: 1 }), quartersStore())
        expect(colourAt(122, 160)).toBe("blue")
        expect(colourAt(141, 160)).toBe("red")
    })

    test("a group flipped by its edge: scale -1, its members drawn mirrored", () => {
        const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
        // 40 tall: a shorter side has no edge handle (transform-small-box.test.tsx).
        const bar = (id: string, x0: number, fill: string): VectorPath =>
            ({ id, anchors: [A(x0, 180), A(x0 + 40, 180), A(x0 + 40, 220), A(x0, 220)], closed: true, style: { fill, stroke: "none", strokeWidth: 0 }, frameId: "vf1", parentId: "g1" })
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Pair" }
        const log = mount({ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [bar("a", 150, "#ff0000"), bar("b", 200, "#0000ff")], groups: [g] } })
        tapAt(170, 185)
        // The box is 150..240: its left edge to 330 mirrors it onto 240..330.
        dragHandle("lasso-transform-handle-edge-left", 180, 0)
        const t = last(log, "setVectorGroupProps").transform
        if (!t) throw new Error("no group transform")
        // A mirror in x, however it decomposes: x goes to -x, y stays.
        expect(Math.cos(t.rotation) * t.scale.x).toBeCloseTo(-1, 6)
        expect(Math.cos(t.rotation) * t.scale.y).toBeCloseTo(1, 6)
        expect(Math.sin(t.rotation)).toBeCloseTo(0, 6)
        expect(colourAt(260, 185)).toBe("blue")
        expect(colourAt(315, 185)).toBe("red")
    })
})

describe("frame member flip: text", () => {
    test("a rotated text's corner past the opposite one is a half turn, same size", () => {
        const text: TextObject = { id: "t1", frameId: "vf1", x: 200, y: 200, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff", rotation: 30 }
        const log = mount({ nodes: [frame()], connections: [], annotations: { strokes: [], texts: [text] } })
        const r = getElement("text-object-t1")!.getScreenRect()
        tapAt(r.x + r.width / 2, r.y + r.height / 2)
        const tl = handleAt("lasso-transform-handle-corner-tl")
        const br = handleAt("lasso-transform-handle-corner-br")
        dragHandle("lasso-transform-handle-corner-br", 2 * (tl.x - br.x), 2 * (tl.y - br.y), CTRL)
        const w = last(log, "updateTextObject")
        expect((((w.rotation ?? 0) % 360) + 360) % 360).toBeCloseTo(210, 6)
        if (w.fontSize !== undefined) expect(Math.abs(w.fontSize - 24) < 1).toBe(true)
    })
})

describe("frame member flip: Ungroup keeps a mirror", () => {
    test("an image in a group mirrored about x = 200 comes out flipX, mirrored in place", () => {
        // Frame-local pivot (100, 100) is world (200, 200).
        const node = frame()
        const g: VectorGroup = { id: "g", frameId: "vf1", order: 0, transform: { pivot: { x: 100, y: 100 }, translate: { x: 0, y: 0 }, scale: { x: -1, y: 1 }, rotation: 0, opacity: 1 } }
        const img: FrameImageElement = { ...image({ x: 150, width: 30 }), parentId: "g" }
        const before = { paths: [] as VectorPath[], groups: [g], images: [img], texts: [] as TextObject[] }
        const moved = applyUngroupVectorGroup(before.paths, before.groups, "g", before.images, before.texts)
        const lists = { paths: moved.paths, groups: moved.groups, images: moved.images ?? before.images, texts: moved.texts ?? before.texts }
        const out = applyReexpression(lists, reexpressStructure(node, before, lists))
        const e = out.images.find(x => x.id === "i1")!
        expect(e.parentId).toBe(undefined)
        // 150..180 mirrored about 200 is 220..250.
        expect(e.x).toBeCloseTo(220, 6)
        expect(e.width).toBeCloseTo(30, 6)
        expect(e.flipX).toBe(true)
        expect(Math.cos(e.rotation ?? 0)).toBeCloseTo(1, 9)
    })
})

describe("frame member flip: text takes a mirror too", () => {
    test("a text in a group mirrored about x = 200 comes out flipX, its origin mirrored, unturned", () => {
        const node = frame()
        const g: VectorGroup = { id: "g", frameId: "vf1", order: 0, transform: { pivot: { x: 100, y: 100 }, translate: { x: 0, y: 0 }, scale: { x: -1, y: 1 }, rotation: 0, opacity: 1 } }
        const t: TextObject = { id: "t1", frameId: "vf1", parentId: "g", x: 150, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#fff" }
        const before = { paths: [] as VectorPath[], groups: [g], images: [] as FrameImageElement[], texts: [t] }
        const moved = applyUngroupVectorGroup(before.paths, before.groups, "g", before.images, before.texts)
        const lists = { paths: moved.paths, groups: moved.groups, images: moved.images ?? before.images, texts: moved.texts ?? before.texts }
        const out = applyReexpression(lists, reexpressStructure(node, before, lists))
        const e = out.texts.find(x => x.id === "t1")!
        expect(e.x).toBeCloseTo(250, 6)
        expect(e.y).toBeCloseTo(160, 6)
        expect(e.flipX).toBe(true)
        expect(Math.cos(((e.rotation ?? 0) * Math.PI) / 180)).toBeCloseTo(1, 9)
        expect(e.fontSize).toBeCloseTo(24, 6)
    })

    test("the board mirrors a flipX text about its origin, under its turn", () => {
        const p = textMemberPlacement({ id: "t1", x: 150, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#fff", rotation: 30, flipX: true }, undefined, undefined, 0, 0, undefined)
        expect(p.transform).toEqual([{ rotate: "30deg" }, { scaleX: -1 }])
        expect(p.transformOrigin).toEqual([0, 0])
    })

    test("a flipX text's bounds lie mirrored about its origin, so snapping and the group box see it", () => {
        const t: TextObject = { id: "t1", frameId: "vf1", x: 200, y: 160, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#fff", flipX: true }
        const b = frameElementsFrameBounds({ frame: frame(), paths: [], groups: [], images: [], texts: [t], textRect: () => ({ x: 200, y: 160, width: 40, height: 30 }), overrides: new Map() }).get("t1")!
        // Frame-local: the origin (200, 160) is (100, 60); the text runs left of it.
        expect(b.minX).toBeCloseTo(60, 6)
        expect(b.maxX).toBeCloseTo(100, 6)
        expect(b.minY).toBeCloseTo(60, 6)
    })

    test("a flipX text takes a tap where it draws (left of its origin)", () => {
        // Red on the 00:17 binary: a mirrored image takes taps anywhere, a
        // text mirrored about its [0, 0] origin takes none. Native hit test.
        const text: TextObject = { id: "t1", frameId: "vf1", x: 250, y: 200, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff", flipX: true }
        mount({ nodes: [frame()], connections: [], annotations: { strokes: [], texts: [text] } })
        const r = getElement("text-object-t1")!.getScreenRect()
        tapAt(r.x + r.width / 2, r.y + r.height / 2)
        expect(getElement("lasso-transform-hit-rotate") !== null).toBe(true)
    })

    test("in a state, a flipX text's box sits where the text draws: left of its origin", () => {
        const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        const text: TextObject = { id: "t1", frameId: "vf1", x: 250, y: 200, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff", flipX: true }
        mount({ nodes: [frame({ states, activeState: 1 })], connections: [], annotations: { strokes: [], texts: [text] } })
        // The layout box is the unmirrored one; the text draws left of 250.
        const r = getElement("text-object-t1")!.getScreenRect()
        tapAt(250 - r.width / 2, r.y + r.height / 2)
        const tl = handleAt("lasso-transform-handle-corner-tl")
        const br = handleAt("lasso-transform-handle-corner-br")
        expect(Math.abs(tl.x - 250) < 1).toBe(true)
        expect(br.x < tl.x).toBe(true)
    })

    test("updateTextObject sets and clears the mirror", () => {
        const g: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], texts: [{ id: "t1", frameId: "vf1", x: 1, y: 2, text: "Hi", fontFamily: "", fontSize: 12, color: "#000" }] } }
        const on = applyGraphAction(g, { type: "updateTextObject", textId: "t1", flipX: true })
        expect(on.annotations!.texts![0].flipX).toBe(true)
        const off = applyGraphAction(on, { type: "updateTextObject", textId: "t1", flipX: false })
        expect("flipX" in off.annotations!.texts![0]).toBe(false)
    })
})

describeIf(isGPUAvailable(), "frame member flip: the raster", () => {
    test("a flipX image rasters mirrored", async () => {
        const gpu = createGPUContext()!
        const src = gpu.createTextureFromRGBA(quarters(16), 16, 16)
        const ctx = createMockContext({ gpu, getInput: (portId: string) => portId === "in-image-i1" ? createGPUImageInput(src, 16, 16) : null })
        const member = {
            id: "i1", anchors: [], closed: false,
            style: { fill: "none", stroke: "none", strokeWidth: 0 },
            image: { rect: { x: 16, y: 16, width: 32, height: 32 }, flipX: true, sourceNodeId: "src1" },
        }
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: [member] }
        const out = (await vectorFrameNode.execute(params as never, ctx))[0].output
        if (out.type !== "image" || !("textureId" in out.handle)) throw new Error("the frame produced no GPU image")
        assertGPUPixel(out.handle.textureId, 22, 22, { r: 0, g: 0, b: 255, a: 255 }, 16)
        assertGPUPixel(out.handle.textureId, 42, 22, { r: 255, g: 0, b: 0, a: 255 }, 16)
        gpu.releaseTexture(out.handle.textureId)
        gpu.releaseTexture(src)
    })
})
