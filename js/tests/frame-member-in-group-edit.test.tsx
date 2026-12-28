// Editing a member INSIDE a transformed group (#993): the board shows a member
// through its group chain, so a drag measured on screen goes back through the
// inverse chain into the member's stored space. Dragged right on screen, it
// lands right on screen, whatever the group's rotation or scale.
//
// Fixture: group g1 turned 90 degrees about (100, 110) Frame-local holds bar a
// (stored world 150..250 x 150..190). On screen a stands upright at world
// x 220..260, y 160..260 (centre (240, 210)).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getPathBounds, getElement, getText, click, type, pressKey, clearInput, elementExists, pixelAt, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const DEG = Math.PI / 180

function frame(extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...extraParams },
    }
}

function bar(id: string, x: number, y: number, parentId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 40), a(x, y + 40)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", parentId,
    }
}

const TURNED: VectorGroupTransform = { pivot: { x: 100, y: 110 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 90 * DEG, opacity: 1 }

function RoundTrip({ initial, log, playbackStore }: { initial: Graph; log: NodeGraphAction[]; playbackStore?: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={playbackStore}
        />
    )
}

/** A red source texture for node-sourced images. */
function redStore(srcId: string): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([[srcId, tex]]) })
    return store
}

function mount(transform: VectorGroupTransform, extraParams: Record<string, unknown> = {}): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const g1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Group", transform }
    const graph: Graph = {
        nodes: [frame(extraParams)], connections: [],
        annotations: { strokes: [], paths: [bar("a", 150, 150, "g1"), bar("b", 150, 230, "g1")], groups: [g1] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    hideFrameContents()
    return log
}

function isRed(x: number, y: number): boolean {
    const p = pixelAt(x, y)
    return p.r > 200 && p.g < 80 && p.b < 80
}

/** Cmd-click picks the member itself (a plain click selects the group). */
function cmdSelect(x: number, y: number) {
    const cmd = { modifiers: primaryModifier() }
    magerie.injectPointerEvent("down", x, y, cmd)
    magerie.injectPointerEvent("up", x, y, cmd)
    flushAll()
}

function drag(x0: number, y0: number, x1: number, y1: number) {
    magerie.injectPointerEvent("down", x0, y0)
    magerie.injectPointerEvent("move", (x0 + x1) / 2, (y0 + y1) / 2)
    flushAll()
    magerie.injectPointerEvent("move", x1, y1)
    flushAll()
    magerie.injectPointerEvent("up", x1, y1)
    flushAll()
}

function lastPathWrite(log: NodeGraphAction[], id: string) {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "updateVectorPath" && a.pathId === id) return a
    }
    return undefined
}

