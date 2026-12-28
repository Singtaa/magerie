// The Frame's inspector beside it (frameInspectorSlot.ts): picking a member
// of a Frame shows, right of the Frame and top-aligned with it, the member's
// fields with the floating bar's Fill, Stroke and Stamp under them. No
// floating bar for a Frame member; a path loose on the board keeps it.
// Contents is the list alone, left of the Frame. The inspector stops at the
// board's right edge and below the top bar's pills, the same margin in from
// both, never flips, is at most a fixed height and scrolls on until its last
// line can reach its top. It shows only while an object is selected on the
// Frame. The last suite is the whole app at 1280 x 800; the others are at
// 1920 x 1080, under the app's top bar.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, expectElement, auditLayout, getRect, screenshot, click, pointerSequence, settle, getText, getElement, type, pressKey } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { mountProductionApp } from "./test-helpers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import { paintToSolid } from "../src/graph-model"
import { FRAME_INSPECTOR_WIDTH, FRAME_INSPECTOR_MAX_HEIGHT, placeEastPanel, placeSidePanel } from "../src/node-graph/testing"
import { TITLEBAR_HEIGHT, TITLEBAR_PILLS_BOTTOM } from "../src/panels"
import { TooltipProvider } from "../src/tooltip"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
/** NodePanelLayer's board margin. */
const MARGIN = 8

function frame(x = 100, y = 100): GraphNode {
    return { id: "vf1", type: "vectorFrame", x, y, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
}
const bar = (id: string, x: number, y: number, frameId?: string): VectorPath =>
    ({ id, anchors: [A(x, y), A(x + 100, y), A(x + 100, y + 40), A(x, y + 40)], closed: true, style: RED, order: 0, ...(frameId ? { frameId } : {}) })

const host: { graph: () => Graph } = { graph: () => ({ nodes: [], connections: [] }) }

function Board({ initial, scale = 1 }: { initial: Graph; scale?: number }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.graph = () => graph
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)}
                activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale }} topInset={TITLEBAR_HEIGHT} chromeBottom={TITLEBAR_PILLS_BOTTOM} />
        </TooltipProvider>
    )
}

/** vf1 at (fx, fy), 400 x 300, with m1 in it 50 in and 50 down; `loose`
 *  adds l1 on the board at (700, 600). The board at `scale`. */
function mount({ loose = false, fx = 100, fy = 100, scale = 1 } = {}) {
    const paths = [bar("m1", fx + 50, fy + 50, "vf1"), ...(loose ? [bar("l1", 700, 600)] : [])]
    mountTestHarness(<Board initial={{ nodes: [frame(fx, fy)], connections: [], annotations: { strokes: [], paths } }} scale={scale} />)
    // After the mount: the harness resets the window size.
    magerie.setWindowSize(1920, 1080)
    advanceFrames(2)
    flushAll()
}
function tap(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    magerie.forceRender(); flushAll()
    advanceFrames(2)
}
/** m1's middle, on screen, the board at `scale`. */
function pickM1(scale = 1) {
    const r = getRect("node-vf1")
    tap(r.x + 100 * scale, r.y + 70 * scale)
}
const fillOf = (id: string) => paintToSolid(host.graph().annotations!.paths!.find(p => p.id === id)!.style.fill)
const INSPECTOR = "frame-inspector-viewport-vf1"

