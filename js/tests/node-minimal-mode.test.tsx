// Node Minimal Mode Tests
// Covers the Substance-Designer-style square iconic view for nodes that
// have an in-body output preview (generators, filters, blend). Verifies:
//   - toggle via action mutates the graph correctly
//   - reducer snaps height to width when entering minimal and restores
//     content-sized height on exit
//   - render drops title/ports/params chrome but keeps the preview
//   - title pill (including the toggle icon) stays visible in both modes
//   - port dots sit centered on left/right sides in minimal mode
//   - X hotkey routes through the command registry to the bridge
//   - the minimal flag survives a save and reopen of the .mage

import React from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    elementExists,
    getRect,
    flushAll,
    pressKey,
    click,
    doubleClick,
    clickAt,
    primaryModifier,
} from "./framework"
import { NodeGraph, createGraphNode, calculateNodeMinSize, BRUSH_PREVIEW_HEIGHT } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers"
import type { NodeType } from "../src/document"
import { NodeGraphWithProviders, getNodeGraphDebugState } from "./node-graph-utils"
import { NODE_WIDTH, HEADER_HEIGHT } from "../src/graph-model"
import { getMinimalNodeGeometry, getMinimalBrushGeometry, NODE_PREVIEW_PADDING_H } from "../src/node-graph/nodePreviewLayout"

// Mirrors the setNodeMinimal reducer in useGraphActions.ts so we can unit-test
// the size-snapping contract without mounting the full hook. Kept in sync by
// the "Minimal mode toggle interactions" integration tests below.
function toggleMinimalViaReducer(graph: Graph, nodeIds: string[], minimal: boolean): Graph {
    const idSet = new Set(nodeIds)
    return {
        ...graph,
        nodes: graph.nodes.map(n => {
            if (!idSet.has(n.id)) return n
            const isBrush = n.type === "brush"
            if (minimal) {
                const fullW = n.width ?? NODE_WIDTH
                const geom = isBrush
                    ? getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
                    : getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
                return {
                    ...n,
                    minimal: true,
                    x: n.x + geom.xShift,
                    y: n.y + geom.yShift,
                    width: geom.width,
                    height: geom.height,
                }
            }
            const fullW = (n.width ?? NODE_WIDTH) + NODE_PREVIEW_PADDING_H * 2
            const geom = isBrush
                ? getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
                : getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
            const naturalHeight = calculateNodeMinSize(
                n.type as NodeType,
                n.params as Record<string, unknown> | undefined,
                false,
            ).height
            return {
                ...n,
                minimal: undefined,
                x: n.x - geom.xShift,
                y: n.y - geom.yShift,
                width: fullW,
                height: naturalHeight,
            }
        }),
    }
}

// Reducer / action shape tests — sanity for the discriminated union

describe("setNodeMinimal reducer", () => {
    test("entering minimal shrinks to the preview area rect and shifts (x, y)", () => {
        const noise = createGraphNode({ type: "noise", x: 100, y: 200, id: "n1" })
        const fullW = noise.width ?? NODE_WIDTH
        const graph: Graph = { nodes: [noise], connections: [] }
        const next = toggleMinimalViaReducer(graph, ["n1"], true)
        const n = next.nodes.find(x => x.id === "n1")!
        const geom = getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
        expect(n.minimal).toBe(true)
        expect(n.width).toBe(geom.width)
        expect(n.height).toBe(geom.height)
        expect(n.x).toBe(100 + geom.xShift)
        expect(n.y).toBe(200 + geom.yShift)
    })

    test("exiting minimal inverts the shift and recomputes height from content", () => {
        // Seed the node at the collapsed rect (new model: stored width/x/y
        // reflect the minimal dimensions while minimal=true).
        const noise = createGraphNode({ type: "noise", x: 100, y: 200, id: "n1" })
        const fullW = noise.width ?? NODE_WIDTH
        const geom = getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
        const collapsed: Graph = {
            nodes: [{
                ...noise,
                minimal: true,
                x: 100 + geom.xShift,
                y: 200 + geom.yShift,
                width: geom.width,
                height: geom.height,
            }],
            connections: [],
        }
        const next = toggleMinimalViaReducer(collapsed, ["n1"], false)
        const n = next.nodes.find(x => x.id === "n1")!
        const natural = calculateNodeMinSize("noise" as NodeType, n.params as Record<string, unknown>, false).height
        expect(n.minimal).toBeUndefined()
        expect(n.width).toBe(fullW)
        expect(n.height).toBe(natural)
        expect(n.x).toBe(100)
        expect(n.y).toBe(200)
    })

    test("ineligible node ids (e.g. math, non-preview) are still flagged and shifted", () => {
        // The reducer itself doesn't gate on eligibility (that's the
        // responsibility of the caller); it just mirrors the action. In
        // practice the NodeGraph handler filters ineligible nodes before
        // dispatching, so this path is defensive.
        const math = createGraphNode({ type: "math", x: 0, y: 0, id: "m1" })
        const graph: Graph = { nodes: [math], connections: [] }
        const next = toggleMinimalViaReducer(graph, ["m1"], true)
        const n = next.nodes.find(x => x.id === "m1")!
        expect(n.minimal).toBe(true)
        expect(n.height).toBe(n.width)
    })
})

