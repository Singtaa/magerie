// A Space tap plays every selected animation node, as its play key does
// (hotkeys decision 4): a Flipbook, a Frame, and a Video Timeline (every
// Monitor it feeds). Space held for a drag still pans and plays nothing.
// One Frame previews at a time, so two selected Frames play one.

import React from "react"
import {
    skip,
    describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames, pressKey, getText, settle, getRect,
    missing, primaryKeyFlag,
} from "./framework"
import { ContextMenuProvider } from "../src/components"
import { releaseAllFlipbookSessions } from "../src/canvas"
import { createGraphNode } from "../src/node-graph"
import { PlaybackStore } from "../src/pipeline"
import { getDefaultSettings, saveSettings } from "../src/settings"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { NodeGraphWithProviders, selectNode, getLivePathBounds, getNodeGraphDebugState } from "./node-graph-utils"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

function spaceTap() {
    magerie.injectKeyboardEvent("down", " ", "Space")
    flushAll()
    magerie.injectKeyboardEvent("up", " ", "Space")
    flushAll()
}

function flipbookCounterReaches(want: string): boolean {
    for (let i = 0; i < 20; i++) {
        advanceFrames(1, 50)
        if (getText("flipbook-counter-fb1") === want) return true
    }
    return false
}

describe("Space tap: Flipbook", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
    })

    function mountFlipbook() {
        const graph: Graph = { nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })], connections: [] }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        advanceFrames(3)
        expect(selectNode("fb1")).toBe(true)
        pressKey("n", "KeyN")
        advanceFrames(2)
        expect(getText("flipbook-counter-fb1")).toBe("2/2")
    }

    test("a tap plays the selected Flipbook, as Enter does", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountFlipbook()
        spaceTap()
        // Playing loops back to the first frame; a stopped Flipbook stays on 2/2.
        expect(flipbookCounterReaches("1/2")).toBe(true)
    })

    test("Space held for a drag pans the board and plays nothing", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountFlipbook()
        const before = getNodeGraphDebugState().viewport
        magerie.injectKeyboardEvent("down", " ", "Space")
        flushAll()
        magerie.injectPointerEvent("down", 100, 600)
        flushAll()
        magerie.injectPointerEvent("move", 180, 640)
        flushAll()
        magerie.injectPointerEvent("up", 180, 640)
        flushAll()
        magerie.injectKeyboardEvent("up", " ", "Space")
        flushAll()
        // Liveness: the drag panned.
        const after = getNodeGraphDebugState().viewport
        expect(after.x - before.x).toBe(80)
        expect(flipbookCounterReaches("1/2")).toBe(false)
    })
})

const TWO_KEYS = (member: string): FrameKeyframes => ({
    tracks: { [member]: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } },
    playhead: 0,
})

function frame(id: string, x: number, member: string): GraphNode {
    return {
        id, type: "vectorFrame", x, y: 100, width: 300, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 300, height: 300, clipContents: false, animationMode: "keyframes", keyframes: TWO_KEYS(member) },
    }
}

function memberRect(id: string, x: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return { id, anchors: [a(x, 150), a(x + 80, 150), a(x + 80, 230), a(x, 230)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId }
}

async function movedWithin(ids: string[], ms: number): Promise<Set<string>> {
    const before = new Map(ids.map((id) => [id, getLivePathBounds(id)!.x]))
    const moved = new Set<string>()
    for (let i = 0; i * 25 < ms; i++) {
        await new Promise(r => setTimeout(r, 25))
        flushAll()
        for (const id of ids) {
            const now = getLivePathBounds(id)
            if (now && Math.abs(now.x - before.get(id)!) > 1) moved.add(id)
        }
    }
    return moved
}

describe("Space tap: Frames", () => {
    test("two selected animated Frames: the tap plays one, since the board previews one Frame at a time", async () => {
        const graph: Graph = {
            nodes: [frame("vf1", 50, "m1"), frame("vf2", 450, "m2")],
            connections: [],
            annotations: { strokes: [], paths: [memberRect("m1", 100, "vf1"), memberRect("m2", 500, "vf2")] },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        expect(selectNode("vf2", primaryKeyFlag())).toBe(true)
        expect(getNodeGraphDebugState().selectedNodeIds.length).toBe(2)
        spaceTap()
        const moved = await movedWithin(["m1", "m2"], 500)
        expect(moved.size).toBe(1)
        spaceTap()
    })
})

function timelineGraph(): Graph {
    const params = {
        width: 1280, height: 720, fps: 30,
        tracks: [{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 5, sourceIn: 0, speed: 1 }] }],
    }
    return {
        nodes: [
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260, label: "Video Timeline",
                inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params,
            },
            {
                id: "vm1", type: "videoMonitor", x: 800, y: 60, width: 320, height: 180, label: "Monitor",
                inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
                outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
                params: { loop: false },
            },
        ],
        connections: [{ id: "c-vt-vm", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" }],
    }
}

describe("Space tap and Enter: Video Timeline", () => {
    test("on a selected Timeline they toggle play on the Monitor it feeds", async () => {
        const store = new PlaybackStore()
        magerie.setWindowSize(1400, 1000)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={timelineGraph()} playbackStore={store} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        let playing = false
        const calls: string[] = []
        store.registerVideoTransport("vm1", {
            seek: () => {},
            play: () => { calls.push("play"); playing = true },
            pause: () => { calls.push("pause"); playing = false },
            getStatus: () => ({ time: 0, duration: 5, playing }),
        })
        expect(selectNode("vt1")).toBe(true)
        spaceTap()
        expect(calls).toEqual(["play"])
        pressKey("Enter", "Enter")
        flushAll()
        expect(calls).toEqual(["play", "pause"])
    })
})
