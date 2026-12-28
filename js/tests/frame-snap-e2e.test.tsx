// Frame smart alignment, driven through the real board pointer flow: move,
// resize, draw; Ctrl mid-drag; the Frame's own Snapping toggles; guides only
// while a gesture runs (docs/frame-alignment-design.md).
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 400, so its centre is world (300, 300) and Frame-space (200, 200).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement, getElement, getText, auditLayout, click, pressKey, primaryModifier } from "./framework"
import { NodeGraphWithProviders, hideFrameContents, showFrameContents } from "./node-graph-utils"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

type Mods = { modifiers: number } | undefined
const CTRL = { modifiers: magerie.Modifier.Ctrl }
const ALT = { modifiers: magerie.Modifier.Alt }
/** Cmd on Mac; on Windows Ctrl, the snap-off key too. */
const PRIMARY = { modifiers: primaryModifier() }

function frame(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "vf1",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: 400, height: 400, params: { width: 400, height: 400, ...params },
    }
}

function rect(id: string, x: number, y: number, size: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

function image(): FrameImageElement {
    return { id: "i1", frameId: "vf1", x: 140, y: 400, width: 60, height: 60, source: { kind: "node", nodeId: "src1" } }
}

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

/** p1 (50 sq) at world (120, 120); p2 (40 sq) at (380, 140); image i1. */
function mount(log: NodeGraphAction[], opts: { tool?: string; params?: Record<string, unknown>; viewport?: { x: number; y: number; scale: number }; texts?: TextObject[]; window?: { width: number; height: number } } = {}) {
    const graph: Graph = {
        nodes: [frame(opts.params)],
        connections: [],
        annotations: { strokes: [], paths: [rect("p1", 120, 120, 50), rect("p2", 380, 140, 40)], images: [image()], texts: opts.texts ?? [] },
    }
    magerie.setWindowSize?.(opts.window?.width ?? 1000, opts.window?.height ?? 800)
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => log.push(a)}
            activeDesignTool={(opts.tool ?? "pointer") as "pointer"}
            playbackStore={texturedStore()}
            initialViewport={opts.viewport}
        />,
    )
    flushAll()
    hideFrameContents()
}

const down = (x: number, y: number, m?: Mods) => { magerie.injectPointerEvent("down", x, y, m); flushAll() }
const move = (x: number, y: number, m?: Mods) => { magerie.injectPointerEvent("move", x, y, m); flushAll() }
const up = (x: number, y: number, m?: Mods) => { magerie.injectPointerEvent("up", x, y, m); flushAll() }

function committedMin(log: NodeGraphAction[], pathId: string): { x: number; y: number } {
    const a = log.filter(e => e.type === "updateVectorPath" && e.pathId === pathId).pop() as Extract<NodeGraphAction, { type: "updateVectorPath" }> | undefined
    expect(a).toBeTruthy()
    return { x: Math.min(...a!.anchors.map(p => p.x)), y: Math.min(...a!.anchors.map(p => p.y)) }
}

