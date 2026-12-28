// The Frame's keyframe sheet zooms and pans its time ruler with the Video
// Timeline's gestures (scroll and zoom just like the Video Timeline), through
// the same useTimelineWheel. Over the ruler and the lanes: on Windows the
// vertical wheel is declined, so the platform zooms toward the pointer; a
// horizontal or Shift wheel pans; a Mac pans on both axes and pinch-zooms.
// The label column scrolls the rows on both platforms. Inside a capped Frame
// panel the declined wheel still zooms: the panel does not scroll instead. A
// middle drag over the ruler or the lanes pans the time, through the same
// useTimelineMiddlePan; over the names the board pans, as over the Video
// Timeline's gutter. On Windows, a real wheel message through the window
// procedure proves Shift+wheel pans and the wheel zooms.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, click, getRect, getText, elementExists, expectElement, stubNative, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { nativeWheel, canSendNativeWheel } from "./test-helpers"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

/** The keyframe sheet's own pad before t = offsetSec. */
const LANE_PAD = 6

function frame(params: Record<string, unknown>): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 60, width: 400, height: 160, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 160, clipContents: false, ...params },
    }
}

function rect(id: string, x: number, y: number, size: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

/** `count` members m0..m(count-1); the top row, m(count-1), keyed 0 s to
 *  4 s, so the sheet has time to zoom into. */
function mount(count: number, scale = 1): void {
    const paths: VectorPath[] = []
    for (let i = 0; i < count; i++) paths.push(rect(`m${i}`, 120 + (i % 10) * 30, 70 + Math.floor(i / 10) * 30, 10))
    const keyframes: FrameKeyframes = {
        tracks: { [`m${count - 1}`]: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 4, v: { x: 60, y: 0 } }] } },
        playhead: 0,
    }
    magerie.setWindowSize(1100, 900)
    const graph: Graph = { nodes: [frame({ animationMode: "keyframes", keyframes })], connections: [], annotations: { strokes: [], paths } }
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale }} />)
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    click("vector-frame-tab-states-vf1")
    flushAll()
    expectElement("frame-kf-sheet-vf1").toBeVisible()
}

/** The sheet's view: seconds at its left edge, and px per second. */
function view(): { off: number; px: number } {
    const [off, px] = getText("frame-kf-view-vf1").split("|").map(Number)
    return { off, px }
}

/** The time under screen x, at board zoom `scale`. */
function timeAt(x: number, scale = 1): number {
    const v = view()
    return v.off + ((x - getRect("frame-kf-ruler-vf1").x) / scale - LANE_PAD) / v.px
}

/** A point in the lanes, right of the label column. */
function lanePoint(): { x: number; y: number } {
    const ruler = getRect("frame-kf-ruler-vf1")
    const sheet = getRect("frame-kf-sheet-vf1")
    return { x: Math.round(ruler.x + ruler.width * 0.6), y: Math.round(sheet.y + sheet.height / 2) }
}

/** A point in the label column. */
function labelPoint(): { x: number; y: number } {
    const sheet = getRect("frame-kf-sheet-vf1")
    return { x: Math.round(sheet.x + 30), y: Math.round(sheet.y + sheet.height / 2) }
}

function wheel(at: { x: number; y: number }, dx: number, dy: number): boolean {
    const consumed = magerie.injectScroll(at.x, at.y, dx, dy)
    flushAll()
    return consumed
}

/** The runner restores the platform after the test. */
function onPlatform(platform: "windows" | "macos", run: () => void): void {
    stubNative(magerie, "platform", platform)
    run()
}

