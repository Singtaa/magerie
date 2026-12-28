// Video Timeline left-edge port LAYOUT (docs/signal-design.md).
//
// The bug this pins: the layout counted all nine declared inputs and
// centred that stack, while the render mounted only the three signal ones -
// so the signal dots were placed as slots 6..8 of a nine-tall stack and the
// last one hung below the node body.
//
// The assertions are geometric on purpose: every dot inside the body, centred
// as a group on the body's midline, evenly spaced. A port-count assertion
// alone would have passed while the dots were in the wrong place.

import React from "react"
import { describe, test, expect, mountTestHarness, getRect, elementExists, settle } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { videoTimelineHeight } from "../src/node-graph/videoNodeShared"
import { timelineLeftEdgePortIds } from "../src/video"
import type { Graph } from "../src/node-graph/types"
import type { TimelineTrack } from "../src/video"

const THREE_LANES: TimelineTrack[] = [{ clips: [] }, { clips: [] }, { clips: [] }]

function timelineGraph(withSignalWire: boolean): Graph {
    return {
        nodes: [
            {
                id: "cv1", type: "curve", x: 40, y: 600, label: "Animation Curve",
                inputs: [{ id: "cv1-in-time", name: "Time", type: "number" }],
                outputs: [
                    { id: "cv1-out-value", name: "Value", type: "number" },
                    { id: "cv1-out-signal", name: "Signal", type: "signal" },
                ],
            },
            {
                id: "vt1", type: "videoTimeline", x: 300, y: 80, width: 520, height: 260,
                label: "Video Timeline",
                inputs: [
                    { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                    { id: "vt1-in-video-2", name: "Video 2", type: "video" },
                    { id: "vt1-in-signal-1", name: "Signal 1", type: "signal" },
                    { id: "vt1-in-signal-2", name: "Signal 2", type: "signal" },
                    { id: "vt1-in-signal-3", name: "Signal 3", type: "signal" },
                ],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: { width: 1280, height: 720, fps: 30, tracks: THREE_LANES } as unknown as Record<string, unknown>,
            },
        ],
        connections: withSignalWire
            ? [{ id: "k1", fromNodeId: "cv1", fromPortId: "cv1-out-signal", toNodeId: "vt1", toPortId: "vt1-in-signal-1" }]
            : [],
    }
}

describe("timeline left-edge port list", () => {
    const inputs = [
        { id: "vt1-in-video-1" }, { id: "vt1-in-video-2" },
        { id: "vt1-in-signal-1" }, { id: "vt1-in-signal-2" }, { id: "vt1-in-signal-3" },
    ]

    test("nothing wired: no video dots, exactly ONE free signal slot", () => {
        expect(timelineLeftEdgePortIds("vt1", inputs, [])).toEqual(["vt1-in-signal-1"])
    })

    test("connected video ports come first, then connected signals, then one free slot", () => {
        const conns = [
            { toNodeId: "vt1", toPortId: "vt1-in-video-2" },
            { toNodeId: "vt1", toPortId: "vt1-in-signal-1" },
        ]
        expect(timelineLeftEdgePortIds("vt1", inputs, conns)).toEqual([
            "vt1-in-video-2", "vt1-in-signal-1", "vt1-in-signal-2",
        ])
    })

    test("every signal port wired: no phantom free slot", () => {
        const conns = ["vt1-in-signal-1", "vt1-in-signal-2", "vt1-in-signal-3"]
            .map(toPortId => ({ toNodeId: "vt1", toPortId }))
        expect(timelineLeftEdgePortIds("vt1", inputs, conns)).toEqual([
            "vt1-in-signal-1", "vt1-in-signal-2", "vt1-in-signal-3",
        ])
    })

    test("wires to hidden nodes: no video dot, and a signal port so wired is not offered as the free one", () => {
        const conns = [
            { toNodeId: "vt1", toPortId: "vt1-in-video-1" },
            { toNodeId: "vt1", toPortId: "vt1-in-video-2" },
            { toNodeId: "vt1", toPortId: "vt1-in-signal-1" },
        ]
        expect(timelineLeftEdgePortIds("vt1", inputs, conns, [conns[1]])).toEqual([
            "vt1-in-video-2", "vt1-in-signal-1", "vt1-in-signal-2",
        ])
    })

    test("another node's connections are ignored", () => {
        const conns = [{ toNodeId: "other", toPortId: "other-in-signal-1" }]
        expect(timelineLeftEdgePortIds("vt1", inputs, conns)).toEqual(["vt1-in-signal-1"])
    })
})

describe("timeline left-edge ports: on-screen geometry", () => {
    /** Rect of a rendered port dot, or null. */
    const portRect = (portId: string) => {
        const id = `port-vt1-${portId}`
        return elementExists(id) ? getRect(id) : null
    }

    async function mount(withSignalWire: boolean) {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<NodeGraphWithProviders initialGraph={timelineGraph(withSignalWire)} />)
        // Hover reveals the free slot on an auto-hide node; select the node
        // instead, which is sticky and does the same.
        await settle("elementExists('node-vt1')", () => elementExists("node-vt1"), { budgetMs: 8000 })
    }

    test("a wired signal dot sits INSIDE the node body and on its centre line", async () => {
        await mount(true)
        await settle("portRect('vt1-in-signal-1') !== null", () => portRect("vt1-in-signal-1") !== null, { budgetMs: 8000 })

        const body = getRect("node-vt1")
        const dot = portRect("vt1-in-signal-1")!
        const dotMid = dot.y + dot.height / 2

        // The whole point of the bug report: the dot must be within the body's
        // vertical extent, not hanging off the bottom.
        expect(dotMid > body.y).toBe(true)
        expect(dotMid < body.y + body.height).toBe(true)

        // One connected signal port and no connected video ports, so the stack
        // is [in-signal-1, in-signal-2]: two dots, centred as a pair.
        const second = portRect("vt1-in-signal-2")
        expect(second !== null).toBe(true)
        const bodyMid = body.y + videoTimelineHeight(THREE_LANES) / 2
        const pairMid = (dotMid + (second!.y + second!.height / 2)) / 2
        expect(Math.abs(pairMid - bodyMid) <= 2).toBe(true)

        // Evenly spaced, and NOT stacked on top of each other.
        const gap = (second!.y + second!.height / 2) - dotMid
        expect(gap > 8).toBe(true)

        // The third signal port is not placed at all while the second is free -
        // one invitation, not three.
        expect(portRect("vt1-in-signal-3")).toBe(null)
        // Unconnected video inputs are never placed (#410 round 7).
        expect(portRect("vt1-in-video-1")).toBe(null)
    })

    test("the output dot stays on the body centre line (the control)", async () => {
        await mount(true)
        await settle("portRect('vt1-out-video') !== null", () => portRect("vt1-out-video") !== null, { budgetMs: 8000 })
        const body = getRect("node-vt1")
        const out = portRect("vt1-out-video")!
        const bodyMid = body.y + videoTimelineHeight(THREE_LANES) / 2
        expect(Math.abs((out.y + out.height / 2) - bodyMid) <= 2).toBe(true)
    })
})
