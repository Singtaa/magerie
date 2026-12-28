// Video Timeline trim UX (timeline hardening round)
//
// Drives the drag-to-trim gestures at the pointer level: screen-constant edge
// hot zones (trim-start / trim-end vs move), the floating in/out readout while
// a trim is active, and the hover/selection edge handles. The pure clamp math
// is covered in video-timeline-ops.test; this file pins the GESTURE wiring.

import React from "react"
import { describe, test, expect, mountTestHarness, click, getRect, expectElement, elementExists, pointerSequence, hover, pressKey, auditLayout, getText, settle, primaryModifier } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

// track 0: one long clip with trim room on both edges; track 1: two clips.
function timelineParams(tracksOverride?: VideoTimelineParams["tracks"]): VideoTimelineParams {
    return {
        width: 1280, height: 720, fps: 30,
        tracks: tracksOverride ?? [
            { clips: [tclip("c1", 0, 5)] },
            { clips: [tclip("c2", 0, 2), tclip("c3", 6, 1)] },
        ],
    }
}

function makeGraph(tracksOverride?: VideoTimelineParams["tracks"]): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width: 500, height: 260,
            label: "Video Timeline",
            inputs: [
                { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                { id: "vt1-in-video-2", name: "Video 2", type: "video" },
            ],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: timelineParams(tracksOverride),
        }],
        connections: [],
    }
}

async function mountTimeline(tracksOverride?: VideoTimelineParams["tracks"], readyClipId = "c1", initialViewport?: { x: number; y: number; scale: number }): Promise<void> {
    magerie.setWindowSize(1400, 1200)
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={makeGraph(tracksOverride)} initialViewport={initialViewport} />
        </ContextMenuProvider>,
    )
    await settle("getRect(`timeline-clip-${readyClipId}`).width > 0", () => getRect(`timeline-clip-${readyClipId}`).width > 0)
}

const trimDebug = () => getText("timeline-debug-trimdrag-vt1")

// Sources-enabled mount (seeded PlaybackStore) for ops that need the resolved
// SOURCE duration (expand-to-full-source). c1 is trimmed (0..0.8s of a 2s
// source, sourceIn 0.5); c2 follows at 1s on the same lane.
async function mountTimelineWithSource(): Promise<void> {
    magerie.setWindowSize(1400, 1200)
    const desc = JSON.stringify({
        schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path: "/nope/expand-fake.mp4", guid: "gA" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    })
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map([["vp1", desc]]),
    }
    store.update(snap)
    const graph: Graph = {
        nodes: [
            {
                id: "vp1", type: "videoProxy", x: 60, y: 420, width: 200, height: 130, label: "Clip A",
                inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                params: {
                    sourcePath: "/nope/expand-fake.mp4", sourceGuid: "gA",
                    duration: 2, fps: 8, width: 64, height: 36, rotation: 0,
                    hasAudio: false, codec: "avc1",
                    proxyRef: "", proxyEnabled: false, proxyHeight: 540,
                },
            },
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260, label: "Video Timeline",
                inputs: [
                    { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                    { id: "vt1-in-video-2", name: "Video 2", type: "video" },
                ],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: {
                    width: 1280, height: 720, fps: 30,
                    tracks: [
                        { clips: [] },
                        { clips: [tclip("c1", 0, 0.8, { sourceIn: 0.5 }), tclip("c2", 1, 0.5)] },
                    ],
                } satisfies VideoTimelineParams,
            },
        ],
        connections: [{ id: "cx1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" }],
    }
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} playbackStore={store} />
        </ContextMenuProvider>,
    )
    await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
}