describe("calculateNodeMinSize minimal branch", () => {
    test("returns a square for preview-eligible nodes in minimal mode", () => {
        const size = calculateNodeMinSize("blur" as NodeType, undefined, true)
        expect(size.width).toBe(size.height)
    })

    test("ignores minimal flag for non-preview nodes", () => {
        // Math has no image output, so minimal is a no-op and the size
        // calculation falls through to the normal layout branch.
        const normal = calculateNodeMinSize("math" as NodeType)
        const minimal = calculateNodeMinSize("math" as NodeType, undefined, true)
        expect(minimal.height).toBe(normal.height)
    })
})

// Rendering tests — the body drops chrome in minimal mode

describe("Minimal mode rendering", () => {
    test("non-minimal blur node renders preview + ports + params", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "blur", x: 100, y: 100, id: "blur-n" })],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-blur-n")).toBe(true)
        expect(elementExists("node-title-pill-blur-n")).toBe(true)
    })

    test("minimal blur node still has a preview + title pill; body is square and sized to the preview area", () => {
        const base = createGraphNode({ type: "blur", x: 100, y: 100, id: "blur-m" })
        const fullW = base.width ?? NODE_WIDTH
        const geom = getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
        const graph: Graph = {
            nodes: [{
                ...base,
                minimal: true,
                x: 100 + geom.xShift,
                y: 100 + geom.yShift,
                width: geom.width,
                height: geom.height,
            }],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Preview is still mounted (it IS the minimal body)
        expect(elementExists("node-preview-blur-m")).toBe(true)
        // Title pill is always visible — the user spec
        expect(elementExists("node-title-pill-blur-m")).toBe(true)

        // Body rect matches the preview-area square (smaller than the
        // uncollapsed node width).
        const body = getRect("node-blur-m")
        expect(Math.round(body.width)).toBe(Math.round(body.height))
        expect(Math.round(body.width)).toBe(geom.width)
    })
})

// Port position tests — minimal nodes must center ports on the sides

