// The joint box on the board (design in docs/frame-joint-box-design.md): two
// or more selected Frame members of any kinds show ONE box, their union along
// the board's axes. A corner or the rotate zone moves every member by one
// affine, previewed without a NodeGraph render per move and committed as one
// transformFrameMembers entry. After a turn the box stays turned while the
// selection holds; a fresh selection squares it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pointerSequence, elementExists, getElement, getPathBounds, getText } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, getNodeGraphRenderCount } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false },
    }
}
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const rect = (id: string, x0: number, y0: number, x1: number, y1: number): VectorPath => ({
    id, anchors: [A(x0, y0), A(x1, y0), A(x1, y1), A(x0, y1)], closed: true, frameId: "vf1",
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
})
const image = (id: string, x: number, y: number, size: number): FrameImageElement =>
    ({ id, frameId: "vf1", x, y, width: size, height: size, source: { kind: "node", nodeId: "src1" } })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const text = (id: string, x: number, y: number): TextObject => ({ id, x, y, text: "Hi", fontFamily: "Inter", fontSize: 20, color: "#000000", frameId: "vf1" })

/** A snapshot that serves a real texture for the image's source, so it draws
 *  and takes a tap. */
function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function RoundTrip({ initial, log, store }: { initial: Graph; log: NodeGraphAction[]; store: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

/** Path a (150..250 x 150..190), image i1 (300..380 x 150..230) and text t1
 *  at (150, 300), in a Frame at (100, 100). Board = screen at scale 1. */
function mount(paths = [rect("a", 150, 150, 250, 190)]): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 500, 400)],
        connections: [],
        annotations: { strokes: [], paths, images: [image("i1", 300, 150, 80)], texts: [text("t1", 150, 300)] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} store={texturedStore()} />)
    flushAll()
    hideFrameContents()
    return log
}

const SHIFT = () => magerie.Modifier.Shift
function tap(x: number, y: number, modifiers = 0) {
    pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
}
/** Selects the path and the image (and the text too, when asked). */
function selectMembers(withText = false) {
    tap(200, 170)
    tap(340, 190, SHIFT())
    if (withText) {
        const r = getElement("text-object-t1")!.getScreenRect()
        tap(r.x + r.width / 2, r.y + r.height / 2, SHIFT())
    }
}
const centre = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
const corner = (name: "tl" | "tr" | "br" | "bl") => centre(`lasso-transform-handle-corner-${name}`)
const committed = (log: NodeGraphAction[], from: number) =>
    log.slice(from).filter(a => a.type === "transformFrameMembers")
function drag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 6, modifiers = 0) {
    pointerSequence([{ type: "down", x: from.x, y: from.y, modifiers }])
    for (let i = 1; i <= steps; i++) {
        pointerSequence([{ type: "move", x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, modifiers }])
    }
    pointerSequence([{ type: "up", x: to.x, y: to.y, modifiers }])
}
const near = (a: number, b: number, eps = 1.5) => Math.abs(a - b) <= eps

