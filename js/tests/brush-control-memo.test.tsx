// The Brush node's control memo boundary (#546 H1.1).
//
// BrushSlider / BrushRangeSlider are memo()'d, and BrushNode's own comments
// claim that boundary is being protected - but all 45 control call sites used
// to pass fresh inline arrows (`onChange={(v, i) => stableOnChange("flow", v,
// i)}`), so every prop identity changed on every render and memo never held.
// One auto-preview regen - up to ~30/sec while dragging a slider - therefore
// reconciled the whole 34-control subtree, on top of the GPU work.
//
// This pins the fix: committing a param change re-renders the control whose
// value changed, not all of them. It is a PERF pin, so it asserts an order of
// magnitude rather than an exact count (mount work and unrelated re-renders
// legitimately move it around).
//
// Diagnosis: docs/archive/reviews/brush-preview-diagnosis-2026-08-08.md

import React, { useMemo, useRef } from "react"
import { describeIf, test, flushAll, mountTestHarness, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge } from "../src/node-graph"
import { _getBrushSliderRenderCountForTests } from "../src/node-graph/testing"
import { ActionLog } from "../src/actions"

const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas
const ID = "brush-memo"

function Harness({ onBridge }: { onBridge: (b: GraphCommandBridge | null) => void }) {
    const actionLog = useMemo(() => new ActionLog(), [])
    const graph = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", id: ID, x: 100, y: 100, params: { uiMode: "advanced" } })],
        connections: [],
    }).current
    return (
        <View style={{ width: 1000, height: 800 }}>
            <NodeGraph initialGraph={graph} actionLog={actionLog} onBridgeReady={onBridge} />
        </View>
    )
}

describeIf(nativeReady, "brush control memo boundary (#546)", () => {
    test("committing one param re-renders that control, not all 34", () => {
        let bridge: GraphCommandBridge | null = null
        mountTestHarness(<Harness onBridge={b => { if (b) bridge = b }} />)
        advanceFrames(3)

        // Sections ship COLLAPSED, and a collapsed section renders no
        // controls at all - with only the one ungrouped BrushSlider on screen
        // this test cannot tell a held memo boundary from a defeated one (the
        // first draft passed either way). Expand STROKE for its five sliders.
        const probe = _getBrushSliderRenderCountForTests()
        magerie.injectClickOnElement(`brush-section-stroke-${ID}`)
        flushAll()
        advanceFrames(2)
        const expanded = _getBrushSliderRenderCountForTests() - probe
        if (expanded < 3) {
            throw new Error(
                `Expanding STROKE rendered only ${expanded} sliders (it has five); the count ` +
                `below would be vacuous - with one control on screen a defeated memo boundary ` +
                `is indistinguishable from a held one.`,
            )
        }

        const COMMITS = 5
        const before = _getBrushSliderRenderCountForTests()
        for (let i = 0; i < COMMITS; i++) {
            // A real committed param change, the same shape a slider release
            // produces. Only `flow`'s control has a changed value; every other
            // visible slider must stay memoized.
            bridge!.updateNodeParam(ID, "flow", 0.3 + i * 0.1)
            flushAll()
            advanceFrames(2)
        }
        const renders = _getBrushSliderRenderCountForTests() - before

        // Measured: 5 renders with the boundary held (exactly the one changed
        // control per commit), 54 with it defeated. The ceiling sits between
        // them with headroom for legitimate re-render churn.
        const CEILING = COMMITS * 3
        if (renders > CEILING) {
            throw new Error(
                `${renders} BrushSlider renders across ${COMMITS} single-param commits ` +
                `(ceiling ${CEILING}). The memo() on BrushSlider is being defeated - check that ` +
                `every control call site in BrushNode passes a STABLE onChange identity ` +
                `(onChangeFor("<param>")), not an inline arrow. See ` +
                `docs/archive/reviews/brush-preview-diagnosis-2026-08-08.md H1.1.`,
            )
        }
    })
})