describe("Minimal mode port positioning", () => {
    test("output port dot sits to the right of the square body", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "port-noise",
                    type: "noise",
                    x: 50,
                    y: 50,
                    width: 220,
                    height: 220,
                    label: "Noise",
                    inputs: [],
                    outputs: [{ id: "out-image", name: "Image", type: "image" }],
                    minimal: true,
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const body = getRect("node-port-noise")
        const port = magerie.findElementByTestId("port-port-noise-out-image")
        expect(port).toBeDefined()
        const portRect = port!.getScreenRect()
        const portCenterX = portRect.x + portRect.width / 2
        const portCenterY = portRect.y + portRect.height / 2

        // Port dot sits just outside the right edge
        expect(portCenterX).toBeGreaterThan(body.x + body.width - 2)
        // And is vertically centered on the square (±4px slack for rounding)
        const bodyMidY = body.y + body.height / 2
        expect(Math.abs(portCenterY - bodyMidY)).toBeLessThan(6)
    })

    test("input port dot sits to the left of the square body", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "port-blur",
                    type: "blur",
                    x: 50,
                    y: 50,
                    width: 200,
                    height: 200,
                    label: "Blur",
                    inputs: [{ id: "in-image", name: "Input", type: "image" }],
                    outputs: [{ id: "out-image", name: "Output", type: "image" }],
                    minimal: true,
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const body = getRect("node-port-blur")
        const input = magerie.findElementByTestId("port-port-blur-in-image")
        expect(input).toBeDefined()
        const rect = input!.getScreenRect()
        const centerX = rect.x + rect.width / 2
        expect(centerX).toBeLessThan(body.x + 2)
    })
})

// Toggle UX — preview double-click + X hotkey

describe("Minimal mode toggle interactions", () => {
    test("double-clicking the in-body preview dispatches setNodeMinimal", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "click-n" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        // Double-click the in-body preview square — eligible nodes (those that
        // render an output preview) toggle minimal mode on this gesture.
        doubleClick("node-preview-click-n")
        flushAll()

        const toggle = actions.find(a => a.type === "setNodeMinimal")
        expect(toggle).toBeDefined()
        expect(toggle!.nodeIds).toEqual(["click-n"])
        expect(toggle!.minimal).toBe(true)
    })

    test("single-clicking the in-body preview does not dispatch", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "single-n" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        click("node-preview-single-n")
        flushAll()

        expect(actions.find(a => a.type === "setNodeMinimal")).toBeUndefined()
    })

    test("double-clicking a non-eligible node body does not dispatch", () => {
        // Math node is not preview-eligible. In minimal mode the body would
        // be the toggle target — but minimal mode is gated by previewEligible,
        // so a math node never enters minimal even on double-click. Exercises
        // the previewEligibleRef guard inside handlePreviewPointerDown.
        const graph: Graph = {
            nodes: [createGraphNode({ type: "math", x: 100, y: 100, id: "click-m" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        expect(elementExists("node-preview-click-m")).toBe(false)

        // Double-clicking the body still routes through handleBodyPointerDown,
        // but isMinimalRef is false (math nodes never enter minimal), so the
        // chain into handlePreviewPointerDown is skipped — and even if it
        // weren't, previewEligibleRef would gate it off.
        // High on the body, clear of the operation select and the fields,
        // which take a press themselves: the body's own handler gets this one.
        const r = getRect("node-click-m")
        const bx = r.x + r.width / 2, by = r.y + r.height * 0.15
        clickAt(bx, by)
        clickAt(bx, by)
        flushAll()

        // Liveness: the double-click reached the node's body (it selected it).
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["click-m"])
        expect(actions.find(a => a.type === "setNodeMinimal")).toBeUndefined()
    })

    test("single-clicking the title pill no longer toggles minimal", () => {
        // Regression guard against accidentally restoring the old pill-click
        // toggle. The pill is now a plain drag/right-click handle; toggling
        // happens via preview double-click or the X hotkey.
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "pill-n" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        click("node-title-pill-pill-n")
        flushAll()

        expect(actions.find(a => a.type === "setNodeMinimal")).toBeUndefined()
    })

    test("double-clicking a preview-eligible subgraph does not toggle minimal", () => {
        // Subgraph nodes have their own double-click-to-enter gesture wired
        // through NodeGraph.config.onNodeDoubleClick. handlePreviewPointerDown
        // explicitly skips them so a single double-click can't fire both
        // gestures (toggle minimal + enter subgraph) on the same gesture pair.
        const graph: Graph = {
            nodes: [{
                id: "sg-n",
                type: "subgraph",
                x: 100,
                y: 100,
                width: NODE_WIDTH,
                height: 100,
                label: "Subgraph",
                inputs: [],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
            }],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        if (elementExists("node-preview-sg-n")) {
            doubleClick("node-preview-sg-n")
            flushAll()
        }

        expect(actions.find(a => a.type === "setNodeMinimal")).toBeUndefined()
    })

    test("double-clicking a minimal-mode node body exits minimal", () => {
        // In minimal mode the body IS the preview — the in-body NodePreview
        // wrapper is gone (it would collapse the layout to 1px) and the
        // double-click gesture is chained through the body's pointer handler
        // instead. Verify that the body itself accepts the gesture.
        const base = createGraphNode({ type: "noise", x: 100, y: 100, id: "exit-n" })
        const fullW = base.width ?? NODE_WIDTH
        const geom = getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
        const graph: Graph = {
            nodes: [{
                ...base,
                minimal: true,
                x: 100 + geom.xShift,
                y: 100 + geom.yShift,
                width: geom.width,
                height: geom.height,
            }],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        doubleClick("node-exit-n")
        flushAll()

        const toggle = actions.find(a => a.type === "setNodeMinimal")
        expect(toggle).toBeDefined()
        expect(toggle!.nodeIds).toEqual(["exit-n"])
        expect(toggle!.minimal).toBe(false)
    })

    test("X hotkey on a selected eligible node dispatches setNodeMinimal", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "blur", x: 100, y: 100, id: "key-blur" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        // Select the node so the hotkey has something to toggle
        click("node-key-blur")
        flushAll()
        pressKey("X", "KeyX")
        flushAll()

        const toggle = actions.find(a => a.type === "setNodeMinimal")
        expect(toggle).toBeDefined()
        expect(toggle!.nodeIds).toEqual(["key-blur"])
        expect(toggle!.minimal).toBe(true)
    })

    test("X hotkey with nothing selected is a no-op", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "blur", x: 100, y: 100, id: "noop-blur" })],
            connections: [],
        }
        const actions: Array<{ type: string }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        // No click-to-select — nothing is selected
        pressKey("X", "KeyX")
        flushAll()

        expect(actions.find(a => a.type === "setNodeMinimal")).toBeUndefined()
    })
})

