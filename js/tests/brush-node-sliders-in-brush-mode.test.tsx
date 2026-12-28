// Brush node sliders should be draggable in brush/paint mode AND should
// drive the live preview update on every interim drag tick.
//
// Regression history:
//
// 1. The brush node wraps its body in `pointerEvents: "none"` while
//    isBrushMode is true so that pointer events on the preview canvas
//    bubble through to NodeGraph for painting. CSS-style inheritance
//    flowed that "none" down to every child — including the parameter
//    sliders — so dragging a slider in brush mode did nothing. Fixed by
//    setting `pointerEvents: "auto"` on the controls section.
//
// 2. After the sliders worked, the brush preview still didn't update
//    during a drag because NodeGraph.handleParamChange skips setNodes for
//    interim updates (a perf optimization), so BrushNode never re-rendered
//    and the auto-preview useEffect never fired. Fixed by driving the
//    auto-preview regen directly from stableOnChange, plus a display-
//    priority change to prefer the auto-preview over the frozen painted
//    texture when no stroke is in flight.
//
// This file pins both fixes against the Size range slider, which is the
// one the user originally reported broken.

import React, { useCallback, useRef, useState } from "react"
import { describe, test, mountTestHarness, advanceFrames, flushAll, drag, click, findText } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import {
    createGraphNode,
    type Graph,
    type NodeGraphAction,
    type ToolMode,
} from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

function createBrushGraph(): Graph {
    // Advanced view explicitly — the suite drives its Size/Opacity/Flow
    // sliders, which fresh (Simple-mode-default) nodes don't render.
    const brush = createGraphNode({ type: "brush", x: 200, y: 200, id: "brush1", params: { uiMode: "advanced" } })
    return { nodes: [brush], connections: [] }
}

interface HarnessProps {
    actionsRef: React.MutableRefObject<NodeGraphAction[]>
    toolModeRef: React.MutableRefObject<ToolMode>
}