describe("Frame keyframe sheet: the Video Timeline's wheel and pinch", () => {
    test("Windows: a vertical wheel over the lanes is declined, so the platform zooms; it pans nothing and scrolls no rows", () => {
        onPlatform("windows", () => {
            mount(30)
            expectElement("frame-kf-row-m29-vf1").toHaveNonZeroSize()
            const before = view()
            // WindowsPointer zooms toward the pointer only when nothing consumes the wheel.
            expect(wheel(lanePoint(), 0, 40)).toBe(false)
            expect(view()).toEqual(before)
            expectElement("frame-kf-row-m29-vf1").toHaveNonZeroSize()
            // Over the ruler too.
            const r = getRect("frame-kf-ruler-vf1")
            expect(wheel({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }, 0, 40)).toBe(false)
        })
    })

    test("the zoom keeps the time under the pointer in place", () => {
        mount(1)
        const sheet = getRect("frame-kf-sheet-vf1")
        const cx = sheet.x + sheet.width / 2
        expect(cx).toBeGreaterThan(getRect("frame-kf-ruler-vf1").x + LANE_PAD)
        const before = view()
        const t = timeAt(cx)
        // What WindowsPointer sends for one wheel notch up, and a pinch out.
        magerie.injectMagnifyOnElement("frame-kf-sheet-vf1", 0.1)
        flushAll()
        const after = view()
        expect(Math.abs(after.px - before.px * 1.1)).toBeLessThan(0.01)
        expect(after.off).toBeGreaterThan(0)
        expect(Math.abs(timeAt(cx) - t)).toBeLessThan(0.002)
    })

    for (const platform of ["windows", "macos"] as const) {
        test(`[${platform}] a horizontal or Shift wheel over the lanes or the ruler pans the time`, () => {
            onPlatform(platform, () => {
                mount(1)
                const { off: start, px } = view()
                // The delta is the content's motion: content left = later times.
                expect(wheel(lanePoint(), -40, 0)).toBe(true)
                expect(Math.abs(view().off - (start + 40 / px))).toBeLessThan(0.001)
                const r = getRect("frame-kf-ruler-vf1")
                const off = view().off
                expect(wheel({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }, -40, 0)).toBe(true)
                expect(Math.abs(view().off - (off + 40 / px))).toBeLessThan(0.001)
            })
        })
    }

    test("Mac: a vertical two-finger scroll over the lanes pans the time, as the Video Timeline's", () => {
        onPlatform("macos", () => {
            mount(30)
            const { off, px } = view()
            expect(wheel(lanePoint(), 0, -40)).toBe(true)
            expect(Math.abs(view().off - (off + 40 / px))).toBeLessThan(0.001)
            // Time, not rows.
            expectElement("frame-kf-row-m29-vf1").toHaveNonZeroSize()
        })
    })

    for (const platform of ["windows", "macos"] as const) {
        test(`[${platform}] the label column scrolls the rows, and the time stays`, () => {
            onPlatform(platform, () => {
                mount(30)
                expectElement("frame-kf-row-m29-vf1").toHaveNonZeroSize()
                expect(elementExists("frame-kf-row-m0-vf1")).toBe(false)
                const before = view()
                const at = labelPoint()
                for (let i = 0; i < 12; i++) expect(wheel(at, 0, -40)).toBe(true)
                expect(elementExists("frame-kf-row-m29-vf1")).toBe(false)
                expectElement("frame-kf-row-m0-vf1").toHaveNonZeroSize()
                expect(view()).toEqual(before)
            })
        })
    }

    test("Windows, in a capped Frame panel: the declined wheel zooms, it does not scroll the panel", () => {
        onPlatform("windows", () => {
            mount(30)
            // The Trim card and the easing card under the sheet: taller than the cap.
            click("frame-kf-label-m29-vf1")
            flushAll()
            click("frame-kf-expand-m29-vf1")
            flushAll()
            click("frame-kf-key-m29-translate-0-vf1")
            flushAll()
            expect(elementExists("frame-kf-trim-vf1")).toBe(true)
            expect(elementExists("frame-kf-ease-vf1")).toBe(true)
            const shown = getRect("anchored-panel-viewport-node-title-pill-vf1")
            expect(getRect("vector-frame-popover-vf1").height).toBeGreaterThan(shown.height + 20)
            // Liveness: a wheel over the panel outside the sheet scrolls it.
            const panelY = () => getRect("frame-kf-panel-vf1").y
            const top = panelY()
            const tr = getRect("frame-kf-transport-vf1")
            expect(wheel({ x: Math.round(tr.x + tr.width / 2), y: Math.round(tr.y + tr.height / 2) }, 0, -40)).toBe(true)
            expect(panelY()).toBeLessThan(top - 5)
            // The sheet scrolled up with the panel; over its lanes the wheel is the zoom's.
            const scrolled = panelY()
            const before = view()
            expect(wheel(lanePoint(), 0, -40)).toBe(false)
            expect(panelY()).toBe(scrolled)
            expect(view()).toEqual(before)
        })
    })
})

