// Vector style bar — the floating toolbar + popovers for the selected vector
// path (#351 rework; replaces the right-rail InspectorPanel).
//
// Covers three layers:
//  A. Bar unit     — VectorStyleToolbar's chips / read-outs / bake gating, and
//                    VectorStylePopover's upward placement + edge flip.
//  B. Reducer      — setVectorPathStyle via useGraphActions (replace style,
//                    preserve siblings + strokes, unknown-id no-op, undo/redo).
//  C. Integration  — mount NodeGraph, select a path, drive the bar and its
//                    popovers (swatch / segmented / preset commits, fill
//                    none<->on, single undo, selection/focus edges).

import React, { useCallback } from "react"
import {
    skip,
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    getText,
    getRect,
    elementExists,
    expectElement,
    auditLayout,
    screenshot,
    getPathBounds,
    click,
    pressKey,
    pointerSequence,
} from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { withAppProviders } from "./framework/providers"
import { getNodeGraphDebugState } from "./node-graph-utils"
import {
    NodeGraph,
    useGraphActions,
    isUndoableAction,
    getActionLabel,
    VectorStyleToolbar,
    VectorStylePopover,
    VECTOR_TOOLBAR_BAR_HEIGHT,
    VECTOR_PANEL_HEIGHTS,
    VECTOR_PANEL_MAX_HEIGHT,
    VECTOR_PANEL_WIDTH,
    resolveSelectionStyle,
    type VectorToolbarPanel,
    getNodeGraphRenderCount,
} from "../src/node-graph"
import { _resetPanelHeightCacheForTests } from "../src/node-graph/testing"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { VectorPath, VectorPathStyle, VectorPaint, VectorGradientPaint } from "../src/graph-model"
import { paintToSolid, isGradientPaint } from "../src/graph-model"
import { isMacOSPlatform, isWindowsPlatform } from "../src/utils"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

// Helpers

function graphWithPaths(paths: VectorPath[]): Graph {
    return { nodes: [], connections: [], annotations: { strokes: [], paths } }
}

/** Where lineSeed() sits, low on the board: a style panel opens upward from
 *  the bar and never flips, so the tallest one (499) needs
 *  the room above. */
const SEED_Y = 640

