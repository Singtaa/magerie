// Fit-to-content for text editor nodes (#312): Alt+F (Fit Node to Content)
// resizes javascript / plot / sl nodes so the whole source is visible.
// Covers the measureText binding, the pure sizing helper, and the NodeGraph
// bridge path (selection -> imageFitRatio -> one resizeNodes action, #757).

import React, { useCallback, useRef, useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, getElement, flushAll } from "./framework"
import { calculateCodeNodeFitSize, CODE_FIT_NODE_TYPES, calculateTextNodeFitSize, TEXT_FIT_NODE_TYPES } from "../src/node-graph/fitToContent"
import { computeFitRatioSize, computeRealSizeToggle, createGraphNode, calculateNodeMinSize, NodeGraph } from "../src/node-graph"
import { MAX_NODE_HEIGHT, type GraphNode } from "../src/node-graph/types"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import { SettingsProvider } from "../src/settings"
import { fitResize } from "./node-graph-utils"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

const MIN = { width: 100, height: 80 }

describe("fit-to-content - measureText binding", () => {
    test("measures single-line text with the engine", () => {
        const wide = magerie.measureText("mmmmmmmmmm", { fontSize: 14 })
        const narrow = magerie.measureText("mm", { fontSize: 14 })
        expect(wide !== null).toBe(true)
        expect(narrow !== null).toBe(true)
        expect(wide!.width).toBeGreaterThan(narrow!.width)
        expect(wide!.height).toBeGreaterThan(0)
    })

    test("monospace strings of equal length measure equal width", () => {
        // Cross-platform monospace stack: "Menlo" is macOS-only, so a bare "Menlo"
        // on Windows isn't found and DirectWrite substitutes proportional Segoe UI,
        // which breaks the equal-width assertion. The stack falls through Menlo
        // (macOS) -> Consolas (Windows) -> the generic keyword.
        const a = magerie.measureText("iiiiiiii", { fontFamily: "Menlo, Consolas, monospace", fontSize: 14 })
        const b = magerie.measureText("MMMMMMMM", { fontFamily: "Menlo, Consolas, monospace", fontSize: 14 })
        expect(Math.abs(a!.width - b!.width) < 0.5).toBe(true)
    })
})

describe("fit-to-content - sizing helper", () => {
    test("height tracks line count exactly (explicit 1.5x line height)", () => {
        const five = calculateCodeNodeFitSize("a\nb\nc\nd\ne", 14, MIN)
        const ten = calculateCodeNodeFitSize("a\nb\nc\nd\ne\nf\ng\nh\ni\nj", 14, MIN)
        expect(five !== null && ten !== null).toBe(true)
        expect(ten!.height - five!.height).toBe(Math.ceil(10 * 21) - Math.ceil(5 * 21))
    })

    test("width tracks the longest line", () => {
        const short = calculateCodeNodeFitSize("let a = 1", 14, MIN)
        const long = calculateCodeNodeFitSize("let a = 1\nconst somethingMuchLongerThanTheFirst = 12345", 14, MIN)
        expect(long!.width).toBeGreaterThan(short!.width)
    })

    test("respects the minimum size for tiny content", () => {
        const fitted = calculateCodeNodeFitSize("x", 14, { width: 320, height: 240 })
        expect(fitted!.width).toBeGreaterThanOrEqual(320)
        expect(fitted!.height).toBeGreaterThanOrEqual(240)
    })

    test("clamps pathological content at the max node size", () => {
        const code = Array.from({ length: 5000 }, (_v, i) => `line ${i}`).join("\n")
        const fitted = calculateCodeNodeFitSize(code, 14, MIN)
        expect(fitted!.height).toBe(MAX_NODE_HEIGHT)
    })

})

describe("fit-to-content - which nodes fit to code", () => {
    test("covers javascript, plot, and sl", () => {
        expect(CODE_FIT_NODE_TYPES.has("javascript")).toBe(true)
        expect(CODE_FIT_NODE_TYPES.has("plot")).toBe(true)
        expect(CODE_FIT_NODE_TYPES.has("sl")).toBe(true)
        expect(CODE_FIT_NODE_TYPES.has("glsl")).toBe(false)
        expect(CODE_FIT_NODE_TYPES.has("image")).toBe(false)
    })
})

