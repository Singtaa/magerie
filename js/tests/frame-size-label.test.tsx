// The selection's size under its box (Figma's W x H label), live while it is
// moved, resized or drawn, and its angle while it turns. A resize whose edge
// snapped shows its distance to that member, as a move does. Equal-spacing
// marks are pink, apart from the red alignment lines.
//
// World = screen here (viewport 0, 0, scale 1). Frame at (100, 100), 400 x 300.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement, auditLayout, getElement, getText } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { TooltipProvider } from "../src/tooltip"

const ALT = magerie.Modifier.Alt
const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#4a7bd0", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const P1 = rect("p1", 130, 140, 60, 60)
const P3 = rect("p3", 360, 180, 80, 50)
// g1's box: 150..250 x 280..330, 100 x 50, centre (200, 305).
const A = rect("a", 150, 280, 100, 10, "g1")
const B = rect("b", 150, 320, 100, 10, "g1")
const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Pair" }

function mount(paths: VectorPath[] = [P1, P3, A, B], tool: DesignTool = "pointer") {
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, groups: [G1] } }}
                activeDesignTool={tool}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        </TooltipProvider>,
    )
    flushAll()
    hideFrameContents()
}

const down = (x: number, y: number, modifiers = 0) => { magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll() }
const move = (x: number, y: number, modifiers = 0) => { magerie.injectPointerEvent("move", x, y, { modifiers }); flushAll() }
const up = (x: number, y: number, modifiers = 0) => { magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll() }
const tap = (x: number, y: number, modifiers = 0) => { down(x, y, modifiers); up(x, y, modifiers) }

const label = () => getText("frame-size-label-text")
function labelAt(): { cx: number; top: number } {
    const r = getElement("frame-size-label")!.getScreenRect()
    return { cx: r.x + r.width / 2, top: r.y }
}
function centre(testID: string): { x: number; y: number } {
    const r = getElement(testID)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describe("frame size label: under the selection", () => {
    test("a selected shape: its W x H, centred under it, readable", () => {
        mount()
        expect(elementExists("frame-size-label")).toBe(false)
        tap(160, 170)
        expectElement("frame-size-label").toBeVisible()
        expect(label()).toBe("60 × 60")
        const at = labelAt()
        expect(Math.abs(at.cx - 160)).toBeLessThan(1)
        // sp.sm under the shape's bottom (200).
        expect(Math.abs(at.top - 208)).toBeLessThan(1)
        expectElement("frame-size-label-text").toMeetWCAG("AA")
        expectElement("frame-size-label-text").toNotBeTruncated()
        expect(auditLayout("frame-size-label-layer").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("several shapes: the size of their joint box", () => {
        mount()
        tap(160, 170)
        tap(400, 205, SHIFT)
        // 130..440 x 140..230.
        expect(label()).toBe("310 × 90")
        expect(Math.abs(labelAt().cx - 285)).toBeLessThan(1)
    })

    test("a move: the label rides the shape", () => {
        mount()
        tap(160, 170)
        down(160, 170)
        move(185, 185)
        move(210, 200)
        expect(label()).toBe("60 × 60")
        const at = labelAt()
        expect(Math.abs(at.cx - 210)).toBeLessThan(1)
        expect(Math.abs(at.top - 238)).toBeLessThan(1)
        up(210, 200)
        expect(Math.abs(labelAt().cx - 210)).toBeLessThan(1)
    })

    test("Alt measure hides it; letting go of Alt brings it back", () => {
        mount()
        tap(160, 170)
        expect(elementExists("frame-size-label")).toBe(true)
        magerie.injectModifierState(ALT)
        magerie.injectPointerEvent("move", 400, 205, { modifiers: ALT, buttons: 0 })
        flushAll()
        expect(elementExists("frame-measure")).toBe(true)
        expect(elementExists("frame-size-label")).toBe(false)
        magerie.injectModifierState(0)
        flushAll()
        expect(elementExists("frame-size-label")).toBe(true)
    })
})

describe("frame size label: live while it changes", () => {
    test("a group's corner drag: the live size; the snapped edge shows its distance", () => {
        mount()
        tap(200, 285)
        expect(label()).toBe("100 × 50")
        const c = centre("lasso-transform-handle-corner-br")
        down(c.x, c.y)
        move(c.x + 50, c.y)
        // 2 short of p3's left edge (360): it snaps there.
        move(c.x + 108, c.y)
        expect(label()).toBe("210 × 50")
        // p3 sits above: 230 to the box's top 280.
        expect(getText("frame-snap-gap-label-y-0")).toBe("50")
        up(c.x + 108, c.y)
        expect(label()).toBe("210 × 50")
        expect(elementExists("frame-snap-gap-label-y-0")).toBe(false)
    })

    test("turning a group: its angle while it turns, its size again after", () => {
        mount()
        tap(200, 285)
        const h = centre("lasso-transform-hit-rotate")
        // Pivot: the box's centre (200, 305). A quarter turn clockwise.
        const r = 305 - h.y
        down(h.x, h.y)
        move(200 + r * Math.SQRT1_2, 305 - r * Math.SQRT1_2)
        move(200 + r, 305)
        expect(label()).toBe("90°")
        up(200 + r, 305)
        expect(label()).toBe("100 × 50")
    })

    test("drawing a rectangle: its size under it as it grows", () => {
        mount([P1, P3, A, B], "rect")
        down(260, 340)
        move(300, 360)
        move(340.4, 371.2)
        // Whole pixels: 260..340 x 340..371.
        expect(label()).toBe("80 × 31")
        expect(Math.abs(labelAt().cx - 300)).toBeLessThan(1)
        up(340.4, 371.2)
    })
})

describe("frame snap: equal spacing in pink", () => {
    test("the equal-spacing marks and pills are pink, and only they show", () => {
        // Two 40-wide shapes 160 apart; a 50-wide one between them lands
        // with 55 either side. Its centre also lines up with theirs on y,
        // whose red distance mark would sit on the left pink one.
        const L = rect("l", 120, 300, 40, 40)
        const R = rect("r", 320, 300, 40, 40)
        const M = rect("m", 200, 310, 50, 20)
        mount([L, R, M])
        down(225, 320)
        move(232, 320)
        move(238, 320)
        // Liveness: the y centre line (Frame space 220) is up.
        expect(elementExists("frame-snap-guide-y-220")).toBe(true)
        const pills = [0, 1, 2, 3].map(i => `frame-snap-gap-x-${i}`).filter(elementExists)
        expect(pills).toEqual(["frame-snap-gap-x-0", "frame-snap-gap-x-1"])
        expect(getText("frame-snap-gap-label-x-0")).toBe("55")
        for (const id of pills) expectElement(id).toHaveStyle({ backgroundColor: "#d4237a" })
        up(238, 320)
    })
})