function lineSeed(style?: Partial<VectorPathStyle>): VectorPath {
    return {
        id: "line-1",
        anchors: [
            { x: 200, y: SEED_Y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 320, y: SEED_Y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: false,
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2, ...style },
    }
}

const BASE_STYLE: VectorPathStyle = { fill: "none", stroke: "#ffffff", strokeWidth: 2 }

// A paint is a union since #639 phase A; these probes read the solid colour
// (a gradient reads as its first stop), and "" still means "no path here".
const paintText = (paint: VectorPaint | undefined): string => paint === undefined ? "" : paintToSolid(paint)

/** A second path, parallel to lineSeed() and inside the same marquee. */
function secondLine(style?: Partial<VectorPathStyle>): VectorPath {
    return {
        id: "line-2",
        anchors: [
            { x: 200, y: SEED_Y + 120, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 320, y: SEED_Y + 120, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: false,
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2, ...style },
    }
}

/** Drag a marquee enclosing both seeded lines. */
function boxSelectBoth(): void {
    pointerSequence([
        { type: "down", x: 150, y: SEED_Y - 50 },
        { type: "move", x: 260, y: SEED_Y + 60 },
        { type: "move", x: 380, y: SEED_Y + 200 },
        { type: "up", x: 380, y: SEED_Y + 200 },
    ])
    advanceFrames(2)
}

// A. Bar unit — chips, read-outs, popover placement

describe("setVectorPathStyle - action classification", () => {
    test("is undoable", () => {
        const a: NodeGraphAction = { type: "setVectorPathStyle", pathId: "p", style: BASE_STYLE }
        expect(isUndoableAction(a)).toBe(true)
    })
    test("has a history label", () => {
        const a: NodeGraphAction = { type: "setVectorPathStyle", pathId: "p", style: BASE_STYLE }
        expect(getActionLabel(a)).toBe("Style path")
    })
})

function mountBar(props: Partial<React.ComponentProps<typeof VectorStyleToolbar>> = {}) {
    mountTestHarness(withAppProviders(
        <TooltipProvider>
            <View testID="bar-root" style={{ width: 800, height: 600 }}>
                <VectorStyleToolbar
                    selection={resolveSelectionStyle([BASE_STYLE])}
                    selectedCount={1}
                    anchorCount={2}
                    closed={false}
                    openPanel={null}
                    onTogglePanel={() => {}}
                    onBake={() => {}}
                    canBake={false}
                    {...props}
                />
            </View>
        </TooltipProvider>,
    ))
    advanceFrames(1)
}

describe("VectorStyleToolbar - bar contents", () => {
    test("shows the fill + stroke chips, the width read-out, and the path info", () => {
        mountBar()
        expectElement("vector-style-toolbar").toBeVisible()
        expectElement("vector-fmt-fill").toBeVisible()
        expectElement("vector-fmt-stroke").toBeVisible()
        expect(getText("vector-fmt-width-value")).toBe("2")
        expect(getText("vector-fmt-info")).toBe("2 pts · open")
    })

    test("info reads 'closed' for a closed path and counts its anchors", () => {
        mountBar({ anchorCount: 5, closed: true })
        expect(getText("vector-fmt-info")).toBe("5 pts · closed")
    })

    test("a fractional width keeps one decimal; an integer stays bare", () => {
        mountBar({ selection: resolveSelectionStyle([{ ...BASE_STYLE, strokeWidth: 2.5 }]) })
        expect(getText("vector-fmt-width-value")).toBe("2.5")
    })

    test("stroke 'none' drops the width read-out (nothing to report)", () => {
        mountBar({ selection: resolveSelectionStyle([{ ...BASE_STYLE, stroke: "none" }]) })
        expect(elementExists("vector-fmt-width-value")).toBe(false)
    })

    test("bar height is screen-constant and the layout is clean", () => {
        mountBar()
        expectElement("vector-style-toolbar").toHaveRect({ height: VECTOR_TOOLBAR_BAR_HEIGHT })
        expect(auditLayout("bar-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the info read-out is legible", () => {
        mountBar()
        expectElement("vector-fmt-info").toMeetWCAG("AA")
    })

    test("chips report which panel is open and toggle it", () => {
        const opened: string[] = []
        mountBar({ openPanel: "fill", onTogglePanel: (p) => opened.push(p) })
        click("vector-fmt-stroke")
        click("vector-fmt-stamp")
        expect(opened).toEqual(["stroke", "stamp"])
    })

    test("bake fires when enabled and is inert when disabled", () => {
        let bakes = 0
        mountBar({ canBake: true, onBake: () => { bakes++ } })
        click("vector-fmt-bake")
        expect(bakes).toBe(1)

        bakes = 0
        mountBar({ canBake: false, onBake: () => { bakes++ } })
        click("vector-fmt-bake")
        expect(bakes).toBe(0)
    })

})

const POP_HEIGHT = 150

function mountPopover(anchorCenterX: number, anchorTop: number, bodyHeight = POP_HEIGHT) {
    // The measured-height cache is module state; clear it so these placement
    // assertions don't depend on which test ran before them.
    _resetPanelHeightCacheForTests()
    mountTestHarness(withAppProviders(
        <View testID="node-graph" style={{ width: 800, height: 600 }}>
            <VectorStylePopover
                testID="pop"
                anchorCenterX={anchorCenterX}
                anchorTop={anchorTop}
                // Unpanned: these placement cases are about the arithmetic, so
                // the transform is identity and screen space == anchor space.
                panX={0}
                panY={0}
                sharedTransform={{ translateX: 0, translateY: 0 }}
                variant="stamp"
            >
                {/* PANEL_WIDTH-wide: the popover positions by arithmetic on
                    that constant, so a narrower stand-in would not sit where
                    a real panel does. */}
                <View testID="pop-body" style={{ width: VECTOR_PANEL_WIDTH, height: bodyHeight }} />
            </VectorStylePopover>
        </View>,
    ))
    advanceFrames(2)
}

/** The PANEL's rect in container-local coords (the space the anchor props use).
 *  `pop` is the zero-size anchor; the panel is what the user sees. */
function popLocalRect() {
    const c = getRect("node-graph")
    const r = getRect("pop-body")
    return { x: r.x - c.x, y: r.y - c.y, width: r.width, height: r.height }
}

describe("VectorStylePopover - placement", () => {
    test("opens UPWARD: its bottom edge sits just above the bar's top edge", () => {
        mountPopover(400, 300)
        const r = popLocalRect()
        expect(r.height).toBeGreaterThan(0)
        // bottom edge = top + height, which must land above the anchor.
        expect(r.y + r.height).toBeLessThanOrEqual(300)
        expect(r.y + r.height).toBeGreaterThan(280) // and not miles above it
    })

    test("centers horizontally on the bar", () => {
        mountPopover(400, 300)
        const r = popLocalRect()
        expect(Math.abs((r.x + r.width / 2) - 400)).toBeLessThan(2)
    })

    // It stays upward, with no flip.
    test("near the window's top it still opens UPWARD, never below the bar", () => {
        mountPopover(400, 20)
        const r = popLocalRect()
        expect(r.y + r.height).toBeLessThanOrEqual(20)
    })

    test("taller than VECTOR_PANEL_MAX_HEIGHT: shown that tall, above the bar, and a wheel scrolls it", () => {
        mountPopover(400, 580, 700)
        const shown = getRect("pop-viewport")
        const c = getRect("node-graph")
        expect(Math.round(shown.height)).toBe(VECTOR_PANEL_MAX_HEIGHT)
        expect(shown.y + shown.height - c.y).toBeLessThanOrEqual(580)
        const before = getRect("pop-body").y
        magerie.injectScroll(Math.round(shown.x + shown.width / 2), Math.round(shown.y + shown.height / 2), 0, -60)
        advanceFrames(2)
        expect(getRect("pop-body").y).toBeLessThan(before)
    })

    test("held out: a panel under the cap is its own height", () => {
        mountPopover(400, 300)
        expect(Math.round(getRect("pop-viewport").height)).toBe(POP_HEIGHT)
    })

    test("clamps inside the container instead of hanging off the right edge", () => {
        mountPopover(795, 300)
        const r = popLocalRect()
        expect(r.x + r.width).toBeLessThanOrEqual(800)
    })

    test("clamps inside the container instead of hanging off the left edge", () => {
        mountPopover(5, 300)
        const r = popLocalRect()
        expect(r.x).toBeGreaterThanOrEqual(0)
    })
})

// B. Reducer — setVectorPathStyle via useGraphActions

interface ReducerCtl {
    apply: (pathId: string, style: VectorPathStyle) => void
}

function ReducerHarness({ seed, ctl }: { seed: Graph; ctl: ReducerCtl }) {
    const { graph, handleAction, undo, redo } = useGraphActions(seed)
    ctl.apply = (pathId, style) => handleAction({ type: "setVectorPathStyle", pathId, style })
    const paths = graph.annotations?.paths ?? []
    const p = paths.find(x => x.id === "p1")
    return (
        <View testID="r-root">
            <Text testID="r-stroke">{paintText(p?.style.stroke)}</Text>
            <Text testID="r-width">{String(p?.style.strokeWidth ?? "")}</Text>
            <Text testID="r-anchors">{String(p?.anchors.length ?? "")}</Text>
            <Text testID="r-other">{paintText(paths.find(x => x.id === "p2")?.style.stroke)}</Text>
            <Text testID="r-strokes">{String(graph.annotations?.strokes?.length ?? 0)}</Text>
            <Pressable testID="r-undo" onPress={undo}><Text>u</Text></Pressable>
            <Pressable testID="r-redo" onPress={redo}><Text>r</Text></Pressable>
        </View>
    )
}

function mountReducerGraph(seed: Graph): ReducerCtl {
    const ctl: ReducerCtl = { apply: () => {} }
    mountTestHarness(withAppProviders(<ReducerHarness seed={seed} ctl={ctl} />))
    advanceFrames(1)
    return ctl
}

function mountReducer(paths: VectorPath[]): ReducerCtl {
    return mountReducerGraph(graphWithPaths(paths))
}

describe("setVectorPathStyle reducer", () => {
    test("replaces style, preserves anchors / sibling paths / strokes", () => {
        const p1: VectorPath = { id: "p1", anchors: lineSeed().anchors, closed: false, style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 } }
        const p2: VectorPath = { id: "p2", anchors: lineSeed().anchors, closed: false, style: { fill: "none", stroke: "#22c55e", strokeWidth: 3 } }
        const graph: Graph = { nodes: [], connections: [], annotations: { strokes: [{ id: "s1", points: [], color: "#fff", size: 4 }], paths: [p1, p2] } }
        const ctl = mountReducerGraph(graph)

        ctl.apply("p1", { fill: "#ef4444", stroke: "#000000", strokeWidth: 9 })
        advanceFrames(1)

        expect(getText("r-stroke")).toBe("#000000")
        expect(getText("r-width")).toBe("9")
        expect(getText("r-anchors")).toBe("2")   // anchors untouched
        expect(getText("r-other")).toBe("#22c55e") // sibling untouched
        expect(getText("r-strokes")).toBe("1")     // pen strokes preserved
    })

    test("unknown pathId is a no-op", () => {
        const ctl = mountReducer([{ id: "p1", anchors: lineSeed().anchors, closed: false, style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 } }])
        ctl.apply("nope", { fill: "#000", stroke: "#000", strokeWidth: 1 })
        advanceFrames(1)
        expect(getText("r-stroke")).toBe("#ffffff")
        expect(getText("r-width")).toBe("2")
    })

    test("undo reverts and redo re-applies the style", () => {
        const ctl = mountReducer([{ id: "p1", anchors: lineSeed().anchors, closed: false, style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 } }])
        ctl.apply("p1", { fill: "none", stroke: "#ef4444", strokeWidth: 8 })
        advanceFrames(1)
        expect(getText("r-stroke")).toBe("#ef4444")

        click("r-undo")
        advanceFrames(1)
        expect(getText("r-stroke")).toBe("#ffffff")
        expect(getText("r-width")).toBe("2")

        click("r-redo")
        advanceFrames(1)
        expect(getText("r-stroke")).toBe("#ef4444")
        expect(getText("r-width")).toBe("8")
    })
})

// C. Integration — the bar driven through NodeGraph

interface ActionLog { actions: NodeGraphAction[] }

function BarHarness({ seedPaths, log }: { seedPaths: VectorPath[]; log?: ActionLog }) {
    const { graph, handleAction, undo } = useGraphActions(graphWithPaths(seedPaths))
    const onAction = useCallback((a: NodeGraphAction) => {
        if (log) log.actions.push(a)
        handleAction(a)
    }, [handleAction, log])
    const p0 = (graph.annotations?.paths ?? [])[0]
    return (
        <View testID="bar-root" style={{ width: 800, height: 900, backgroundColor: "#101020" }}>
            <NodeGraph initialGraph={graph} onAction={onAction} activeDesignTool="pointer" />
            <Text testID="dbg-stroke" style={{ position: "absolute", left: -9999, top: -9999 }}>{paintText(p0?.style.stroke)}</Text>
            <Text testID="dbg-fill" style={{ position: "absolute", left: -9999, top: -9999 }}>{paintText(p0?.style.fill)}</Text>
            <Text testID="dbg-width" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(p0?.style.strokeWidth ?? "")}</Text>
            <Text testID="dbg-cap" style={{ position: "absolute", left: -9999, top: -9999 }}>{p0?.style.strokeCap ?? ""}</Text>
            <Text testID="dbg-markers" style={{ position: "absolute", left: -9999, top: -9999 }}>{`${p0?.style.startMarker ?? ""}|${p0?.style.endMarker ?? ""}`}</Text>
            <Pressable testID="bar-undo" style={{ position: "absolute", top: 0, left: 0, width: 30, height: 16 }} onPress={undo}><Text>u</Text></Pressable>
        </View>
    )
}

function mountBoard(props: { seedPaths: VectorPath[]; log?: ActionLog }): void {
    mountTestHarness(
        withAppProviders(
            <SettingsProvider>
                <TooltipProvider>
                    <BarHarness {...props} />
                </TooltipProvider>
            </SettingsProvider>,
        ),
    )
    // After the mount: the harness resets the window size.
    magerie.setWindowSize(800, 900)
    flushAll()
}

function clickAt(x: number, y: number): void {
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
}

/** Pan the board by (dx, dy) with a middle-mouse drag.
 *
 *  Deliberately NOT injectScrollOnElement: NodeGraph passes no `onScroll` on
 *  Windows (scroll-to-pan is a trackpad idiom, and an unconsumed wheel there
 *  falls through to zoom-toward-cursor), so an injected scroll pans on Mac
 *  only. That made the popover-follows-pan test fail on Windows and - worse -
 *  made the bar-stays-pinned test pass VACUOUSLY, asserting a pin against a
 *  board that never moved. Middle-drag (`button: 1`) is the one pan gesture
 *  both platforms share, so these assert the same thing everywhere (#530).
 */
function panBoard(dx: number, dy: number): void {
    const graph = getRect("node-graph")
    // Press on empty board: the seeded path sits around (200-320, SEED_Y) with
    // the bar and its panel stacked above it, so start well clear of both.
    const fromX = graph.x + graph.width * 0.75
    const fromY = graph.y + graph.height * 0.75
    magerie.injectDrag(fromX, fromY, fromX + dx, fromY + dy, { button: 1, steps: 6 })
    flushAll()
}

/** Select the seeded line and open one of the bar's popovers. */
function selectAndOpen(panel: "fill" | "stroke" | "stamp"): void {
    clickAt(260, SEED_Y)
    advanceFrames(2)
    click(`vector-fmt-${panel}`)
    advanceFrames(2)
}

describe("vector style bar - selection-driven visibility", () => {
    test("appears when a path is selected, gone after Escape", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(false)

        clickAt(260, SEED_Y)
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(true)

        pressKey("Escape", "Escape")
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(false)
    })

    test("renders with a clean layout", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(2)

        expectElement("vector-style-toolbar").toBeVisible()
        expectElement("vector-fmt-info").toBeVisible()
        expect(auditLayout("bar-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("hovers ABOVE the path, horizontally centered on it", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)
        const bar = getRect("vector-style-toolbar")
        // The seeded line spans x 200..320 at y SEED_Y (world == screen at 1x
        // with no pan), so the bar centers on x 260 and sits above it.
        expect(bar.y + bar.height).toBeLessThan(SEED_Y)
        expect(Math.abs((bar.x + bar.width / 2) - 260)).toBeLessThan(3)
    })

    test("gone after the selected path is deleted (no crash)", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(true)

        pressKey("Delete", "Delete")
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(false)
    })

    test("shown for a multi-selection, with a shape-count read-out", () => {
        mountBoard({ seedPaths: [lineSeed(), secondLine()] })
        advanceFrames(2)

        boxSelectBoth()
        expect(elementExists("vector-style-toolbar")).toBe(true)
        expect(getText("vector-fmt-info")).toBe("2 shapes")
        // Anchor editing is single-path; the bar is not.
        expect(elementExists("vector-anchor-0")).toBe(false)

        // Back to one path: the per-path read-out returns.
        clickAt(260, SEED_Y)
        advanceFrames(2)
        expect(getText("vector-fmt-info")).toBe("2 pts · open")
        expect(elementExists("vector-anchor-0")).toBe(true)
    })

    test("raster actions go inert for a multi-selection", () => {
        mountBoard({ seedPaths: [lineSeed(), secondLine()] })
        advanceFrames(2)
        boxSelectBoth()

        // Stamp and Bake rasterize ONE contour into ONE node. Rather than
        // silently picking a path, both refuse.
        click("vector-fmt-stamp")
        advanceFrames(2)
        expect(elementExists("vector-stamp-panel")).toBe(false)
    })
})