describe("fit-to-content - text node sizing helper", () => {
    test("height tracks line count (same 1.5x line height as code nodes)", () => {
        const five = calculateTextNodeFitSize("a\nb\nc\nd\ne", 14, MIN)
        const ten = calculateTextNodeFitSize("a\nb\nc\nd\ne\nf\ng\nh\ni\nj", 14, MIN)
        expect(five !== null && ten !== null).toBe(true)
        expect(ten!.height - five!.height).toBe(Math.ceil(10 * 21) - Math.ceil(5 * 21))
    })

    test("width tracks the longest line (no gutter)", () => {
        const short = calculateTextNodeFitSize("hello", 14, MIN)
        const long = calculateTextNodeFitSize("hello\na much longer line than the first one", 14, MIN)
        expect(long!.width).toBeGreaterThan(short!.width)
    })

    test("text node fit is narrower than equivalent code node (no gutter)", () => {
        const text = "hello world"
        const textFit = calculateTextNodeFitSize(text, 14, MIN)
        const codeFit = calculateCodeNodeFitSize(text, 14, MIN)
        expect(textFit !== null && codeFit !== null).toBe(true)
        // Text node has no gutter so the width is strictly less.
        expect(textFit!.width).toBeLessThan(codeFit!.width)
    })

    test("clamps at max node height for pathological content", () => {
        const text = Array.from({ length: 5000 }, (_v, i) => `line ${i}`).join("\n")
        const fitted = calculateTextNodeFitSize(text, 14, MIN)
        expect(fitted!.height).toBe(MAX_NODE_HEIGHT)
    })

    test("covers text type, not code types", () => {
        expect(TEXT_FIT_NODE_TYPES.has("text")).toBe(true)
        expect(TEXT_FIT_NODE_TYPES.has("javascript")).toBe(false)
        expect(TEXT_FIT_NODE_TYPES.has("sl")).toBe(false)
    })
})

// NodeGraph integration: selection -> bridge.imageFitRatio -> resizeNode

const FIT_CODE = Array.from({ length: 30 }, (_v, i) => `let line${i} = ${i}`).join("\n")

interface HarnessHooks {
    bridge: () => GraphCommandBridge | null
    actions: NodeGraphAction[]
}