describe("frame snap - move", () => {
    test("a body drag near the Frame centre lands exactly on it, with both guides, gone on release", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        down(145, 145)
        move(200, 200)
        // Raw centre (298.4, 302.2): 1.6 and 2.2 off the Frame centre.
        move(298.4, 302.2)
        expectElement("frame-snap-guide-x-200").toBeVisible()
        expectElement("frame-snap-guide-y-200").toBeVisible()
        expectElement("frame-snap-guide-x-200").toBeInsideOf("frame-snap-guides")
        // The dragged shape keeps a thin box mid-drag, tight on its bounds
        // (275..325 both ways), so the guide reads against it.
        const mb = getElement("frame-snap-moving-box")!.getScreenRect()
        expect(Math.abs(mb.x - 275) <= 1 && Math.abs(mb.y - 275) <= 1).toBe(true)
        expect(Math.abs(mb.width - 50) <= 1 && Math.abs(mb.height - 50) <= 1).toBe(true)
        expect(auditLayout("frame-snap-guides").filter(i => i.severity === "error")).toHaveLength(0)
        up(298.4, 302.2)
        expect(committedMin(log, "p1")).toEqual({ x: 275, y: 275 })
        expect(elementExists("frame-snap-guides")).toBe(false)
        expect(elementExists("frame-snap-moving-box")).toBe(false)
    })

    test("Ctrl pressed mid-drag drops snapping; released mid-drag, it snaps again", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        down(145, 145)
        move(200, 200)
        move(298.4, 302.2)
        expect(elementExists("frame-snap-guide-x-200")).toBe(true)
        move(298.4, 302.2, CTRL)
        expect(elementExists("frame-snap-guides")).toBe(false)
        up(298.4, 302.2, CTRL)
        // Raw, not even whole px.
        const free = committedMin(log, "p1")
        expect(free.x).toBeCloseTo(273.4, 3)
        expect(free.y).toBeCloseTo(277.2, 3)

        const log2: NodeGraphAction[] = []
        mount(log2)
        down(145, 145)
        move(298.4, 302.2, CTRL)
        expect(elementExists("frame-snap-guides")).toBe(false)
        move(298.4, 302.2)
        expect(elementExists("frame-snap-guide-x-200")).toBe(true)
        up(298.4, 302.2)
        expect(committedMin(log2, "p1")).toEqual({ x: 275, y: 275 })
    })

    test("left edge on another member's: one guide, one distance pill to it, readable", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        down(145, 145)
        move(200, 200)
        // p1's left edge 381.5 vs p2's 380; its top 300.3, 120 below p2's bottom (180).
        move(406.5, 325.3)
        expectElement("frame-snap-guide-x-280").toBeVisible()
        expectElement("frame-snap-gap-y-0").toBeVisible()
        expect(getText("frame-snap-gap-label-y-0")).toBe("120")
        expectElement("frame-snap-gap-label-y-0").toMeetWCAG("AA")
        expectElement("frame-snap-gap-label-y-0").toNotBeTruncated()
        up(406.5, 325.3)
        expect(committedMin(log, "p1")).toEqual({ x: 380, y: 300 })
    })

    test("a plain click shows no guides", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        down(145, 145)
        expect(elementExists("frame-snap-guides")).toBe(false)
        up(145, 145)
        expect(elementExists("frame-snap-guides")).toBe(false)
        // Liveness: the press really hit p1 (it is selected).
        expect(elementExists("vector-path-selection-p1")).toBe(true)
    })
})