describe("editing a member inside a transformed group (#993) - body drag", () => {
    test("a member of a turned group, dragged right on screen, lands right on screen", () => {
        const log = mount(TURNED)
        // Liveness: a stands upright where the chain puts it.
        expect(["px 240,170", isRed(240, 170)]).toEqual(["px 240,170", true])
        expect(["px 200,170", isRed(200, 170)]).toEqual(["px 200,170", false])
        cmdSelect(240, 210)
        expect(["px 290,210", isRed(290, 210)]).toEqual(["px 290,210", false])

        drag(240, 210, 280, 210)

        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        // R(90) maps a stored (0, -40) to the screen's (40, 0).
        expect(["a0", Math.round(w!.anchors[0].x), Math.round(w!.anchors[0].y)]).toEqual(["a0", 150, 110])
        // On screen: moved right, not down.
        expect(["px 290,210", isRed(290, 210)]).toEqual(["px 290,210", true])
        expect(["px 230,210", isRed(230, 210)]).toEqual(["px 230,210", false])
        expect(["px 240,250", isRed(240, 250)]).toEqual(["px 240,250", false])
    })

    test("in a group scaled to 200%, a 40 px screen drag stores 20", () => {
        const log = mount({ ...TURNED, rotation: 0, scale: { x: 2, y: 2 } })
        // a at 2x about (100, 110) Frame-local: world x 100..300, y 90..170 (centre (200, 130)).
        expect(["px 280,130", isRed(280, 130)]).toEqual(["px 280,130", true])
        // The member's style bar floats above it: grab low on the bar.
        cmdSelect(150, 160)
        drag(150, 160, 190, 160)
        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        expect(["a0", Math.round(w!.anchors[0].x), Math.round(w!.anchors[0].y)]).toEqual(["a0", 170, 150])
    })

    test("dragged far on screen inside the Frame, it stays in the Frame though its stored place leaves it", () => {
        const log = mount(TURNED)
        cmdSelect(240, 210)
        // Right 100 on screen stores y 50..90, above the Frame's top (100);
        // drawn at x 320..360 it is still inside.
        drag(240, 210, 340, 210)
        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        expect(["a0", Math.round(w!.anchors[0].x), Math.round(w!.anchors[0].y)]).toEqual(["a0", 150, 50])
        expect(["keeps its Frame", "setFrameId" in w!]).toEqual(["keeps its Frame", false])
        expect(["px 340,210", isRed(340, 210)]).toEqual(["px 340,210", true])
    })

    test("an untransformed group's member still moves one for one", () => {
        const log = mount({ ...TURNED, rotation: 0 })
        cmdSelect(200, 170)
        drag(200, 170, 240, 170)
        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        expect(["a0", Math.round(w!.anchors[0].x), Math.round(w!.anchors[0].y)]).toEqual(["a0", 190, 150])
    })
})

function mountImage(): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const g1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Group", transform: TURNED }
    const img: FrameImageElement = { id: "i1", frameId: "vf1", parentId: "g1", x: 150, y: 150, width: 100, height: 40, source: { kind: "node", nodeId: "src1" } }
    const graph: Graph = {
        nodes: [frame()], connections: [],
        annotations: { strokes: [], paths: [], images: [img], groups: [g1] },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={graph} log={log} playbackStore={redStore("src1")} />)
    flushAll()
    hideFrameContents()
    return log
}

function lastImageWrite(log: NodeGraphAction[]) {
    let w: Extract<NodeGraphAction, { type: "updateFrameImage" }> | undefined
    for (const a of log) if (a.type === "updateFrameImage" && a.elementId === "i1") w = a
    return w
}

const near = (a: number, b: number) => Math.abs(a - b) < 1.5

describe("editing a member inside a transformed group (#993) - an image", () => {
    test("an image of a turned group, dragged right on screen, stores the inverse", () => {
        const log = mountImage()
        // Upright on screen, as bar a in the turned group: x 220..260, y
        // 160..260. Pressed where only the turned image is, outside its
        // upright layout box (y 190..230): the press reaches what is drawn.
        expect(["px 240,170", isRed(240, 170)]).toEqual(["px 240,170", true])
        cmdSelect(240, 170)
        expect(["picked", elementExists("lasso-transform-bbox")]).toEqual(["picked", true])
        // Off the box's handles (the pivot dot and the edges' 13 px).
        drag(232, 180, 272, 180)
        const w = lastImageWrite(log)
        expect(["write", !!w]).toEqual(["write", true])
        expect(["i0", Math.round(w!.x), Math.round(w!.y)]).toEqual(["i0", 150, 110])
    })
})