function FitHarness({ hooks, node }: { hooks: HarnessHooks; node: GraphNode }) {
    const [graph] = useState(() => ({ nodes: [node], connections: [] }))
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    hooks.bridge = () => bridgeRef.current
    const handleBridgeReady = useCallback((b: GraphCommandBridge | null) => {
        bridgeRef.current = b
    }, [])
    const handleAction = useCallback((action: NodeGraphAction) => {
        // Record only - deliberately NO application back into initialGraph.
        // The body-rect assertion below must hold from NodeGraph's own
        // local-first state update (regression: emit-only left the rendered
        // body at its old size until a manual handle drag).
        hooks.actions.push(action)
    }, [hooks])
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="fit-harness" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={graph}
                            onAction={handleAction}
                            onBridgeReady={handleBridgeReady}
                        />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("fit-to-content - NodeGraph bridge", () => {
    test("Fit Node to Content resizes a selected javascript node to its code", () => {
        const node = createGraphNode({ type: "javascript", x: 60, y: 60 })
        ;(node.params as Record<string, unknown>).code = FIT_CODE
        node.width = 320
        node.height = 200

        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        const bridge = hooks.bridge()
        expect(bridge !== null).toBe(true)

        bridge!.selectAll()

        // Reproduce the manual-resize precondition: during an interim drag,
        // handleNodeResize imperatively sets explicit width/height on the
        // `node-<id>` body element. With a flex:1 body those values stuck
        // (React never wrote sizes to that element), pinning the body and
        // outline against every later programmatic resize.
        const bodyEl = magerie.findElementByTestId(`node-${node.id}`) as unknown as {
            setWidth?: (w: number) => void
            setHeight?: (h: number) => void
        }
        bodyEl.setWidth?.(500)
        bodyEl.setHeight?.(400)

        bridge!.imageFitRatio()
        flushAll()

        const resize = fitResize(hooks.actions)
        expect(resize !== undefined).toBe(true)
        if (!resize) throw new Error("type guard")

        const expected = calculateCodeNodeFitSize(FIT_CODE, 14, calculateNodeMinSize("javascript"))
        expect(resize.width).toBe(expected!.width)
        expect(resize.height).toBe(expected!.height)
        // Top-left anchored: the first line stays where the user is reading.
        expect(resize.x).toBe(60)
        expect(resize.y).toBe(60)
        // 30 lines at 21px plus chrome comfortably exceeds the old 200.
        expect(resize.height).toBeGreaterThan(600)

        // The RENDERED node body must follow the round-tripped graph state
        // (regression: the action landed but the body view kept its old
        // size until a manual handle drag).
        const bodyRect = getElement(`node-${node.id}`).getScreenRect()
        expect(Math.round(bodyRect.height)).toBe(expected!.height)
        expect(Math.round(bodyRect.width)).toBe(expected!.width)
    })

    test("Shift+Alt+F (imageRealSize) also fits code nodes (muscle memory)", () => {
        const node = createGraphNode({ type: "javascript", x: 40, y: 40 })
        ;(node.params as Record<string, unknown>).code = FIT_CODE
        node.width = 320
        node.height = 200

        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        const bridge = hooks.bridge()
        bridge!.selectAll()
        bridge!.imageRealSize()
        flushAll()

        const resize = fitResize(hooks.actions)
        expect(resize !== undefined).toBe(true)
        if (!resize) throw new Error("type guard")
        const expected = calculateCodeNodeFitSize(FIT_CODE, 14, calculateNodeMinSize("javascript"))
        expect(resize.width).toBe(expected!.width)
        expect(resize.height).toBe(expected!.height)
        const bodyRect = getElement(`node-${node.id}`).getScreenRect()
        expect(Math.round(bodyRect.height)).toBe(expected!.height)
    })

    test("Alt+F fits a text node to its content", () => {
        const FIT_TEXT = Array.from({ length: 20 }, (_v, i) => `note line ${i + 1}`).join("\n")
        const node = createGraphNode({ type: "text", x: 60, y: 60 })
        ;(node.params as Record<string, unknown>).text = FIT_TEXT
        node.width = 280
        node.height = 240

        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        const bridge = hooks.bridge()
        bridge!.selectAll()
        bridge!.imageFitRatio()
        flushAll()

        const resize = fitResize(hooks.actions)
        expect(resize !== undefined).toBe(true)
        if (!resize) throw new Error("type guard")

        const expected = calculateTextNodeFitSize(FIT_TEXT, 14, calculateNodeMinSize("text"))
        expect(resize.width).toBe(expected!.width)
        expect(resize.height).toBe(expected!.height)
        // Top-left anchored.
        expect(resize.x).toBe(60)
        expect(resize.y).toBe(60)
        // 20 lines at 21px plus chrome exceeds the default 240 height.
        expect(resize.height).toBeGreaterThan(400)

        // Rendered body follows the local-first state update.
        const bodyRect = getElement(`node-${node.id}`).getScreenRect()
        expect(Math.round(bodyRect.height)).toBe(expected!.height)
        expect(Math.round(bodyRect.width)).toBe(expected!.width)
    })

    test("Shift+Alt+F also fits text nodes (muscle memory)", () => {
        const FIT_TEXT = Array.from({ length: 20 }, (_v, i) => `note line ${i + 1}`).join("\n")
        const node = createGraphNode({ type: "text", x: 40, y: 40 })
        ;(node.params as Record<string, unknown>).text = FIT_TEXT
        node.width = 280
        node.height = 240

        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        const bridge = hooks.bridge()
        bridge!.selectAll()
        bridge!.imageRealSize()
        flushAll()

        const resize = fitResize(hooks.actions)
        expect(resize !== undefined).toBe(true)
        if (!resize) throw new Error("type guard")
        const expected = calculateTextNodeFitSize(FIT_TEXT, 14, calculateNodeMinSize("text"))
        expect(resize.width).toBe(expected!.width)
        expect(resize.height).toBe(expected!.height)
    })
})

// Video nodes: Alt+F ratio / Alt+Shift+F real-size (#410)

function videoProxyNodeWith(params: Record<string, unknown>, w: number, h: number): GraphNode {
    const node = createGraphNode({ type: "videoProxy", x: 100, y: 100 })
    Object.assign(node.params as Record<string, unknown>, params)
    node.width = w
    node.height = h
    return node
}

const latestResize = (hooks: HarnessHooks) => fitResize([...hooks.actions].reverse())

describe("fit-to-content - video nodes", () => {
    test("Alt+F fits a Video Proxy node to its probed aspect (center-anchored)", () => {
        const node = videoProxyNodeWith({ sourcePath: "/tmp/v.mp4", width: 1280, height: 720, rotation: 0, duration: 2 }, 300, 300)
        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        hooks.bridge()!.selectAll()
        hooks.bridge()!.imageFitRatio()
        flushAll()

        const resize = latestResize(hooks)
        expect(resize !== undefined).toBe(true)
        if (!resize) throw new Error("type guard")
        const expected = computeFitRatioSize(300, 300, 1280, 720, "videoProxy")
        expect(resize.width).toBe(expected.width)
        expect(resize.height).toBe(expected.height)
        // Landscape source contained in a square: full width, shorter height.
        expect(resize.width).toBe(300)
        expect(resize.height).toBeLessThan(300)
        // Center-anchored: x/y shift by half the size delta.
        expect(resize.x).toBe(100 + (300 - expected.width) / 2)
        expect(resize.y).toBe(100 + (300 - expected.height) / 2)
    })

    test("Alt+F uses rotation-corrected dims (90deg swaps to a portrait fit)", () => {
        const node = videoProxyNodeWith({ sourcePath: "/tmp/v.mp4", width: 1280, height: 720, rotation: 90, duration: 2 }, 300, 300)
        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        hooks.bridge()!.selectAll()
        hooks.bridge()!.imageFitRatio()
        flushAll()

        const resize = latestResize(hooks)
        if (!resize) throw new Error("type guard")
        // Rotation 90 swaps to a 720x1280 (portrait) fit target.
        const expected = computeFitRatioSize(300, 300, 720, 1280, "videoProxy")
        expect(resize.width).toBe(expected.width)
        expect(resize.height).toBe(expected.height)
        expect(resize.height).toBeGreaterThan(resize.width)
    })

    test("Alt+Shift+F toggles a Video Proxy node between half and 1:1", () => {
        const node = videoProxyNodeWith({ sourcePath: "/tmp/v.mp4", width: 1280, height: 720, rotation: 0, duration: 2 }, 300, 300)
        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        hooks.bridge()!.selectAll()
        const min = calculateNodeMinSize("videoProxy")
        const bounds = {
            minWidth: min.width, minHeight: min.height,
            maxWidth: Number.POSITIVE_INFINITY, maxHeight: Number.POSITIVE_INFINITY,
        }

        hooks.bridge()!.imageRealSize()
        flushAll()
        const first = latestResize(hooks)
        if (!first) throw new Error("no first resize")
        const half = computeRealSizeToggle(300, 300, 1280, 720, bounds)
        expect(first.width).toBe(half.width)
        expect(first.height).toBe(half.height)

        // Repeat: from the half size it snaps to the true 1:1 texture size.
        hooks.bridge()!.imageRealSize()
        flushAll()
        const second = latestResize(hooks)
        if (!second) throw new Error("no second resize")
        expect(second.width).toBe(1280)
        expect(second.height).toBe(720)
    })

    test("Alt+Shift+F reaches the video's true intrinsic size for a small source", () => {
        // Regression (#410): a source smaller than the node's chrome min must
        // still reach its true 1:1 pixel size (the video node's larger min used
        // to clamp it away from intrinsic; real-size now uses a 1px floor for
        // every node type). 64x36 -> half 32x18 -> full 64x36.
        const node = videoProxyNodeWith({ sourcePath: "/tmp/v.mp4", width: 64, height: 36, rotation: 0, duration: 2 }, 300, 300)
        const hooks: HarnessHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FitHarness hooks={hooks} node={node} />)
        hooks.bridge()!.selectAll()
        hooks.bridge()!.imageRealSize()
        flushAll()
        hooks.bridge()!.imageRealSize()
        flushAll()
        const second = latestResize(hooks)
        if (!second) throw new Error("no resize")
        expect(second.width).toBe(64)
        expect(second.height).toBe(36)
    })
})
