// PEN Phase 3 — the Brush node's PEN section (pressure response curve + tilt).
//
// Verifies the section collapses/expands, renders the BrushCurveEditor + tilt
// controls, and that those controls are wired to the right param keys
// (pressureCurve / tiltSize). The curve component itself is covered by
// brush-curve-editor.test.tsx; the brush size-calc for the 7th section is
// pinned by brush-section-collapse.test.tsx's height-match test.

import React, { useCallback, useRef } from "react"
import {
    describe, test, mountTestHarness, advanceFrames, click, elementExists, getRect, expect, flushAll, afterEach,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph, type NodeGraphAction } from "../src/node-graph"
import { _resetBrushRegenQueueForTests } from "../src/node-graph/testing"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

function Harness({ actionsRef }: { actionsRef: React.MutableRefObject<NodeGraphAction[]> }) {
    // Node near the top + a tall viewport so the PEN section (last section, with
    // a 150px curve editor) lands fully on-screen when expanded — injected
    // drags/clicks need the target inside the window.
    const initialGraph = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", x: 40, y: 40, id: "brush1", params: { uiMode: "advanced" } })],
        connections: [],
    }).current
    const handleAction = useCallback((a: NodeGraphAction) => { actionsRef.current.push(a) }, [actionsRef])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 820, height: 1300 }}>
                    <NodeGraph initialGraph={initialGraph} onAction={handleAction} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("brush PEN panel", () => {
    // Tilt-slider drags / curve edits route through stableOnChange, which
    // schedules auto-preview regens on the module-level queue. Drain it after
    // each test so pending jobs don't leak into brush-regen-queue.test.tsx.
    afterEach(() => _resetBrushRegenQueueForTests())

    test("PEN header exists; curve + tilt controls hidden by default", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)
        if (!elementExists("brush-section-pen-brush1")) throw new Error("PEN header missing")
        if (elementExists("brush-pressure-curve-brush1")) throw new Error("curve editor visible while PEN collapsed")
        if (elementExists("brush-slider-tilt-angle-brush1")) throw new Error("tilt Angle visible while PEN collapsed")
    })

    test("expanding PEN reveals the pressure curve + tilt controls", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)
        if (!click("brush-section-pen-brush1")) throw new Error("click on PEN header failed")
        advanceFrames(2)
        if (!elementExists("brush-pressure-curve-brush1")) throw new Error("pressure curve editor missing after expand")
        if (!elementExists("brush-pressure-curve-brush1-plot")) throw new Error("curve plot missing after expand")
        if (!elementExists("brush-slider-tilt-angle-brush1")) throw new Error("tilt Angle slider missing after expand")
        if (!elementExists("brush-slider-tilt-size-brush1")) throw new Error("tilt Size slider missing after expand")
        if (!elementExists("brush-slider-tilt-opacity-brush1")) throw new Error("tilt Opacity slider missing after expand")
        if (!elementExists("brush-slider-tilt-gradation-brush1")) throw new Error("tilt Gradation slider missing after expand")
    })

    test("dragging tilt Size fires a tiltSize paramChange", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<Harness actionsRef={{ current: actions }} />)
        advanceFrames(2)
        click("brush-section-pen-brush1")
        advanceFrames(2)

        actions.length = 0
        const r = getRect("brush-slider-tilt-size-brush1")
        magerie.injectDrag(r.x + r.width * 0.3, r.y + r.height / 2, r.x + r.width * 0.7, r.y + r.height / 2, { steps: 4 })
        flushAll()
        const tiltSizeChanges = actions.filter(a => a.type === "paramChange" && (a as any).paramKey === "tiltSize")
        expect(tiltSizeChanges.length).toBeGreaterThan(0)
    })

    test("clicking the curve plot fires a pressureCurve paramChange", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<Harness actionsRef={{ current: actions }} />)
        advanceFrames(2)
        click("brush-section-pen-brush1")
        advanceFrames(2)

        actions.length = 0
        const r = getRect("brush-pressure-curve-brush1-plot")
        magerie.injectClick(r.x + r.width * 0.5, r.y + r.height * 0.5)
        flushAll()
        const curveChanges = actions.filter(a => a.type === "paramChange" && (a as any).paramKey === "pressureCurve")
        expect(curveChanges.length).toBeGreaterThan(0)
    })
})
