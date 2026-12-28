// A focused text field on the board keeps its keys from the board's raw
// handlers, as it does from the shortcuts (the hotkeys review's K7): Tab
// while renaming must not open the Omni menu, and a space typed into a field
// (Windows delivers it as a key; the harness does on both) must not tap a
// selected Frame's play.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, advanceFrames, getText } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, getLivePathBounds } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

function frame(params: Record<string, unknown>): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...params },
    }
}

function memberRect(): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id: "m1", anchors: [a(150, 150), a(250, 150), a(250, 250), a(150, 250)], closed: true,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

const MOVING: FrameKeyframes = {
    tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } },
    playhead: 0,
}

function mount(params: Record<string, unknown> = {}) {
    const graph: Graph = { nodes: [frame(params)], connections: [], annotations: { strokes: [], paths: [memberRect()] } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={(_a: NodeGraphAction) => {}}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />,
    )
    flushAll()
}

function key(k: string, code: string) {
    magerie.injectKey(k, code)
    flushAll()
    advanceFrames(1)
}

/** F2 renames the selected node; the title field takes focus. */
function rename(): void {
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    key("F2", "F2")
    advanceFrames(2)
    expect(magerie.getFocusedTestId?.()).toBe("node-title-vf1")
}

/** Whether the Frame's member moves within ~500 ms of wall time (the
 *  playback ticker reads the wall clock). */
async function memberMoves(): Promise<boolean> {
    const before = getLivePathBounds("m1")!
    for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 25))
        flushAll()
        const now = getLivePathBounds("m1")
        if (now && Math.abs(now.x - before.x) > 1) return true
    }
    return false
}

describe("a board text field keeps its keys", () => {
    test("Tab on the board opens the Omni menu (control)", () => {
        mount()
        expect(magerie.getFocusedTestId?.()).toBe("node-graph")
        key("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("Tab while renaming a node does not open the Omni menu", () => {
        mount()
        rename()
        key("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(false)
        expect(magerie.getFocusedTestId?.()).toBe("node-title-vf1")
    })

    test("a Space tap on the board plays the selected animated Frame (control)", async () => {
        mount({ animationMode: "keyframes", keyframes: MOVING })
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        key(" ", "Space")
        expect(await memberMoves()).toBe(true)
        key(" ", "Space")
    })

    test("a space typed while renaming the Frame types, and does not play it", async () => {
        mount({ animationMode: "keyframes", keyframes: MOVING })
        rename()
        key(" ", "Space")
        // Liveness: the key reached the field.
        expect(getText("node-title-vf1").endsWith(" ")).toBe(true)
        expect(await memberMoves()).toBe(false)
    })
})