describe("a Frame's inspector beside it", () => {
    test("picking a member shows it right of the Frame, its top at the Frame's top; no floating bar, and Contents, opened, on the left", () => {
        mount()
        expect(elementExists(INSPECTOR)).toBe(false)
        click("vector-frame-tab-hierarchy-vf1")
        pickM1()
        // Liveness: the tap picked m1.
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expectElement(INSPECTOR).toBeVisible()
        expectElement("frame-inspector-fill").toBeInsideOf(INSPECTOR)
        expectElement("frame-inspector-stroke").toBeInsideOf(INSPECTOR)
        expect(elementExists("vector-style-toolbar")).toBe(false)
        expect(getRect("vector-frame-popover-vf1").x).toBeLessThan(getRect("node-vf1").x)
        const f = getRect("node-vf1"), insp = getRect(INSPECTOR)
        expect(insp.x).toBeGreaterThan(f.x + f.width)
        expect(Math.round(insp.y)).toBe(Math.round(f.y))
    })

    test("W typed, Tab opens H, Enter keeps the keys, and a second Escape lets go", () => {
        mount()
        pickM1()
        const size = () => {
            const xs = host.graph().annotations!.paths!.find(p => p.id === "m1")!.anchors.map(a => a.x)
            const ys = host.graph().annotations!.paths!.find(p => p.id === "m1")!.anchors.map(a => a.y)
            return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
        }
        click("frame-member-w-vf1")
        flushAll()
        // The editor's selection lands a frame after it opens.
        advanceFrames(2)
        type("number-control-edit", "120")
        pressKey("Tab", "Tab")
        flushAll()
        advanceFrames(2)
        expect(size()).toEqual([120, 40])
        // H is open, its text selected.
        type("number-control-edit", "60")
        pressKey("Enter", "Enter")
        flushAll()
        advanceFrames(1)
        expect(size()).toEqual([120, 60])
        expect(magerie.getFocusedTestId?.()).toBe("number-control-edit-held")
        pressKey("Escape", "Escape")
        flushAll()
        expect(magerie.getFocusedTestId?.()).not.toBe("number-control-edit-held")
        expect(elementExists(INSPECTOR)).toBe(true)
    })

    test("a fill swatch in it fills the shape", () => {
        mount()
        pickM1()
        expect(fillOf("m1")).toBe("#ff0000")
        click("vector-fill-swatch-#3b82f6")
        flushAll()
        expect(fillOf("m1")).toBe("#3b82f6")
    })

    // #990: the fill row gained a mid grey; the inspector holds the row on one line.
    test("its fill row offers the mid grey on one line, inside the inspector", () => {
        mount()
        pickM1()
        screenshot("frame-grey-inspector")
        // Liveness: the row's first cell.
        expect(elementExists("vector-fill-none")).toBe(true)
        const grey = "vector-fill-swatch-#808080"
        expect(getRect(grey).y).toBe(getRect("vector-fill-none").y)
        expectElement(grey).toBeInsideOf(INSPECTOR)
        expectElement("frame-inspector-panel-vf1").toHaveNonZeroSize()
        expect(getRect(grey).x + getRect(grey).width).toBeLessThanOrEqual(getRect("frame-inspector-panel-vf1").x + getRect("frame-inspector-panel-vf1").width)
        click(grey)
        flushAll()
        expect(fillOf("m1")).toBe("#808080")
    })

    test("with nothing picked it goes away", () => {
        mount()
        pickM1()
        expect(elementExists(INSPECTOR)).toBe(true)
        tap(1500, 900)
        expect(elementExists("vector-path-selection-m1")).toBe(false)
        expect(elementExists(INSPECTOR)).toBe(false)
    })

    test("it is the panel's width, at most its height, lays out clean and reads", () => {
        mount()
        pickM1()
        expect(Math.round(getRect("frame-inspector-panel-vf1").width)).toBe(FRAME_INSPECTOR_WIDTH)
        expect(getRect(INSPECTOR).height).toBeLessThanOrEqual(FRAME_INSPECTOR_MAX_HEIGHT)
        expect(auditLayout("frame-inspector-panel-vf1").filter(i => i.severity === "error")).toEqual([])
        // The panel is the ground (it blurs what is behind it).
        expectElement("frame-inspector-info").toMeetWCAG("AA", "frame-inspector-panel-vf1")
    })

    test("Stamp's heading stands clear of the pressure label under it", () => {
        mount()
        pickM1()
        const heading = getRect("frame-inspector-stamp-label"), curve = getRect("stamp-pressure-curve")
        // Liveness: both are laid out.
        expect(heading.height).toBeGreaterThan(0)
        expect(curve.height).toBeGreaterThan(0)
        expect(Math.round(curve.y - (heading.y + heading.height))).toBeGreaterThanOrEqual(8)
        expect(auditLayout("frame-inspector-stamp").filter(i => i.severity === "error")).toEqual([])
    })

    test("a wheel scrolls it until its last line is at its top, and the board stays", () => {
        mount()
        pickM1()
        const vp = getRect(INSPECTOR)
        const info = () => getRect("frame-inspector-info")
        const at = getRect("node-vf1")
        // Liveness: the last line starts below the panel's top half.
        expect(info().y).toBeGreaterThan(vp.y + vp.height / 2)
        for (let i = 0; i < 20; i++) {
            magerie.injectScroll(Math.round(vp.x + vp.width / 2), Math.round(vp.y + 40), 0, -400)
            flushAll()
        }
        // Up past where the content's end would stop it: near the top.
        expect(info().y).toBeLessThan(vp.y + 60)
        expect(info().y).toBeGreaterThanOrEqual(vp.y - info().height)
        expect(getRect("node-vf1")).toEqual(at)
    })

    test("a path loose on the board keeps the floating bar", () => {
        mount({ loose: true })
        tap(750, 620)
        // Liveness: the tap selected l1, and its bar came up.
        expect(elementExists("vector-style-toolbar")).toBe(true)
        expect(elementExists(INSPECTOR)).toBe(false)
    })
})