describe("editing a member inside a transformed group (#993) - the member box", () => {
    test("a turned group's image shows its box where it is drawn", () => {
        mountImage()
        cmdSelect(240, 210)
        const box = getPathBounds("lasso-transform-bbox")
        expect(["box", !!box]).toEqual(["box", true])
        // Drawn upright at x 220..260, y 160..260 (the bar's place).
        const b = box!
        // The outline's stroke sits outside the rect: about 2 px a side.
        const at = (v: number, want: number) => Math.abs(v - want) < 3
        expect(["box", at(b.x, 220), at(b.y, 160), at(b.width, 40 + 3.5), at(b.height, 100 + 3.5)]).toEqual(["box", true, true, true, true])
    })

    test("its edge handle, dragged on screen, lengthens it on screen", () => {
        const log = mountImage()
        cmdSelect(240, 210)
        // The member's own right edge turns to the screen's bottom.
        const h = getElement("lasso-transform-handle-edge-right")!.getScreenRect()
        const hx = h.x + h.width / 2, hy = h.y + h.height / 2
        expect(["handle", near(hx, 240), near(hy, 260)]).toEqual(["handle", true, true])
        drag(hx, hy, hx, hy + 20)
        const w = lastImageWrite(log)
        expect(["write", !!w]).toEqual(["write", true])
        expect(["size", Math.round(w!.width), Math.round(w!.height), Math.round(w!.rotation ?? 0)]).toEqual(["size", 120, 40, 0])
        // Its far end stays put on screen: stored x 150 (the turned top).
        expect(["xy", Math.round(w!.x), Math.round(w!.y)]).toEqual(["xy", 150, 150])
        // Off the box's edge handles (they sit at the edges' midpoints).
        expect(["px 228,275", isRed(228, 275)]).toEqual(["px 228,275", true])
        expect(["px 228,165", isRed(228, 165)]).toEqual(["px 228,165", true])
        expect(["px 228,285", isRed(228, 285)]).toEqual(["px 228,285", false])
    })

    test("past the design, a path's box shows through the chain and its scale key lands on screen", () => {
        const log = mount(TURNED, { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0.5 } })
        cmdSelect(240, 210)
        const box = getPathBounds("lasso-transform-bbox")
        expect(["box", !!box]).toEqual(["box", true])
        const at = (v: number, want: number) => Math.abs(v - want) < 3
        expect(["box", at(box!.x, 220), at(box!.y, 160), at(box!.width, 43.5), at(box!.height, 103.5)]).toEqual(["box", true, true, true, true])
        // Its right edge (the screen's bottom), down 20: the key stores a
        // 1.2 scale along the bar, and the bar reaches y 280 on screen.
        const h = getElement("lasso-transform-handle-edge-right")!.getScreenRect()
        drag(h.x + h.width / 2, h.y + h.height / 2, h.x + h.width / 2, h.y + h.height / 2 + 20)
        let kf: { tracks: Record<string, { scale?: { v: { x: number; y: number } }[] }> } | undefined
        for (const a of log) if (a.type === "paramChange" && a.paramKey === "keyframes") kf = a.value as typeof kf
        const sc = kf?.tracks.a?.scale?.find(k => (k as { t?: number }).t === 0.5)?.v
        expect(["scale", sc ? Math.round(sc.x * 100) / 100 : null, sc ? Math.round(sc.y * 100) / 100 : null]).toEqual(["scale", 1.2, 1])
        expect(["px 228,275", isRed(228, 275)]).toEqual(["px 228,275", true])
        expect(["px 228,285", isRed(228, 285)]).toEqual(["px 228,285", false])
    })
})

function typeField(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}