describe("vector style bar - popovers", () => {
    test("a chip opens its panel; the same chip closes it", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-stroke-panel")).toBe(true)

        click("vector-fmt-stroke")
        advanceFrames(2)
        expect(elementExists("vector-stroke-panel")).toBe(false)
    })

    test("only one panel is open at a time (chips switch, not stack)", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("fill")
        expect(elementExists("vector-fill-panel")).toBe(true)

        click("vector-fmt-stroke")
        advanceFrames(2)
        expect(elementExists("vector-fill-panel")).toBe(false)
        expect(elementExists("vector-stroke-panel")).toBe(true)
    })

    test("Escape closes the panel first, and only then clears the selection", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-stroke-panel")).toBe(true)

        pressKey("Escape", "Escape")
        advanceFrames(2)
        expect(elementExists("vector-stroke-panel")).toBe(false)
        expect(elementExists("vector-style-toolbar")).toBe(true)   // still selected

        pressKey("Escape", "Escape")
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(false)
    })

    test("a click outside closes the panel but keeps the path selected", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-stroke-panel")).toBe(true)

        click("vector-fmt-popover-backdrop")
        advanceFrames(2)
        expect(elementExists("vector-stroke-panel")).toBe(false)
        expect(elementExists("vector-style-toolbar")).toBe(true)
    })

    // Switching panels reuses the same popover instance, so anything it
    // remembers about the PREVIOUS panel's size has to not leak into the next
    // one's placement - that leak is the "appears in the wrong place, then
    // snaps" bug, just triggered by a chip instead of by opening.
    test("switching from a short panel to a tall one places the tall one correctly", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("fill")           // short panel
        expect(elementExists("vector-fill-panel")).toBe(true)

        click("vector-fmt-stroke")      // tall panel
        advanceFrames(2)
        const first = getRect("vector-stroke-panel")
        advanceFrames(30)
        const later = getRect("vector-stroke-panel")
        expect(later.y).toBe(first.y)
        expect(later.x).toBe(first.x)
    })

    test("selecting a different path closes any open panel", () => {
        // Placed clear of the open panel's own box, which stands above the
        // first line's bar (clicks there belong to the panel).
        const line2: VectorPath = {
            id: "line-2",
            anchors: [
                { x: 520, y: 540, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                { x: 640, y: 540, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            ],
            closed: false,
            style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
        }
        mountBoard({ seedPaths: [lineSeed(), line2] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-stroke-panel")).toBe(true)

        clickAt(580, 540)
        advanceFrames(2)
        expect(elementExists("vector-stroke-panel")).toBe(false)
        expect(elementExists("vector-style-toolbar")).toBe(true)
    })

    test("clicking the bar itself does not clear the selection", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(2)
        expect(elementExists("vector-anchor-0")).toBe(true)

        click("vector-fmt-info")
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(true)
        expect(elementExists("vector-anchor-0")).toBe(true)
    })
})

// The popover seeds its first frame from a DECLARED height per panel variant,
// so a declared height that drifts from reality reintroduces the "appears low,
// snaps up" bug one panel at a time.
//
// Both platforms. These were once CoreText-only numbers, skipped on Windows
// for the DirectWrite text-tax; measured there again under #907 (2026-10-18),
// every variant lays out within the 1px tolerance at the default Text size
// (a test run pins 100%, #889), so one table serves both. At a larger Text
// size the per-variant measurement cache corrects the heights at run time.
/** A two-stop ramp, for the panel variants a gradient paint opens. */
const RAMP: VectorGradientPaint = { kind: "linear", stops: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }], angle: 0 }

