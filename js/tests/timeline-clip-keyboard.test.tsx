// A selected Timeline clip gives the keyboard back when the user moves on (#749).
//
// Field report (hero video plan, 6 Oct): a Timeline kept its selected clip,
// and with it Delete / F / the arrows, after the user had moved on. With the
// Video Exporter selected, Delete removed the Timeline's clip; F framed the
// clip instead of fitting the board. Clicking empty board, selecting another
// node and Escape all left the clip selected.
//
// Now the clip selection ends when the board selects a node that is not this
// Timeline or a Monitor it feeds, when the board deselects all, and on Escape.
// A press on a Monitor the Timeline feeds keeps it: that is where the clip's
// box is dragged.

import React from "react"
import { describe, test, expect, mountTestHarness, getElement, getRect, pressKey, pointerSequence, flushAll, settle } from "./framework"
import { NodeGraphWithProviders, selectNode, getNodeGraphDebugState } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"

const text = (id: string) => (getElement(id) as unknown as { getText(): string }).getText()
const selectedClip = () => text("timeline-debug-selected-vt1")
const clipCount = () => text("timeline-debug-clipcount-vt1")
const pxPerSec = () => parseFloat(text("timeline-debug-pxpersec-vt1"))
const exists = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

function graph(): Graph {
    // An unrelated node to move on to: the board's Delete may remove it
    // without touching the Timeline's managed wire.
    const other = createGraphNode({ type: "videoMonitor", id: "other", x: 60, y: 520 })
    const monitor = createGraphNode({ type: "videoMonitor", id: "mon", x: 960, y: 60 })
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
            other,
            monitor,
        ],
        connections: [
            { id: "mc1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1", managed: true },
            { id: "w-mon", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "mon", toPortId: "mon-in-video" },
        ],
    }
}

/** Mount, then select clip c1 by pressing it, the way a person does. */
async function mountWithClipSelected(): Promise<void> {
    magerie.setWindowSize(1400, 900)
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph()} />)
    await settle("exists('timeline-clip-c1') && exists('node-other') && exists('node-mon')", () => exists("timeline-clip-c1") && exists("node-other") && exists("node-mon"))
    const r = getRect("timeline-clip-c1")
    pointerSequence([
        { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
    ])
    flushAll()
    // Liveness for every claim below: the clip really is selected.
    expect(selectedClip()).toBe("c1")
}

describe("a selected Timeline clip gives the keyboard back (#749)", () => {
    test("selecting another node ends the clip selection; Delete then removes that node, not the clip", async () => {
        await mountWithClipSelected()
        expect(selectNode("other")).toBe(true)
        flushAll()
        expect(selectedClip()).toBe("none")

        pressKey("Delete", "Delete")
        // The press did reach the board (the selected node is gone)...
        await settle("!exists('node-other')", () => !exists("node-other"))
        // ...and the clip is untouched.
        expect(clipCount()).toBe("1")
    })

    test("a click on empty board ends the clip selection", async () => {
        await mountWithClipSelected()
        pointerSequence([
            { type: "down", x: 1200, y: 700 },
            { type: "up", x: 1200, y: 700 },
        ])
        flushAll()
        expect(selectedClip()).toBe("none")
    })

    test("Escape ends the clip selection", async () => {
        await mountWithClipSelected()
        pressKey("Escape", "Escape")
        flushAll()
        expect(selectedClip()).toBe("none")
    })

    // A wire drag is what the user is doing now: its Escape goes first.
    test("with a wire drag in flight, Escape cancels the drag and keeps the clip", async () => {
        await mountWithClipSelected()
        const p = getRect("port-other-other-in-video")
        const x = p.x + p.width / 2, y = p.y + p.height / 2
        pointerSequence([
            { type: "down", x, y },
            { type: "move", x: x + 40, y: y - 60 },
            { type: "move", x: x + 80, y: y - 120 },
        ])
        flushAll()
        // Liveness: the drag is up, and the port press left the clip selected.
        expect(getNodeGraphDebugState().dragType).toBe("connection")
        expect(selectedClip()).toBe("c1")
        pressKey("Escape", "Escape")
        flushAll()
        expect(getNodeGraphDebugState().dragType).toBe("idle")
        expect(selectedClip()).toBe("c1")
        pointerSequence([{ type: "up", x: x + 80, y: y - 120 }])
        flushAll()
        // With no drag, the next Escape drops the clip.
        pressKey("Escape", "Escape")
        flushAll()
        expect(selectedClip()).toBe("none")
    })

    test("selecting a Monitor the Timeline feeds keeps the clip, and Delete still removes the clip", async () => {
        await mountWithClipSelected()
        expect(selectNode("mon")).toBe(true)
        flushAll()
        expect(selectedClip()).toBe("c1")
        pressKey("Delete", "Delete")
        await settle("clipCount() === '0'", () => clipCount() === "0")
        expect(exists("node-mon")).toBe(true)
    })

    // Hero e2e run, 17 Oct: placing clips in the Monitor, F never framed it.
    test("with a Monitor it feeds selected, F frames the Monitor and leaves the Timeline's zoom alone", async () => {
        await mountWithClipSelected()
        expect(selectNode("mon")).toBe(true)
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["mon"])
        expect(selectedClip()).toBe("c1")
        const zoomBefore = pxPerSec()
        const board = getRect("node-graph")
        const centreOff = () => {
            const m = getRect("node-mon")
            return Math.hypot(m.x + m.width / 2 - (board.x + board.width / 2), m.y + m.height / 2 - (board.y + board.height / 2))
        }
        expect(centreOff()).toBeGreaterThan(200)

        pressKey("f", "KeyF")
        await settle("centreOff() < 20", () => centreOff() < 20)
        expect(pxPerSec()).toBe(zoomBefore)
        expect(selectedClip()).toBe("c1")
    })

    test("with the Timeline itself selected, F still frames the clip", async () => {
        await mountWithClipSelected()
        // An empty-lane press selects the node and drops the clip; pressing
        // the clip again keeps the node selected.
        const lane = getRect("timeline-lane-vt1-1")
        pointerSequence([
            { type: "down", x: lane.x + lane.width * 0.8, y: lane.y + lane.height / 2 },
            { type: "up", x: lane.x + lane.width * 0.8, y: lane.y + lane.height / 2 },
        ])
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["vt1"])
        const r = getRect("timeline-clip-c1")
        pointerSequence([
            { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
            { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        ])
        flushAll()
        expect(selectedClip()).toBe("c1")
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["vt1"])
        const zoomBefore = pxPerSec()
        const nodeBefore = getRect("node-vt1")

        pressKey("f", "KeyF")
        flushAll()
        // The Timeline took F: its ruler zoomed to the clip...
        expect(pxPerSec()).not.toBe(zoomBefore)
        // ...and the board's F, which would frame the node, did not run.
        await new Promise(r => setTimeout(r, 300))
        flushAll()
        const nodeAfter = getRect("node-vt1")
        expect([nodeAfter.x, nodeAfter.y, nodeAfter.width]).toEqual([nodeBefore.x, nodeBefore.y, nodeBefore.width])
    })
})