describe("frame joint box", () => {
    test("two members of different kinds show one box: their union, along the board's axes", () => {
        mount()
        tap(200, 170)
        // Liveness: one member selected, so no joint box yet.
        expect(elementExists("vector-path-selection-a") || elementExists("lasso-transform-bbox")).toBe(true)
        tap(340, 190, SHIFT())
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        const tl = corner("tl"), br = corner("br")
        expect([near(tl.x, 150), near(tl.y, 150), near(br.x, 380), near(br.y, 230)]).toEqual([true, true, true, true])
        // The W x H label reads the box.
        expect(getText("frame-size-label-text")).toBe("230 × 80")
    })

    test("a corner drag scales the path, the image and the text together, one entry, no board render per move", () => {
        const log = mount()
        selectMembers(true)
        const tl0 = corner("tl"), br0 = corner("br")
        const w = br0.x - tl0.x, h = br0.y - tl0.y
        const to = { x: br0.x + 115, y: br0.y + 40 }
        // The path's bounds carry a margin over its 100 x 40 geometry.
        const pad = (getPathBounds("vector-path-a")!.width - 100) / 2
        const n0 = log.length
        pointerSequence([{ type: "down", x: br0.x, y: br0.y }])
        pointerSequence([{ type: "move", x: br0.x + 20, y: br0.y + 8 }])
        pointerSequence([{ type: "move", x: br0.x + 40, y: br0.y + 16 }])
        const renders0 = getNodeGraphRenderCount()
        for (let i = 3; i <= 6; i++) pointerSequence([{ type: "move", x: br0.x + (115 * i) / 6, y: br0.y + (40 * i) / 6 }])
        // The preview moved the path and the label reads the live box, and
        // NodeGraph did not render for either.
        expect(getPathBounds("vector-path-a")!.width).toBeGreaterThan(110)
        expect(getText("frame-size-label-text")).toBe(`${Math.round(w + 115)} × ${Math.round(h + 40)}`)
        expect(getNodeGraphRenderCount() - renders0).toBe(0)
        pointerSequence([{ type: "up", x: to.x, y: to.y }])

        const writes = committed(log, n0)
        expect(writes).toHaveLength(1)
        const sx = (w + 115) / w, sy = (h + 40) / h
        const px = (x: number) => tl0.x + (x - tl0.x) * sx, py = (y: number) => tl0.y + (y - tl0.y) * sy
        const r1 = (v: number) => Math.round(v)
        const b = getPathBounds("vector-path-a")!
        expect([r1(b.x + pad), r1(b.width - 2 * pad), r1(b.height - 2 * pad)]).toEqual([r1(px(150)), r1(100 * sx), r1(40 * sy)])
        const i = getElement("frame-image-i1")!.getScreenRect()
        expect([r1(i.x), r1(i.width), r1(i.height)]).toEqual([r1(px(300)), r1(80 * sx), r1(80 * sy)])
        // The text moves with the box; its font size stays (Figma's plain resize).
        const t = getElement("text-object-t1")!.getScreenRect()
        expect(near(t.x, px(150), 3)).toBe(true)
        // The box lands on the scaled union.
        const br1 = corner("br")
        expect([near(br1.x, to.x, 2), near(br1.y, to.y, 2)]).toEqual([true, true])
    })

    test("the rotate zone turns both about the box's centre; the box stays turned until a fresh selection", () => {
        const log = mount()
        selectMembers()
        const tl0 = corner("tl"), br0 = corner("br")
        const c = { x: (tl0.x + br0.x) / 2, y: (tl0.y + br0.y) / 2 }
        const handle = centre("lasso-transform-handle-rotate")
        const r = c.y - handle.y
        const n0 = log.length
        // A quarter turn clockwise, Shift for 15-degree steps.
        const steps = 8
        pointerSequence([{ type: "down", x: handle.x, y: handle.y, modifiers: SHIFT() }])
        for (let k = 1; k <= steps; k++) {
            const a = -Math.PI / 2 + (Math.PI / 2) * (k / steps)
            pointerSequence([{ type: "move", x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a), modifiers: SHIFT() }])
        }
        pointerSequence([{ type: "up", x: c.x + r, y: c.y, modifiers: SHIFT() }])
        const writes = committed(log, n0)
        expect(writes).toHaveLength(1)
        const m = (writes[0] as Extract<NodeGraphAction, { type: "transformFrameMembers" }>).m
        expect([near(m[0], 0, 1e-6), near(Math.abs(m[1]), 1, 1e-6)]).toEqual([true, true])
        // Held: the box's top edge now runs down the screen.
        const tl1 = corner("tl"), tr1 = corner("tr")
        expect(Math.abs(tl1.y - tr1.y)).toBeGreaterThan(50)
        // The image turned about the box's centre: its centre (340, 190) went
        // to c + R(90)(p - c).
        const ic = centre("frame-image-i1")
        expect([near(ic.x, c.x - (190 - c.y), 2), near(ic.y, c.y + (340 - c.x), 2)]).toEqual([true, true])
        // A fresh selection of the same two squares it: the image alone
        // (its own box), then the path added.
        tap(ic.x, ic.y)
        const tl = corner("tl"), tr = corner("tr")
        expect(near(Math.hypot(tr.x - tl.x, tr.y - tl.y), 80, 2)).toBe(true)
        const pb = getPathBounds("vector-path-a")!
        tap(pb.x + pb.width / 2, pb.y + pb.height / 2, SHIFT())
        const tl2 = corner("tl"), tr2 = corner("tr")
        expect(near(tl2.y, tr2.y)).toBe(true)
    })

    test("a press inside a small member near the box's edge drags the members, not the edge", () => {
        // Two 20 x 20 squares: s1's centre is 10 px in from the box's left
        // edge and its top-left corner, inside both handles' old hit squares.
        const log = mount([rect("s1", 150, 150, 170, 170), rect("s2", 200, 150, 220, 170)])
        tap(160, 160)
        tap(210, 160, SHIFT())
        // Liveness: the joint box is up around both.
        expect(near(corner("br").x, 220)).toBe(true)
        const n0 = log.length
        drag({ x: 160, y: 160 }, { x: 200, y: 200 })
        expect(committed(log, n0)).toHaveLength(0)
        const b1 = getPathBounds("vector-path-s1")!, b2 = getPathBounds("vector-path-s2")!
        // Both moved by (40, 40) at their own size.
        expect([Math.round(b1.x + b1.width / 2), Math.round(b1.y + b1.height / 2), Math.round(b2.x + b2.width / 2)]).toEqual([200, 200, 250])
        expect(near(b1.width, b2.width)).toBe(true)
    })

    test("pixels: the scaled path paints where the box put it", () => {
        mount()
        selectMembers()
        const br0 = corner("br")
        // About tl (150, 150): x 1.5, y 1.5, so the path spans 150..300 x 150..210.
        drag(br0, { x: br0.x + 115, y: br0.y + 40 })
        tap(900, 800)
        magerie.forceRender(); flushAll()
        const inside = magerie.readPixel(280, 200)
        expect(inside).not.toBe(null)
        expect([inside!.r > 200, inside!.g < 60, inside!.b < 60]).toEqual([true, true, true])
    })
})
