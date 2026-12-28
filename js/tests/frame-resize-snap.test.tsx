// Resize snapping as Figma's: Shift on a corner keeps the ratio and still
// snaps, text (uniform corners) snaps, and a rotated layer snaps its handle
// while it resizes. A handle that may move only on one line snaps where that
// line meets the target, so the ratio, or the edge's axis, holds exactly.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, FrameImageElement, TextObject } from "../src/graph-model"
import type { FrameState } from "../src/node-types"
import { PlaybackStore } from "../src/pipeline"

const SHIFT = magerie.Modifier.Shift

// The Frame is world 100..400 on both axes: its centre lines are x = y = 250.
function frame(extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "vf1",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: 300, height: 300, params: { width: 300, height: 300, clipContents: false, ...extraParams },
    }
}

/** 80 × 40 at (150, 150): centre (190, 170). */
const image = (rotation = 0): FrameImageElement =>
    ({ id: "i1", frameId: "vf1", x: 150, y: 150, width: 80, height: 40, ...(rotation ? { rotation } : {}), source: { kind: "node", nodeId: "src1" } })

/** A store serving a real texture for src1, so the image draws and taps. */
function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function mount(graph: Graph, store?: PlaybackStore): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    magerie.setWindowSize?.(1000, 800)
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" {...(store ? { playbackStore: store } : {})} />)
    flushAll()
    return log
}

function tap(testId: string) {
    const r = getElement(testId)!.getScreenRect()
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    magerie.injectPointerEvent("down", x, y); flushAll()
    magerie.injectPointerEvent("up", x, y); flushAll()
    magerie.forceRender(); flushAll()
}