describe("editing a member inside a transformed group (#993) - the X / Y fields", () => {
    test("at the design, X / Y read where the bar is drawn and a typed X moves it right on screen", () => {
        const log = mount(TURNED)
        cmdSelect(240, 210)
        // Drawn centre (240, 210) world: (140, 110) in the Frame.
        expect(["xy", getText("frame-member-x-vf1"), getText("frame-member-y-vf1")]).toEqual(["xy", "140", "110"])
        typeField("frame-member-x-vf1", "180")
        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        expect(["a0", Math.round(w!.anchors[0].x), Math.round(w!.anchors[0].y)]).toEqual(["a0", 150, 110])
        expect(["xy", getText("frame-member-x-vf1"), getText("frame-member-y-vf1")]).toEqual(["xy", "180", "110"])
    })

    test("past the design, a typed X keys the move the chain turns to the screen's right", () => {
        const log = mount(TURNED, { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0.5 } })
        cmdSelect(240, 210)
        expect(["xy", getText("frame-member-x-vf1"), getText("frame-member-y-vf1")]).toEqual(["xy", "140", "110"])
        typeField("frame-member-x-vf1", "180")
        let kf: { tracks: Record<string, { translate?: { t: number; v: { x: number; y: number } }[] }> } | undefined
        for (const a of log) if (a.type === "paramChange" && a.paramKey === "keyframes") kf = a.value as typeof kf
        const v = kf?.tracks.a?.translate?.find(k => k.t === 0.5)?.v
        expect(["key", v ? Math.round(v.x) : null, v ? Math.round(v.y) : null]).toEqual(["key", 0, -40])
        expect(["xy", getText("frame-member-x-vf1"), getText("frame-member-y-vf1")]).toEqual(["xy", "180", "110"])
    })

    test("in a group scaled to 200%, a typed Scale keys the member's own part", () => {
        const log = mount({ ...TURNED, rotation: 0, scale: { x: 2, y: 2 } }, { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0.5 } })
        cmdSelect(150, 160)
        // The field shows the drawn scale, the group's included.
        expect(["scale", getText("frame-member-scale-vf1")]).toEqual(["scale", "200%"])
        typeField("frame-member-scale-vf1", "300")
        let kf: { tracks: Record<string, { scale?: { t: number; v: { x: number; y: number } }[] }> } | undefined
        for (const a of log) if (a.type === "paramChange" && a.paramKey === "keyframes") kf = a.value as typeof kf
        const v = kf?.tracks.a?.scale?.find(k => k.t === 0.5)?.v
        expect(["key", v ? Math.round(v.x * 100) / 100 : null]).toEqual(["key", 1.5])
    })
})

describe("editing a member inside a transformed group (#993) - a text", () => {
    test("a text of a group at 50%, dragged right on screen, moves twice as far stored and keeps its Frame", () => {
        const log: NodeGraphAction[] = []
        const text: TextObject = { id: "t1", frameId: "vf1", parentId: "g1", x: 150, y: 150, text: "Hello", fontFamily: "Helvetica", fontSize: 48, color: "#ffffff" }
        // Half size about (200, 210) world: the stored move is twice the
        // screen's, so the stored origin leaves the Frame first.
        const g1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Group", transform: { ...TURNED, rotation: 0, scale: { x: 0.5, y: 0.5 } } }
        const graph: Graph = {
            nodes: [frame()], connections: [],
            annotations: { strokes: [], paths: [], texts: [text], groups: [g1] },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={graph} log={log} />)
        flushAll()
        hideFrameContents()
        const r = getElement("text-object-t1")!.getScreenRect()
        expect(["drawn at half", Math.abs(r.x - 175) < 2, Math.abs(r.y - 180) < 2]).toEqual(["drawn at half", true, true])
        // Inside where it is drawn AND laid out, off the box's pivot dot.
        cmdSelect(180, 204)
        // Right 200 on screen stores x 550, past the Frame's right edge
        // (500); drawn at x 375 it is still inside.
        drag(180, 204, 380, 204)
        let w: Extract<NodeGraphAction, { type: "updateTextObject" }> | undefined
        for (const a of log) if (a.type === "updateTextObject" && a.textId === "t1") w = a
        expect(["write", !!w]).toEqual(["write", true])
        expect(["origin", Math.round(w!.x ?? 0), Math.round(w!.y ?? 0)]).toEqual(["origin", 550, 150])
        expect(["keeps its Frame", w!.setFrameId === undefined]).toEqual(["keeps its Frame", true])
    })
})

