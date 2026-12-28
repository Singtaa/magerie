// Keys on other keyboard layouts (the hotkeys review's K8 and K9). A letter
// key on a non-Latin layout finds the binding of the letter its code names,
// and the number row goes by its code on every layout, so the board's keys
// work wherever a person's keyboard prints something else.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph, GraphNode } from "../src/node-graph"

const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

function frame(id: string, x: number, y: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: 400, height: 300, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

interface Host { graph: Graph; bridge: GraphCommandBridge | null }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current.graph = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.current.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}
function mount(initial: Graph): GraphCommandBridge {
    const host: { current: Host } = { current: { graph: initial, bridge: null } }
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<RoundTrip initial={initial} host={host} />)
    flushAll()
    advanceFrames(2)
    return host.current.bridge!
}
function key(k: string, code: string, modifiers = 0) {
    magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(1)
}

const twoFrames = (): Graph => ({ nodes: [frame("vf1", 100, 100), frame("vf2", 700, 100)], connections: [] })
/** Slot 1 holds vf1, and nothing is selected. */
function slotOneHoldsFrame(bridge: GraphCommandBridge) {
    bridge.setSelection(["vf1"])
    flushAll()
    bridge.assignActionBarSlot(0)
    bridge.setSelection([])
    flushAll()
    advanceFrames(1)
}

describe("key layouts: the number row goes by its code", () => {
    test("US: the 1 key recalls slot 1", () => {
        const bridge = mount(twoFrames())
        slotOneHoldsFrame(bridge)
        key("1", "Digit1")
        expect(bridge.getSelectedNodeIds()).toEqual(["vf1"])
    })
    test("AZERTY: the unshifted 1 key, which types &, recalls slot 1", () => {
        const bridge = mount(twoFrames())
        slotOneHoldsFrame(bridge)
        key("&", "Digit1")
        expect(bridge.getSelectedNodeIds()).toEqual(["vf1"])
    })
    test("AZERTY: Shift and the 1 key adds to slot 1, as on a US keyboard", () => {
        const bridge = mount(twoFrames())
        slotOneHoldsFrame(bridge)
        bridge.setSelection(["vf2"])
        flushAll()
        key("1", "Digit1", SHIFT)
        bridge.setSelection([])
        flushAll()
        key("&", "Digit1")
        expect(bridge.getSelectedNodeIds().slice().sort()).toEqual(["vf1", "vf2"])
    })
})

describe("key layouts: a letter key on a non-Latin layout", () => {
    function fitMoves(k: string) {
        const bridge = mount({ nodes: [frame("vf1", 2000, 2000)], connections: [] })
        const v0 = bridge.getViewport()
        key(k, "KeyF")
        advanceFrames(30)
        const v1 = bridge.getViewport()
        return v1.x !== v0.x || v1.y !== v0.y || v1.scale !== v0.scale
    }
    test("US: F zooms to fit", () => { expect(fitMoves("f")).toBe(true) })
    test("Cyrillic: the F key, which types а, zooms to fit", () => { expect(fitMoves("а")).toBe(true) })
    test("Cyrillic: Cmd and the A key, which types ф, selects all", () => {
        const bridge = mount(twoFrames())
        key("ф", "KeyA", CMD)
        expect(bridge.getSelectedNodeIds().slice().sort()).toEqual(["vf1", "vf2"])
    })
})
