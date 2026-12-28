// A selected node's own keys live in its node scope (hotkeys Phase 2 slice C):
// node:flipbook, node:videoTimeline (while a clip is selected) and
// node:vectorFrame. A node key ranks above the board's on the chord; a stub
// board key on each chord stands for the board's own.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getElement, getRect, pointerSequence, settle, skip, missing } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { scopesForTests } from "../src/keybindings/testing"
import { useShortcut } from "../src/keybindings"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph"

const boardCalls: string[] = []

/** Board keys on the node keys' chords: the scope below them. */
function BoardKeys() {
    const opts = { scope: "board" as const }
    useShortcut("N", () => { boardCalls.push("N") }, opts)
    useShortcut("Delete", () => { boardCalls.push("Delete") }, opts)
    return null
}

function mount(graph: Graph) {
    boardCalls.length = 0
    magerie.setWindowSize(1400, 900)
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            renderAround={ng => <>{ng}<BoardKeys /></>}
        />,
    )
    flushAll()
    advanceFrames(3)
}

function key(k: string, code: string) {
    magerie.injectKey(k, code)
    flushAll()
    advanceFrames(2)
}

function pressAt(x: number, y: number) {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    flushAll()
    advanceFrames(2)
}

/** Press a node's title strip, the way a person selects it. */
function selectNodeAt(id: string) {
    const r = magerie.findElementByTestId(`node-${id}`)!.getScreenRect()
    pressAt(r.x + 20, r.y + 20)
}

const text = (id: string) => (getElement(id) as unknown as { getText(): string }).getText()

describe("a selected Flipbook is node:flipbook", () => {
    test("selecting it pushes the scope, and N adds a frame over a board key on N", () => {
        if (!magerie.canvas) return skip(missing("canvas"))
        mount({ nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })], connections: [] })
        expect(scopesForTests()).not.toContain("node:flipbook")
        selectNodeAt("fb1")
        expect(scopesForTests()).toContain("node:flipbook")
        key("n", "KeyN")
        expect(text("flipbook-counter-fb1")).toBe("2/2")
        expect(boardCalls).toEqual([])
    })
})

describe("a selected Timeline clip is node:videoTimeline", () => {
    function timeline(): Graph {
        return {
            nodes: [
                {
                    id: "vp1", type: "videoProxy", x: 60, y: 60, width: 220, height: 160, label: "Proxy",
                    inputs: [{ id: "vp1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vp1-out-video", name: "Video", type: "video" as const }],
                    params: { sourcePath: "/tmp/clip.mp4", sourceGuid: "g1", duration: 2, width: 640, height: 360 },
                },
                {
                    id: "vt1", type: "videoTimeline", x: 400, y: 300, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
                    params: {
                        tracks: [{ clips: [{ id: "c1", sourceGuid: "g1", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }, { clips: [] }],
                        width: 1280, height: 720, fps: 30,
                    },
                },
            ],
            connections: [
                { id: "mc1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1", managed: true },
            ],
        }
    }

    test("selecting a clip pushes the scope, and Delete removes it over a board key on Delete", async () => {
        mount(timeline())
        const exists = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }
        await settle("exists('timeline-clip-c1')", () => exists("timeline-clip-c1"))
        expect(scopesForTests()).not.toContain("node:videoTimeline")
        const r = getRect("timeline-clip-c1")
        pressAt(r.x + r.width / 2, r.y + r.height / 2)
        expect(text("timeline-debug-selected-vt1")).toBe("c1")
        expect(scopesForTests()).toContain("node:videoTimeline")
        key("Delete", "Delete")
        expect(text("timeline-debug-clipcount-vt1")).toBe("0")
        expect(boardCalls).toEqual([])
    })
})

describe("a selected Frame is node:vectorFrame", () => {
    test("selecting it pushes the scope", () => {
        const vf: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 300, y: 150, width: 300, height: 200, label: "Frame",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            params: { width: 300, height: 200 },
        }
        mount({ nodes: [vf], connections: [] })
        expect(scopesForTests()).not.toContain("node:vectorFrame")
        selectNodeAt("vf1")
        expect(scopesForTests()).toContain("node:vectorFrame")
    })
})