describe("vector style bar - declared panel heights match reality", () => {
    const cases: Array<{ panel: "fill" | "stroke" | "stamp"; seed: Partial<VectorPathStyle>; testID: string; nominal: number }> = [
        { panel: "fill", seed: { fill: "none" }, testID: "vector-fill-panel", nominal: VECTOR_PANEL_HEIGHTS.fill },
        { panel: "fill", seed: { fill: "#3b82f6" }, testID: "vector-fill-panel", nominal: VECTOR_PANEL_HEIGHTS.fillWithRule },
        { panel: "stroke", seed: { stroke: "#ffffff" }, testID: "vector-stroke-panel", nominal: VECTOR_PANEL_HEIGHTS.strokeWithPaint },
        // Gradient paints (#639 A3) swap the swatch row for the stop editor,
        // the ramp preview and the kind's geometry field.
        { panel: "fill", seed: { fill: RAMP }, testID: "vector-fill-panel", nominal: VECTOR_PANEL_HEIGHTS.fillGradient },
        { panel: "stroke", seed: { stroke: RAMP }, testID: "vector-stroke-panel", nominal: VECTOR_PANEL_HEIGHTS.strokeGradient },
        { panel: "stamp", seed: {}, testID: "vector-stamp-panel", nominal: VECTOR_PANEL_HEIGHTS.stamp },
    ]
    for (const c of cases) {
        const label = `${c.panel} ${JSON.stringify(c.seed)}`
        test(`declared height is what ${label} actually lays out to`, () => {
            _resetPanelHeightCacheForTests()
            mountBoard({ seedPaths: [lineSeed(c.seed)] })
            advanceFrames(2)
            selectAndOpen(c.panel)
            // Tolerance of 1px absorbs pixel-grid rounding, nothing more. If
            // this fails, update VECTOR_PANEL_HEIGHTS to the reported number.
            expect(Math.abs(getRect(c.testID).height - c.nominal)).toBeLessThanOrEqual(1)
        })
    }

    // Stroke-none can't be seeded directly (a path with no stroke and no fill
    // paints nothing, so it can't be clicked to select): reach it by clearing
    // the stroke from the open panel, then reopening.
    test("declared height is what a stroke-less stroke panel lays out to", () => {
        _resetPanelHeightCacheForTests()
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        click("vector-stroke-none")
        advanceFrames(2)
        click("vector-fmt-stroke")     // close
        advanceFrames(2)
        click("vector-fmt-stroke")     // reopen, now stroke-less
        advanceFrames(2)
        expect(Math.abs(getRect("vector-stroke-panel").height - VECTOR_PANEL_HEIGHTS.stroke)).toBeLessThanOrEqual(1)
    })

    test("declared height is what the point panel lays out to", () => {
        _resetPanelHeightCacheForTests()
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(2)
        clickAt(320, SEED_Y) // the end point: selected
        advanceFrames(2)
        click("vector-fmt-point")
        advanceFrames(2)
        expect(Math.abs(getRect("vector-point-panel").height - VECTOR_PANEL_HEIGHTS.point)).toBeLessThanOrEqual(1)
    })
})

