// The board's own keys are board bindings (hotkeys Phase 2 slice F2): Tab and
// Shift+Tab open Omni, Right / Left glide with nothing selected. They walk
// with every other key by scope, so they rank above any app key on the
// chord; before, they were raw handlers on the board element, which every
// callback ran ahead of. A stub app-scope key on each chord stands for them.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useShortcut } from "../src/keybindings"
import type { GraphCommandBridge, Graph, GraphNode } from "../src/node-graph"

const stubCalls: string[] = []

function StubKeys() {
    const opts = { scope: "app" as const }
    useShortcut("Tab", () => { stubCalls.push("Tab") }, opts)
    useShortcut("Shift+Tab", () => { stubCalls.push("Shift+Tab") }, opts)
    useShortcut("Right", () => { stubCalls.push("Right") }, opts)
    return null
}

function frame(id: string, x: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y: 100, width: 300, height: 200, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: 300, height: 200 },
    }
}

function mount(): { bridge: GraphCommandBridge | null } {
    stubCalls.length = 0
    const host: { bridge: GraphCommandBridge | null } = { bridge: null }
    const graph: Graph = { nodes: [frame("a", 100), frame("b", 700)], connections: [] }
    magerie.setWindowSize(1200, 900)
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onBridgeReady={b => { host.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            renderAround={ng => <>{ng}<StubKeys /></>}
        />,
    )
    flushAll()
    advanceFrames(2)
    magerie.setFocusByTestId("node-graph")
    flushAll()
    return host
}

function key(k: string, code: string, modifiers = 0) {
    magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(2)
}

describe("the board's own keys are board bindings", () => {
    test("Tab opens Omni over an app key on Tab", () => {
        mount()
        key("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)
        expect(stubCalls).toEqual([])
    })

    test("Shift+Tab opens Omni over an app key on Shift+Tab", () => {
        mount()
        key("Tab", "Tab", magerie.Modifier.Shift)
        expect(elementExists("omni-menu")).toBe(true)
        expect(stubCalls).toEqual([])
    })

    test("Right glides with nothing selected; with a selection it passes the key on", () => {
        const host = mount()
        key("ArrowRight", "ArrowRight")
        expect(stubCalls).toEqual([])
        // Liveness: the same chord reaches the stub once the glide stands down.
        host.bridge!.setSelection(["a"])
        flushAll()
        magerie.setFocusByTestId("node-graph")
        flushAll()
        key("ArrowRight", "ArrowRight")
        expect(stubCalls).toEqual(["Right"])
    })
})