describe("Video Timeline trim gestures", () => {
    test("right-edge drag enters trim-end, shows the readout, and commits a shorter clip", async () => {
        await mountTimeline()
        const before = getRect("timeline-clip-c1")
        const cy = before.y + before.height / 2

        // Down 3px inside the right edge (inside the 8-screen-px hot zone),
        // then drag left ~1s. Split into two sequences so the mid-gesture
        // readout is assertable before the up commits.
        pointerSequence([
            { type: "down", x: before.x + before.width - 3, y: cy },
            { type: "move", x: before.x + before.width - 3 - 66, y: cy },
        ])
        expect(trimDebug()).toBe("trim-end:c1")
        // pointerEvents:"none" chip -> hit-test-based toBeVisible reads it as
        // occluded; size + text pin the render instead.
        expectElement("timeline-trim-readout-vt1").toHaveNonZeroSize()
        expect(getText("timeline-trim-readout-text-vt1").startsWith("Out")).toBe(true)

        pointerSequence([{ type: "up", x: before.x + before.width - 3 - 66, y: cy }])
        expect(trimDebug()).toBe("none")
        expect(elementExists("timeline-trim-readout-vt1")).toBe(false)
        const after = getRect("timeline-clip-c1")
        // ~66px shorter; left edge unmoved (end trim).
        expect(after.width).toBeLessThan(before.width - 40)
        expect(Math.abs(after.x - before.x)).toBeLessThan(2)
    })

    test("left-edge drag enters trim-start and moves the in point", async () => {
        await mountTimeline()
        const before = getRect("timeline-clip-c1")
        const cy = before.y + before.height / 2

        pointerSequence([
            { type: "down", x: before.x + 3, y: cy },
            { type: "move", x: before.x + 3 + 66, y: cy },
        ])
        expect(trimDebug()).toBe("trim-start:c1")
        expect(getText("timeline-trim-readout-text-vt1").startsWith("In")).toBe(true)
        pointerSequence([{ type: "up", x: before.x + 3 + 66, y: cy }])

        const after = getRect("timeline-clip-c1")
        // Left edge moved right; right edge (start + width) stayed put.
        expect(after.x).toBeGreaterThan(before.x + 40)
        expect(Math.abs((after.x + after.width) - (before.x + before.width))).toBeLessThan(2)
    })

    test("center drag stays a MOVE (hot zone does not swallow the clip body)", async () => {
        await mountTimeline()
        const before = getRect("timeline-clip-c1")
        const cy = before.y + before.height / 2
        const cx = before.x + before.width / 2

        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 30, y: cy },
        ])
        expect(trimDebug()).toBe("none")   // move, not a trim
        expect(elementExists("timeline-trim-readout-vt1")).toBe(false)
        pointerSequence([{ type: "up", x: cx + 30, y: cy }])

        const after = getRect("timeline-clip-c1")
        expect(after.x).toBeGreaterThan(before.x + 15)
        expect(Math.abs(after.width - before.width)).toBeLessThan(2)
    })

    test("edge handles show on hover, persist on selection, clear on deselect", async () => {
        await mountTimeline()
        expect(elementExists("timeline-clip-handle-l-c1")).toBe(false)

        hover("timeline-clip-c1")
        expect(elementExists("timeline-clip-handle-l-c1")).toBe(true)
        expect(elementExists("timeline-clip-handle-r-c1")).toBe(true)

        // Hover away: un-selected clip loses its handles.
        hover("timeline-ruler-vt1")
        expect(elementExists("timeline-clip-handle-l-c1")).toBe(false)

        // Selection keeps them without hover.
        click("timeline-clip-c1")
        hover("timeline-ruler-vt1")
        expect(elementExists("timeline-clip-handle-l-c1")).toBe(true)
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)

        // Empty-lane click deselects -> handles gone.
        const lane = getRect("timeline-lane-vt1-1")
        const emptyX = lane.x + lane.width * 0.55   // between c2 (ends 2s) and c3 (starts 6s)
        pointerSequence([
            { type: "down", x: emptyX, y: lane.y + lane.height / 2 },
            { type: "up", x: emptyX, y: lane.y + lane.height / 2 },
        ])
        expect(getText("timeline-debug-selected-vt1")).toBe("none")
        expect(elementExists("timeline-clip-handle-l-c1")).toBe(false)
    })

    test("F frames the selected clip; without a clip it falls through to the node Fit", async () => {
        await mountTimeline()
        // Select c3 (a 1s clip at 6..7s) and frame it: pxPerSec zooms to span
        // ~1.2s across the content width and the offset centers the clip.
        click("timeline-clip-c3")
        expect(getText("timeline-debug-selected-vt1")).toBe("c3")
        pressKey("f", "KeyF")
        const px = parseFloat(getText("timeline-debug-pxpersec-vt1"))
        const off = parseFloat(getText("timeline-debug-offset-vt1"))
        expect(px).toBeGreaterThan(300)          // ~contentWidth / 1.2s
        expect(off).toBeGreaterThan(5)           // scrolled to the clip...
        expect(off).toBeLessThan(6.5)            // ...with it centered in view
        // Deselect the clip (empty-lane click selects the NODE instead), then F
        // falls through to the board's Frame Selection -> whole-timeline Fit.
        // Lane 0 is empty in the framed view (c1 ends at 5s, off-screen now);
        // lane 1's middle would land back on the framed c3.
        const lane = getRect("timeline-lane-vt1-0")
        const emptyX = lane.x + lane.width * 0.55
        pointerSequence([
            { type: "down", x: emptyX, y: lane.y + lane.height / 2 },
            { type: "up", x: emptyX, y: lane.y + lane.height / 2 },
        ])
        expect(getText("timeline-debug-selected-vt1")).toBe("none")
        pressKey("f", "KeyF")
        await settle("parseFloat(getText('timeline-debug-offset-vt1')) === 0", () => parseFloat(getText("timeline-debug-offset-vt1")) === 0)
        expect(parseFloat(getText("timeline-debug-pxpersec-vt1"))).toBeLessThan(100)
    })

    test("Shift+Alt+F expands the selected clip to its full source, pushes followers, frames it", async () => {
        await mountTimelineWithSource()
        click("timeline-clip-c1")
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")
        pressKey("f", "KeyF", magerie.Modifier.Alt | magerie.Modifier.Shift)
        // Framed onto the expanded clip: pxPerSec ~ contentWidth / 2.4s (2s
        // clip + 10% padding each side); the offset clamps to 0.
        const px = parseFloat(getText("timeline-debug-pxpersec-vt1"))
        expect(px).toBeGreaterThan(150)
        expect(px).toBeLessThan(250)
        expect(parseFloat(getText("timeline-debug-offset-vt1"))).toBe(0)
        // c1 spans its full 2s source from its UNCHANGED start...
        await settle("Math.abs(getRect('timeline-clip-c1').width - 2 * px) < 6", () => Math.abs(getRect("timeline-clip-c1").width - 2 * px) < 6)
        const lanes = getRect("timeline-lanes-vt1")
        expect(Math.abs(getRect("timeline-clip-c1").x - lanes.x)).toBeLessThan(3)
        // ...and c2 (was at 1s) is pushed back to start where c1 now ends (2s).
        expect(Math.abs((getRect("timeline-clip-c2").x - lanes.x) - 2 * px)).toBeLessThan(6)
        // The untrim reset sourceIn to 0 (inspector info rows).
        click("timeline-inspector-badge-vt1")
        expect(getText("timeline-inspector-sourcein-vt1")).toBe("0:00")
        expect(getText("timeline-inspector-duration-vt1")).toBe("2.00s")
    })

    test("arrow keys nudge the selected clip: frame steps, Shift = 1s, clamped flush at neighbors", async () => {
        await mountTimeline()
        click("timeline-clip-c2")   // 0..2s on track 1; c3 starts at 6s
        expect(getText("timeline-debug-selected-vt1")).toBe("c2")
        const px = parseFloat(getText("timeline-debug-pxpersec-vt1"))
        const before = getRect("timeline-clip-c2")
        // Five coarse nudges request +5s but clamp flush against c3: start 4s.
        for (let i = 0; i < 5; i++) pressKey("ArrowRight", "ArrowRight", magerie.Modifier.Shift)
        const clamped = getRect("timeline-clip-c2")
        expect(Math.abs((clamped.x - before.x) - 4 * px)).toBeLessThan(4)
        // Three fine nudges left = 3 frames at 30fps = 0.1s.
        for (let i = 0; i < 3; i++) pressKey("ArrowLeft", "ArrowLeft")
        const fine = getRect("timeline-clip-c2")
        expect(Math.abs((clamped.x - fine.x) - (3 / 30) * px)).toBeLessThan(3)
        expect(Math.abs(fine.width - before.width)).toBeLessThan(2)   // nudge never resizes
    })

    test("Cmd+right-edge drag ripple-trims: followers move with the cut", async () => {
        await mountTimeline()
        const c2 = getRect("timeline-clip-c2")
        const c3 = getRect("timeline-clip-c3")
        const cy = c2.y + c2.height / 2
        const meta = primaryModifier()
        pointerSequence([
            { type: "down", x: c2.x + c2.width - 3, y: cy, modifiers: meta },
            { type: "move", x: c2.x + c2.width - 3 - 33, y: cy, modifiers: meta },
        ])
        expect(trimDebug()).toBe("ripple-end:c2")
        expect(getText("timeline-trim-readout-text-vt1").includes("ripple")).toBe(true)
        pointerSequence([{ type: "up", x: c2.x + c2.width - 3 - 33, y: cy, modifiers: meta }])
        const c2After = getRect("timeline-clip-c2")
        const c3After = getRect("timeline-clip-c3")
        expect(c2After.width).toBeLessThan(c2.width - 20)                      // trimmed ~0.5s
        expect(Math.abs((c3.x - c3After.x) - (c2.width - c2After.width))).toBeLessThan(3)  // c3 followed by the same delta
    })

    test("Alt+shared-edge drag rolls the boundary: lockstep retrim, ends fixed", async () => {
        // r1 (0..2s) and r2 (2..3s) abut on track 1.
        await mountTimeline([
            { clips: [] },
            { clips: [tclip("r1", 0, 2), tclip("r2", 2, 1)] },
        ], "r1")
        const r1 = getRect("timeline-clip-r1")
        const r2 = getRect("timeline-clip-r2")
        const cy = r2.y + r2.height / 2
        const alt = magerie.Modifier.Alt
        // Down just inside r2's LEFT edge (the shared boundary) with Alt held.
        pointerSequence([
            { type: "down", x: r2.x + 3, y: cy, modifiers: alt },
            { type: "move", x: r2.x + 3 + 33, y: cy, modifiers: alt },
        ])
        expect(trimDebug()).toBe("roll:r2")
        expect(getText("timeline-trim-readout-text-vt1").startsWith("Roll")).toBe(true)
        pointerSequence([{ type: "up", x: r2.x + 3 + 33, y: cy, modifiers: alt }])
        const r1After = getRect("timeline-clip-r1")
        const r2After = getRect("timeline-clip-r2")
        // Boundary moved right ~0.5s: r1 grew, r2 shrank + shifted; the OUTER
        // edges (r1 start, r2 end) stayed put.
        expect(r1After.width).toBeGreaterThan(r1.width + 20)
        expect(Math.abs(r1After.x - r1.x)).toBeLessThan(2)
        expect(Math.abs(r2After.x - (r1After.x + r1After.width))).toBeLessThan(4)   // still abutting
        expect(Math.abs((r2After.x + r2After.width) - (r2.x + r2.width))).toBeLessThan(3)
    })

    test("narrow clip keeps a grabbable move region (hot zone caps at a third)", async () => {
        await mountTimeline()
        // c3 is 1s wide (~66px): edge zones cap at w/3, so the center still moves.
        const before = getRect("timeline-clip-c3")
        const cy = before.y + before.height / 2
        const cx = before.x + before.width / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx - 30, y: cy },
        ])
        expect(trimDebug()).toBe("none")
        pointerSequence([{ type: "up", x: cx - 30, y: cy }])
        const after = getRect("timeline-clip-c3")
        expect(after.x).toBeLessThan(before.x - 15)
        expect(Math.abs(after.width - before.width)).toBeLessThan(2)
    })
})

