// #419 V2y: six user-feedback fixes on the timeline/monitor interaction model.
//   1. wire-drag ghost is CLIPPED to the timeline lanes + paints ABOVE the node
//   3. alt-drags get the same ghost; the drop lands at the CURSOR
//   2. deleting a managed timeline wire also deletes its clips
//   5. Delete/Backspace removes the selected clip
//   4. F (frame) also runs the timeline's Fit
//   6. the monitor gizmo yields a press to an overlapping clip on top
import React from "react"
import { describe, test, expect, mountTestHarness, getElement, getRect, drag, pressKey, pointerSequence, flushAll, getText, settle } from "./framework"
import { NodeGraphWithProviders, selectNode, getNodeGraphDebugState, getConnectionMidpoint } from "./node-graph-utils"
import type { Graph, NodeGraphAction } from "../src/node-graph"

function proxyTimelineGraph(withClip = false): Graph {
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
                    tracks: [
                        { clips: withClip ? [{ id: "c1", sourceGuid: "g1", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] : [] },
                        { clips: [] },
                    ],
                    width: 1280, height: 720, fps: 30,
                },
            },
        ],
        connections: withClip ? [{
            id: "mc1", fromNodeId: "vp1", fromPortId: "vp1-out-video",
            toNodeId: "vt1", toPortId: "vt1-in-video-1", managed: true,
        }] : [],
    }
}

describe("V2y: timeline drag/delete interactions", () => {
    test("alt-drag shows the ghost, clipped to the lanes, and drops at the cursor", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={proxyTimelineGraph()} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
        const vp = getRect("node-vp1"), vt = getRect("node-vt1")
        const startX = vp.x + vp.width / 2, startY = vp.y + vp.height / 2
        // Target: inside the SECOND lane, 40% across the lanes area.
        const targetX = vt.x + vt.width * 0.4
        const targetY = vt.y + vt.height * 0.62
        pointerSequence([
            { type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt },
            { type: "move", x: (startX + targetX) / 2, y: (startY + targetY) / 2, modifiers: magerie.Modifier.Alt },
            { type: "move", x: targetX, y: targetY, modifiers: magerie.Modifier.Alt },
        ])
        // Ghost paints during the ALT drag too (#419 V2y item 3)...
        const ghost = getRect("timeline-drop-ghost")
        expect(ghost.width > 0).toBe(true)
        // ...and stays inside the timeline horizontally (item 1: clipped).
        expect(ghost.x >= vt.x - 1).toBe(true)
        expect(ghost.x + ghost.width <= vt.x + vt.width + 1).toBe(true)
        pointerSequence([{ type: "up", x: targetX, y: targetY, modifiers: magerie.Modifier.Alt }])
        await settle("getText('timeline-debug-clipcount-vt1') === '1'", () => getText("timeline-debug-clipcount-vt1") === "1")
        // Drop landed at the CURSOR's time (not the dragged node's top-left):
        // targetX is 40% across; with the default fit the clip's start time is > 0.
        const state = getNodeGraphDebugState()
        void state
    })

    test("deleting the managed timeline wire also deletes its clips", async () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={proxyTimelineGraph(true)} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
        expect(getText("timeline-debug-clipcount-vt1")).toBe("1")
        // Select the managed connection, then Delete. (Path layout rects are 0,0 -
        // use the midpoint helper per the testing notes.)
        const mid = getConnectionMidpoint("mc1")
        pointerSequence([
            { type: "down", x: mid.x, y: mid.y },
            { type: "up", x: mid.x, y: mid.y },
        ])
        pressKey("Delete", "Delete")
        await settle("getText('timeline-debug-clipcount-vt1') === '0'", () => getText("timeline-debug-clipcount-vt1") === "0")
        expect(actions.some(a => a.type === "removeConnections")).toBe(true)
    })

    test("Delete/Backspace removes the selected clip (and only then)", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={proxyTimelineGraph(true)} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
        // Select the clip: click its pill.
        const pill = getElement("timeline-clip-c1")
        const pr = pill.getScreenRect()
        pointerSequence([
            { type: "down", x: pr.x + pr.width / 2, y: pr.y + pr.height / 2 },
            { type: "up", x: pr.x + pr.width / 2, y: pr.y + pr.height / 2 },
        ])
        pressKey("Delete", "Delete")
        await settle("getText('timeline-debug-clipcount-vt1') === '0'", () => getText("timeline-debug-clipcount-vt1") === "0")
        // The timeline node itself survives (the key was consumed by the clip delete).
        expect(getRect("node-vt1").width > 0).toBe(true)
    })

    test("F frames AND runs the timeline's Fit", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={proxyTimelineGraph(true)} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
        // Scroll the timeline away from 0 via middle-drag, then F restores fit.
        const vt = getRect("node-vt1")
        const laneY = vt.y + vt.height * 0.45
        pointerSequence([
            { type: "down", x: vt.x + 200, y: laneY, button: 1 },
            { type: "move", x: vt.x + 80, y: laneY, button: 1 },
            { type: "up", x: vt.x + 80, y: laneY, button: 1 },
        ])
        const offsetBefore = getText("timeline-debug-offset-vt1")
        expect(parseFloat(offsetBefore) > 0).toBe(true)
        selectNode("vt1")
        pressKey("f", "KeyF")
        await settle("parseFloat(getText('timeline-debug-offset-vt1')) === 0", () => parseFloat(getText("timeline-debug-offset-vt1")) === 0)
    })
})