// Save and reopen

describeIf(documentRoundTripAvailable(), "Minimal flag survives save and reopen", () => {
    test("a minimal node comes back minimal; a plain one stays unset", async () => {
        const doc = await roundTripDocument([
            { id: "round-trip", type: "blur", label: "Blur", params: { radius: 5, quality: "medium" }, minimal: true },
            { id: "plain", type: "blur", label: "Blur", params: { radius: 5, quality: "medium" } },
        ])
        expect(doc.graph.nodes.find(n => n.id === "round-trip")!.minimal).toBe(true)
        expect(doc.graph.nodes.find(n => n.id === "plain")!.minimal).toBeUndefined()
    })
})

// Brush node — non-square collapsed rect
// The brush preview is a landscape canvas (BRUSH_PREVIEW_HEIGHT tall, inner
// width wide), so its minimal rect is a matching rectangle, not a square.

describe("setNodeMinimal reducer: brush", () => {
    test("entering minimal shrinks to the brush preview rect (landscape, not a square)", () => {
        const brush = createGraphNode({ type: "brush", x: 100, y: 200, id: "b1" })
        const fullW = brush.width ?? NODE_WIDTH
        const graph: Graph = { nodes: [brush], connections: [] }
        const next = toggleMinimalViaReducer(graph, ["b1"], true)
        const n = next.nodes.find(x => x.id === "b1")!
        const geom = getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
        expect(n.minimal).toBe(true)
        expect(n.width).toBe(geom.width)
        expect(n.height).toBe(BRUSH_PREVIEW_HEIGHT)
        expect(n.height).toBe(geom.height)
        // Landscape: width strictly greater than height.
        expect(n.width).toBeGreaterThan(n.height)
        expect(n.x).toBe(100 + geom.xShift)
        expect(n.y).toBe(200 + geom.yShift)
    })

    test("exiting minimal on brush inverts the shift and restores full width", () => {
        const brush = createGraphNode({ type: "brush", x: 100, y: 200, id: "b2" })
        const fullW = brush.width ?? NODE_WIDTH
        const geom = getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
        const collapsed: Graph = {
            nodes: [{
                ...brush,
                minimal: true,
                x: 100 + geom.xShift,
                y: 200 + geom.yShift,
                width: geom.width,
                height: geom.height,
            }],
            connections: [],
        }
        const next = toggleMinimalViaReducer(collapsed, ["b2"], false)
        const n = next.nodes.find(x => x.id === "b2")!
        const natural = calculateNodeMinSize("brush" as NodeType, n.params as Record<string, unknown>, false).height
        expect(n.minimal).toBeUndefined()
        expect(n.width).toBe(fullW)
        expect(n.height).toBe(natural)
        expect(n.x).toBe(100)
        expect(n.y).toBe(200)
    })
})