// Hero prep, 5 Oct: on a board zoomed in past ~2.7x, pressing the middle of
// the visible trim handle MOVED the clip. The hot zone was EDGE_HOT_ZONE
// screen px converted to local px, which shrinks below the handle's own
// 6 local px as the board zooms in. Anything inside the drawn handle trims.
// Field, 5 Oct: the dragged clip's own end was a snap target, so a trim
// shorter than the 8 px snap radius snapped back and nothing changed.
describe("Video Timeline: a small trim sticks", () => {
    test("a right-edge trim 5 px in sticks (inside the 8 px snap radius)", async () => {
        await mountTimeline()
        const before = getRect("timeline-clip-c1")
        const cy = before.y + before.height / 2
        const x = before.x + before.width - 3
        pointerSequence([
            { type: "down", x, y: cy },
            { type: "move", x: x + 20, y: cy },
            { type: "move", x: x - 2, y: cy },
        ])
        expect(trimDebug()).toBe("trim-end:c1")
        pointerSequence([{ type: "up", x: x - 2, y: cy }])
        const after = getRect("timeline-clip-c1")
        // The edge follows the pointer, which ended 5 px inside the old edge.
        expect(Math.round(after.width)).toBe(Math.round(before.width - 5))
    })
})

describe("Video Timeline trim handles on a zoomed-in board", () => {
    test("a press anywhere on the visible right handle trims at zoom 2x", async () => {
        // Mount at board zoom 2 with no pan: the clip sits on screen (about
        // x 176..878 in the 1400 px window). Not a pinch then a wheel pan:
        // a pinch over the timeline zooms the TIMELINE, and a wheel zooms
        // the board on Windows instead of panning (the first version of this
        // test failed there for that reason alone).
        await mountTimeline(undefined, "c1", { x: 0, y: 0, scale: 2 })
        const c = getRect("timeline-clip-c1")
        pointerSequence([
            { type: "down", x: c.x + c.width / 2, y: c.y + c.height / 2 },
            { type: "up", x: c.x + c.width / 2, y: c.y + c.height / 2 },
        ])
        expect(elementExists("timeline-clip-handle-r-c1")).toBe(true)
        const h = getRect("timeline-clip-handle-r-c1")
        const clip = getRect("timeline-clip-c1")
        expect(Math.round(h.width)).toBe(12)   // liveness: the board really is zoomed (6 local px drawn wider)
        const x = h.x + 1, cy = h.y + h.height / 2   // the handle's inner side
        pointerSequence([
            { type: "down", x, y: cy },
            { type: "move", x: x - 60, y: cy },
        ])
        expect(trimDebug()).toBe("trim-end:c1")
        pointerSequence([{ type: "up", x: x - 60, y: cy }])
        const after = getRect("timeline-clip-c1")
        expect(Math.abs(after.x - clip.x)).toBeLessThan(2)          // left edge stayed: a trim, not a move
        expect(after.width).toBeLessThan(clip.width - 30)
    })
})
