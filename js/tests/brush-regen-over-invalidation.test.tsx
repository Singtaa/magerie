// Brush regen over-invalidation (#311).
//
// When a paramChange lands on one brush node (e.g. `previewStroke` after
// a stroke commit), ONLY THAT NODE's auto-preview regen should enqueue.
// If BrushNode's regen effect fires due to unstable deps or reference
// churn on unrelated nodes, every brush in the document re-queues — the
// queue spreads N replays when 1 is all that changed.
//
// Test shape:
//   1. Mount two independent brush nodes (no shared shape source).
//   2. Let initial mount regens settle and drain.
//   3. Simulate what handlePaintStroke does: dispatch updateNodeParam
//      ("previewStroke") on brush1 — creates a new node.params object
//      for brush1 while preserving brush2's reference.
//   4. Assert: exactly brush1 is in the regen queue; brush2 is not.
//
// If the test fails, the error message names the suspect effect dep.

import React, { useMemo } from "react"
import {
    describeIf, test, mountTestHarness, flushAll,
} from "./framework"
import { installMockTimers, uninstallMockTimers } from "./framework/timers"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { hasBrushRegenPending } from "../src/node-graph/brush/brushRegenQueue"
import { _brushRegenQueueSizeForTests, _resetBrushRegenQueueForTests, _setBrushRegenSchedulerForTests } from "../src/node-graph/testing"

// BrushNode creates native preview sessions; both gpu and canvas are required.
const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas

function makeTwoBrushGraph(): Graph {
    const brush1 = createGraphNode({ type: "brush", id: "brush1", x: 100, y: 100 })
    const brush2 = createGraphNode({ type: "brush", id: "brush2", x: 500, y: 100 })
    return { nodes: [brush1, brush2], connections: [] }
}

function TwoBrushHarness({ onBridge }: { onBridge: (b: GraphCommandBridge) => void }) {
    const actionLog = useMemo(() => new ActionLog(), [])
    return (
        <View style={{ width: 1200, height: 900 }}>
            <NodeGraph
                initialGraph={makeTwoBrushGraph()}
                actionLog={actionLog}
                onBridgeReady={onBridge}
            />
        </View>
    )
}

describeIf(nativeReady, "Brush regen over-invalidation (#311)", () => {
    test("paramChange on brush1 enqueues exactly 1 regen — brush2 stays silent", () => {
        // Freeze queue draining — jobs accumulate so we can inspect them.
        const restore = _setBrushRegenSchedulerForTests(() => { /* no-op */ })
        // Freeze setTimeout so the 33ms throttle timers don't auto-fire.
        const timers = installMockTimers()
        let bridge: GraphCommandBridge | null = null

        try {
            mountTestHarness(<TwoBrushHarness onBridge={b => { bridge = b }} />)
            flushAll()

            // Both nodes schedule a 33ms throttle timer on mount to defer
            // their initial preview regen off the mount commit. Fire them.
            timers.fireAll()
            flushAll()

            // Drain state from initial mount regens (both nodes enqueued).
            // _resetBrushRegenQueueForTests clears the queue and resets the
            // drain-scheduled flag so fresh enqueues register cleanly.
            _resetBrushRegenQueueForTests()

            // Simulate what handlePaintStroke in index.tsx does when the
            // user finishes a stroke on brush1: dispatch paramChange
            // ("previewStroke", ...) for brush1. This creates a new
            // node.params reference for brush1 in nodes.map while
            // preserving brush2's reference unchanged.
            bridge!.updateNodeParam("brush1", "previewStroke", {
                points: [
                    { x: 20, y: 50, pressure: 0.8 },
                    { x: 180, y: 50, pressure: 0.8 },
                ],
                sizeRatio: 0.5,
                aspect: 1.0,
                opacity: 1.0,
            })
            flushAll()

            // Fire any 33ms throttle timers the regen effects scheduled
            // (scheduleAutoPreviewRegen defers when elapsed < 33ms).
            timers.fireAll()
            flushAll()

            const size = _brushRegenQueueSizeForTests()
            const brush1Pending = hasBrushRegenPending("brush1")
            const brush2Pending = hasBrushRegenPending("brush2")

            if (size !== 1 || !brush1Pending || brush2Pending) {
                throw new Error(
                    `Over-invalidation: expected only brush1 in regen queue. ` +
                    `size=${size} brush1=${brush1Pending} brush2=${brush2Pending}. ` +
                    `Suspect: BrushNode.tsx regen effect dep (node.params reference churn ` +
                    `for unrelated nodes, or scheduleAutoPreviewRegen callback instability).`
                )
            }
        } finally {
            restore()
            uninstallMockTimers()
        }
    })
})