describe("the side panels and the zoom (never larger on screen than at 100%)", () => {
    /** Each panel's screen width, and the inspector's gap to the Frame, with
     *  m1 picked and the board at `scale`: Contents opened at 100%, then a
     *  pinch about the Frame's centre, which keeps m1 on screen. */
    function measure(scale: number) {
        mount({ fx: 500, fy: 300 })
        click("vector-frame-tab-hierarchy-vf1")
        if (scale !== 1) {
            magerie.injectMagnifyOnElement("node-vf1", scale - 1)
            flushAll()
            advanceFrames(2)
        }
        expect(Math.round(getRect("node-vf1").width)).toBe(400 * scale)
        pickM1(scale)
        // Liveness: the tap picked m1, so both panels are up.
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        const f = getRect("node-vf1")
        return {
            inspector: getRect("frame-inspector-panel-vf1").width,
            contents: getRect("vector-frame-popover-vf1").width,
            gap: getRect(INSPECTOR).x - (f.x + f.width),
        }
    }

    test("zoomed in to 300%, the inspector and Contents are as wide on screen as at 100%, as far from the Frame", () => {
        const at100 = measure(1)
        const at300 = measure(3)
        expect(Math.abs(at300.inspector - at100.inspector)).toBeLessThanOrEqual(1)
        expect(Math.abs(at300.contents - at100.contents)).toBeLessThanOrEqual(1)
        expect(Math.abs(at300.gap - at100.gap)).toBeLessThanOrEqual(1)
    })

    test("held out: zoomed out to 50%, they are smaller, half as wide", () => {
        const at100 = measure(1)
        const at50 = measure(0.5)
        expect(Math.abs(at50.inspector - at100.inspector / 2)).toBeLessThanOrEqual(1)
        expect(Math.abs(at50.contents - at100.contents / 2)).toBeLessThanOrEqual(1)
    })
})