describe("calculateNodeMinSize minimal branch: brush", () => {
    test("returns a landscape rectangle for brush in minimal mode", () => {
        const size = calculateNodeMinSize("brush" as NodeType, undefined, true)
        expect(size.height).toBe(BRUSH_PREVIEW_HEIGHT)
        expect(size.width).toBeGreaterThan(size.height)
    })
})

describe("Minimal mode rendering: brush", () => {
    test("non-minimal brush renders sliders + preview + title pill", () => {
        const graph: Graph = {
            // Advanced view explicitly — the Size slider this test pins is
            // advanced-only chrome (fresh nodes default to Simple mode).
            nodes: [createGraphNode({ type: "brush", x: 100, y: 100, id: "brush-n", params: { uiMode: "advanced" } })],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("playback-image-brush-n")).toBe(true)
        expect(elementExists("brush-slider-size-brush-n")).toBe(true)
        expect(elementExists("node-title-pill-brush-n")).toBe(true)
    })

    test("minimal brush hides sliders but keeps preview Image + title pill; body is a landscape rect", () => {
        const base = createGraphNode({ type: "brush", x: 100, y: 100, id: "brush-m" })
        const fullW = base.width ?? NODE_WIDTH
        const geom = getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
        const graph: Graph = {
            nodes: [{
                ...base,
                minimal: true,
                x: 100 + geom.xShift,
                y: 100 + geom.yShift,
                width: geom.width,
                height: geom.height,
            }],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Preview Image is still mounted so painting + auto-preview still work.
        expect(elementExists("playback-image-brush-m")).toBe(true)
        // Title pill is always visible — user needs a grip to re-expand.
        expect(elementExists("node-title-pill-brush-m")).toBe(true)
        // Chrome (the sliders) is gone.
        expect(elementExists("brush-slider-size-brush-m")).toBe(false)

        // Body rect is a landscape rectangle matching the brush preview canvas.
        const body = getRect("node-brush-m")
        expect(Math.round(body.height)).toBe(BRUSH_PREVIEW_HEIGHT)
        expect(Math.round(body.width)).toBe(geom.width)
        expect(body.width).toBeGreaterThan(body.height)
    })
})

describe("Minimal mode port positioning: brush", () => {
    test("input port dot sits to the left of the landscape body", () => {
        // Construct the brush node manually (non-prefixed port ids) to keep
        // the testID readable — matches the pattern used by the
        // non-brush port positioning tests above.
        const graph: Graph = {
            nodes: [{
                id: "brush-ports",
                type: "brush",
                x: 60,
                y: 60,
                width: NODE_WIDTH - NODE_PREVIEW_PADDING_H * 2,
                height: BRUSH_PREVIEW_HEIGHT,
                label: "Brush",
                inputs: [{ id: "in-shape", name: "Shape", type: "image" }],
                outputs: [],
                minimal: true,
            }],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const body = getRect("node-brush-ports")
        const input = magerie.findElementByTestId("port-brush-ports-in-shape")
        expect(input).toBeDefined()
        const rect = input!.getScreenRect()
        const centerX = rect.x + rect.width / 2
        // Sits just outside the left edge of the landscape minimal body.
        expect(centerX).toBeLessThan(body.x + 2)
    })
})

describe("Minimal mode toggle interactions: brush", () => {
    test("X hotkey on a selected brush dispatches setNodeMinimal", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "brush", x: 100, y: 100, id: "brush-x" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        // Select the sole node with Cmd+A, then fire the hotkey. Select-all is
        // geometry-free, unlike the clicks the old test tried: a fresh brush
        // node is tall (7 collapsed sections incl. PEN) so a body-centre click
        // lands on a section header (toggles, not selects), and the title-pill
        // hit-test was platform-fragile - the DirectWrite-taller node shifted
        // the pill out from under the harness click on Windows, so selection
        // never landed and X was a no-op (#613). This test exercises the
        // X-hotkey -> setNodeMinimal path, so pin the precondition (a selected
        // brush) with an assertion instead of trusting a brittle click.
        pressKey("a", "KeyA", primaryModifier())
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["brush-x"])
        pressKey("X", "KeyX")
        flushAll()

        const toggle = actions.find(a => a.type === "setNodeMinimal")
        expect(toggle).toBeDefined()
        expect(toggle!.nodeIds).toEqual(["brush-x"])
        expect(toggle!.minimal).toBe(true)
    })

    test("double-clicking the normal-mode brush canvas dispatches setNodeMinimal (enter minimal)", () => {
        // Mirrors the regular Node enter-minimal test — the brush preview is a
        // separate render path, so verify the gesture works there too. The
        // brush in non-minimal mode is tall, but the preview canvas sits near
        // the top of the body so it lands at a clickable y coordinate.
        const graph: Graph = {
            nodes: [createGraphNode({ type: "brush", x: 100, y: 100, id: "brush-enter" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        doubleClick("playback-image-brush-enter")
        flushAll()

        const toggle = actions.find(a => a.type === "setNodeMinimal")
        expect(toggle).toBeDefined()
        expect(toggle!.nodeIds).toEqual(["brush-enter"])
        expect(toggle!.minimal).toBe(true)
    })

    test("double-clicking the brush canvas in brush/paint mode does NOT toggle minimal", () => {
        // Two rapid pointer-downs on the brush canvas while painting is
        // a normal paint stroke pattern — the isBrushMode gate prevents
        // it from accidentally collapsing the node mid-stroke.
        const graph: Graph = {
            nodes: [createGraphNode({ type: "brush", x: 100, y: 100, id: "brush-paint" })],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
                toolMode="brush"
            />,
        )
        magerie.flushLayout()

        doubleClick("playback-image-brush-paint")
        flushAll()

        expect(actions.find(a => a.type === "setNodeMinimal")).toBeUndefined()
    })

    test("double-clicking the minimal brush canvas dispatches setNodeMinimal (exit from minimal)", () => {
        // Seed the brush in minimal mode. The full brush node is ~1400px tall
        // (many sliders) — its preview canvas sits off-screen relative to the
        // test harness viewport and pointer injection misses. Minimal brush is
        // only BRUSH_PREVIEW_HEIGHT tall, so the canvas lands at a clickable
        // screen coordinate. Exiting minimal via canvas double-click still
        // exercises the same handlePreviewPointerDown → onToggleMinimal wiring.
        const base = createGraphNode({ type: "brush", x: 100, y: 100, id: "brush-pill" })
        const fullW = base.width ?? NODE_WIDTH
        const geom = getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
        const graph: Graph = {
            nodes: [{
                ...base,
                minimal: true,
                x: 100 + geom.xShift,
                y: 100 + geom.yShift,
                width: geom.width,
                height: geom.height,
            }],
            connections: [],
        }
        const actions: Array<{ type: string; nodeIds?: string[]; minimal?: boolean }> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={(a: unknown) => actions.push(a as { type: string })}
            />,
        )
        magerie.flushLayout()

        doubleClick("playback-image-brush-pill")
        flushAll()

        const toggle = actions.find(a => a.type === "setNodeMinimal")
        expect(toggle).toBeDefined()
        expect(toggle!.nodeIds).toEqual(["brush-pill"])
        // Starting state was minimal=true → canvas double-click should exit.
        expect(toggle!.minimal).toBe(false)
    })
})

