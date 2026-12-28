// Regression: Port dots drift away from the node body when the node is
// dragged and a re-render happens mid-drag.
//
// Root cause: `getPortContainerPosition` adds the live drag offset
// (`dragOffsetRef.current.x/y`) to the returned port world position. The
// same function is used to compute `portX`/`portY` for the `<Port>` React
// elements at NodeGraph render time. Because `<Port>` *also* binds the drag
// offset SharedValue via `sharedTransform`, any mid-drag re-render produces
// a layout position with the offset baked in AND a sharedTransform that
// applies the offset again — drawing the port at base + 2·dragOffset. The
// node body is unaffected because `<Node>` uses the unmodified `node.x`.
//
// Reproduction: drag a node, then trigger a NodeGraph re-render via a
// parent-driven prop bump while the drag is still in progress, and assert
// that each port's screen position relative to the node body matches the
// pre-drag offset.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import {
    createGraphNode,
    type Graph,
    type NodeGraphAction,
    type GraphCommandBridge,
} from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

function createTestGraph(): Graph {
    const node1 = createGraphNode({ type: "noise", x: 200, y: 200, id: "node1" })
    return { nodes: [node1], connections: [] }
}

interface HarnessProps {
    bumpRef: React.MutableRefObject<(() => void) | null>
}

let renderCount = 0

function Harness({ bumpRef }: HarnessProps) {
    // topInset is a NodeGraph prop — bumping it forces NodeGraph to re-render
    // even though it's wrapped in React.memo.
    const [topInset, setTopInset] = useState(0)
    const initialGraph = useMemo(() => createTestGraph(), [])
    bumpRef.current = () => setTopInset((t) => t + 0.001)
    renderCount++

    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    const handleBridgeReady = useCallback((_b: GraphCommandBridge | null) => {}, [])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="root" style={{ width: 800, height: 600 }}>
                    <Text testID="bump-count">{topInset}</Text>
                    <View style={{ flex: 1 }}>
                        <NodeGraph
                            initialGraph={initialGraph}
                            onAction={handleAction}
                            onBridgeReady={handleBridgeReady}
                            topInset={topInset}
                        />
                    </View>
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("node drag — port alignment", () => {
    test("ports stay aligned with node body across a mid-drag re-render", () => {
        renderCount = 0
        const bumpRef: { current: (() => void) | null } = { current: null }
        mountTestHarness(<Harness bumpRef={bumpRef} />)
        advanceFrames(1)
        const initialRenderCount = renderCount

        const nodeEl = magerie.findElementByTestId("node-node1")
        if (!nodeEl) throw new Error("node-node1 not found")
        const nodeRectBefore = nodeEl.getScreenRect()

        // Capture the port-to-node offset before the drag — this is the
        // "correct" relationship that should be preserved during drag.
        // The noise node has a single output port `out-image`.
        const portTestId = "port-node1-node1-out-image"
        const portElBefore = magerie.findElementByTestId(portTestId)
        if (!portElBefore) throw new Error(`${portTestId} not found`)
        const portRectBefore = portElBefore.getScreenRect()
        const portCenterBefore = {
            x: portRectBefore.x + portRectBefore.width / 2,
            y: portRectBefore.y + portRectBefore.height / 2,
        }
        const baselineDx = portCenterBefore.x - (nodeRectBefore.x + nodeRectBefore.width / 2)
        const baselineDy = portCenterBefore.y - (nodeRectBefore.y + nodeRectBefore.height / 2)

        // Start a drag on the node header (avoid the parameter sliders).
        const startX = nodeRectBefore.x + nodeRectBefore.width / 2
        const startY = nodeRectBefore.y + 8
        const deltaX = 60
        const deltaY = 0
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "none" })
        // Advance time + flush between moves so React + the renderer
        // process each frame independently — closer to real user input
        // than batching all moves into one tick.
        for (let i = 1; i <= 5; i++) {
            const t = i / 5
            pointerSequence([{ type: "move", x: startX + deltaX * t, y: startY + deltaY * t }], { flush: "none" })
            magerie.advanceTime(16)
            flushAll()
        }

        // Force a re-render via parent state.
        bumpRef.current?.()
        flushAll()
        // Hold the cursor still for many frames to mimic the user's report.
        for (let i = 0; i < 120; i++) {
            magerie.advanceTime(16)
            flushAll()
        }
        const renderedDuringDrag = renderCount - initialRenderCount

        // After the re-render, sample the new positions while still holding
        // the pointer down.
        const nodeElAfter = magerie.findElementByTestId("node-node1")
        if (!nodeElAfter) throw new Error("node-node1 disappeared mid-drag")
        const nodeRectAfter = nodeElAfter.getScreenRect()
        const nodeCenterAfter = {
            x: nodeRectAfter.x + nodeRectAfter.width / 2,
            y: nodeRectAfter.y + nodeRectAfter.height / 2,
        }

        const portElAfter = magerie.findElementByTestId(portTestId)
        if (!portElAfter) throw new Error(`${portTestId} disappeared mid-drag`)
        const portRectAfter = portElAfter.getScreenRect()
        const portCenterAfter = {
            x: portRectAfter.x + portRectAfter.width / 2,
            y: portRectAfter.y + portRectAfter.height / 2,
        }

        const liveDx = portCenterAfter.x - nodeCenterAfter.x
        const liveDy = portCenterAfter.y - nodeCenterAfter.y

        // Release.
        pointerSequence([{ type: "up", x: startX + deltaX, y: startY + deltaY }])

        const driftX = liveDx - baselineDx
        const driftY = liveDy - baselineDy
        if (renderedDuringDrag < 1) {
            throw new Error(
                `Test setup failure: NodeGraph did not re-render during drag, ` +
                `so the regression path is not exercised. ` +
                `Initial render count: ${initialRenderCount}, current: ${renderCount}.`
            )
        }
        if (Math.abs(driftX) > 1 || Math.abs(driftY) > 1) {
            throw new Error(
                `Port drifted from node during drag. ` +
                `Baseline offset: (${baselineDx}, ${baselineDy}), ` +
                `live offset: (${liveDx}, ${liveDy}), ` +
                `drift: (${driftX}, ${driftY}). ` +
                `Node center before: (${nodeRectBefore.x + nodeRectBefore.width / 2}, ${nodeRectBefore.y + nodeRectBefore.height / 2}), ` +
                `after: (${nodeCenterAfter.x}, ${nodeCenterAfter.y}). ` +
                `Port center before: (${portCenterBefore.x}, ${portCenterBefore.y}), ` +
                `after: (${portCenterAfter.x}, ${portCenterAfter.y}).`
            )
        }
    })
})