describe("a group picked on the board has an inspector", () => {
    /** m1 and m2 grouped as g1 in vf1; Contents never opened. */
    function mountGroup() {
        const paths = [{ ...bar("m1", 150, 150, "vf1"), parentId: "g1" }, { ...bar("m2", 150, 230, "vf1"), parentId: "g1" }]
        mountTestHarness(<Board initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }] } }} />)
        magerie.setWindowSize(1920, 1080)
        advanceFrames(2)
        flushAll()
    }

    test("a click on one of its shapes selects the group, and the inspector shows the group's fields", () => {
        mountGroup()
        expect(elementExists(INSPECTOR)).toBe(false)
        pickM1()
        expect(elementExists(INSPECTOR)).toBe(true)
        expect(elementExists("frame-group-fields-vf1")).toBe(true)
        expect(elementExists("frame-group-pivot-x-vf1")).toBe(true)
        expect(elementExists("frame-member-fields-vf1")).toBe(false)
        // The fields are the group's: its X is its box's centre (Frame space).
        expect(getText("frame-group-x-vf1")).toBe("100")
    })

    test("a click on the empty board lets it go", () => {
        mountGroup()
        pickM1()
        expect(elementExists(INSPECTOR)).toBe(true)
        tap(1500, 900)
        expect(elementExists(INSPECTOR)).toBe(false)
    })
})

describe("Contents left of the Frame, opened only by its tab", () => {
    const CONTENTS = "frame-contents-viewport-vf1"
    const GAP = 6
    const TAB = (f = "vf1") => `vector-frame-tab-hierarchy-${f}`
    /** The tab looks on: not the look of a closed tab (Options, never open here). */
    const tabLooksOn = (f = "vf1") => getElement(TAB(f))!.getStyle("backgroundColor") !== getElement(`vector-frame-tab-options-${f}`)!.getStyle("backgroundColor")
    const pressTab = (f = "vf1") => { click(TAB(f)); flushAll() }
    function mountTwo() {
        const paths = [bar("m1", 550, 150, "vf1"), bar("n1", 1350, 150, "vf2")]
        mountTestHarness(<Board initial={{ nodes: [frame(500), { ...frame(1300), id: "vf2", label: "Frame 2" }], connections: [], annotations: { strokes: [], paths } }} />)
        magerie.setWindowSize(1920, 1080)
        advanceFrames(2)
        flushAll()
    }
    /** n1, in vf2. vf2 starts past vf1's inspector (906 to 1162). */
    function pickN1() {
        const r = getRect("node-vf2")
        tap(r.x + 100, r.y + 70)
        expect(elementExists("vector-path-selection-n1")).toBe(true)
    }

    test("picking the Frame, a member, or Esc never opens it", () => {
        mount({ fx: 500 })
        tap(getRect("node-vf1").x + 350, getRect("node-vf1").y + 250)
        expect(getText("debug-selected-nodes")).toContain("vf1")
        expect(elementExists(CONTENTS)).toBe(false)
        pickM1()
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expect(elementExists(INSPECTOR)).toBe(true)
        expect(elementExists(CONTENTS)).toBe(false)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists(CONTENTS)).toBe(false)
        expect(tabLooksOn()).toBe(false)
    })

    test("the tab opens it, the list alone, left of the Frame, its top at the Frame's top; the tab again closes it", () => {
        mount({ fx: 500 })
        pressTab()
        expect(elementExists(CONTENTS)).toBe(true)
        expect(tabLooksOn()).toBe(true)
        expect(elementExists(INSPECTOR)).toBe(false)
        expectElement("vfrow-m1").toBeInsideOf(CONTENTS)
        const f = getRect("node-vf1"), c = getRect(CONTENTS)
        expect(Math.round(c.x + c.width)).toBe(Math.round(f.x - GAP))
        expect(Math.round(c.y)).toBe(Math.round(f.y))
        expect(Math.round(c.width)).toBe(FRAME_INSPECTOR_WIDTH)
        expect(auditLayout("vector-frame-popover-vf1").filter(i => i.severity === "error")).toEqual([])
        // Not under the pill instead.
        pressTab()
        expect(elementExists(CONTENTS)).toBe(false)
        expect(elementExists("vector-frame-popover-vf1")).toBe(false)
        expect(tabLooksOn()).toBe(false)
    })

    test("open, it stays open through picks and a click on empty board, until the tab", () => {
        mount({ fx: 500, loose: true })
        pressTab()
        pickM1()
        expect(elementExists(CONTENTS)).toBe(true)
        expect(getRect(INSPECTOR).x).toBeGreaterThan(getRect("node-vf1").x)
        tap(1800, 1000)
        expect(elementExists(INSPECTOR)).toBe(false)
        expect(elementExists(CONTENTS)).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists(CONTENTS)).toBe(true)
        pressTab()
        expect(elementExists(CONTENTS)).toBe(false)
    })

    test("a row in it picks the member on the board", () => {
        mount({ fx: 500 })
        pressTab()
        expect(elementExists("vector-path-selection-m1")).toBe(false)
        click("vfrow-m1")
        flushAll()
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expect(elementExists(CONTENTS)).toBe(true)
    })

    test("open, it follows the picked Frame: one Contents on the board", () => {
        mountTwo()
        pickM1()
        expect(elementExists(CONTENTS)).toBe(false)
        pressTab()
        expect(elementExists(CONTENTS)).toBe(true)
        pickN1()
        expect(elementExists("frame-contents-viewport-vf2")).toBe(true)
        expect(elementExists(CONTENTS)).toBe(false)
        expect(tabLooksOn("vf2")).toBe(true)
        expect(tabLooksOn("vf1")).toBe(false)
        // Back to vf1, then vf2's tab: it moves there, then closes.
        pickM1()
        expect(elementExists(CONTENTS)).toBe(true)
        expect(elementExists("frame-contents-viewport-vf2")).toBe(false)
        pressTab("vf2")
        expect(elementExists("frame-contents-viewport-vf2")).toBe(true)
        expect(elementExists(CONTENTS)).toBe(false)
        pressTab("vf2")
        expect(elementExists("frame-contents-viewport-vf2")).toBe(false)
        expect(elementExists(CONTENTS)).toBe(false)
    })

    test("closed, picking another Frame does not open it there", () => {
        mountTwo()
        pressTab()
        pressTab()
        expect(elementExists(CONTENTS)).toBe(false)
        pickN1()
        expect(elementExists("frame-contents-viewport-vf2")).toBe(false)
        expect(tabLooksOn("vf2")).toBe(false)
    })

    test("a Frame near the left edge: Contents stops at the edge, a margin in", () => {
        mount({ fx: 60 })
        pressTab()
        const board = getRect("node-graph"), f = getRect("node-vf1"), c = getRect(CONTENTS)
        // Liveness: beside the Frame it would start off the board.
        expect(f.x - GAP - FRAME_INSPECTOR_WIDTH).toBeLessThan(board.x)
        expect(Math.round(c.x)).toBe(Math.round(board.x + MARGIN))
    })
})

