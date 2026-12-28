// Alt+hover measure (Figma): with Frame members selected, hold Alt and hover
// another member, or the Frame, to see the distances in red. The geometry is
// frame-snap's measureBoxes; the board half is the Alt + hover wiring
// (useFrameMeasure, useFrameSnap.measureAt) and the drawing (FrameSnapGuides).

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement, auditLayout, getRect, getText } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { measureBoxes, type Box } from "../src/frame-snap"
import type { GraphNode, VectorPath } from "../src/graph-model"
import { TooltipProvider } from "../src/tooltip"
import { useSharedValue } from "../src/animation"
import { useFrameSnap } from "../src/node-graph/frame/useFrameSnap"
import type { FrameSnapApi } from "../src/node-graph/frame/types"

const box = (x: number, y: number, w: number, h: number): Box => ({ minX: x, minY: y, maxX: x + w, maxY: y + h })
const lengths = (m: { gaps: Array<{ axis: string; from: number; to: number }> }) => m.gaps.map(g => `${g.axis}${g.to - g.from}`).sort()

describe("frame measure: the marks", () => {
    test("apart on x, sharing y: one mark across the gap, at the shared span's middle", () => {
        const m = measureBoxes(box(0, 0, 50, 40), box(80, 20, 30, 60))
        expect(m.gaps).toEqual([{ axis: "x", from: 50, to: 80, at: 30, equal: false }])
        expect(m.extensions).toHaveLength(0)
    })

    test("apart on both axes: a mark on each, and dashed runs along the target's edges", () => {
        const m = measureBoxes(box(0, 0, 50, 40), box(80, 100, 30, 20))
        expect(lengths(m)).toEqual(["x30", "y60"])
        // The x mark sits level with the selection's centre (y 20) and misses
        // the target (y 100..120): a run down its left edge from 20 to 100.
        expect(m.extensions).toEqual([{ axis: "x", value: 80, from: 20, to: 100 }, { axis: "y", value: 100, from: 25, to: 80 }])
    })

    test("inside the target: a mark from each edge to the matching edge", () => {
        const m = measureBoxes(box(30, 40, 60, 60), box(0, 0, 400, 300))
        expect(lengths(m)).toEqual(["x30", "x310", "y200", "y40"])
        // Level with the selection's centre on the other axis.
        expect(m.gaps.filter(g => g.axis === "x").map(g => g.at)).toEqual([70, 70])
    })

    test("an edge that lines up gets no zero-length mark", () => {
        const m = measureBoxes(box(0, 10, 50, 20), box(0, 0, 100, 40))
        expect(lengths(m)).toEqual(["x50", "y10", "y10"])
    })

    test("stacked: overlapping on x but apart on y gives only the vertical gap", () => {
        const m = measureBoxes(box(0, 0, 50, 20), box(20, 60, 50, 20))
        expect(lengths(m)).toEqual(["y40"])
    })
})

// The board

const ALT = magerie.Modifier.Alt

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#4a7bd0", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

// World = screen (viewport 0, 0, scale 1). Frame at (100, 100), 400 x 300.
const P1 = rect("p1", 130, 140, 60, 60)
const P2 = rect("p2", 230, 280, 40, 40)
const P3 = rect("p3", 360, 180, 80, 50)

function mount() {
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [P1, P2, P3] } }}
                activeDesignTool="pointer"
                initialViewport={{ x: 0, y: 0, scale: 1 }}
            />
        </TooltipProvider>,
    )
    flushAll()
}

function tap(x: number, y: number) {
    magerie.injectPointerEvent("down", x, y)
    magerie.injectPointerEvent("up", x, y)
    flushAll()
}

function hover(x: number, y: number, alt: boolean) {
    // A hover: no button held.
    magerie.injectPointerEvent("move", x, y, { modifiers: alt ? ALT : 0, buttons: 0 })
    flushAll()
}

function setAlt(on: boolean) {
    magerie.injectModifierState(on ? ALT : 0)
    flushAll()
}

/** The drawn pills' labels, sorted. */
function pillLabels(): string[] {
    const out: string[] = []
    for (const axis of ["x", "y"]) {
        for (let i = 0; i < 8; i++) {
            const id = `frame-snap-gap-label-${axis}-${i}`
            if (elementExists(id)) out.push(`${axis}${getText(id)}`)
        }
    }
    return out.sort()
}

