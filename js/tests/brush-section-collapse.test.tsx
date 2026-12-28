// Brush node collapsible sections — STROKE / RENDERING / WET MIX / GRAIN
// headers toggle their content open/closed when clicked.

import React, { useCallback, useRef } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames, click, flushAll,
    elementExists, getRect,
} from "./framework"

/** Shift-click = the ADDITIVE toggle (plain click is accordion, #552 P3). */
function shiftClick(testId: string): boolean {
    const result = magerie.injectClickOnElement(testId, { shiftKey: true })
    flushAll()
    return result
}
import { View } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import {
    createGraphNode,
    calculateNodeMinSize,
    type Graph,
    type NodeGraphAction,
} from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

function createBrushGraph(): Graph {
    // This suite is about the ADVANCED view's collapsible sections; fresh
    // nodes default to Simple mode, so opt into Advanced explicitly.
    const brush = createGraphNode({ type: "brush", x: 200, y: 200, id: "brush1", params: { uiMode: "advanced" } })
    return { nodes: [brush], connections: [] }
}

function Harness({ actionsRef }: { actionsRef: React.MutableRefObject<NodeGraphAction[]> }) {
    const initialGraph = useRef<Graph>(createBrushGraph()).current
    const handleAction = useCallback((action: NodeGraphAction) => {
        actionsRef.current.push(action)
    }, [actionsRef])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 1000 }}>
                    <NodeGraph initialGraph={initialGraph} onAction={handleAction} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("brush node collapsible sections", () => {
    test("section content is collapsed by default on a fresh brush node", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        // Headers always exist
        if (!elementExists("brush-section-stroke-brush1")) throw new Error("STROKE header missing")
        if (!elementExists("brush-section-rendering-brush1")) throw new Error("RENDERING header missing")
        if (!elementExists("brush-section-wet-mix-brush1")) throw new Error("WET MIX header missing")
        if (!elementExists("brush-section-grain-brush1")) throw new Error("GRAIN header missing")

        // Content from each section is HIDDEN by default — newly-created brush
        // nodes start compact instead of as a tall wall of sliders.
        if (elementExists("brush-slider-spacing-brush1")) throw new Error("STROKE content visible on initial render (should be collapsed)")
        if (elementExists("brush-select-rendering-mode-brush1-toggle")) throw new Error("RENDERING content visible on initial render (should be collapsed)")
        if (elementExists("brush-slider-dilution-brush1")) throw new Error("WET MIX content visible on initial render (should be collapsed)")
        if (elementExists("brush-select-grain-mode-brush1-toggle")) throw new Error("GRAIN content visible on initial render (should be collapsed)")
    })

    test("clicking a section header reveals its content; clicking again hides it", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        // Sanity: STROKE content hidden before any click (collapsed by default)
        if (elementExists("brush-slider-spacing-brush1")) throw new Error("Spacing slider visible before expand (should be collapsed)")

        // Expand STROKE
        if (!click("brush-section-stroke-brush1")) throw new Error("click on STROKE header failed")
        advanceFrames(2)

        // STROKE content visible, other sections still collapsed
        if (!elementExists("brush-slider-spacing-brush1")) {
            throw new Error("STROKE slider missing after expand")
        }
        if (!elementExists("brush-slider-fall-off-brush1")) {
            throw new Error("Last STROKE slider missing after expand")
        }
        if (elementExists("brush-select-rendering-mode-brush1-toggle")) {
            throw new Error("RENDERING content visible when only STROKE was clicked")
        }

        // Collapse STROKE again
        if (!click("brush-section-stroke-brush1")) throw new Error("re-click on STROKE header failed")
        advanceFrames(2)

        if (elementExists("brush-slider-spacing-brush1")) {
            throw new Error("Spacing slider still visible after re-collapsing STROKE")
        }
    })

    test("expanding all four sections grows node height substantially", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        const collapsedHeight = getRect("node-brush1").height

        // Shift-click = additive multi-open (a plain click is accordion and
        // would fold the previously opened section, #552 P3).
        shiftClick("brush-section-stroke-brush1")
        shiftClick("brush-section-rendering-brush1")
        shiftClick("brush-section-wet-mix-brush1")
        shiftClick("brush-section-grain-brush1")
        advanceFrames(2)

        const expandedHeight = getRect("node-brush1").height

        // 14+ sliders + 3 selects revealed — node should grow by at least
        // 200px. Don't pin the exact delta — slider heights and section
        // margins can shift; the goal is to prove expand actually grows it.
        if (expandedHeight - collapsedHeight < 200) {
            throw new Error(
                `Expected node to grow by >=200px when all sections expanded. ` +
                `Collapsed=${collapsedHeight}, expanded=${expandedHeight}, delta=${expandedHeight - collapsedHeight}.`
            )
        }
    })

    test("calculateNodeMinSize matches actual collapsed rendered height (so AABB cursor-centering is correct on creation)", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        const renderedHeight = getRect("node-brush1").height
        const calcHeight = calculateNodeMinSize("brush").height

        // Tolerate a 4px slack — text line-height and font-metric rounding can
        // shift sub-pixel values across platforms. Anything larger means the
        // factory's height formula is out of sync with the actual layout, and
        // newly-created brush nodes will be vertically offset from the cursor
        // because OmniMenu uses node.height (= calcHeight) for AABB centering.
        const delta = Math.abs(renderedHeight - calcHeight)
        if (delta > 4) {
            throw new Error(
                `calculateNodeMinSize(brush).height=${calcHeight} does not match ` +
                `the rendered collapsed height=${renderedHeight} (delta=${delta}). ` +
                `Update the brush branch of calculateNodeMinSize() in nodeFactory.ts.`
            )
        }
    })

    test("SHAPE section header exists, collapsed by default, and expands to reveal rotation + count controls", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        // Header present, content hidden on a fresh node.
        if (!elementExists("brush-section-shape-brush1")) throw new Error("SHAPE header missing")
        if (elementExists("brush-slider-rotation-brush1")) throw new Error("SHAPE content visible on initial render (should be collapsed)")

        // Expand SHAPE → rotation + scatter + randomized + count sliders appear.
        if (!click("brush-section-shape-brush1")) throw new Error("click on SHAPE header failed")
        advanceFrames(2)

        if (!elementExists("brush-slider-rotation-brush1")) throw new Error("Rotation slider missing after expand")
        if (!elementExists("brush-slider-rotation-scatter-brush1")) throw new Error("Scatter slider missing after expand")
        if (!elementExists("brush-slider-rotation-randomized-brush1")) throw new Error("Randomized slider missing after expand")
        if (!elementExists("brush-slider-count-brush1")) throw new Error("Count slider missing after expand")
        if (!elementExists("brush-slider-roundness-brush1")) throw new Error("Roundness slider missing after expand")

        // Count Jitter is hidden until Count > 1.
        if (elementExists("brush-slider-count-jitter-brush1")) throw new Error("Count Jitter visible at count=1 (should be conditional on count>1)")

        // Collapse again hides the content.
        if (!click("brush-section-shape-brush1")) throw new Error("re-click on SHAPE header failed")
        advanceFrames(2)
        if (elementExists("brush-slider-rotation-brush1")) throw new Error("Rotation slider still visible after re-collapsing SHAPE")
    })

    // A click on a section header toggles the section and moves nothing. The
    // header lets pointer-down bubble on purpose (NodeSectionHeader: the body
    // must still be able to claim a real drag), so this pins that a click with
    // no movement does not turn into a move. It used to filter for "moveNode",
    // an action type that does not exist ("moveNodes"), so it could never fail
    // (HEALTH_REPORT 2026-09-30 H3).
    test("section headers do not start node drag when clicked", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<Harness actionsRef={{ current: actions }} />)
        advanceFrames(2)

        // Positive control: a real drag on the title moves the node, so the
        // action filter below is looking at the right type.
        expect(magerie.injectDragOnElement("node-title-brush1", 40, 30, { steps: 6 })).toBe(true)
        flushAll()
        advanceFrames(2)
        expect(actions.some(a => a.type === "moveNodes")).toBe(true)

        actions.length = 0
        const wasCollapsed = !elementExists("brush-slider-buildup-brush1")
        expect(click("brush-section-rendering-brush1")).toBe(true)
        advanceFrames(2)
        // Liveness: the click landed on the header (the section toggled).
        expect(!elementExists("brush-slider-buildup-brush1")).toBe(!wasCollapsed)

        const moves = actions.filter(a => a.type === "moveNodes" || a.type === "moveSelection")
        expect(moves.length).toBe(0)
    })
})