/** A middle-button drag from (x, y) by dx, in eight moves. */
function middleDrag(at: { x: number; y: number }, dx: number): void {
    const moves = Array.from({ length: 8 }, (_, i) => ({ type: "move" as const, x: at.x + (dx * (i + 1)) / 8, y: at.y, button: 1 }))
    pointerSequence([{ type: "down", x: at.x, y: at.y, button: 1 }, ...moves, { type: "up", x: at.x + dx, y: at.y, button: 1 }])
}

function center(testId: string): { x: number; y: number } {
    const r = getRect(testId)
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
}

describe("Frame keyframe sheet: the Video Timeline's middle drag", () => {
    test("a middle drag over the lanes pans the time; the board stays and no key is picked", () => {
        mount(1)
        const node = getRect("node-vf1")
        const { off, px } = view()
        expect(off).toBe(0)
        middleDrag(lanePoint(), -80)
        // Content left with the pointer = later times.
        expect(Math.abs(view().off - (off + 80 / px))).toBeLessThan(0.002)
        expect(getRect("node-vf1")).toEqual(node)
        expect(elementExists("frame-kf-ease-vf1")).toBe(false)
    })

    test("over the ruler too, and the playhead stays", () => {
        mount(1)
        const node = getRect("node-vf1")
        const readout = getText("frame-kf-readout-vf1")
        const { off, px } = view()
        middleDrag(center("frame-kf-ruler-vf1"), -80)
        expect(Math.abs(view().off - (off + 80 / px))).toBeLessThan(0.002)
        expect(getText("frame-kf-readout-vf1")).toBe(readout)
        expect(getRect("node-vf1")).toEqual(node)
    })

    test("at 200% the time under the pointer follows it", () => {
        mount(1, 2)
        const node = getRect("node-vf1")
        const at = lanePoint()
        const t = timeAt(at.x, 2)
        middleDrag(at, -120)
        // The sheet's time moved, not the board.
        expect(view().off).toBeGreaterThan(0)
        expect(getRect("node-vf1")).toEqual(node)
        expect(Math.abs(timeAt(at.x - 120, 2) - t)).toBeLessThan(0.002)
    })

    test("over the names the board pans, as over the Video Timeline's gutter", () => {
        mount(30)
        const node = getRect("node-vf1")
        const before = view()
        middleDrag(labelPoint(), -80)
        expect(Math.abs(getRect("node-vf1").x - (node.x - 80))).toBeLessThan(2)
        expect(view()).toEqual(before)
    })
})

describeIf(canSendNativeWheel, "Frame keyframe sheet: a Windows mouse wheel through the window procedure", () => {
    test("Shift+wheel pans the time both ways; the plain wheel zooms toward the pointer", () => {
        mount(1)
        const at = lanePoint()
        const { off, px } = view()
        // Wheel toward you with Shift: later times.
        nativeWheel(at.x, at.y, -1, { shift: true })
        expect(Math.abs(view().off - (off + 40 / px))).toBeLessThan(0.002)
        nativeWheel(at.x, at.y, 1, { shift: true })
        expect(Math.abs(view().off - off)).toBeLessThan(0.002)
        // Over the ruler too.
        const r = center("frame-kf-ruler-vf1")
        nativeWheel(r.x, r.y, -1, { shift: true })
        expect(Math.abs(view().off - (off + 40 / px))).toBeLessThan(0.002)
        // The plain wheel: declined, so WindowsPointer zooms there.
        const t = timeAt(at.x)
        nativeWheel(at.x, at.y, 1)
        expect(Math.abs(view().px - px * 1.1)).toBeLessThan(0.01)
        expect(Math.abs(timeAt(at.x) - t)).toBeLessThan(0.002)
    })
}, { platformGated: magerie.platform !== "windows" })