/** A handle's centre on screen, which is world here (scale 1, no pan). */
function handleAt(testId: string) {
    const r = getElement(testId)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

function dragHandle(testId: string, dx: number, dy: number, modifiers = 0) {
    const { x, y } = handleAt(testId)
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    for (const f of [0.25, 0.5, 0.75, 1]) { magerie.injectPointerEvent("move", x + dx * f, y + dy * f, { modifiers }); flushAll() }
    magerie.injectPointerEvent("up", x + dx, y + dy, { modifiers }); flushAll()
}

function lastImageRect(log: NodeGraphAction[]) {
    const w = log.filter((a): a is Extract<NodeGraphAction, { type: "updateFrameImage" }> => a.type === "updateFrameImage")
    if (w.length === 0) throw new Error(`no image write; actions: ${log.map(a => a.type).join(", ")}`)
    return w[w.length - 1]
}

/** A point of a rotated rect, at (u, v) from its centre in its own axes. */
function rectPoint(r: { x: number; y: number; width: number; height: number; rotation?: number }, u: number, v: number) {
    const c = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    const a = r.rotation ?? 0
    return { x: c.x + u * Math.cos(a) - v * Math.sin(a), y: c.y + u * Math.sin(a) + v * Math.cos(a) }
}

const imageGraph = (rotation = 0): Graph =>
    ({ nodes: [frame()], connections: [], annotations: { strokes: [], images: [image(rotation)] } })

describe("frame resize snap: Shift on a corner", () => {
    test("keeps the ratio and snaps: the corner lands on the centre line, 2:1 kept", () => {
        // The corner (230, 190) moved (18, 9) along its diagonal is 2 short of
        // x = 250. Snapped there: 100 × 50, not 98 × 49.
        const log = mount(imageGraph(), texturedStore())
        tap("frame-image-i1")
        dragHandle("lasso-transform-handle-corner-br", 18, 9, SHIFT)
        const r = lastImageRect(log)
        expect(r.x).toBeCloseTo(150, 6)
        expect(r.y).toBeCloseTo(150, 6)
        expect(r.width).toBeCloseTo(100, 6)
        expect(r.height).toBeCloseTo(50, 6)
    })

    test("Ctrl still drops snapping for the move", () => {
        const log = mount(imageGraph(), texturedStore())
        tap("frame-image-i1")
        dragHandle("lasso-transform-handle-corner-br", 18, 9, SHIFT | magerie.Modifier.Ctrl)
        const r = lastImageRect(log)
        expect(r.width).toBeCloseTo(98, 6)
        expect(r.height).toBeCloseTo(49, 6)
    })
})

describe("frame resize snap: a rotated layer", () => {
    const ROT = 0.3

    test("its free corner lands on the centre line", () => {
        const log = mount(imageGraph(ROT), texturedStore())
        tap("frame-image-i1")
        const c = handleAt("lasso-transform-handle-corner-br")
        dragHandle("lasso-transform-handle-corner-br", 248 - c.x, 5)
        const r = lastImageRect(log)
        expect(r.rotation ?? 0).toBeCloseTo(ROT, 9)
        expect(rectPoint(r, r.width / 2, r.height / 2).x).toBeCloseTo(250, 6)
        // The opposite corner stays where it was.
        const tl = rectPoint({ ...image(ROT), rotation: ROT }, -40, -20)
        const tl1 = rectPoint(r, -r.width / 2, -r.height / 2)
        expect(tl1.x).toBeCloseTo(tl.x, 6)
        expect(tl1.y).toBeCloseTo(tl.y, 6)
    })

    test("its edge snaps along its own axis: the midpoint on the line, the height kept", () => {
        // The right midpoint moves on the box's x axis. Aim it 2 short of
        // x = 250 along that axis, with the hand 3 off the axis.
        const log = mount(imageGraph(ROT), texturedStore())
        tap("frame-image-i1")
        const m = handleAt("lasso-transform-handle-edge-right")
        const u = { x: Math.cos(ROT), y: Math.sin(ROT) }
        const t = (248 - m.x) / u.x
        dragHandle("lasso-transform-handle-edge-right", t * u.x - 3 * u.y, t * u.y + 3 * u.x)
        const r = lastImageRect(log)
        expect(r.rotation ?? 0).toBeCloseTo(ROT, 9)
        expect(r.height).toBeCloseTo(40, 6)
        expect(rectPoint(r, r.width / 2, 0).x).toBeCloseTo(250, 6)
        // The left midpoint stays where it was.
        const left = rectPoint({ ...image(ROT), rotation: ROT }, -40, 0)
        const left1 = rectPoint(r, -r.width / 2, 0)
        expect(left1.x).toBeCloseTo(left.x, 6)
        expect(left1.y).toBeCloseTo(left.y, 6)
    })
})

describe("frame resize snap: text", () => {
    const TWO_STATES: FrameState[] = [
        { id: "s0", holdSec: 0.5, overrides: {} },
        { id: "s1", holdSec: 0.5, overrides: {} },
    ]
    const text: TextObject = { id: "t1", frameId: "vf1", x: 150, y: 160, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff" }

    test("a uniform corner snaps: in a state, the text's corner lands on the centre line", () => {
        const log = mount({ nodes: [frame({ states: TWO_STATES, activeState: 1 })], connections: [], annotations: { strokes: [], texts: [text] } })
        tap("text-object-t1")
        const tl = handleAt("lasso-transform-handle-corner-tl")
        const br = handleAt("lasso-transform-handle-corner-br")
        const w = br.x - tl.x, h = br.y - tl.y
        // Along the diagonal to 2 short of x = 250.
        const k = (248 - br.x) / w
        dragHandle("lasso-transform-handle-corner-br", k * w, k * h)
        const writes = log.filter((a): a is Extract<NodeGraphAction, { type: "paramChange" }> => a.type === "paramChange" && a.paramKey === "states")
        if (writes.length === 0) throw new Error(`no state write; actions: ${log.map(a => a.type).join(", ")}`)
        const sc = (writes[writes.length - 1].value as FrameState[])[1].overrides.t1?.transform?.scale
        if (!sc) throw new Error("no scale written")
        expect(sc.x).toBeCloseTo((250 - tl.x) / w, 6)
        expect(sc.y).toBeCloseTo(sc.x, 9)
    })
})