describe("editing a member inside a transformed group (#993) - a turned text", () => {
    test("a text of a quarter-turned group takes a press where it is drawn and drags right on screen", () => {
        const log: NodeGraphAction[] = []
        const text: TextObject = { id: "t1", frameId: "vf1", parentId: "g1", x: 150, y: 150, text: "Hello", fontFamily: "Helvetica", fontSize: 48, color: "#ffffff" }
        const g1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Group", transform: TURNED }
        const graph: Graph = {
            nodes: [frame()], connections: [],
            annotations: { strokes: [], paths: [], texts: [text], groups: [g1] },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<RoundTrip initial={graph} log={log} />)
        flushAll()
        hideFrameContents()
        // Turned a quarter about (200, 210) world: the block stands on its
        // side, its top (y 150) turned to x 260 and its left (x 150) to
        // y 160. Its width is the text's height, which DirectWrite draws
        // taller, so only that corner is the same on both platforms.
        const r = getElement("text-object-t1")!.getScreenRect()
        expect(["on its side", r.height > r.width, Math.round(r.x + r.width), Math.round(r.y)]).toEqual(["on its side", true, 260, 160])
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2
        cmdSelect(cx, cy)
        expect(["picked", elementExists("lasso-transform-bbox")]).toEqual(["picked", true])
        // Along its length, off the box's pivot dot (13 px).
        const py = cy + Math.min(25, r.height / 2 - 5)
        drag(cx, py, cx + 40, py)
        let w: Extract<NodeGraphAction, { type: "updateTextObject" }> | undefined
        for (const a of log) if (a.type === "updateTextObject" && a.textId === "t1") w = a
        expect(["write", !!w]).toEqual(["write", true])
        // R(90) maps a stored (0, -40) to the screen's (40, 0).
        expect(["origin", Math.round(w!.x ?? 0), Math.round(w!.y ?? 0)]).toEqual(["origin", 150, 110])
        const r2 = getElement("text-object-t1")!.getScreenRect()
        expect(["moved right on screen", Math.round(r2.x - r.x), Math.round(r2.y - r.y)]).toEqual(["moved right on screen", 40, 0])
    })
})

describe("editing a member inside a transformed group (#993) - anchors", () => {
    test("a turned group's bar shows its anchors where it is drawn, and an anchor dragged right on screen lands there", () => {
        const log = mount(TURNED)
        cmdSelect(240, 210)
        pressKey("Enter", "Enter")
        // Stored (150, 150) draws at (260, 160) under the quarter turn.
        expect(["chrome", elementExists("vector-anchor-0")]).toEqual(["chrome", true])
        const a = getElement("vector-anchor-0")!.getScreenRect()
        const ax = a.x + a.width / 2, ay = a.y + a.height / 2
        // Within the 9 px dot's own centring.
        expect(["anchor 0", Math.abs(ax - 260) < 2, Math.abs(ay - 160) < 2]).toEqual(["anchor 0", true, true])
        drag(ax, ay, ax + 20, ay)
        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        // R(90) maps a stored (0, -20) to the screen's (20, 0); the rest stay.
        expect(["a0", Math.round(w!.anchors[0].x), Math.round(w!.anchors[0].y)]).toEqual(["a0", 150, 130])
        expect(["a1", Math.round(w!.anchors[1].x), Math.round(w!.anchors[1].y)]).toEqual(["a1", 250, 150])
        const a2 = getElement("vector-anchor-0")!.getScreenRect()
        expect(["anchor 0 after", Math.abs(a2.x + a2.width / 2 - 280) < 2, Math.abs(a2.y + a2.height / 2 - 160) < 2]).toEqual(["anchor 0 after", true, true])
        // The bar's corner followed on screen: red just inside the moved corner
        // (x > 260, outside the unmoved bar), clear of the dragged point's
        // square and its selection ring.
        expect(["px 270,170", isRed(270, 170)]).toEqual(["px 270,170", true])
    })

    test("in a group scaled to 200%, a 40 px anchor drag stores 20", () => {
        const log = mount({ ...TURNED, rotation: 0, scale: { x: 2, y: 2 } })
        cmdSelect(150, 160)
        pressKey("Enter", "Enter")
        const a = getElement("vector-anchor-1")!.getScreenRect()
        const ax = a.x + a.width / 2, ay = a.y + a.height / 2
        // Stored (250, 150) draws at (300, 90).
        // Within the 9 px dot's own centring.
        expect(["anchor 1", Math.abs(ax - 300) < 2, Math.abs(ay - 90) < 2]).toEqual(["anchor 1", true, true])
        drag(ax, ay, ax + 40, ay)
        const w = lastPathWrite(log, "a")
        expect(["write", !!w]).toEqual(["write", true])
        expect(["a1", Math.round(w!.anchors[1].x), Math.round(w!.anchors[1].y)]).toEqual(["a1", 270, 150])
    })
})