describe("frame snap - move in edit mode (the path selected)", () => {
    // A click and Enter open p1's points: the next drag on it runs on its
    // edit chrome's body, not the board's path.
    function selectP1() {
        down(145, 145)
        up(145, 145)
        pressKey("Enter", "Enter")
        expectElement("vector-anchor-0").toHaveNonZeroSize()
    }

    test("a body drag snaps to the Frame centre, guides while it runs", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        selectP1()
        down(145, 145)
        move(200, 200)
        move(298.4, 302.2)
        expectElement("frame-snap-guide-x-200").toBeVisible()
        up(298.4, 302.2)
        expect(committedMin(log, "p1")).toEqual({ x: 275, y: 275 })
        expect(elementExists("frame-snap-guides")).toBe(false)
    })

    test("Shift keeps it to one axis", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        selectP1()
        const SHIFT = { modifiers: magerie.Modifier.Shift }
        down(145, 145, SHIFT)
        move(200, 160, SHIFT)
        move(245, 187, SHIFT)
        up(245, 187, SHIFT)
        expect(committedMin(log, "p1")).toEqual({ x: 220, y: 120 })
    })

    test("Alt leaves a copy where it was", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        selectP1()
        down(145, 145, ALT)
        move(200, 200, ALT)
        move(245, 260, ALT)
        up(245, 260, ALT)
        expect(log.filter(a => a.type === "duplicateFrameMembers" && !a.interim).length).toBe(1)
        expect(committedMin(log, "p1")).toEqual({ x: 220, y: 235 })
    })

    // The primary key at the press on the outline bends; Ctrl after the
    // press drops snapping. On Windows both are Ctrl.
    test("the primary key at the press on the outline bends it: the points stay, no snap", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        selectP1()
        // The left edge's middle (t = 0.5 on the closing segment), 20 left.
        down(120, 145, PRIMARY)
        move(110, 145, PRIMARY)
        move(100, 145, PRIMARY)
        up(100, 145, PRIMARY)
        const a = (log.filter(e => e.type === "updateVectorPath" && e.pathId === "p1").pop() as Extract<NodeGraphAction, { type: "updateVectorPath" }>).anchors
        expect(a.map(p => [p.x, p.y])).toEqual([[120, 120], [170, 120], [170, 170], [120, 170]])
        expect(Math.round(a[3].outDx * 1000) / 1000).toBe(-26.667)
        expect(Math.round(a[0].inDx * 1000) / 1000).toBe(-26.667)
    })

    test("Ctrl after a plain press on the outline drops snapping, and does not bend", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        selectP1()
        down(120, 145)
        move(200, 200)
        move(273.4, 302.2, CTRL)
        up(273.4, 302.2, CTRL)
        const p = committedMin(log, "p1")
        expect(p.x).toBeCloseTo(273.4, 3)
        expect(p.y).toBeCloseTo(277.2, 3)
        const a = (log.filter(e => e.type === "updateVectorPath" && e.pathId === "p1").pop() as Extract<NodeGraphAction, { type: "updateVectorPath" }>).anchors
        expect(a.every(q => q.inDx === 0 && q.outDx === 0)).toBe(true)
    })

    // Windows' line: Ctrl is the primary key too, but off the outline it only
    // drops snapping. (A real Mac Ctrl press is a right-click.)
    test("Ctrl held from a press inside the fill moves it free, no bend", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        selectP1()
        down(145, 145, CTRL)
        move(200, 200, CTRL)
        move(298.4, 302.2, CTRL)
        up(298.4, 302.2, CTRL)
        const p = committedMin(log, "p1")
        expect(p.x).toBeCloseTo(273.4, 3)
        expect(p.y).toBeCloseTo(277.2, 3)
        const a = (log.filter(e => e.type === "updateVectorPath" && e.pathId === "p1").pop() as Extract<NodeGraphAction, { type: "updateVectorPath" }>).anchors
        expect(a.every(q => q.inDx === 0 && q.outDx === 0)).toBe(true)
    })
})

describe("frame snap - the Frame's Snapping settings", () => {
    test("all off: the drag lands raw", () => {
        const log: NodeGraphAction[] = []
        mount(log, { params: { snap: { shapes: false, frame: false, pixels: false, distances: false } } })
        down(145, 145)
        move(200, 200)
        move(298.4, 302.2)
        expect(elementExists("frame-snap-guides")).toBe(false)
        up(298.4, 302.2)
        const p = committedMin(log, "p1")
        expect(p.x).toBeCloseTo(273.4, 3)
        expect(p.y).toBeCloseTo(277.2, 3)
    })

    test("Show distances off: the guide, no pill", () => {
        const log: NodeGraphAction[] = []
        mount(log, { params: { snap: { distances: false } } })
        down(145, 145)
        move(406.5, 325.3)
        expectElement("frame-snap-guide-x-280").toBeVisible()
        expect(elementExists("frame-snap-gap-y-0")).toBe(false)
        up(406.5, 325.3)
    })
})

describe("frame snap - the ⋮ Snapping rows", () => {
    test("folded by default; open, a toggle writes the Frame's snap param", () => {
        const log: NodeGraphAction[] = []
        // Panned up, as a person would: a Frame's panel opens south at its
        // full height and is not fitted to the window.
        mount(log, { viewport: { x: 0, y: -250, scale: 1 } })
        click("vector-frame-tab-options-vf1")
        expectElement("frame-snap-settings-toggle-vf1").toBeVisible()
        expect(elementExists("frame-snap-frame-vf1")).toBe(false)
        click("frame-snap-settings-toggle-vf1")
        expectElement("frame-snap-frame-vf1").toBeVisible()
        expectElement("frame-snap-frame-vf1").toBeInsideOf("vector-frame-popover-vf1")
        click("frame-snap-frame-vf1-switch")
        const a = log.filter(e => e.type === "paramChange").pop() as { nodeId: string; paramKey: string; value: unknown } | undefined
        expect(a?.nodeId).toBe("vf1")
        expect(a?.paramKey).toBe("snap")
        expect(a?.value).toEqual({ shapes: true, frame: false, pixels: true, distances: true })
    })
})