describe("vector style bar - editing the selected path", () => {
    test("a stroke swatch commits once and undo reverts", () => {
        const log: ActionLog = { actions: [] }
        mountBoard({ seedPaths: [lineSeed()], log })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(getText("dbg-stroke")).toBe("#ffffff")

        click("vector-stroke-swatch-#ef4444")
        advanceFrames(2)
        expect(getText("dbg-stroke")).toBe("#ef4444")
        expect(log.actions.filter(a => a.type === "setVectorPathStyle")).toHaveLength(1)

        click("bar-undo")
        advanceFrames(2)
        expect(getText("dbg-stroke")).toBe("#ffffff")
    })

    // #990: a grey line drawing took the custom picker per chip.
    for (const slot of ["stroke", "fill"] as const) {
        test(`the ${slot} row offers a mid grey, on the row's one line`, () => {
            mountBoard({ seedPaths: [lineSeed({ fill: "none" })] })
            advanceFrames(2)
            selectAndOpen(slot)
            screenshot(`frame-grey-${slot}-panel`)
            // Liveness: the panel is open on the row's first cell.
            expect(elementExists(`vector-${slot}-none`)).toBe(true)
            const grey = `vector-${slot}-swatch-#808080`
            expect(elementExists(grey)).toBe(true)
            expect(getRect(grey).y).toBe(getRect(`vector-${slot}-none`).y)
            expectElement(grey).toBeInsideOf(`vector-${slot}-panel`)
            click(grey)
            advanceFrames(2)
            expect(getText(`dbg-${slot}`)).toBe("#808080")
        })
    }

    // #990: the panels widened to 268 to hold the grey; one opened at the
    // board's right edge still opens whole on it. The clamp works against the
    // board's width (the app's board follows the window; this harness's is a
    // fixed 800), so the path goes to the board's right edge.
    test("the wider panel opens whole at the board's right edge", () => {
        mountBoard({ seedPaths: [lineSeed({ fill: "none" })] })
        advanceFrames(2)
        panBoard(450, 0)
        advanceFrames(2)
        clickAt(710, SEED_Y)
        advanceFrames(2)
        click("vector-fmt-stroke")
        advanceFrames(2)
        screenshot("frame-grey-right-edge")
        const board = getRect("node-graph")
        // Liveness: a panel centred on the bar would run off the board's right.
        const bar = getRect("vector-style-toolbar")
        expect(bar.x + bar.width / 2 + 134).toBeGreaterThan(board.x + board.width - 8)
        const panel = getRect("vector-stroke-panel")
        expect(panel.width).toBe(268)
        expect(panel.x).toBeGreaterThanOrEqual(board.x + 8)
        expect(panel.x + panel.width).toBeLessThanOrEqual(board.x + board.width - 8)
        expect(panel.y).toBeGreaterThanOrEqual(board.y)
        const grey = getRect("vector-stroke-swatch-#808080")
        expect(grey.y).toBe(getRect("vector-stroke-none").y)
        expectElement("vector-stroke-swatch-#808080").toBeInsideOf("vector-stroke-panel")
        expect(auditLayout("vector-stroke-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    // Seen with #990: at the board's right edge the panel clamped but
    // the bar under it ran off the board. The bar clamps as the panel does,
    // and the panel stays centred on it.
    test("the bar clamps at the board's right edge like its panel", () => {
        mountBoard({ seedPaths: [lineSeed({ fill: "none" })] })
        advanceFrames(2)
        panBoard(450, 0)
        advanceFrames(2)
        clickAt(710, SEED_Y)
        advanceFrames(2)
        const board = getRect("node-graph")
        // The selected path (the edit overlay draws it) in its own space, and
        // the board's pan, which its screen position adds.
        const sel = getPathBounds("vector-body")!
        const view = getNodeGraphDebugState().viewport
        const selCenterOnScreen = board.x + view.x + (sel.x + sel.width / 2) * view.scale
        let bar = getRect("vector-style-toolbar")
        // Liveness: a bar centred on the selection would run off the right.
        expect(selCenterOnScreen + bar.width / 2).toBeGreaterThan(board.x + board.width - 8)
        expect(bar.x + bar.width).toBeLessThanOrEqual(board.x + board.width - 8)
        expect(bar.x).toBeGreaterThanOrEqual(board.x + 8)
        click("vector-fmt-stroke")
        advanceFrames(2)
        bar = getRect("vector-style-toolbar")
        const panel = getRect("vector-stroke-panel")
        expect(bar.x + bar.width).toBeLessThanOrEqual(board.x + board.width - 8)
        expect(panel.x + panel.width).toBeLessThanOrEqual(board.x + board.width - 8)
        screenshot("vector-bar-right-edge")
    })

    test("a width preset commits, and the bar's read-out follows", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        click("vector-strokeWidth-preset-8")
        advanceFrames(2)
        expect(getText("dbg-width")).toBe("8")
        expect(getText("vector-fmt-width-value")).toBe("8")
    })

    test("a cap segment commits", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        click("vector-strokeCap-square")
        advanceFrames(2)
        expect(getText("dbg-cap")).toBe("square")
    })

    test("a line-end head commits, None clears it, and undo brings it back (#847)", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expectElement("vector-endMarker-triangle").toBeVisible()
        expectElement("vector-endMarker-triangle").toBeInsideOf("vector-stroke-panel")
        expectElement("vector-startMarker-dot").toBeInsideOf("vector-stroke-panel")
        expect(getText("dbg-markers")).toBe("|")
        click("vector-endMarker-triangle")
        advanceFrames(2)
        expect(getText("dbg-markers")).toBe("|triangle")
        click("vector-startMarker-arrow")
        advanceFrames(2)
        expect(getText("dbg-markers")).toBe("arrow|triangle")
        expect(auditLayout("bar-root").filter(i => i.severity === "error")).toHaveLength(0)
        click("vector-endMarker-none")
        advanceFrames(2)
        expect(getText("dbg-markers")).toBe("arrow|")
        click("bar-undo")
        advanceFrames(2)
        expect(getText("dbg-markers")).toBe("arrow|triangle")
    })

    test("a set head draws on the board while the line stays selected", () => {
        mountBoard({ seedPaths: [lineSeed({ strokeWidth: 4 })] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-body-heads")).toBe(false)
        click("vector-endMarker-triangle")
        advanceFrames(2)
        expect(elementExists("vector-body-heads")).toBe(true)
        click("vector-fmt-stroke")     // close the panel off the line
        advanceFrames(2)
        // The line ends at (320, SEED_Y); 8 back the head is 4 each side, the
        // stroke 2: a stroke-colour pixel there is the head's.
        magerie.forceRender()
        const p = magerie.readPixel(312, SEED_Y + 3)
        expect(!!p && p.r > 200 && p.g > 200 && p.b > 200).toBe(true)
    })

    test("stroke 'none' collapses the width/cap/join/dash controls", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-strokeCap-square")).toBe(true)

        click("vector-stroke-none")
        advanceFrames(2)
        expect(getText("dbg-stroke")).toBe("none")
        expect(elementExists("vector-strokeCap-square")).toBe(false)
        expect(elementExists("vector-fmt-width-value")).toBe(false)
    })

    test("fill none -> color, then back to none", () => {
        mountBoard({ seedPaths: [lineSeed({ fill: "none" })] })
        advanceFrames(2)
        selectAndOpen("fill")
        expect(getText("dbg-fill")).toBe("none")

        click("vector-fill-swatch-#3b82f6")
        advanceFrames(2)
        expect(getText("dbg-fill")).toBe("#3b82f6")
        // fill-rule control appears once a fill is set
        expect(elementExists("vector-fillRule-nonzero")).toBe(true)

        click("vector-fill-none")
        advanceFrames(2)
        expect(getText("dbg-fill")).toBe("none")
        expect(elementExists("vector-fillRule-nonzero")).toBe(false)
    })

    test("bake is disabled without a fill (nothing to rasterize)", () => {
        mountBoard({ seedPaths: [lineSeed({ fill: "none" })] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(2)
        // No image node on this board and no fill — the chip is inert.
        click("vector-fmt-bake")
        advanceFrames(2)
        expect(elementExists("vector-style-toolbar")).toBe(true)
    })
})

// #516: a committed style edit becomes the draw-time default, so the next shape
// inherits the last-used style. The wiring lives in index.tsx (the App owns the
// draw-time style); what is asserted here is the CONTRACT the App depends on -
// that a committed edit emits `setVectorPathStyle` carrying the full style, and
// that a live drag preview does not. If either half breaks, inheritance
// silently stops working or starts recording half-finished drags.

// #515: editing a multi-selection. Figma's model - a field that differs shows
// as mixed and preselects nothing, and the first edit to it applies that one
// value to every selected path, in ONE undo entry, leaving every other field on
// each path alone.
describe("vector style bar - multi-selection editing", () => {
    test("a field the paths disagree on reads as mixed and preselects nothing", () => {
        mountBoard({ seedPaths: [lineSeed({ stroke: "#ef4444" }), secondLine({ stroke: "#22c55e" })] })
        advanceFrames(2)
        boxSelectBoth()
        click("vector-fmt-stroke")
        advanceFrames(2)

        // Neither path's colour is presented as THE colour.
        expectElement("vector-stroke-swatch-#ef4444").not.toHaveStyle({ backgroundColor: "#ef4444", borderWidth: 0 })
        expect(elementExists("vector-stroke-panel")).toBe(true)
    })

    test("one edit applies to every selected path as a single undo entry", () => {
        const log: ActionLog = { actions: [] }
        mountBoard({ seedPaths: [lineSeed({ stroke: "#ef4444" }), secondLine({ stroke: "#22c55e" })], log })
        advanceFrames(2)
        boxSelectBoth()
        click("vector-fmt-stroke")
        advanceFrames(2)

        click("vector-stroke-swatch-#3b82f6")
        advanceFrames(2)

        const batch = log.actions.filter(a => a.type === "setVectorPathStyles")
        expect(batch).toHaveLength(1)
        const only = batch[0]
        if (only.type !== "setVectorPathStyles") throw new Error("wrong action type")
        expect(only.pathIds.length).toBe(2)
        // A PATCH, not a whole style: fields nobody touched must not be carried
        // from one path onto the others.
        expect(only.patch.stroke).toBe("#3b82f6")
        expect(Object.keys(only.patch)).toEqual(["stroke"])

        click("bar-undo")
        advanceFrames(2)
        expect(getText("dbg-stroke")).toBe("#ef4444")
    })

    test("an untouched field keeps its per-path value", () => {
        mountBoard({ seedPaths: [
            lineSeed({ stroke: "#ef4444", strokeWidth: 2 }),
            secondLine({ stroke: "#22c55e", strokeWidth: 8 }),
        ] })
        advanceFrames(2)
        boxSelectBoth()
        click("vector-fmt-stroke")
        advanceFrames(2)
        click("vector-stroke-swatch-#3b82f6")
        advanceFrames(2)

        // Both strokes changed; widths stayed 2 and 8 rather than collapsing to
        // whichever path happened to be first. Close the panel before clicking
        // the board - the popover backdrop would otherwise eat the click.
        pressKey("Escape", "Escape")
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(2)
        expect(getText("dbg-width")).toBe("2")
        expect(getText("vector-fmt-width-value")).toBe("2")
    })
})

describe("vector style bar - feeds the draw-time default", () => {
    test("a committed edit emits the full style for the App to adopt", () => {
        const log: ActionLog = { actions: [] }
        mountBoard({ seedPaths: [lineSeed()], log })
        advanceFrames(2)
        selectAndOpen("stroke")

        click("vector-stroke-swatch-#ef4444")
        advanceFrames(2)
        click("vector-strokeWidth-preset-8")
        advanceFrames(2)

        const styles = log.actions.filter(a => a.type === "setVectorPathStyle")
        expect(styles).toHaveLength(2)
        // The LAST commit is what the App adopts, and it must be the whole
        // style - not a patch - since it is used verbatim for the next shape.
        const last = styles[styles.length - 1]
        if (last.type !== "setVectorPathStyle") throw new Error("wrong action type")
        expect(last.style.stroke).toBe("#ef4444")
        expect(last.style.strokeWidth).toBe(8)
        expect(last.style.fill).toBe("none")
    })

    test("a live slider drag does not emit until release", () => {
        const log: ActionLog = { actions: [] }
        mountBoard({ seedPaths: [lineSeed()], log })
        advanceFrames(2)
        selectAndOpen("stroke")
        const before = log.actions.filter(a => a.type === "setVectorPathStyle").length

        // Press and move without releasing: previews only, no history, and
        // nothing the App should adopt as a default yet.
        const slider = getRect("vector-stroke-panel")
        pointerSequence([
            { type: "down", x: slider.x + 40, y: slider.y + 100 },
            { type: "move", x: slider.x + 90, y: slider.y + 100 },
        ])
        advanceFrames(2)

        expect(log.actions.filter(a => a.type === "setVectorPathStyle").length).toBe(before)
        pointerSequence([{ type: "up", x: slider.x + 90, y: slider.y + 100 }])
        advanceFrames(2)
    })
})

// The bar is screen-constant chrome whose anchor is a WORLD position pre-scaled
// by the `worldScale` NUMBER prop, while its sharedTransform translate follows
// the pan natively. Those two halves must stay in agreement: if a viewport
// change updates the native translate without a React re-render, the stale
// pre-scaled offset slides the bar clean off the path. So every assertion here
// measures the bar AGAINST THE PATH's own rendered chrome, never against its
// previous screen position ("it moved" is not the same as "it moved correctly",
// which is exactly what let the zoom bug through the first time).

/** Screen-space center x of the seeded line, from its live anchor chrome. */
function pathCenterX(): number {
    const a0 = getRect("vector-anchor-0")
    const a1 = getRect("vector-anchor-1")
    return ((a0.x + a0.width / 2) + (a1.x + a1.width / 2)) / 2
}

/** Screen-space top y of the seeded line. */
function pathTopY(): number {
    return Math.min(getRect("vector-anchor-0").y, getRect("vector-anchor-1").y)
}

function expectBarPinnedToPath(): void {
    const bar = getRect("vector-style-toolbar")
    expect(Math.abs((bar.x + bar.width / 2) - pathCenterX())).toBeLessThan(3)
    expect(bar.y + bar.height).toBeLessThanOrEqual(pathTopY())
    // Screen-constant: zoom must not scale the bar itself.
    expect(bar.height).toBe(VECTOR_TOOLBAR_BAR_HEIGHT)
}

describe("vector style bar - stays pinned to the path", () => {
    test("after a pinch zoom (the pre-scaled anchor must follow the new scale)", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)
        expectBarPinnedToPath()

        magerie.injectMagnifyOnElement?.("node-graph", 0.5)   // scale 1 -> 1.5
        flushAll()
        advanceFrames(3)
        expectBarPinnedToPath()
    })

    // #629: the zoom must reach the bar WITHOUT re-rendering NodeGraph. The
    // overlay subscribes to the viewport's scale ticks (useWorldScale) and
    // re-renders itself; pre-#629 handleMagnify called triggerRender() per
    // tick while a path was selected, one full-board render each.
    test("zoom ticks with a path selected do not re-render NodeGraph", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)
        expectBarPinnedToPath()
        const renderCount = () => getNodeGraphRenderCount()
        const baseline = renderCount()
        const x0 = pathCenterX()

        const TICKS = 8
        for (let i = 0; i < TICKS; i++) {
            magerie.injectMagnifyOnElement?.("node-graph", 0.05)
            flushAll()
            advanceFrames(1)
        }
        // Liveness: the path really moved on screen (zoom toward the gesture
        // point), and the bar still sits on it at the new scale.
        expect(Math.abs(pathCenterX() - x0) > 5).toBe(true)
        expectBarPinnedToPath()
        expect(renderCount() - baseline).toBe(0)
    })

    test("after zooming back out", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)

        magerie.injectMagnifyOnElement?.("node-graph", 0.5)
        flushAll()
        advanceFrames(2)
        magerie.injectMagnifyOnElement?.("node-graph", -0.4)
        flushAll()
        advanceFrames(3)
        expectBarPinnedToPath()
    })

    test("while the path is dragged, and after the drop", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)

        pointerSequence([
            { type: "down", x: 260, y: SEED_Y },
            { type: "move", x: 300, y: 240 },
        ])
        advanceFrames(2)
        expectBarPinnedToPath()

        pointerSequence([
            { type: "move", x: 400, y: 320 },
            { type: "up", x: 400, y: 320 },
        ])
        advanceFrames(3)
        expectBarPinnedToPath()
    })

    test("while the path is dragged AFTER a zoom (stale scale would strand it)", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)

        magerie.injectMagnifyOnElement?.("node-graph", 0.5)
        flushAll()
        advanceFrames(2)

        const start = pathCenterX()
        // Each point reads the path after the event before it: one sequence per event.
        pointerSequence([{ type: "down", x: start, y: pathTopY() + 2 }], { flush: "none" })
        pointerSequence([{ type: "move", x: start + 60, y: pathTopY() + 50 }], { flush: "none" })
        pointerSequence([{ type: "up", x: start + 60, y: pathTopY() + 50 }])
        advanceFrames(3)
        expectBarPinnedToPath()
    })

    // The bar's own CONTENTS must stay in the bar. A Yoga pixel-grid rounding
    // bug walked Text out of its parent one pixel per layout whenever an
    // ancestor sat at a fractional origin, which the bar always does (it
    // anchors to a path's world bbox). Mechanism + the fail-then-pass proof
    // live in js/tests/text-layout-idempotence.test.tsx.
    //
    // HONEST SCOPE: this one is a containment GUARD, not a reproduction - it
    // passes against the broken engine too, because a drag dirties the bar's
    // subtree here and a full re-layout hides the drift. The drift needs the
    // measured subtree to come back from Yoga's layout cache, which the bare
    // harness doesn't produce. Kept because it pins the invariant a user would
    // actually notice; the discriminating coverage is the other file.
    test("the bar's own labels stay inside the bar through a long drag", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)
        expectElement("vector-fmt-info").toBeInsideOf("vector-style-toolbar")

        pointerSequence([{ type: "down", x: 260, y: SEED_Y }], { flush: "none" })
        for (let i = 1; i <= 24; i++) {
            pointerSequence([{ type: "move", x: 260 + i * 3, y: SEED_Y + i * 2 }])
            advanceFrames(1)
        }
        pointerSequence([{ type: "up", x: 332, y: 248 }])
        advanceFrames(3)

        expectElement("vector-fmt-info").toBeInsideOf("vector-style-toolbar")
        expectElement("vector-fmt-width-value").toBeInsideOf("vector-style-toolbar")
        expectBarPinnedToPath()
    })

    // The user-visible bug this guards: the bar used to derive its `left` from
    // its own measured width, so the first frame rendered it half a bar-width
    // to the right and it only slid into place once something repainted. The
    // anchor is a zero-size `alignItems: "center"` box now, so the engine
    // centres it within the same layout pass. Assert with the MINIMUM settle -
    // an advanceFrames(3) here would hide exactly the defect being pinned.
    test("is correctly placed on the FIRST frame, with no settle", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)

        clickAt(260, SEED_Y)          // flushes React; no extra frames granted
        expectBarPinnedToPath()
    })

    // "Appears in the wrong place, then snaps" stated as an assertion: wherever
    // the panel lands when it first exists, that is where it must stay. A
    // measure-then-reposition scheme fails this - it needs a second layout pass
    // to learn its own size, and the correction is visible.
    test("an opened popover does not move after it appears", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")     // frames here MOUNT it, they don't settle it
        const first = getRect("vector-stroke-panel")
        expect(first.height).toBeGreaterThan(0)

        advanceFrames(30)           // ~half a second of settling time
        const later = getRect("vector-stroke-panel")
        expect(later.x).toBe(first.x)
        expect(later.y).toBe(first.y)

        // And it landed somewhere sane: centred on the bar, clear of it.
        const bar = getRect("vector-style-toolbar")
        expect(Math.abs((first.x + first.width / 2) - (bar.x + bar.width / 2))).toBeLessThan(3)
        expect(first.y + first.height).toBeLessThanOrEqual(bar.y)
    })

    // Same invariant as the Mac-only pan test below, driven by the gesture
    // that IS reachable on Windows with a panel open: the wheel zooms the
    // board there, and zoom is not a pointer press so the popover backdrop
    // never sees it. Chrome positioned from a React-render read of the
    // transform strands at the old scale; both bar and panel must ride the
    // live transform (#530).
    test("an open popover follows a board zoom, staying glued to the bar", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")

        const bar0 = getRect("vector-style-toolbar")
        const panel0 = getRect("vector-stroke-panel")
        const offset0 = { x: panel0.x - bar0.x, y: panel0.y - bar0.y }

        magerie.injectMagnifyOnElement?.("node-graph", 0.5)   // scale 1 -> 1.5
        flushAll()
        advanceFrames(3)

        const bar1 = getRect("vector-style-toolbar")
        const panel1 = getRect("vector-stroke-panel")
        // The bar actually moved (otherwise this asserts nothing)...
        expect(Math.abs(bar1.x - bar0.x) + Math.abs(bar1.y - bar0.y)).toBeGreaterThan(1)
        // ...and the panel held its position relative to it.
        expect(panel1.x - bar1.x).toBe(offset0.x)
        expect(panel1.y - bar1.y).toBe(offset0.y)
    })

    // The panel moved INTO a sharedTransform container to follow pan. A
    // ScrollView or the colour picker would not hit-test correctly in there
    // (TextFormatToolbar documents that), so the controls that do live in the
    // panel need to keep working - the Slider especially, since it drags.
    test("the width slider still drags inside the transform container", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")

        const before = getText("dbg-width")
        // Slider emits its testID on the fill, not the container.
        const track = getRect("vector-strokeWidth-slider-fill")
        const y = track.y + track.height / 2
        pointerSequence([
            { type: "down", x: track.x + 10, y },
            { type: "move", x: track.x + track.width * 0.7, y },
            { type: "up", x: track.x + track.width * 0.7, y },
        ])
        advanceFrames(2)

        expect(getText("dbg-width")).not.toBe(before)
    })

    test("after a board pan (handled natively, no re-render needed)", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        clickAt(260, SEED_Y)
        advanceFrames(3)

        panBoard(-70, -50)
        advanceFrames(3)
        expectBarPinnedToPath()
    })
})

