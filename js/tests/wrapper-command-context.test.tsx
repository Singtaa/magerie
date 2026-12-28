// The test wrapper's command context carries the flags App passes (#1020).
//
// NodeGraphTestWrapper builds the AppCommandContext the board's keys run
// against. It left out two flags App.tsx sets, so a command they enable was
// dead in tests only:
//   - hasLassoSelection: Cmd+C / Cmd+X with the ants up over an UNSELECTED
//     node copy its pixels in the app; in the wrapper the key did nothing.
//   - hasAnyBrushPreset: B / E / S / K pick the paint tools in the app; in the
//     wrapper they were disabled, so a test passing onSetTool never saw them.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, elementExists, pointerSequence, primaryModifier, skip, missing } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { paintStroke } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge } from "../src/node-graph"
import { SettingsProvider } from "../src/settings"
import { getPixelClipboard, clearPixelClipboard } from "../src/lasso"

const NODE_ID = "img1"

let setTool: (tool: "brush" | "lasso") => void = () => {}
let bridge: GraphCommandBridge | null = null
let tools: string[] = []

function Board() {
    const [tool, setToolState] = useState<"brush" | "lasso">("brush")
    setTool = setToolState
    const [graph] = useState<Graph>(() => ({
        nodes: [createGraphNode({ type: "image", id: NODE_ID, x: 100, y: 100, width: 400, height: 400 })],
        connections: [],
    }))
    return (
        <SettingsProvider>
            <View testID="wrapper-root" style={{ width: 1200, height: 800 }}>
                <NodeGraphTestWrapper
                    initialGraph={graph}
                    onAction={() => {}}
                    initialViewport={{ x: 0, y: 0, scale: 1 }}
                    toolMode={tool === "brush" ? "brush" : "select"}
                    activeDesignTool={tool === "lasso" ? "lasso" : null}
                    onBridgeReady={b => { bridge = b }}
                    onSetTool={t => { tools.push(t) }}
                />
            </View>
        </SettingsProvider>
    )
}

function key(k: string, code: string, modifiers = 0) {
    magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(2)
}

describe("the test wrapper's command context matches App's (#1020)", () => {
    beforeEach(() => {
        bridge = null
        tools = []
        clearPixelClipboard()
        mountTestHarness(<Board />)
        flushAll()
        advanceFrames(3)
    })
    afterEach(() => clearPixelClipboard())

    test("Cmd+C with a lasso over an unselected node copies its pixels", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        // A stroke gives the node its paint session and some ink to copy.
        paintStroke(250, 300, 350, 300, { steps: 4 })
        advanceFrames(3)
        setTool("lasso")
        flushAll()
        advanceFrames(2)
        const ring: Array<[number, number]> = [[200, 200], [400, 200], [400, 400], [200, 400]]
        pointerSequence([{ type: "down", x: ring[0][0], y: ring[0][1] }], { flush: "none" })
        for (const [x, y] of ring.slice(1)) pointerSequence([{ type: "move", x, y }], { flush: "none" })
        pointerSequence([{ type: "up", x: ring[3][0], y: ring[3][1] }])
        advanceFrames(2)
        // Liveness: the ants are up, and the node itself is not selected, so
        // only the lasso flag can enable the copy.
        expect(elementExists("lasso-ants-dashed")).toBe(true)
        expect(bridge!.hasSelection()).toBe(false)
        expect(getPixelClipboard()).toBe(null)
        key("c", "KeyC", primaryModifier())
        const entry = getPixelClipboard()
        expect(entry !== null).toBe(true)
        expect(entry!.width > 0 && entry!.height > 0).toBe(true)
    })

    test("B picks the Brush through the wrapper's tool setters", () => {
        setTool("lasso")
        flushAll()
        advanceFrames(2)
        key("b", "KeyB")
        expect(tools).toEqual(["brush"])
    })
})
