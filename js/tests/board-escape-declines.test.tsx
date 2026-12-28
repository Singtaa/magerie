// The board's Escape (graph.cancel) declines when it cancelled nothing (the
// hotkeys review's 0a): a node's open popover, which the board keeps working
// beside, then gets the key and closes. Escape that has a taker on the
// board (Omni open) still closes it.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, elementExists, advanceFrames, click } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph } from "../src/node-graph"
import { releaseAllFlipbookSessions } from "../src/canvas"

interface Host { bridge: GraphCommandBridge | null }

function mount(): Host {
    const host: Host = { bridge: null }
    const graph: Graph = { nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 100, y: 100 })], connections: [] }
    magerie.setWindowSize(1200, 900)
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={(_a: NodeGraphAction) => {}}
            onBridgeReady={b => { host.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />,
    )
    flushAll()
    advanceFrames(2)
    return host
}

function key(k: string, code: string) {
    magerie.injectKey(k, code)
    flushAll()
    advanceFrames(2)
}

describe("the board's Escape declines when it cancels nothing", () => {
    beforeEach(() => { releaseAllFlipbookSessions() })

    test("Escape closes a Flipbook's settings popover", () => {
        const host = mount()
        host.bridge!.setSelection(["fb1"])
        flushAll()
        advanceFrames(1)
        click("flipbook-gear-fb1")
        flushAll()
        // The popover focuses itself a frame after mount.
        advanceFrames(3)
        expect(elementExists("flipbook-settings-fb1")).toBe(true)
        key("Escape", "Escape")
        expect(elementExists("flipbook-settings-fb1")).toBe(false)
    })

    test("with Omni open, the board's Escape closes it (control)", () => {
        mount()
        key("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)
        key("Escape", "Escape")
        expect(elementExists("omni-menu")).toBe(false)
    })
})