describe("frame snap - resize and draw", () => {
    test("an image corner drag snaps its edge to the Frame centre", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        down(170, 430)
        up(170, 430)
        const h = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const hx = h.x + h.width / 2
        const hy = h.y + h.height / 2
        down(hx, hy)
        move(hx + 40, hy + 5)
        move(hx + 98.5, hy + 10.4)
        expectElement("frame-snap-guide-x-200").toBeVisible()
        up(hx + 98.5, hy + 10.4)
        const a = log.filter(e => e.type === "updateFrameImage").pop() as Extract<NodeGraphAction, { type: "updateFrameImage" }> | undefined
        expect(a).toBeTruthy()
        expect(a!.x + a!.width).toBe(300)
        expect(a!.y + a!.height).toBe(470)
        expect(a!.x).toBe(140)
        expect(elementExists("frame-snap-guides")).toBe(false)
    })

    test("a rect drawn with Alt grows from a snapped centre", () => {
        const log: NodeGraphAction[] = []
        mount(log, { tool: "rect" })
        down(299, 302, ALT)
        expect(elementExists("frame-snap-guides")).toBe(false)
        move(330, 320, ALT)
        move(349.4, 331.2, ALT)
        up(349.4, 331.2, ALT)
        const add = log.filter(e => "path" in e && (e as { path?: VectorPath }).path?.anchors).pop() as { path: VectorPath } | undefined
        expect(add).toBeTruthy()
        const xs = add!.path.anchors.map(p => p.x)
        const ys = add!.path.anchors.map(p => p.y)
        expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([251, 349, 269, 331])
    })

    // Polygon and Star snap as the rect does: the drag box is the shape's
    // own bounds, so the snapped corners are the shape's.
    for (const tool of ["polygon", "star"]) {
        test(`a ${tool} drawn with Alt grows from a snapped centre, as the rect does`, () => {
            const log: NodeGraphAction[] = []
            mount(log, { tool })
            down(299, 302, ALT)
            move(330, 320, ALT)
            move(349.4, 331.2, ALT)
            up(349.4, 331.2, ALT)
            const add = log.filter(e => "path" in e && (e as { path?: VectorPath }).path?.anchors).pop() as { path: VectorPath } | undefined
            expect(add).toBeTruthy()
            expect(add!.path.anchors).toHaveLength(tool === "polygon" ? 3 : 10)
            const xs = add!.path.anchors.map(p => p.x)
            const ys = add!.path.anchors.map(p => p.y)
            const r = (v: number) => Math.round(v * 1000) / 1000
            expect([r(Math.min(...xs)), r(Math.max(...xs)), r(Math.min(...ys)), r(Math.max(...ys))]).toEqual([251, 349, 269, 331])
        })
    }
})

describe("frame member box under the Frame's panel (#989)", () => {
    test("a press on the open Contents panel over the box lands on the panel, not the box", () => {
        const store = texturedStore()
        const vf: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 200, y: 120, width: 300, height: 200, label: "vf1",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            params: { width: 300, height: 200, clipContents: false },
        }
        // An image reaching left, under Contents, which opens left of the
        // Frame (x 8..264 from the top of the Frame, y 120); its right
        // handles stay clear of it, and of the inspector right of the Frame.
        const img: FrameImageElement = { id: "i1", frameId: "vf1", x: 100, y: 150, width: 380, height: 300, source: { kind: "node", nodeId: "src1" } }
        magerie.setWindowSize?.(1100, 900)
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [vf], connections: [], annotations: { strokes: [], paths: [], images: [img], texts: [] } }}
                activeDesignTool="pointer"
                playbackStore={store}
            />,
        )
        flushAll()
        // In the image, below the Frame.
        down(150, 420)
        up(150, 420)
        showFrameContents()
        flushAll()
        magerie.forceRender()
        const r = getElement("vector-frame-popover-vf1")!.getScreenRect()
        const press = (x: number, y: number) => magerie.hitTestPath(Math.round(x), Math.round(y))
        // The box takes presses on its handles: one outside the panel reaches
        // it (liveness), one under the panel must not.
        const handles = ["corner-tl", "corner-tr", "corner-bl", "corner-br", "edge-top", "edge-right", "edge-bottom", "edge-left"]
            .map(n => getElement(`lasso-transform-handle-${n}`)?.getScreenRect())
            .filter((h): h is NonNullable<typeof h> => !!h)
            .map(h => ({ x: h.x + h.width / 2, y: h.y + h.height / 2 }))
        const inside = (p: { x: number; y: number }) => p.x > r.x && p.x < r.x + r.width && p.y > r.y && p.y < r.y + r.height
        const under = handles.filter(inside)
        const clear = handles.filter(h => !inside(h))
        expect(under.length).toBeGreaterThan(0)
        expect(press(clear[0].x, clear[0].y).join(" ")).toContain("lasso-transform")
        const on = press(under[0].x, under[0].y)
        expect(on).toContain("vector-frame-popover-vf1")
        expect(on.join(" ")).not.toContain("lasso-transform")
    })
})