describe("the inspector stays inside the board", () => {
    test("a Frame past the right edge: the inspector stops at the edge, on the Frame's right still", () => {
        mount({ fx: 1500 })
        pickM1()
        const board = getRect("node-graph"), f = getRect("node-vf1"), insp = getRect(INSPECTOR)
        // Liveness: beside the Frame it would run past the board.
        expect(f.x + f.width + FRAME_INSPECTOR_WIDTH).toBeGreaterThan(board.x + board.width)
        expect(Math.round(insp.x + insp.width)).toBe(Math.round(board.x + board.width - MARGIN))
        expect(insp.x).toBeGreaterThan(f.x)
        expect(Math.round(insp.y)).toBe(Math.round(f.y))
    })

    test("a Frame panned up past the top: the inspector stops below the top bar's pills, and comes back with it", () => {
        mount({ fy: 300 })
        pickM1()
        const board = getRect("node-graph")
        const below = board.y + TITLEBAR_PILLS_BOTTOM + MARGIN
        expect(Math.round(getRect(INSPECTOR).y)).toBe(Math.round(getRect("node-vf1").y))
        // Space and a drag pan the board on every platform. A plain wheel
        // pans only on the Mac: on Windows it zooms, and this test, panned
        // by the wheel, never moved the Frame there (28 Oct 2026).
        const corner = { x: 1700, y: 900 }
        pan(0, board.y - 120 - getRect("node-vf1").y, corner)
        // Liveness: the Frame's top is above the top bar now.
        expect(getRect("node-vf1").y).toBeLessThan(below)
        expect(Math.round(getRect(INSPECTOR).y)).toBe(Math.round(below))
        pan(0, below + 100 - getRect("node-vf1").y, corner)
        expect(Math.round(getRect(INSPECTOR).y)).toBe(Math.round(getRect("node-vf1").y))
    })

    test("held out: a Frame in the middle is not moved", () => {
        mount({ fx: 600, fy: 300 })
        pickM1()
        const f = getRect("node-vf1"), insp = getRect(INSPECTOR)
        expect(Math.round(insp.y)).toBe(Math.round(f.y))
        expect(insp.x).toBeGreaterThan(f.x + f.width)
    })
})