// Board pan is a per-move gesture that deliberately does NOT re-render
// NodeGraph (AGR P1.5), so anything positioned from a React-render read of the
// pan offset stays put while the board slides out from under it. That shipped:
// the bar followed a pan and its open popover did not. Both ride the same
// translate-only transform now.
//
// Mac-only, and not an arbitrary gate (#530). Panning WITH A PANEL OPEN is
// unreachable on Windows: scroll-to-pan is a trackpad idiom that the board
// opts out of there (NodeGraph passes no onScroll on Windows; an unconsumed
// wheel zooms toward the cursor instead), and every press-driven pan -
// middle-drag, space+drag - is swallowed by the popover backdrop, which
// closes the panel and stopPropagation()s on ANY button. The Windows-reachable
// half of this invariant is covered by the zoom test above, which needs no
// press. The plain bar-follows-pan case stays cross-platform via panBoard().
describeIf(isMacOSPlatform(), "vector style bar - open popover follows a pan", () => {
    test("an open popover follows a board pan, staying glued to the bar", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")

        const bar0 = getRect("vector-style-toolbar")
        const panel0 = getRect("vector-stroke-panel")
        const offset0 = { x: panel0.x - bar0.x, y: panel0.y - bar0.y }

        magerie.injectScrollOnElement?.("node-graph", -70, -50)
        flushAll()
        advanceFrames(3)

        const bar1 = getRect("vector-style-toolbar")
        const panel1 = getRect("vector-stroke-panel")
        // The bar actually moved (otherwise this asserts nothing)...
        expect(Math.abs(bar1.x - bar0.x) + Math.abs(bar1.y - bar0.y)).toBeGreaterThan(1)
        // ...and the panel held its position relative to it.
        expect(panel1.x - bar1.x).toBe(offset0.x)
        expect(panel1.y - bar1.y).toBe(offset0.y)
    })
}, { platformGated: isWindowsPlatform() })