describe("frame measure: Alt + hover on the board", () => {
    test("Alt over another member: its red outline and the gap between them", () => {
        mount()
        tap(160, 170)
        hover(400, 205, false)
        // Liveness: the pointer is over p3 and nothing measures without Alt.
        expect(magerie.hitTestPath(400, 205).includes("vector-path-p3")).toBe(true)
        expect(elementExists("frame-measure")).toBe(false)
        // A Frame member's style is in the inspector right of the Frame, not
        // on a floating bar, so nothing of it sits on a run.
        expect(elementExists("vector-style-toolbar-anchor")).toBe(false)
        const f = getRect("node-vf1")
        expect(getRect("frame-inspector-viewport-vf1").x).toBeGreaterThanOrEqual(f.x + f.width)
        setAlt(true)
        expectElement("frame-measure-target").toBeVisible()
        expect(elementExists("vector-style-toolbar-anchor")).toBe(false)
        // p3's box (360, 180, 80 x 50): one 1 pt rule on each edge, placed
        // like the snap guides' (layout may round to the point grid).
        const t = getRect("frame-measure-target")
        expect(Math.abs(t.x - 359.5) <= 0.5 && Math.abs(t.y - 179.5) <= 0.5, `outline at (${t.x}, ${t.y})`).toBe(true)
        expect([t.width, t.height]).toEqual([81, 51])
        // p1 ends at x 190, p3 starts at 360; they share y 180..200.
        expect(pillLabels()).toEqual(["x170"])
        expectElement("frame-snap-gap-x-0").toMeetWCAG("AA")
        expect(auditLayout("frame-measure").filter(i => i.severity === "error")).toHaveLength(0)
        setAlt(false)
        expect(elementExists("frame-measure")).toBe(false)
        expect(elementExists("frame-inspector-viewport-vf1")).toBe(true)
    })

    test("Alt over empty Frame, or over the selection itself: the distances to the Frame's edges", () => {
        mount()
        tap(160, 170)
        hover(300, 120, true)
        // p1 in Frame space is 30..90 x 40..100 of a 400 x 300 Frame.
        expect(pillLabels()).toEqual(["x30", "x310", "y200", "y40"])
        hover(160, 170, true)
        expect(pillLabels()).toEqual(["x30", "x310", "y200", "y40"])
    })

    test("diagonal neighbours: a mark on each axis and dashed runs to the target", () => {
        mount()
        tap(250, 300)
        hover(400, 205, true)
        // p2 270 -> p3 360 across, p3's bottom 230 -> p2's top 280 down.
        expect(pillLabels()).toEqual(["x90", "y50"])
        expectElement("frame-measure-extension-x-0").toBeVisible()
        expectElement("frame-measure-extension-y-1").toBeVisible()
    })

    test("the pointer moves the measure to what it is over", () => {
        mount()
        tap(160, 170)
        hover(400, 205, true)
        expect(pillLabels()).toEqual(["x170"])
        hover(250, 300, true)
        expect(pillLabels()).toEqual(["x40", "y80"])
        // Off the Frame: nothing to measure to.
        hover(700, 600, true)
        expect(elementExists("frame-measure")).toBe(false)
    })

    test("nothing selected: Alt measures nothing until a member is selected", () => {
        mount()
        hover(400, 205, true)
        expect(elementExists("frame-measure")).toBe(false)
        // Liveness: the same hover measures once p1 is selected.
        setAlt(false)
        tap(160, 170)
        hover(400, 205, true)
        expectElement("frame-measure").toBeVisible()
    })

    test("a press hides it: Alt with a button down belongs to the drag", () => {
        mount()
        tap(160, 170)
        hover(400, 205, true)
        expectElement("frame-measure").toBeVisible()
        magerie.injectPointerEvent("down", 400, 205, { modifiers: ALT })
        magerie.injectPointerEvent("move", 402, 205, { modifiers: ALT })
        flushAll()
        expect(elementExists("frame-measure")).toBe(false)
        magerie.injectPointerEvent("up", 402, 205, { modifiers: ALT })
        flushAll()
    })
})

describe("frame measure: one hover's work", () => {
    /** The snap service alone, P1 selected, counting what it publishes. */
    function service(): { api: () => FrameSnapApi; published: () => number } {
        let api: FrameSnapApi | null = null
        let n = 0
        function Probe() {
            const scale = useSharedValue(1)
            const a = useFrameSnap({ nodes: [FRAME], paths: PATHS, groups: [], images: [], texts: [], frameStateData: undefined, textRect: () => undefined, viewportScale: scale, selection: () => ["p1"] })
            if (api !== a) { api = a; a.subscribeGuides(() => { n++ }) }
            return null
        }
        mountTestHarness(<Probe />)
        flushAll()
        return { api: () => api!, published: () => n }
    }
    const FRAME = frame()
    const PATHS = [P1, P2, P3]

    test("a move over the same target publishes nothing new; a new target, or a pan, does", () => {
        const s = service()
        s.api().measureAt(400, 200)
        expect(s.published()).toBe(1)
        expect(s.api().guides()?.measure?.target).toEqual(box(260, 80, 80, 50))
        // Still over p3.
        s.api().measureAt(410, 210)
        s.api().measureAt(420, 220)
        expect(s.published()).toBe(1)
        // A pan moved the screen under the same target: placed again.
        s.api().measureAt(420, 220, true)
        expect(s.published()).toBe(2)
        // Over p2, then over empty Frame twice: two more.
        s.api().measureAt(250, 300)
        s.api().measureAt(300, 380)
        s.api().measureAt(310, 385)
        expect(s.published()).toBe(4)
        expect(s.api().guides()?.measure?.target).toEqual(box(0, 0, 400, 300))
    })
})

describe("injectPointerEvent buttons (a hover for tests)", () => {
    test("a move holds the left button by default; { buttons: 0 } is a hover", () => {
        const seen: number[] = []
        mountTestHarness(
            <View testID="btn-probe" style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200 }}
                onPointerMove={(e: { buttons: number }) => { seen.push(e.buttons) }} />,
        )
        flushAll()
        magerie.injectPointerEvent("move", 50, 50)
        magerie.injectPointerEvent("move", 60, 50, { buttons: 0 })
        magerie.injectPointerEvent("move", 70, 50, { buttons: 2 })
        flushAll()
        // Today's default stays: an injected move is a left-button drag.
        expect(seen).toEqual([1, 0, 2])
    })
})