describe("placeSidePanel: the rule", () => {
    const board = { x: 0, y: 0, width: 1000, height: 800 }
    const at = (node: { x: number; y: number }, scale = 1, chromeBottom = 47) =>
        ({ node: { ...node, width: 200, height: 100 }, board, chromeBottom, scale, gap: 6 })

    test("room on the right and below the top bar: not moved", () => {
        expect(placeEastPanel(256, at({ x: 100, y: 200 }))).toEqual({ dx: 0, dy: 0 })
    })

    test("past the right edge: back to the edge, a margin in, in world px at any zoom", () => {
        // Beside the node it would start at 700 + 200 + 6 = 906 and end at 1162.
        expect(placeEastPanel(256, at({ x: 700, y: 200 }))).toEqual({ dx: (1000 - 8 - 256) - 906, dy: 0 })
        // At 2x the panel is its 100% size: it starts at 906 and is 256 wide.
        expect(placeEastPanel(256, at({ x: 700, y: 200 }, 2)).dx).toBe(((1000 - 8 - 256) - 906) / 2)
        // At 0.5x it shrinks with the board: starts at 700 + 200 + 3 = 903, 128 wide.
        expect(placeEastPanel(256, at({ x: 700, y: 200 }, 0.5)).dx).toBe(((1000 - 8 - 128) - 903) / 0.5)
    })

    test("above the top bar's pills: down to below them, a margin in; no bottom limit", () => {
        expect(placeEastPanel(256, at({ x: 100, y: -300 })).dy).toBe(47 + 8 + 300)
        expect(placeEastPanel(256, at({ x: 100, y: 790 })).dy).toBe(0)
    })

    test("off screen: not moved", () => {
        expect(placeEastPanel(256, null)).toEqual({ dx: 0, dy: 0 })
    })

    test("west, the same rule mirrored: left of the node, stopped at the left edge, a margin in", () => {
        // Beside the node it would start at 400 - 6 - 256 = 138: not moved.
        expect(placeSidePanel("west", 256, at({ x: 400, y: 200 }))).toEqual({ dx: 0, dy: 0 })
        // At 100 it would start at 100 - 6 - 256 = -162: in to 8.
        expect(placeSidePanel("west", 256, at({ x: 100, y: 200 }))).toEqual({ dx: 8 + 162, dy: 0 })
        // At 2x the panel is its 100% size: it starts at -162 again.
        expect(placeSidePanel("west", 256, at({ x: 100, y: 200 }, 2)).dx).toBe((8 + 162) / 2)
        expect(placeSidePanel("west", 256, at({ x: 400, y: -300 })).dy).toBe(47 + 8 + 300)
    })
})