// Gradient paints in the panel (#639 phase A3)

describe("vector style bar - gradient paints", () => {
    test("the kind row is the slot's header, and only when the slot is set", () => {
        mountBoard({ seedPaths: [lineSeed()] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("vector-stroke-kind-solid")).toBe(true)
        expect(elementExists("vector-stroke-kind-linear")).toBe(true)
        expect(elementExists("vector-stroke-kind-radial")).toBe(true)
        // A slot with no paint has no kind to choose.
        click("vector-stroke-none")
        advanceFrames(2)
        expect(elementExists("vector-stroke-kind-linear")).toBe(false)
        expect(elementExists("vector-stroke-none")).toBe(true)
    })

    test("Linear converts the solid to a fade of it, and Solid takes the first stop back", () => {
        const log: ActionLog = { actions: [] }
        mountBoard({ seedPaths: [lineSeed({ stroke: "#3b82f6" })], log })
        advanceFrames(2)
        selectAndOpen("stroke")

        click("vector-stroke-kind-linear")
        advanceFrames(2)
        const toLinear = log.actions.filter(a => a.type === "setVectorPathStyle").pop() as { style: VectorPathStyle } | undefined
        const paint = toLinear?.style.stroke
        expect(isGradientPaint(paint)).toBe(true)
        if (!isGradientPaint(paint)) return
        // Figma's seed: the colour, then the same colour transparent - a fade
        // is the gradient you can see on any shape, and it is what makes the
        // per-stop alpha visible the moment the gradient exists.
        expect(paint.kind).toBe("linear")
        expect(paint.stops.map(s => s.color)).toEqual(["#3b82f6", "#3b82f6"])
        expect(paint.stops[0].alpha).toBe(undefined)
        expect(paint.stops[1].alpha).toBe(0)
        // The swatch row is gone; the stop editor and the angle took its place.
        expect(elementExists("gradient-stops-editor")).toBe(true)
        // A Slider hangs its testID on the fill child, not the root - the same
        // shape `vector-strokeWidth-slider-fill` has.
        expect(elementExists("vector-stroke-gradient-angle-fill")).toBe(true)
        expect(elementExists("vector-stroke-swatch-#3b82f6")).toBe(false)

        // Radial swaps the angle for a centre, and keeps the stops.
        click("vector-stroke-kind-radial")
        advanceFrames(2)
        expect(elementExists("vector-stroke-gradient-angle-fill")).toBe(false)
        expect(elementExists("vector-stroke-gradient-centerX-fill")).toBe(true)
        const toRadial = log.actions.filter(a => a.type === "setVectorPathStyle").pop() as { style: VectorPathStyle } | undefined
        expect(isGradientPaint(toRadial?.style.stroke) && toRadial!.style.stroke.kind === "radial").toBe(true)

        // Back to Solid: the first stop, the same answer paintToSolid gives.
        click("vector-stroke-kind-solid")
        advanceFrames(2)
        const toSolid = log.actions.filter(a => a.type === "setVectorPathStyle").pop() as { style: VectorPathStyle } | undefined
        expect(toSolid?.style.stroke).toBe("#3b82f6")
        expect(elementExists("gradient-stops-editor")).toBe(false)
        expect(elementExists("vector-stroke-swatch-#3b82f6")).toBe(true)
    })

    test("the selected stop carries an alpha; the gradient node param does not", () => {
        mountBoard({ seedPaths: [lineSeed({ stroke: RAMP })] })
        advanceFrames(2)
        selectAndOpen("stroke")
        expect(elementExists("gradient-stops-editor")).toBe(true)
        // No stop selected yet: no per-stop row at all.
        expect(elementExists("gradient-stop-alpha-fill")).toBe(false)
        click("gradient-stop-marker-0")
        advanceFrames(2)
        expect(elementExists("gradient-stop-alpha-fill")).toBe(true)
    })

    test("paths with different line-end heads read as mixed, matching ones do not", () => {
        const r = resolveSelectionStyle([{ ...BASE_STYLE, endMarker: "triangle" }, BASE_STYLE])
        expect(r.mixed.has("endMarker")).toBe(true)
        expect(r.mixed.has("startMarker")).toBe(false)
        const same = resolveSelectionStyle([{ ...BASE_STYLE, endMarker: "arrow" }, { ...BASE_STYLE, endMarker: "arrow" }])
        expect(same.mixed.has("endMarker")).toBe(false)
    })

    test("two paths with the SAME ramp read as agreeing, not as mixed", () => {
        // A gradient is an object: `!==` called every pair of identical ramps
        // mixed, which is every Lottie import that gave two members one fill.
        const a = resolveSelectionStyle([
            { fill: "none", stroke: RAMP, strokeWidth: 2 },
            { fill: "none", stroke: { ...RAMP, stops: RAMP.stops.map(s => ({ ...s })) }, strokeWidth: 2 },
        ])
        expect(a.mixed.has("stroke")).toBe(false)
        const b = resolveSelectionStyle([
            { fill: "none", stroke: RAMP, strokeWidth: 2 },
            { fill: "none", stroke: { ...RAMP, angle: Math.PI / 2 }, strokeWidth: 2 },
        ])
        expect(b.mixed.has("stroke")).toBe(true)
    })
})