function Harness({ actionsRef, toolModeRef }: HarnessProps) {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    toolModeRef.current = toolMode
    const initialGraph = useRef<Graph>(createBrushGraph()).current

    const handleAction = useCallback((action: NodeGraphAction) => {
        actionsRef.current.push(action)
    }, [actionsRef])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                {/* Viewport sized to fit the full brush node body (header + preview
                    + 3 range sliders + 5 collapsed-section headers + the expanded
                    rows that are drag-targeted). Section order is
                    STROKE → SHAPE → GRAIN → TAPER → RENDERING → WET MIX, so the
                    Taper sliders sit below 3 collapsed headers when expanded; the
                    height has the room for them. The brush node's outer body has
                    overflow: hidden, so a slider whose layout rect lands at or
                    below the viewport bottom edge doesn't receive injected
                    pointer events. */}
                <View testID="harness-root" style={{ width: 800, height: 1000 }}>
                    <Pressable testID="set-brush-mode" onPress={() => setToolMode("brush")}>
                        <View style={{ width: 1, height: 1 }} />
                    </Pressable>
                    <View style={{ flex: 1 }}>
                        <NodeGraph
                            initialGraph={initialGraph}
                            onAction={handleAction}
                            toolMode={toolMode}
                        />
                    </View>
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function enterBrushMode(toolModeRef: { current: ToolMode }): void {
    magerie.injectClickOnElement("set-brush-mode")
    flushAll()
    if (toolModeRef.current !== "brush") {
        throw new Error(`Failed to enter brush mode (toolMode=${toolModeRef.current})`)
    }
    advanceFrames(2)
}

describe("brush node sliders in brush mode", () => {
    test("Size slider drags fire sizeMin/sizeMax paramChange actions", () => {
        const actions: NodeGraphAction[] = []
        const actionsRef = { current: actions }
        const toolModeRef = { current: "select" as ToolMode }

        mountTestHarness(<Harness actionsRef={actionsRef} toolModeRef={toolModeRef} />)
        advanceFrames(2)
        enterBrushMode(toolModeRef)

        actions.length = 0
        const ok = drag("brush-slider-size-brush1", 60, 0)
        if (!ok) throw new Error("drag injection failed on brush-slider-size-brush1")

        const sizeChanges = actions.filter(a =>
            a.type === "paramChange" && (a.paramKey === "sizeMin" || a.paramKey === "sizeMax")
        )
        if (sizeChanges.length === 0) {
            throw new Error(
                `Expected sizeMin/sizeMax paramChange actions from dragging the Size slider in ` +
                `brush mode, got [${actions.map(a => a.type).join(", ") || "none"}].`
            )
        }
    })

    test("Spacing slider drags fire spacing paramChange actions", () => {
        const actions: NodeGraphAction[] = []
        const actionsRef = { current: actions }
        const toolModeRef = { current: "select" as ToolMode }

        mountTestHarness(<Harness actionsRef={actionsRef} toolModeRef={toolModeRef} />)
        advanceFrames(2)

        // STROKE section is collapsed by default — expand it before brush mode
        // so the Spacing slider is rendered and draggable.
        click("brush-section-stroke-brush1")
        advanceFrames(2)
        enterBrushMode(toolModeRef)

        actions.length = 0
        const ok = drag("brush-slider-spacing-brush1", 60, 0)
        if (!ok) throw new Error("drag injection failed on brush-slider-spacing-brush1")

        const spacingChanges = actions.filter(a =>
            a.type === "paramChange" && a.paramKey === "spacing"
        )
        if (spacingChanges.length === 0) {
            throw new Error(
                `Expected spacing paramChange actions from dragging the Spacing slider in ` +
                `brush mode, got [${actions.map(a => a.type).join(", ") || "none"}].`
            )
        }
    })

    test("Taper section renders taper sliders that fire paramChange actions", () => {
        const actions: NodeGraphAction[] = []
        const actionsRef = { current: actions }
        const toolModeRef = { current: "select" as ToolMode }

        mountTestHarness(<Harness actionsRef={actionsRef} toolModeRef={toolModeRef} />)
        advanceFrames(2)

        // TAPER section is collapsed by default — expand it so the sliders
        // render. Regression guard: the Brush node's sections are hardcoded
        // JSX, so a new schema `group` does NOT auto-appear here (the bug this
        // test was added for).
        click("brush-section-taper-brush1")
        advanceFrames(2)
        enterBrushMode(toolModeRef)

        if (!magerie.findElementByTestId("brush-slider-taper-size-brush1")) {
            throw new Error("Taper Size slider not rendered after expanding the Taper section")
        }

        actions.length = 0
        const ok = drag("brush-slider-taper-size-brush1", 60, 0)
        if (!ok) throw new Error("drag injection failed on brush-slider-taper-size-brush1")

        const taperChanges = actions.filter(a =>
            a.type === "paramChange" && a.paramKey === "taperSize"
        )
        if (taperChanges.length === 0) {
            throw new Error(
                `Expected taperSize paramChange actions from dragging the Taper Size slider in ` +
                `brush mode, got [${actions.map(a => a.type).join(", ") || "none"}].`
            )
        }
    })

    test("Flow slider renders below the Opacity slider and is draggable", () => {
        const actions: NodeGraphAction[] = []
        const actionsRef = { current: actions }
        const toolModeRef = { current: "select" as ToolMode }

        mountTestHarness(<Harness actionsRef={actionsRef} toolModeRef={toolModeRef} />)
        advanceFrames(2)
        enterBrushMode(toolModeRef)

        const flow = magerie.findElementByTestId("brush-slider-flow-brush1") as any
        const opacity = magerie.findElementByTestId("brush-slider-opacity-brush1") as any
        const flowRect = flow?.getScreenRect ? flow.getScreenRect() : null
        const opRect = opacity?.getScreenRect ? opacity.getScreenRect() : null
        if (!flowRect || !opRect) throw new Error("flow or opacity slider missing")
        if (flowRect.y <= opRect.y) {
            throw new Error(`Flow slider should sit below Opacity. flow.y=${flowRect.y}, opacity.y=${opRect.y}`)
        }

        actions.length = 0
        const ok = drag("brush-slider-flow-brush1", 60, 0)
        if (!ok) throw new Error("drag injection failed on brush-slider-flow-brush1")

        const flowChanges = actions.filter(a =>
            a.type === "paramChange" && a.paramKey === "flow"
        )
        if (flowChanges.length === 0) {
            throw new Error(
                `Expected flow paramChange actions from dragging Flow slider in ` +
                `brush mode, got [${actions.map(a => a.type).join(", ") || "none"}].`
            )
        }
    })

    test("Size slider drag regenerates the auto-preview live", () => {
        const actions: NodeGraphAction[] = []
        const actionsRef = { current: actions }
        const toolModeRef = { current: "select" as ToolMode }

        mountTestHarness(<Harness actionsRef={actionsRef} toolModeRef={toolModeRef} />)
        advanceFrames(2)
        enterBrushMode(toolModeRef)

        const readVersion = () => parseInt(
            findText("debug-brush-preview-version-brush1") || "0",
            10,
        )
        const beforeDrag = readVersion()

        const ok = drag("brush-slider-size-brush1", 60, 0)
        if (!ok) throw new Error("drag injection failed on brush-slider-size-brush1")
        // Flush the throttle's trailing-edge timer so any pending regen lands.
        advanceFrames(5)

        const afterDrag = readVersion()
        if (afterDrag <= beforeDrag) {
            throw new Error(
                `Auto-preview did not regenerate during Size slider drag in brush mode. ` +
                `Version before=${beforeDrag}, after=${afterDrag}.`
            )
        }
    })
})
