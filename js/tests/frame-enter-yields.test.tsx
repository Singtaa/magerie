// Enter belongs to the selection's level: with a member or group selected, a
// selected Frame's or Flipbook's play Enter passes, so the group's Enter steps
// into it. With no member selected, play keeps the key.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, elementExists, advanceFrames, pointerSequence, getText } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getLivePathBounds, hideFrameContents } from "./node-graph-utils"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath, VectorGroup } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"
import { createDefaultFlipbookParams } from "../src/nodes"
import { releaseAllFlipbookSessions } from "../src/canvas"

// p2 slides 60 px over the second; it sits in g1 with p3.
const MOVING: FrameKeyframes = {
    tracks: { p2: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } },
    playhead: 0,
}

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, animationMode: "keyframes", keyframes: MOVING },
    }
}

function rect(id: string, x: number, y: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 40, y), a(x + 40, y + 40), a(x, y + 40)], closed: true, order,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }

/** Two frames at 10 fps: one virtual 100 ms step after play shows the second. */
function flipbook(): GraphNode {
    const params = { ...createDefaultFlipbookParams(), fps: 10, frames: [{ id: "fa", hold: 1 }, { id: "fb", hold: 1 }], activeFrame: 0 }
    return createGraphNode({ type: "flipbook", id: "fb1", x: 650, y: 100, params: params as any }) // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Whether the Flipbook is playing: its counter moves on a tick. */
function flipbookPlays(): boolean {
    const before = getText("flipbook-counter-fb1")
    advanceFrames(1, 100)
    return getText("flipbook-counter-fb1") !== before
}

interface Host { bridge: GraphCommandBridge | null }

function RoundTrip({ initial, host }: { initial: Graph; host: Host }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(extra: GraphNode[] = []): Host {
    const host: Host = { bridge: null }
    const graph: Graph = {
        nodes: [frame(), ...extra], connections: [],
        annotations: { strokes: [], paths: [rect("p1", 130, 140, 0), rect("p2", 230, 140, 0, "g1"), rect("p3", 290, 140, 1, "g1")], groups: [G1] },
    }
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<RoundTrip initial={graph} host={host} />)
    flushAll()
    advanceFrames(2)
    // Contents, left of a Frame this near the board's edge, would cover it.
    hideFrameContents()
    return host
}

function clickAt(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    advanceFrames(1)
}

function clickTitle(nodeId: string) {
    const t = magerie.findElementByTestId(`node-title-${nodeId}`)!.getScreenRect()
    clickAt(t.x + t.width / 2, t.y + t.height / 2)
}

function enter() {
    magerie.injectKey("Enter", "Enter")
    flushAll()
    advanceFrames(1)
}

/** Whether p2 moves within ~500 ms of wall time (the ticker reads the wall clock). */
async function p2Moves(): Promise<boolean> {
    const before = getLivePathBounds("p2")!
    for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 25))
        flushAll()
        const now = getLivePathBounds("p2")
        if (now && Math.abs(now.x - before.x) > 1) return true
    }
    return false
}

describe("Enter belongs to the selection's level", () => {
    beforeEach(() => { releaseAllFlipbookSessions() })

    test("a selected animated Frame with no member selected: Enter plays (control)", async () => {
        const host = mount()
        clickTitle("vf1")
        expect(host.bridge!.getSelectedNodeIds()).toEqual(["vf1"])
        enter()
        expect(await p2Moves()).toBe(true)
        enter()
    })

    test("Frame title clicked, then a group: Enter steps into the group, and the Frame does not play", async () => {
        const host = mount()
        clickTitle("vf1")
        clickAt(250, 160)
        expect(host.bridge!.getSelectedNodeIds()).toEqual(["vf1"])
        expect(elementExists("vector-path-selection-p2")).toBe(false)
        enter()
        expect(elementExists("vector-path-selection-p2")).toBe(true)
        expect(await p2Moves()).toBe(false)
    })

    test("a selected Flipbook with nothing else: Enter plays it (control)", () => {
        const host = mount([flipbook()])
        clickTitle("fb1")
        expect(host.bridge!.getSelectedNodeIds()).toEqual(["fb1"])
        enter()
        expect(flipbookPlays()).toBe(true)
        enter()
    })

    test("a Flipbook selected beside a Frame group: Enter steps into the group, and the Flipbook does not play", () => {
        const host = mount([flipbook()])
        clickTitle("fb1")
        clickAt(250, 160)
        const nodes = host.bridge!.getSelectedNodeIds()
        expect(elementExists("vector-path-selection-p2")).toBe(false)
        enter()
        expect({ nodes, steppedIn: elementExists("vector-path-selection-p2"), plays: flipbookPlays() }).toEqual({ nodes, steppedIn: true, plays: false })
    })
})