describe("member chrome: Figma's thin box", () => {
    // At 300%: 1 screen pt, solid, tight on the bounds. The border is
    // screen-space (#1014), so native holds it at 1 pt from the world transform.
    const at3 = (vx: number, vy: number) => ({
        viewport: { x: vx, y: vy, scale: 3 },
        sx: (wx: number) => wx * 3 + vx,
        sy: (wy: number) => wy * 3 + vy,
    })
    function thin(id: string, r0: { x: number; y: number; width: number; height: number }) {
        const el = getElement(id)!
        expect(el.getStyle("borderWidth")).toBe(1)
        expect(el.getStyle("borderScreenSpace")).toBe(true)
        expect(el.getStyle("borderStyle") === "dashed").toBe(false)
        const r = el.getScreenRect()
        expect([r.x, r.y, r.width, r.height].map(Math.round)).toEqual([r0.x, r0.y, r0.width, r0.height].map(Math.round))
    }

    test("an image's box", () => {
        const v = at3(-200, -700)
        mount([], { viewport: v.viewport })
        down(v.sx(170), v.sy(430)); up(v.sx(170), v.sy(430))
        thin("frame-image-bounds-i1", getElement("frame-image-i1")!.getScreenRect())
    })

    test("multi-selected paths' boxes", () => {
        // The Frame 300 px in, so Contents opens left of it, clear of p1; wide
        // enough that the inspector, stopped at the right edge, clears p2.
        // Not taller than a laptop's screen: after a window that tall, a later
        // suite's tablet moves missed the window (mac-tablet-eraser, 28 Oct
        // 2026, after 2000 x 1600 here).
        const v = at3(0, -200)
        mount([], { viewport: v.viewport, window: { width: 1600, height: 900 } })
        down(v.sx(145), v.sy(145)); up(v.sx(145), v.sy(145))
        const SHIFT = { modifiers: magerie.Modifier.Shift }
        down(v.sx(400), v.sy(160), SHIFT); up(v.sx(400), v.sy(160), SHIFT)
        thin("vector-path-selection-p1", { x: v.sx(120), y: v.sy(120), width: 150, height: 150 })
        thin("vector-path-selection-p2", { x: v.sx(380), y: v.sy(140), width: 120, height: 120 })
    })

    test("a text's box, mid-drag", () => {
        const v = at3(-600, -700)
        mount([], { viewport: v.viewport, texts: [{ id: "t1", x: 300, y: 300, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1" }] })
        const t = getElement("text-object-t1")!.getScreenRect()
        // A lone selected text shows the transform box; its own box shows mid-drag.
        down(t.x + t.width / 2, t.y + t.height / 2)
        move(t.x + t.width / 2 + 30, t.y + t.height / 2 + 30, { modifiers: magerie.Modifier.Ctrl })
        thin("text-object-bounds-t1", getElement("text-object-t1")!.getScreenRect())
        up(t.x + t.width / 2 + 30, t.y + t.height / 2 + 30)
    })
})