// The whole app: the gap under the pills is the gap to the window's right
// edge. A Frame made with the Frame tool, an ellipse drawn in it, then panned
// up past the top bar and right past the window's edge, so both stops hold.
const key = (code: string, modifiers = 0) => { magerie._sendOSKeyForTests(code, modifiers, "press"); flushAll() }
const hold = (code: string, down: boolean) => { magerie._sendOSKeyForTests(code, 0, down ? "down" : "up"); flushAll() }
type P = { x: number; y: number }
function drag(from: P, to: P, modifiers = 0, steps = 8) {
    pointerSequence([{ type: "down", x: from.x, y: from.y, modifiers }])
    for (let k = 1; k <= steps; k++) pointerSequence([{ type: "move", x: from.x + (to.x - from.x) * k / steps, y: from.y + (to.y - from.y) * k / steps, modifiers }])
    pointerSequence([{ type: "up", x: to.x, y: to.y, modifiers }])
    flushAll()
}
/** Space-drag the board by (dx, dy), from a corner clear of the chrome. */
function pan(dx: number, dy: number, from: P) {
    hold("Space", true)
    drag(from, { x: from.x + dx, y: from.y + dy })
    hold("Space", false)
}
async function settleFrames() {
    const until = Date.now() + 300
    while (Date.now() < until) { await new Promise(r => setTimeout(r, 25)); flushAll() }
    advanceFrames(10)
}
const selected = (): string[] => { try { return JSON.parse(getText("debug-selected-nodes") || "[]") } catch { return [] } }

describe("frame inspector in the app", () => {
    test("stopped at the top and the right: the gap under the pills is the gap to the right edge", { timeout: 60000 }, async () => {
        magerie.injectModifierState(0)
        const win = { width: 1280, height: 800 }
        mountProductionApp({ windowSize: win })
        await settle("the board", () => elementExists("node-graph"))
        magerie.setFocusByTestId("node-graph")
        key("Tab")
        await settle("search focus", () => magerie.getFocusedTestId() === "omni-search", { budgetMs: 2000 })
        for (const ch of "frame") key(`Key${ch.toUpperCase()}`)
        await settle("frame row", () => elementExists("omni-item-vectorFrame"))
        key("Enter")
        if (selected().length !== 1) drag({ x: 380, y: 240 }, { x: 800, y: 560 })
        await settle("a frame", () => selected().length === 1)
        const vf = selected()[0]
        await settleFrames()
        let fr = getRect(`node-${vf}`)
        const c = { x: fr.x + fr.width / 2, y: fr.y + fr.height / 2 }
        key("KeyO")
        drag({ x: c.x - 60, y: c.y - 60 }, { x: c.x + 60, y: c.y + 60 }, magerie.Modifier.Shift)
        key("KeyV")
        pointerSequence([{ type: "down", x: c.x + 60, y: c.y }, { type: "up", x: c.x + 60, y: c.y }])
        flushAll()
        await settleFrames()
        const insp = `frame-inspector-viewport-${vf}`
        expectElement(insp).toBeVisible()
        const corner = { x: 60, y: win.height - 60 }
        fr = getRect(`node-${vf}`)
        pan(0, -(fr.y + 120), corner)
        fr = getRect(`node-${vf}`)
        pan(win.width + 150 - (fr.x + fr.width), 0, corner)
        await settleFrames()

        const pills = ["titlebar-tools-pill", "titlebar-meta-pill"].map(id => getRect(id))
        for (const p of pills) expect(Math.round(p.y + p.height)).toBe(TITLEBAR_PILLS_BOTTOM)
        const r = getRect(insp)
        expect(getRect(`node-${vf}`).y).toBeLessThan(TITLEBAR_PILLS_BOTTOM)
        const topGap = Math.round(r.y - TITLEBAR_PILLS_BOTTOM)
        const rightGap = Math.round(win.width - (r.x + r.width))
        console.log(`EAST gaps at 1280 x 800: top ${topGap}, right ${rightGap}`)
        expect(rightGap).toBe(MARGIN)
        expect(topGap).toBe(rightGap)
    })
})
