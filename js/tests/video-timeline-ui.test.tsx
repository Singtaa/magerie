// Video Timeline UI (#410)
//
// Drives the VideoTimelineNode board component: lanes + clips render, selection,
// right-click clip/lane menus (Split/Delete/Add Track/Snap), clip drag-move,
// zoom, and playhead. Clips render from params.tracks (independent of connected
// sources), so these tests need no upstream wiring.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, click, drag, rightClick, scroll, getElement, getRect, expectElement, elementExists, auditLayout, flushAll, getText, settle, wallSleep, pointerSequence } from "./framework"
import { actionLog, nativeWheel, canSendNativeWheel } from "./test-helpers"
import { isWindowsPlatform } from "../src/utils"
import { ContextMenuProvider } from "../src/components"
import { PlaybackStore } from "../src/pipeline"
import { NodeGraphWithProviders, connectPorts, dragPortTo } from "./node-graph-utils"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"
import { detachAudio, findClip } from "../src/video"
import { computeTimelineLaneLayout, resolveVideoDropSource, TIMELINE_CHROME } from "../src/node-graph/videoNodeShared"

const LANE_H = TIMELINE_CHROME.laneHeight

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

// track 0: one long clip (so a ruler-center playhead lands inside it for Split);
// track 1: two clips with room for a drag-move.
function timelineParams(): VideoTimelineParams {
    return {
        width: 1280, height: 720, fps: 30,
        tracks: [
            { clips: [tclip("c1", 0, 5)] },
            { clips: [tclip("c2", 0, 2), tclip("c3", 6, 1)] },
        ],
    }
}

function makeGraph(width = 500, height = 260): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width, height,
            label: "Video Timeline",
            inputs: [
                { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                { id: "vt1-in-video-2", name: "Video 2", type: "video" },
                { id: "vt1-in-video-3", name: "Video 3", type: "video" },
                { id: "vt1-in-video-4", name: "Video 4", type: "video" },
            ],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: timelineParams(),
        }],
        connections: [],
    }
}

async function mountTimeline(width?: number, height?: number): Promise<void> {
    // The Inspector with all sections up is tall, and window size is global test
    // state a prior test may shrink; bump it so hit targets never fall past the
    // window bottom.
    magerie.setWindowSize(1400, 1200)
    // ContextMenuProvider so the right-click clip/lane menus can open (production
    // always has one; the test wrapper does not).
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={makeGraph(width, height)} />
        </ContextMenuProvider>,
    )
    await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
}

/** Right-click a target and wait for the context menu to appear. */
async function openMenu(targetTestId: string): Promise<void> {
    rightClick(targetTestId)
    await settle("the context menu", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
}

describe("Video Timeline UI", () => {
    test("renders lanes + clips with testIDs", async () => {
        await mountTimeline()
        // Lanes are backgrounds now (clips render as siblings on top), so assert
        // they exist + have size rather than toBeVisible (a clip legitimately
        // occludes them).
        expectElement("timeline-lane-vt1-0").toHaveNonZeroSize()
        expectElement("timeline-lane-vt1-1").toHaveNonZeroSize()
        expectElement("timeline-clip-c1").toBeVisible()
        expectElement("timeline-clip-c2").toBeVisible()
        expectElement("timeline-clip-c3").toBeVisible()
        expectElement("timeline-ruler-vt1").toBeVisible()
    })

    test("clip label reserves FULL glyph height (descenders not bottom-clipped) (V2w regression, user-reported)", async () => {
        // Regression from V2w (9586a81a): the no-wrap change put overflow:"hidden"
        // on the label row, but a plain Text cap-trims (reserves only capHeight), so
        // glyph bottoms/descenders paint below the box and the row clipped them. The
        // fix reserves the full glyph box (textBoxTrim:"none"). Box height is the
        // measurable proxy: a cap-trim box (~9 at fontSize 12) is BELOW ascent+descent,
        // a none-trim box (~15) is above it.
        await mountTimeline()
        // Labels are OFF by default (#444 feedback); enable via the clip menu.
        await openMenu("timeline-clip-c1")
        click("context-menu-item-10")   // Show Labels
        const fm = magerie.getFontMetrics({ fontSize: 12 })   // clip labels use fontSizeSm (12)
        const naturalHeight = fm.ascent + fm.descent
        const labelRect = getRect("timeline-clip-label-c1")
        expect(labelRect.height >= naturalHeight).toBe(true)   // full glyph height reserved
        // And the label still sits inside its clip pill (vertically centered, not spilling).
        expectElement("timeline-clip-label-c1").toBeInsideOf("timeline-clip-c1")
    })

    test("clip labels OFF by default; Show Labels in the clip menu toggles (#444 feedback)", async () => {
        // Labels cover the keyframe ticks + envelope chrome, so the default is
        // bare pills; the preference persists as a node param (showClipLabels).
        await mountTimeline()
        expect(elementExists("timeline-clip-label-c1")).toBe(false)
        await openMenu("timeline-clip-c1")
        click("context-menu-item-10")   // Show Labels (after Extend to End, #991)
        expect(elementExists("timeline-clip-label-c1")).toBe(true)
        expect(elementExists("timeline-clip-label-c2")).toBe(true)   // timeline-wide, not per-clip
        await openMenu("timeline-clip-c1")
        click("context-menu-item-10")   // checked item toggles back off
        expect(elementExists("timeline-clip-label-c1")).toBe(false)
    })

    test("top visual lane maps to the highest track index (#410)", async () => {
        // Fixture: track 0 has c1 (bottom layer), track 1 has c2/c3 (top layer).
        // The top lane composites on top, so track 1's clips render ABOVE track 0's.
        await mountTimeline()
        const c1 = getRect("timeline-clip-c1")  // track 0 (bottom)
        const c2 = getRect("timeline-clip-c2")  // track 1 (top)
        expect(c2.y).toBeLessThan(c1.y)
    })

    test("clicking a clip selects it", async () => {
        await mountTimeline()
        expect(getText("timeline-debug-selected-vt1")).toBe("none")
        click("timeline-clip-c2")
        expect(getText("timeline-debug-selected-vt1")).toBe("c2")
    })

    test("Split at Playhead (clip context menu) adds a clip", async () => {
        await mountTimeline()
        expect(getText("timeline-debug-clipcount-vt1")).toBe("3")
        // Ruler-center click -> playhead at compDuration/2 = 3.5 (inside c1 [0,5]).
        click("timeline-ruler-vt1")
        // Right-click c1 -> clip menu; Focus(0), sep(1), Split at Playhead(2).
        await openMenu("timeline-clip-c1")
        click("context-menu-item-2")
        expect(getText("timeline-debug-clipcount-vt1")).toBe("4")
    })

    test("click empty lane space deselects the clip; the gizmo clears (#419 V1e)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")
        click("timeline-lane-vt1-1")   // empty area of lane 1 (a gap between c2 and c3)
        flushAll()
        expect(getText("timeline-debug-selected-vt1")).toBe("none")   // deselected
    })

    test("drag empty lane space moves the node + KEEPS the selection (#419 V1e)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")
        const before = getRect("node-vt1")
        drag("timeline-lane-vt1-1", 60, 40)   // drag on empty lane space -> moves the NODE
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")   // selection unchanged
        expect(getRect("node-vt1").x).toBeGreaterThan(before.x + 20)             // node moved
    })

    test("gutter right-click menu: Add Track Above grows the lanes (#419 V1e)", async () => {
        const acts = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={acts.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        await openMenu("timeline-lanelabel-vt1-0")   // right-click the gutter number
        acts.clear()
        click("context-menu-item-0")   // Add Track Above
        flushAll()
        const finals = acts.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        expect((finals[0].value as VideoTimelineParams["tracks"]).length).toBe(3)   // grew 2 -> 3
    })

    test("gutter menu Enabled toggle disables the lane (#419 V1e)", async () => {
        const acts = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={acts.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        await openMenu("timeline-lanelabel-vt1-1")
        acts.clear()
        click("context-menu-item-4")   // Enabled (toggles off)
        flushAll()
        const finals = acts.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        expect((finals[0].value as VideoTimelineParams["tracks"])[1].enabled).toBe(false)   // track 1 disabled
    })

    test("a DISABLED lane's clips render dimmed (#419 V1e)", async () => {
        const g = makeGraph()
        g.nodes[0].params = { width: 1280, height: 720, fps: 30, tracks: [{ clips: [tclip("c1", 0, 5)] }, { clips: [tclip("c2", 0, 2)], enabled: false }] }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={g} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        expectElement("timeline-clip-c2").toHaveStyle({ opacity: 0.4 })   // disabled lane dimmed
        expectElement("timeline-clip-c1").toHaveStyle({ opacity: 1 })     // enabled lane full
    })

    test("Delete Clip (clip context menu) removes the clip", async () => {
        await mountTimeline()
        // Right-click c3 -> clip menu; Delete Clip is index 3 (Split, Merge,
        // separator, Delete). Detach Audio only shows when the source is KNOWN to
        // have audio; c3's source is unresolved here, so no Detach item. (#419 V1d)
        await openMenu("timeline-clip-c3")
        expect(getText("timeline-debug-selected-vt1")).toBe("c3")
        click("context-menu-item-7")   // Delete Clip (Extend to End at 4, #991)
        expect(getText("timeline-debug-clipcount-vt1")).toBe("2")
        let gone = false
        try { getRect("timeline-clip-c3") } catch { gone = true }
        expect(gone).toBe(true)
    })

    test("Ripple Delete (clip context menu) closes the gap (#415 A3)", async () => {
        // track 1: c2[0,2], c3[6,1]. Ripple-delete c2 -> c3 shifts left by 2 (6->4).
        await mountTimeline()
        const c3Before = getRect("timeline-clip-c3").x
        // Menu (#991): Focus(0), sep(1), Split(2), Merge(3), Extend to End(4),
        // Add Dissolve(5), sep(6), Delete(7), Ripple Delete(8). (No Detach Audio:
        // c2's source is unresolved, so audio is not KNOWN.)
        await openMenu("timeline-clip-c2")
        click("context-menu-item-8")
        expect(getText("timeline-debug-clipcount-vt1")).toBe("2")  // c2 gone
        let gone = false
        try { getRect("timeline-clip-c2") } catch { gone = true }
        expect(gone).toBe(true)
        // c3 moved LEFT (gap closed), not still at its original x.
        expect(getRect("timeline-clip-c3").x).toBeLessThan(c3Before - 10)
    })

    test("gutter Mute/Solo toggles commit the track param + sit inside the gutter (#415 A3)", async () => {
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)  // the Inspector (all sections) is tall; window size is global test state (a prior test may shrink it)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        expectElement("timeline-lane-mute-vt1-0").toBeInsideOf("timeline-gutter-vt1")
        expectElement("timeline-lane-solo-vt1-0").toBeInsideOf("timeline-gutter-vt1")

        click("timeline-lane-mute-vt1-0")
        flushAll()
        const mute = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim).pop()
        expect((mute!.value as VideoTimelineParams["tracks"])[0].muted).toBe(true)

        actions.clear()
        click("timeline-lane-solo-vt1-1")
        flushAll()
        const solo = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim).pop()
        expect((solo!.value as VideoTimelineParams["tracks"])[1].solo).toBe(true)
    })

    test("dragging a clip body moves it (param-driven x changes)", async () => {
        await mountTimeline()
        // Snap off via the lane menu (right-click the empty ruler) so the exact
        // drag delta lands. Menu: Add Track(0), Remove Top Track(1), sep(2),
        // Snap(3), Fit(4).
        await openMenu("timeline-ruler-vt1")
        click("context-menu-item-3")
        const nodeBefore = getRect("node-vt1")
        const before = getRect("timeline-clip-c2").x
        drag("timeline-clip-c2", 80, 0)
        const after = getRect("timeline-clip-c2").x
        expect(after).toBeGreaterThan(before + 20)
        // Dragging a clip moves ONLY the clip, never the node.
        const nodeAfter = getRect("node-vt1")
        expect(Math.abs(nodeAfter.x - nodeBefore.x) < 4).toBe(true)
    })

    test("cross-track clip drag A->B->A ends in track A (#410 round 6 item3)", async () => {
        // Clip cX alone in track 0 (bottom lane); drag up to track 1 (top lane),
        // then back down to track 0 in ONE pointer gesture.
        const graph = makeGraph()
        graph.nodes[0].params = { ...timelineParams(), tracks: [{ clips: [tclip("cX", 0, 2)] }, { clips: [] }] }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-cX').width > 0", () => getRect("timeline-clip-cX").width > 0)
        // trackcounts is "track0count,track1count".
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,0")

        const clip = getRect("timeline-clip-cX")
        const laneTop = getRect("timeline-lane-vt1-1")     // track 1 -> visual TOP lane
        const laneBottom = getRect("timeline-lane-vt1-0")  // track 0 -> visual BOTTOM lane
        const cx = clip.x + clip.width / 2
        const startY = clip.y + clip.height / 2
        const topY = laneTop.y + laneTop.height / 2
        const bottomY = laneBottom.y + laneBottom.height / 2

        pointerSequence([
            { type: "down", x: cx, y: startY },
            { type: "move", x: cx, y: topY },
        ], { flush: "none" })     // A -> B (track 1)
        flushAll()
        // The clip actually reached the TOP lane (track 1) mid-gesture.
        expect(getRect("timeline-clip-cX").y < (topY + bottomY) / 2).toBe(true)
        pointerSequence([{ type: "move", x: cx, y: bottomY }], { flush: "none" })  // B -> A (track 0)
        flushAll()
        // ...and followed the pointer back DOWN to track 0 (not stuck in B).
        expect(getRect("timeline-clip-cX").y > (topY + bottomY) / 2).toBe(true)
        pointerSequence([{ type: "up", x: cx, y: bottomY }])
        // Committed back in track 0.
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,0")
    })

    test("cross-track wiggle A->B->A->B ends in track B (#410 round 6 item3)", async () => {
        const graph = makeGraph()
        graph.nodes[0].params = { ...timelineParams(), tracks: [{ clips: [tclip("cX", 0, 2)] }, { clips: [] }] }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-cX').width > 0", () => getRect("timeline-clip-cX").width > 0)
        const clip = getRect("timeline-clip-cX")
        const laneTop = getRect("timeline-lane-vt1-1")
        const laneBottom = getRect("timeline-lane-vt1-0")
        const cx = clip.x + clip.width / 2
        const topY = laneTop.y + laneTop.height / 2
        const bottomY = laneBottom.y + laneBottom.height / 2
        pointerSequence([
            { type: "down", x: cx, y: clip.y + clip.height / 2 },
            { type: "move", x: cx, y: topY },
        ])      // -> B
        pointerSequence([{ type: "move", x: cx, y: bottomY }])   // -> A
        pointerSequence([{ type: "move", x: cx, y: topY }])      // -> B
        pointerSequence([{ type: "up", x: cx, y: topY }])
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("0,1")  // ends in track 1 (B)
    })

    test("dragging empty lane space moves the NODE (#410 round 5 item3)", async () => {
        // Empty tracks -> the whole lane area is empty, so a left-drag there
        // bubbles to the node shell and moves the node (no stopPropagation).
        const graph = makeGraph()
        graph.nodes[0].params = { ...timelineParams(), tracks: [{ clips: [] }, { clips: [] }] }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('timeline-lane-vt1-0').width > 0", () => getRect("timeline-lane-vt1-0").width > 0)
        const before = getRect("node-vt1")
        drag("timeline-lane-vt1-0", 70, 40)
        const after = getRect("node-vt1")
        expect(Math.abs(after.x - before.x) > 20 || Math.abs(after.y - before.y) > 15).toBe(true)
    })

    test("middle-mouse drag on an empty lane pans the timeline, not the node (#418)", async () => {
        const graph = makeGraph()
        graph.nodes[0].params = { ...timelineParams(), tracks: [{ clips: [] }, { clips: [] }] }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('timeline-lane-vt1-0').width > 0", () => getRect("timeline-lane-vt1-0").width > 0)
        const off = () => parseFloat(getText("timeline-debug-offset-vt1"))
        const nodeBefore = getRect("node-vt1")
        expect(off()).toBe(0)
        // MIDDLE-button drag -> the timeline offset changes (pan)...
        drag("timeline-lane-vt1-0", -80, 0, { button: 1 })
        expect(off()).toBeGreaterThan(0.1)
        // ...and the node's screen rect did NOT move (not a node drag / board pan).
        const nodeAfter = getRect("node-vt1")
        expect(Math.abs(nodeAfter.x - nodeBefore.x) < 2 && Math.abs(nodeAfter.y - nodeBefore.y) < 2).toBe(true)
    })

    test("middle-mouse drag on a clip pans, does not select or move it (#418)", async () => {
        await mountTimeline()
        const off = () => parseFloat(getText("timeline-debug-offset-vt1"))
        expect(off()).toBe(0)
        expect(getText("timeline-debug-selected-vt1")).toBe("none")
        drag("timeline-clip-c1", -60, 0, { button: 1 })
        expect(off()).toBeGreaterThan(0.1)                                       // panned
        expect(getText("timeline-debug-selected-vt1")).toBe("none") // clip not selected (no clip gesture)
    })

    test("pinch-zoom widens clips", async () => {
        await mountTimeline()
        const before = getRect("timeline-clip-c1").width
        magerie.injectMagnifyOnElement("node-vt1", 0.5)
        // Let the local pxPerSec state re-render.
        await settle("the clip to widen", () => getRect("timeline-clip-c1").width > before + 5, { budgetMs: 2000, diagnose: () => `width ${before} -> ${getRect("timeline-clip-c1").width}` })
    })

    test("vertical wheel: DECLINED on Windows (falls through to wheel-zoom), pans on Mac", async () => {
        await mountTimeline()
        const off = () => parseFloat((getElement("timeline-debug-offset-vt1") as unknown as { getText(): string }).getText())
        expect(off()).toBe(0)
        // scroll() returns whether App::OnScroll CONSUMED the event — exactly
        // what WinMain's WM_MOUSEWHEEL checks before falling through to zoom.
        const consumed = scroll("node-vt1", 0, -40)
        if (isWindowsPlatform()) {
            // Windows: the wheel is the ZOOM control (board convention). The
            // timeline declines vertical wheel (onBodyScroll returns false) so
            // the platform layer routes it to OnMagnify = zoom toward cursor.
            expect(consumed).toBe(false)
            expect(off()).toBe(0)   // and it did NOT pan
            // The fallthrough target works: magnify zooms (clips widen).
            const before = getRect("timeline-clip-c1").width
            magerie.injectMagnifyOnElement("node-vt1", 0.5)
            await settle("getRect('timeline-clip-c1').width > before + 5", () => getRect("timeline-clip-c1").width > before + 5, { budgetMs: 2000 })
        } else {
            // Mac: two-finger scroll pans (pinch zooms).
            expect(consumed).toBe(true)
            expect(off()).toBeGreaterThan(0.1)
        }
    })

    test("horizontal wheel (tilt / Shift+wheel on Windows) pans the timeline", async () => {
        await mountTimeline()
        const off = () => parseFloat((getElement("timeline-debug-offset-vt1") as unknown as { getText(): string }).getText())
        expect(off()).toBe(0)
        // WinMain converts Shift+wheel and tilt-wheel to deltaX before dispatch,
        // so a deltaX event IS the mouse pan path on Windows (and the two-finger
        // horizontal pan on Mac). Consumed on both platforms.
        const consumed = scroll("node-vt1", -40, 0)
        expect(consumed).toBe(true)
        expect(off()).toBeGreaterThan(0.1)
    })

    test("playhead moves on a ruler click", async () => {
        await mountTimeline()
        expect(getText("timeline-debug-playhead-vt1")).toBe("0.00")
        click("timeline-ruler-vt1")
        expect(parseFloat(getText("timeline-debug-playhead-vt1"))).toBeGreaterThan(0.5)
    })

    test("height is a fixed function of track count (grows when a track is added)", async () => {
        await mountTimeline()
        // 2 lanes: ruler 22 + 48*2 = 118 (node.height 260 is ignored; no strip/toolbar).
        const h2 = getRect("node-vt1").height
        expect(Math.abs(h2 - 118) < 3).toBe(true)
        // Add Track via the lane menu (right-click the ruler); it is item 0.
        await openMenu("timeline-ruler-vt1")
        click("context-menu-item-0")
        // 3 lanes: 22 + 48*3 = 166.
        await settle("Math.abs(getRect('node-vt1').height - 166) < 3", () => Math.abs(getRect("node-vt1").height - 166) < 3, { budgetMs: 2000 })
        expect(getRect("node-vt1").height).toBeGreaterThan(h2)
    })

    test("alt-drag a Video Proxy onto the Timeline connects it and places a clip", async () => {
        const actions = actionLog<NodeGraphAction>()
        const graph: Graph = {
            nodes: [
                {
                    id: "vp1", type: "videoProxy", x: 60, y: 60, width: 120, height: 80, label: "Proxy",
                    inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                    params: {
                        sourcePath: "/tmp/v.mp4", sourceGuid: "gA", duration: 3, fps: 30,
                        width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1",
                        proxyRef: "", proxyEnabled: true, proxyHeight: 540,
                    },
                },
                {
                    id: "vt1", type: "videoTimeline", x: 400, y: 60, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vp1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vp1").width > 0)
        expect(getText("timeline-debug-clipcount-vt1")).toBe("0")

        // Alt-drag the proxy from its center to a point inside the timeline body.
        const vp = getRect("node-vp1"), vt = getRect("node-vt1")
        const dx = (vt.x + 120) - (vp.x + vp.width / 2)
        const dy = (vt.y + 100) - (vp.y + vp.height / 2)
        drag("node-vp1", dx, dy, { modifiers: magerie.Modifier.Alt })

        // A clip was placed (full flow ran: arm -> hit-test -> connect -> drop).
        await settle("one clip placed", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 2000 })
        // A connection from the proxy to a timeline input was auto-created.
        const conn = actions.ofType("addConnection").find(a => a.connection?.fromNodeId === "vp1" && a.connection?.toNodeId === "vt1")
        expect(conn !== undefined).toBe(true)
        // Send-to-timeline gesture: the proxy returns to its original position.
        expect(Math.abs(getRect("node-vp1").x - vp.x) < 2).toBe(true)
    })

    // #419 V2v: a Video Render sends to the Timeline by dragging its OUT-VIDEO WIRE
    // onto the body (alt-drag was removed - the baked body is all controls, no bare
    // drag surface). These drive the REAL connection-drag / the removed alt path.
    function renderTimelineGraph(): Graph {
        return {
            nodes: [
                {
                    id: "vr1", type: "videoRender", x: 60, y: 60, width: 240, height: 392, label: "Render",
                    inputs: [{ id: "vr1-in-image", name: "Image", type: "image" }],
                    outputs: [{ id: "vr1-out-video", name: "Video", type: "video" }],
                    // BAKED: assetRef + raster + a stable guid -> a placeable source.
                    params: { durationSec: 2, fps: 24, assetRef: "assets/vr", sourceGuid: "gR", width: 64, height: 36, bakeDurationSec: 2, bakeFps: 24, lastBakeAt: 1 },
                } as unknown as Graph["nodes"][number],
                {
                    id: "vt1", type: "videoTimeline", x: 460, y: 60, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
                } as unknown as Graph["nodes"][number],
            ],
            connections: [],
        }
    }

    test("dropping a Video Render's out-video wire on the Timeline BODY places a clip WHERE POINTED (#419 V2x)", async () => {
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={renderTimelineGraph()} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vr1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vr1").width > 0)
        expect(getText("timeline-debug-clipcount-vt1")).toBe("0")

        // #419 V2x: drop-where-pointed (superseded v2v's forced top lane). Drop over the
        // BOTTOM visual lane -> the clip must land THERE (track 0), not the top lane.
        const RULER_H = TIMELINE_CHROME.rulerHeight, LANE_H = TIMELINE_CHROME.laneHeight
        const vt = getRect("node-vt1")
        const tx = vt.x + 200, ty = vt.y + RULER_H + LANE_H * 1.5   // bottom visual lane
        expect(dragPortTo("vr1", "vr1-out-video", tx, ty)).toBe(true)
        pointerSequence([{ type: "up", x: tx, y: ty }], { flush: "none" })

        await settle("getText('timeline-debug-clipcount-vt1') === '1'", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 2000 })
        // A managed connection auto-created render.out-video -> a timeline in-video.
        expect(actions.ofType("addConnection").some(a => a.connection?.fromNodeId === "vr1" && a.connection?.toNodeId === "vt1")).toBe(true)
        // WHERE POINTED: the bottom lane (track 0) got the clip, NOT the top (v2v would have forced "0,1").
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,0")
    })

    // #469 Phase 3 regression: a baked Flipbook stores its duration as
    // `bakeDurationSec` (not `duration`/`durationSec`), so the drop-request
    // duck-typing resolved 0 and the placed clip clamped to the 0.1 s floor.
    // videoSourceDropDurationSec centralizes the per-source param lookup.
    function flipbookTimelineGraph(): Graph {
        return {
            nodes: [
                {
                    id: "fb1", type: "flipbook", x: 60, y: 60, width: 280, height: 368, label: "Flipbook",
                    inputs: [{ id: "fb1-in-background", name: "Background", type: "image" }],
                    outputs: [{ id: "fb1-out-video", name: "Video", type: "video" }],
                    // BAKED: guid + assetRef + bake metadata -> a placeable source.
                    params: {
                        fps: 4, loop: true, width: 64, height: 64, backgroundColor: "#ffffff",
                        onionEnabled: false, onionBefore: 2, onionAfter: 1, onionOpacity: 0.35,
                        activeFrame: 0, frames: [{ id: "frame-a", hold: 2 }, { id: "frame-b", hold: 1 }],
                        assetRef: "assets/fb", sourceGuid: "gF", bakeFps: 4, bakeFrameCount: 3,
                        bakeDurationSec: 0.75, bakeRevision: 0, lastBakeAt: 1,
                    },
                } as unknown as Graph["nodes"][number],
                {
                    id: "vt1", type: "videoTimeline", x: 460, y: 60, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
                } as unknown as Graph["nodes"][number],
            ],
            connections: [],
        }
    }

    test("a baked Flipbook's wire-drop places a clip at its bakeDurationSec, not the 0.1s floor (#469)", async () => {
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={flipbookTimelineGraph()} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-fb1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-fb1").width > 0)

        const vt = getRect("node-vt1")
        const tx = vt.x + 200, ty = vt.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 0.5
        expect(dragPortTo("fb1", "fb1-out-video", tx, ty)).toBe(true)
        pointerSequence([{ type: "up", x: tx, y: ty }], { flush: "none" })

        const clipCount = () => (getElement("timeline-debug-clipcount-vt1") as unknown as { getText?: () => string } | null)?.getText?.() ?? ""
        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        const tracks = actions.ofType("paramChange").filter(a => a.paramKey === "tracks").pop()?.value as Array<{ clips: Array<{ sourceGuid: string; duration: number }> }> | undefined
        const clip = tracks?.flatMap(t => t.clips).find(c => c.sourceGuid === "gF")
        expect(clip !== undefined).toBe(true)
        expect(clip!.duration).toBe(0.75)   // bakeDurationSec, NOT Math.max(0.1, 0)
    })

    // #423: a Video Monitor is a pass-through viewer with no sourceGuid. A wire
    // dragged from it must resolve THROUGH to the Render it shows (resolvable=true),
    // or, when nothing guid'd is upstream (resolvable=false), fail cleanly without
    // spawning a stray node.
    function monitorTimelineGraph(resolvable: boolean): Graph {
        return {
            nodes: [
                {
                    id: "vr1", type: "videoRender", x: 40, y: 60, width: 200, height: 360, label: "Render",
                    inputs: [{ id: "vr1-in-image", name: "Image", type: "image" }],
                    outputs: [{ id: "vr1-out-video", name: "Video", type: "video" }],
                    params: { durationSec: 2, fps: 24, assetRef: "assets/vr", sourceGuid: "gR", width: 64, height: 36, bakeDurationSec: 2, bakeFps: 24, lastBakeAt: 1 },
                } as unknown as Graph["nodes"][number],
                {
                    id: "vm1", type: "videoMonitor", x: 300, y: 60, width: 200, height: 150, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
                    params: {},
                } as unknown as Graph["nodes"][number],
                {
                    id: "vt1", type: "videoTimeline", x: 620, y: 60, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
                } as unknown as Graph["nodes"][number],
            ],
            // Resolvable: the Render feeds the Monitor's in-video. Unresolvable: the
            // Monitor has no feeder (Render sits disconnected), so no guid resolves.
            connections: resolvable
                ? [{ id: "c-rm", fromNodeId: "vr1", fromPortId: "vr1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" }]
                : [],
        }
    }

    test("a Monitor showing a Render: its wire drops the RENDER's clip on the Timeline (#423)", async () => {
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={monitorTimelineGraph(true)} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vm1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vm1").width > 0)

        const vt = getRect("node-vt1")
        const tx = vt.x + 200, ty = vt.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 0.5
        expect(dragPortTo("vm1", "vm1-out-video", tx, ty)).toBe(true)
        pointerSequence([{ type: "up", x: tx, y: ty }], { flush: "none" })

        await settle("one clip placed", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 2000 })
        // The managed connection + the placed clip both point at the RESOLVED Render,
        // not the pass-through Monitor.
        expect(actions.ofType("addConnection").some(a => a.connection?.fromNodeId === "vr1" && a.connection?.toNodeId === "vt1")).toBe(true)
        const tracks = actions.ofType("paramChange").filter(a => a.paramKey === "tracks").pop()?.value as Array<{ clips: Array<{ sourceGuid?: string }> }> | undefined
        const placedGuid = tracks?.flatMap(t => t.clips).find(c => c.sourceGuid)?.sourceGuid
        expect(placedGuid).toBe("gR")   // the Render's guid, resolved through the Monitor
    })

    test("a Monitor with no resolvable source: release over the Timeline spawns NO node (#423)", async () => {
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={monitorTimelineGraph(false)} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vm1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vm1").width > 0)

        const vt = getRect("node-vt1")
        const tx = vt.x + 200, ty = vt.y + 80
        expect(dragPortTo("vm1", "vm1-out-video", tx, ty)).toBe(true)
        pointerSequence([{ type: "up", x: tx, y: ty }])

        // The bug: the dangling release fell through to tryCreateDefaultNodeForDrag and
        // spawned a Monitor. The fix ALWAYS swallows the drop over the timeline body.
        expect(actions.ofType("addNodeWithConnection").length > 0).toBe(false)   // no spawned node
        expect(actions.ofType("addNode").length > 0).toBe(false)
        expect(getText("timeline-debug-clipcount-vt1")).toBe("0")       // no clip placed
    })

    test("the drop ghost is gated on resolvability: shown for a Render-fed Monitor, hidden otherwise (#423)", async () => {
        // Resolvable: the ghost appears over the timeline body.
        mountTestHarness(<NodeGraphWithProviders initialGraph={monitorTimelineGraph(true)} onAction={() => {}} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vm1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vm1").width > 0)
        let vt = getRect("node-vt1")
        expect(dragPortTo("vm1", "vm1-out-video", vt.x + 200, vt.y + vt.height / 2)).toBe(true)
        flushAll()
        expect(elementExists("timeline-drop-ghost")).toBe(true)
        pointerSequence([{ type: "up", x: vt.x + 200, y: vt.y + vt.height / 2 }])

        // Unresolvable: no ghost promises a drop that would fail.
        mountTestHarness(<NodeGraphWithProviders initialGraph={monitorTimelineGraph(false)} onAction={() => {}} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vm1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vm1").width > 0)
        vt = getRect("node-vt1")
        expect(dragPortTo("vm1", "vm1-out-video", vt.x + 200, vt.y + vt.height / 2)).toBe(true)
        flushAll()
        expect(elementExists("timeline-drop-ghost")).toBe(false)
        pointerSequence([{ type: "up", x: vt.x + 200, y: vt.y + vt.height / 2 }])
    })

    test("a baked Video Render NO LONGER alt-drags onto the Timeline (#419 V2v)", async () => {
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={renderTimelineGraph()} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vr1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vr1").width > 0)

        // Alt-drag the render body onto the timeline: videoRender is no longer in the
        // instance-drag arming set, so no ghost arms + no clip is placed.
        const nb = getRect("node-vr1"), vt = getRect("node-vt1")
        pointerSequence([
            { type: "down", x: nb.x + nb.width / 2, y: nb.y + 4, modifiers: magerie.Modifier.Alt },
            { type: "move", x: vt.x + 100, y: vt.y + 100, modifiers: magerie.Modifier.Alt },
        ])
        expect(elementExists("instance-ghost")).toBe(false)   // did NOT arm an instance drag
        pointerSequence([{ type: "up", x: vt.x + 100, y: vt.y + 100, modifiers: magerie.Modifier.Alt }])
        expect(getText("timeline-debug-clipcount-vt1")).toBe("0")   // no clip placed
    })

    test("gutter shows 1-based lane labels (#415 rev)", async () => {
        await mountTimeline()  // 2 uniform lanes
        expect(getText("timeline-lanelabel-vt1-0")).toBe("1")  // bottom lane
        expect(getText("timeline-lanelabel-vt1-1")).toBe("2")  // top lane
    })

    test("Add Track appends a lane; height grows; no divider (#415 rev)", async () => {
        await mountTimeline()
        const h0 = getRect("node-vt1").height
        expect(magerie.findElementByTestId("timeline-divider-vt1") === undefined).toBe(true)  // no divider anymore
        // Lane menu: Add Track(0), Remove Top Track(1), sep(2), Snap(3), Fit(4).
        await openMenu("timeline-ruler-vt1")
        click("context-menu-item-0")
        await settle("getRect('node-vt1').height > h0 + 40", () => getRect("node-vt1").height > h0 + 40, { budgetMs: 2000 })
        expect(magerie.findElementByTestId("timeline-divider-vt1") === undefined).toBe(true)  // still no divider
        expect(getText("timeline-lanelabel-vt1-2")).toBe("3")  // new top lane
    })

    test("alt-drop an Audio node -> audio clip in the pointed lane; then drag it to another lane (#415 rev, the stuck-drag repro)", async () => {
        const actions = actionLog<NodeGraphAction>()
        const graph: Graph = {
            nodes: [
                {
                    id: "as1", type: "audioSource", x: 60, y: 60, width: 120, height: 80, label: "Tone",
                    inputs: [], outputs: [{ id: "as1-out-video", name: "Audio", type: "video" as const }],
                    params: { assetRef: "assets/tone", sourceGuid: "gT", duration: 2, codec: "aac" },
                },
                {
                    id: "vt1", type: "videoTimeline", x: 400, y: 60, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },  // 2 uniform lanes
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-as1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-as1").width > 0)
        const as = getRect("node-as1"), vt = getRect("node-vt1")
        drag("node-as1", (vt.x + 200) - (as.x + as.width / 2), (vt.y + 40) - (as.y + as.height / 2), { modifiers: magerie.Modifier.Alt })
        await settle("getText('timeline-debug-clipcount-vt1') === '1'", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 2000 })
        // The placed clip is audio-kind (universal lane, no kind gate).
        const placed = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim).slice(-1)[0]
        const tks = placed.value as VideoTimelineParams["tracks"]
        expect(tks.flatMap(t => t.clips).some(c => c.kind === "audio")).toBe(true)
    })

    test("an audio clip drags freely across lanes (#415 rev, the stuck-drag fix)", async () => {
        // The A1 bug: an audio clip stuck on a video lane could never move (the
        // kind guard pinned it). Universal tracks remove the guard. Deterministic
        // (a pre-placed audio clip; no alt-drag / monitor).
        const graph = makeGraph()
        graph.nodes[0].params = { ...timelineParams(), tracks: [{ clips: [tclip("aX", 0, 2, { kind: "audio" })] }, { clips: [] }] }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-aX').width > 0", () => getRect("timeline-clip-aX").width > 0)
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,0")  // audio clip on track 0 (bottom)
        // Drag it UP to the top lane; its Y decreases (it moved).
        const before = getRect("timeline-clip-aX")
        const cx = before.x + before.width / 2
        pointerSequence([
            { type: "down", x: cx, y: before.y + before.height / 2 },
            { type: "move", x: cx, y: before.y + before.height / 2 - 48 },
        ], { flush: "none" })  // one lane up
        pointerSequence([{ type: "up", x: cx, y: before.y + before.height / 2 - 48 }])
        expect(getRect("timeline-clip-aX").y < before.y - 10).toBe(true)
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("0,1")  // now on track 1 (top)
    })

    test("Inspector Audio section: volume + mute for a clip (#415)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expectElement("timeline-inspector-volume-vt1").toHaveNonZeroSize()
        expectElement("timeline-inspector-mute-vt1").toHaveNonZeroSize()
        expect(getText("timeline-inspector-volumevalue-vt1")).toBe("100%")
    })

    test("Inspector volume slider commits exactly one tracks paramChange (#415)", async () => {
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)  // the Inspector (all sections) is tall; window size is global test state (a prior test may shrink it)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.clear()
        drag("timeline-inspector-volume-vt1", -60, 0)  // lower the volume
        flushAll()
        const finals = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        const c1 = (finals[0].value as VideoTimelineParams["tracks"])[0].clips.find(c => c.id === "c1")
        expect(c1 !== undefined && c1.volume !== undefined && Math.abs(c1.volume - 1) > 1e-6).toBe(true)
    })

    test("Inspector Mute toggles the selected clip (#415)", async () => {
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)  // the Inspector (all sections) is tall; window size is global test state (a prior test may shrink it)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.clear()
        click("timeline-inspector-mute-vt1")
        flushAll()
        const finals = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        const c1 = (finals[0].value as VideoTimelineParams["tracks"])[0].clips.find(c => c.id === "c1")
        expect(c1?.muted).toBe(true)
    })

    // Transform / Fade Inspector + clip affordances (#419 V1)
    // A video clip c1 (track 0) + an audio clip cA (track 1); c1 takes an
    // optional override so a test can seed a transform / fades.
    function v1GraphWith(c1Extra: Partial<TimelineClip>): Graph {
        const g = makeGraph()
        g.nodes[0].params = {
            width: 1280, height: 720, fps: 30,
            tracks: [
                { clips: [tclip("c1", 0, 5, c1Extra)] },
                { clips: [tclip("cA", 0, 3, { kind: "audio", volume: 0.8 })] },
            ],
        }
        return g
    }
    type ActionRec = { type: string; paramKey?: string; value?: unknown; interim?: boolean }
    async function mountV1(c1Extra: Partial<TimelineClip>, actions?: ActionRec[]): Promise<void> {
        magerie.setWindowSize(1400, 1200)  // tall Inspector; window size is global test state
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={v1GraphWith(c1Extra)} onAction={actions ? (a) => actions.push(a) : undefined} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
    }
    const finalTrackChanges = (actions: ActionRec[]): VideoTimelineParams["tracks"][] =>
        actions.filter(a => a.type === "paramChange" && a.paramKey === "tracks" && !a.interim).map(a => a.value as VideoTimelineParams["tracks"])
    const c1Of = (t: VideoTimelineParams["tracks"]) => t[0].clips.find(c => c.id === "c1")

    test("Inspector Transform section shows for a video clip, hidden for audio; Fade shows for both (#419 V1)", async () => {
        await mountV1({})
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expectElement("timeline-inspector-fit-fill-vt1").toHaveNonZeroSize()
        expectElement("timeline-inspector-scale-vt1").toHaveNonZeroSize()
        expectElement("timeline-inspector-fadein-vt1").toHaveNonZeroSize()
        click("timeline-clip-cA")  // audio clip
        expect(elementExists("timeline-inspector-fit-fill-vt1")).toBe(false)  // no Transform on audio
        expectElement("timeline-inspector-fadein-vt1").toHaveNonZeroSize()     // Fade still shows
    })

    test("Fit chip commits fit through the op (#419 V1)", async () => {
        const actions: ActionRec[] = []
        await mountV1({}, actions)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.length = 0
        click("timeline-inspector-fit-fill-vt1")
        flushAll()
        const finals = finalTrackChanges(actions)
        expect(finals.length).toBe(1)
        expect(c1Of(finals[0])?.fit).toBe("fill")
    })

    test("Transform scale slider commits exactly one final paramChange (#419 V1)", async () => {
        const actions: ActionRec[] = []
        await mountV1({}, actions)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.length = 0
        drag("timeline-inspector-scale-vt1", -80, 0)
        flushAll()
        const finals = finalTrackChanges(actions)
        expect(finals.length).toBe(1)
        const c1 = c1Of(finals[finals.length - 1])
        expect(c1?.transform?.scale !== undefined && Math.abs(c1.transform.scale - 1) > 1e-6).toBe(true)
    })

    test("Reset prunes the transform to a clean descriptor (no transform / fit keys) (#419 V1)", async () => {
        const actions: ActionRec[] = []
        await mountV1({ fit: "fill", transform: { scale: 0.5 } }, actions)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.length = 0
        click("timeline-inspector-transform-reset-vt1")
        flushAll()
        const finals = finalTrackChanges(actions)
        expect(finals.length).toBeGreaterThan(0)
        const c1 = c1Of(finals[finals.length - 1])
        expect(c1?.transform).toBe(undefined)
        expect(c1?.fit).toBe(undefined)
    })

    test("Fade clamp: a large fade-out is capped by the fade-in (combined <= duration) (#419 V1)", async () => {
        const actions: ActionRec[] = []
        await mountV1({ fadeInSec: 4 }, actions)   // duration 5 -> fade-out max 1
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.length = 0
        drag("timeline-inspector-fadeout-vt1", 240, 0)   // drag fully right
        flushAll()
        const finals = finalTrackChanges(actions)
        expect(finals.length).toBeGreaterThan(0)
        const c1 = c1Of(finals[finals.length - 1])
        expect(c1?.fadeOutSec !== undefined && c1.fadeOutSec <= 1 + 1e-6).toBe(true)  // capped by duration - fadeIn
    })

    test("Fade wedges render at the fade fraction, absent when no fade; transform glyph tracks state (#419 V1)", async () => {
        await mountV1({ fadeInSec: 2, transform: { scale: 0.5 } })
        const clipW = getRect("timeline-clip-c1").width
        const wedgeW = getRect("timeline-clip-fadein-c1").width
        expect(Math.abs(wedgeW / clipW - 2 / 5) < 0.12).toBe(true)   // wedge width = fadeSec/duration of the clip
        expect(elementExists("timeline-clip-fadeout-c1")).toBe(false) // no fade-out wedge
        expectElement("timeline-clip-xform-c1").toHaveNonZeroSize()   // transform glyph present
        expect(elementExists("timeline-clip-xform-cA")).toBe(false)   // audio clip, no transform
    })

    test("Inspector with Transform + Fade + Audio all up audits clean (#419 V1)", async () => {
        await mountV1({ fit: "fill", transform: { scale: 0.5, opacity: 0.7 }, fadeInSec: 1, fadeOutSec: 1 })
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Inspector panel is horizontally centered on the NODE at two widths (#419 V1d, revised #444)", async () => {
        // V1d centered on the lanes body; user feedback (2026-07-12): that
        // reads as off-center (drifts right of the node by gutterWidth/2).
        // The panel now centers on the node itself.
        for (const w of [420, 640]) {
            magerie.setWindowSize(1400, 1200)
            mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph(w, 260)} /></ContextMenuProvider>)
            await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
            click("timeline-inspector-badge-vt1")
            click("timeline-clip-c1")
            const panel = getRect("timeline-inspector-vt1")
            const nodeRect = getRect("node-vt1")
            const panelCX = panel.x + panel.width / 2
            const nodeCX = nodeRect.x + nodeRect.width / 2
            expect(Math.abs(panelCX - nodeCX) < 2).toBe(true)   // centered on the node
        }
    })

    // Linked A/V pairs (#415 A2)
    // A pre-linked pair in params: video c1 (track 0) + audio cA (track 1).
    function linkedGraph(): Graph {
        const g = makeGraph()
        g.nodes[0].params = {
            width: 1280, height: 720, fps: 30,
            tracks: [
                { clips: [tclip("c1", 1, 3, { linkId: "L" })] },
                { clips: [tclip("cA", 1, 3, { kind: "audio", linkId: "L", volume: 0.7 })] },
            ],
        }
        return g
    }

    // NOTE (#419 V1e): the linked-clips feature was removed (no Unlink / Linked chip
    // / partner-highlight). detachAudio now makes an INDEPENDENT audio clip on a new
    // track below; the OP is fully covered in video-timeline-ops.test.tsx. An
    // end-to-end Detach-Audio UI test needs a pipeline-RESOLVED hasAudio source the
    // harness cannot populate (same limitation as the positive-waveform test).

    test("detachAudio's new lane sits VISUALLY BELOW the video (greater lane Y) (#419 V1f)", () => {
        // Visual pin via the lane-layout geometry (the same math the render uses):
        // a lane's on-screen Y (laneTopForTrack) for the detached audio must be
        // GREATER (lower on screen) than the video's, not merely a different index.
        const t: VideoTimelineParams["tracks"] = [{ clips: [tclip("v", 2, 4)] }, { clips: [tclip("other", 0, 1)] }]
        const out = detachAudio(t, "v")!
        const vIdx = findClip(out, "v")!.trackIndex
        const aIdx = findClip(out, out[0].clips[0].id)!.trackIndex
        const layout = computeTimelineLaneLayout(out, LANE_H)
        expect(layout.laneTopForTrack(aIdx) > layout.laneTopForTrack(vIdx)).toBe(true)  // audio lower on screen
    })

    test("no waveform on video clips or on audio clips with an unresolved source (#415 A3)", async () => {
        // c1 is a video clip (never a waveform); cA is audio-kind but its source
        // is unresolved in this graph (no upstream), so the pill stays flat.
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={linkedGraph()} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        expect(elementExists("timeline-clip-waveform-c1")).toBe(false)
        expect(elementExists("timeline-clip-waveform-cA")).toBe(false)
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a video clip's Audio toggle flips audioEnabled (#419 V1e)", async () => {
        // Video clip: the Audio toggle shows + flips audioEnabled to false.
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)  // the Inspector (all sections) is tall; window size is global test state (a prior test may shrink it)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expectElement("timeline-inspector-audiotoggle-vt1").toHaveNonZeroSize()
        actions.clear()
        click("timeline-inspector-audiotoggle-vt1")
        flushAll()
        const finals = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        expect((finals[0].value as VideoTimelineParams["tracks"])[0].clips.find(c => c.id === "c1")?.audioEnabled).toBe(false)
    })

    test("alt-drop a video source WITH audio places ONE clip with audible embedded audio (#419 V1d)", async () => {
        const actions = actionLog<NodeGraphAction>()
        const graph: Graph = {
            nodes: [
                {
                    id: "vp1", type: "videoProxy", x: 60, y: 60, width: 120, height: 80, label: "Proxy",
                    inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                    params: {
                        sourcePath: "/tmp/v.mp4", sourceGuid: "gA", duration: 3, fps: 30,
                        width: 64, height: 36, rotation: 0, hasAudio: true, codec: "avc1",  // WITH audio
                        proxyRef: "", proxyEnabled: true, proxyHeight: 540,
                    },
                },
                {
                    id: "vt1", type: "videoTimeline", x: 400, y: 60, width: 520, height: 148, label: "Timeline",
                    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={actions.push} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vp1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vp1").width > 0)
        const vp = getRect("node-vp1"), vt = getRect("node-vt1")
        drag("node-vp1", (vt.x + 120) - (vp.x + vp.width / 2), (vt.y + 100) - (vp.y + vp.height / 2), { modifiers: magerie.Modifier.Alt })
        // ONE clip lands (#419 V1d: combined A/V, no auto-pair at drop).
        await settle("one clip placed", () => getText("timeline-debug-clipcount-vt1") === "1", { budgetMs: 2000 })
        const finals = actions.ofType("paramChange").filter(a => a.paramKey === "tracks")
        const all = (finals[finals.length - 1].value as VideoTimelineParams["tracks"]).flatMap(t => t.clips)
        expect(all.length).toBe(1)
        expect(all[0].linkId).toBe(undefined)        // no auto-link
        expect(all[0].kind).toBe(undefined)          // video kind
        expect(all[0].audioEnabled).toBe(undefined)  // no audioEnabled key = embedded audio AUDIBLE
    })

    test("out-video port renders + is centerY on the node body (#410 round 5 item2b)", async () => {
        const graph: Graph = {
            nodes: [
                { ...makeGraph().nodes[0], id: "vt1" },
                {
                    id: "vm1", type: "videoMonitor", x: 700, y: 60, width: 320, height: 180, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                    params: { loop: false },
                },
            ],
            connections: [
                { id: "c-vt-vm", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" },
            ],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        // The connected out-video port dot must render and sit at the node's
        // vertical center (not stranded on the stored, pre-persist node.height).
        expectElement("port-vt1-vt1-out-video").toBeVisible()
        const body = getRect("node-vt1")
        const port = getRect("port-vt1-vt1-out-video")
        const bodyCenterY = body.y + body.height / 2
        const portCenterY = port.y + port.height / 2
        expect(Math.abs(portCenterY - bodyCenterY) < 4).toBe(true)
    })

    // Graph: proxy (source gA) -> timeline in-video-1, timeline -> monitor. The
    // timeline's clips use source "gA" (from timelineParams), so the in-video
    // wire is live.
    function wiredTimelineGraph(): Graph {
        return {
            nodes: [
                {
                    id: "vp1", type: "videoProxy", x: 60, y: 300, width: 200, height: 120, label: "Proxy",
                    inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" as const }],
                    params: { sourcePath: "/tmp/v.mp4", sourceGuid: "gA", duration: 3, fps: 30, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1", proxyRef: "", proxyEnabled: true, proxyHeight: 540 },
                },
                { ...makeGraph().nodes[0], id: "vt1", x: 340, y: 60 },
                {
                    id: "vm1", type: "videoMonitor", x: 900, y: 60, width: 320, height: 180, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                    params: { loop: false },
                },
            ],
            connections: [
                { id: "c-in", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" },
                { id: "c-out", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" },
            ],
        }
    }

    test("timeline in-video wire + connected port dot render, and survive a node drag (#410 round 7 item2)", async () => {
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={wiredTimelineGraph()} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)

        // Visible wiring: the in-video noodle renders and the connected input
        // port dot shows (only connected inputs render -> reads as dynamic ports).
        expect(magerie.findElementByTestId("connection-c-in") !== undefined).toBe(true)
        expectElement("port-vt1-vt1-in-video-1").toHaveNonZeroSize()
        // An UNconnected input has no dot.
        expect(magerie.findElementByTestId("port-vt1-vt1-in-video-2") === undefined).toBe(true)

        // During a timeline node drag, the in-video AND out-video wires still render.
        const pill = getRect("node-title-pill-vt1")
        pointerSequence([
            { type: "down", x: pill.x + pill.width / 2, y: pill.y + pill.height / 2 },
            { type: "move", x: pill.x + pill.width / 2 + 40, y: pill.y + pill.height / 2 + 40 },
        ])
        expect(magerie.findElementByTestId("connection-c-in") !== undefined).toBe(true)
        expect(magerie.findElementByTestId("connection-c-out") !== undefined).toBe(true)
        pointerSequence([{ type: "up", x: 0, y: 0 }])
    })

    test("connected in-video dot count == connections, centered stack (#410 round 7 item2)", async () => {
        const mkProxy = (id: string, guid: string, y: number) => ({
            id, type: "videoProxy", x: 60, y, width: 160, height: 100, label: id,
            inputs: [], outputs: [{ id: `${id}-out-video`, name: "V", type: "video" as const }],
            params: { sourcePath: `/tmp/${id}.mp4`, sourceGuid: guid, duration: 2, fps: 30, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1", proxyRef: "", proxyEnabled: true, proxyHeight: 540 },
        })
        const graph: Graph = {
            nodes: [
                mkProxy("p1", "gA", 60), mkProxy("p2", "gB", 220), mkProxy("p3", "gC", 380),
                { ...makeGraph().nodes[0], id: "vt1", x: 500, y: 60, params: { ...timelineParams(), tracks: [{ clips: [] }, { clips: [] }] } },
            ],
            connections: [
                { id: "w1", fromNodeId: "p1", fromPortId: "p1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" },
                { id: "w2", fromNodeId: "p2", fromPortId: "p2-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-2" },
                { id: "w3", fromNodeId: "p3", fromPortId: "p3-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-3" },
            ],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
        // 3 connected inputs -> 3 dots; the 4th (unconnected) has none.
        for (const i of [1, 2, 3]) expectElement(`port-vt1-vt1-in-video-${i}`).toHaveNonZeroSize()
        expect(magerie.findElementByTestId("port-vt1-vt1-in-video-4") === undefined).toBe(true)
        // The stack is centered on the node body: the middle dot sits at centerY.
        const body = getRect("node-vt1")
        const mid = getRect("port-vt1-vt1-in-video-2")
        expect(Math.abs((mid.y + mid.height / 2) - (body.y + body.height / 2)) < 4).toBe(true)
    })

    test("manual wire drag from a proxy does NOT connect to a timeline in-video port (#410 round 7 item2)", async () => {
        const actions = actionLog<NodeGraphAction>()
        const graph: Graph = {
            nodes: [
                {
                    id: "p1", type: "videoProxy", x: 60, y: 60, width: 160, height: 100, label: "P",
                    inputs: [], outputs: [{ id: "p1-out-video", name: "V", type: "video" as const }],
                    params: { sourcePath: "/tmp/p1.mp4", sourceGuid: "gA", duration: 2, fps: 30, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1", proxyRef: "", proxyEnabled: true, proxyHeight: 540 },
                },
                { ...makeGraph().nodes[0], id: "vt1", x: 400, y: 60 },
            ],
            connections: [],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
        // Drag a wire from the proxy output to a timeline input: it must NOT
        // connect (alt-drag is the only path; the timeline is not a valid target).
        connectPorts("p1", "p1-out-video", "vt1", "vt1-in-video-1")
        flushAll()
        expect(actions.ofType("addConnection").some(a => a.connection?.toNodeId === "vt1")).toBe(false)
    })

    test("deleting the last clip of a source prunes its managed wire (#410 round 7 item2)", async () => {
        const actions = actionLog<NodeGraphAction>()
        const graph: Graph = {
            nodes: [
                {
                    id: "p1", type: "videoProxy", x: 60, y: 60, width: 160, height: 100, label: "P",
                    inputs: [], outputs: [{ id: "p1-out-video", name: "V", type: "video" as const }],
                    params: { sourcePath: "/tmp/p1.mp4", sourceGuid: "gA", duration: 2, fps: 30, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1", proxyRef: "", proxyEnabled: true, proxyHeight: 540 },
                },
                { ...makeGraph().nodes[0], id: "vt1", x: 400, y: 60, params: { ...timelineParams(), tracks: [{ clips: [tclip("cX", 0, 2)] }, { clips: [] }] } },
            ],
            connections: [
                { id: "w1", fromNodeId: "p1", fromPortId: "p1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1", managed: true },
            ],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-cX').width > 0", () => getRect("timeline-clip-cX").width > 0)
        expect(magerie.findElementByTestId("connection-w1") !== undefined).toBe(true)
        // Delete the only clip (menu Delete = index 7, #991) -> source gA
        // leaves every clip -> its managed wire is pruned (own removeConnections).
        await openMenu("timeline-clip-cX")
        click("context-menu-item-7")
        flushAll()
        expect(actions.ofType("removeConnections").some(a => (a.connectionIds ?? []).includes("w1"))).toBe(true)
        expect(magerie.findElementByTestId("connection-w1") === undefined).toBe(true)
    })

    test("Inspector badge toggles the panel; empty state without a selection (#410 round 7 item3)", async () => {
        await mountTimeline()
        expect(magerie.findElementByTestId("timeline-inspector-vt1") === undefined).toBe(true)  // closed
        click("timeline-inspector-badge-vt1")
        expectElement("timeline-inspector-vt1").toHaveNonZeroSize()  // open
        expect(getText("timeline-inspector-empty-vt1")).toBe("Select a clip")
    })

    test("Inspector populates the selected clip's rows (#410 round 7 item3)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expect(magerie.findElementByTestId("timeline-inspector-empty-vt1") === undefined).toBe(true)
        expectElement("timeline-inspector-source-vt1").toHaveNonZeroSize()
        expectElement("timeline-inspector-speed-vt1").toHaveNonZeroSize()
    })

    test("Inspector Speed slider commits exactly one tracks paramChange (#410 round 7 item3)", async () => {
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)  // the Inspector (all sections) is tall; window size is global test state (a prior test may shrink it)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        actions.clear()  // ignore selection-related actions
        drag("timeline-inspector-speed-vt1", 100, 0)  // drag the speed slider right
        flushAll()
        // Exactly ONE final (non-interim) tracks paramChange for the gesture.
        const finals = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        const t = finals[0].value as VideoTimelineParams["tracks"]
        const c1 = t[0].clips.find(c => c.id === "c1")
        // Speed changed from 1, and duration reflects it (setClipSpeed holds the
        // source span, so duration = span / speed).
        expect(c1 !== undefined && Math.abs(c1.speed - 1) > 1e-6).toBe(true)
        expect(c1 !== undefined && Math.abs(c1.duration - 5) > 1e-6).toBe(true)
    })

    test("clip context menu no longer has Speed entries (#410 round 7 item3)", async () => {
        await mountTimeline()
        await openMenu("timeline-clip-c1")
        // #991: Focus(0), sep(1), Split(2), Merge(3), Extend to End(4),
        // Add Dissolve(5), sep(6), Delete(7), Ripple Delete(8) - no Speed, nothing after Ripple.
        expect(magerie.findElementByTestId("context-menu-item-7") !== undefined).toBe(true)
        expect(magerie.findElementByTestId("context-menu-item-8") !== undefined).toBe(true)
        expect(magerie.findElementByTestId("context-menu-item-9") === undefined).toBe(true)
    })

    test("auditLayout clean with the Inspector open (#410 round 7 item3)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Inspector panel anchors below the pill with no overlap at 2 and 4 tracks (#410 round 8)", async () => {
        for (const trackCount of [2, 4]) {
            const graph = makeGraph()
            graph.nodes[0].params = { ...timelineParams(), tracks: Array.from({ length: trackCount }, () => ({ clips: [] })) }
            mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
            await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)
            click("timeline-inspector-badge-vt1")
            const pill = getRect("node-title-pill-vt1")
            const panel = getRect("timeline-inspector-vt1")
            expect(panel.y > pill.y + pill.height).toBe(true)  // strictly below the pill
        }
    })

    test("Inspector quick chip sets speed with one commit; active chip reflects speed (#410 round 8)", async () => {
        const actions = actionLog<NodeGraphAction>()
        magerie.setWindowSize(1400, 1200)  // the Inspector (all sections) is tall; window size is global test state (a prior test may shrink it)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={makeGraph()} onAction={actions.push} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        // c1 starts at speed 1 -> the 1x chip is active (accent background).
        expectElement("timeline-inspector-chip-1-vt1").toHaveStyle({ backgroundColor: "#3fc7eb" })
        actions.clear()
        click("timeline-inspector-chip-2-vt1")  // one click = one undoable commit to 2x
        flushAll()
        const finals = actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim)
        expect(finals.length).toBe(1)
        const c1 = (finals[0].value as VideoTimelineParams["tracks"])[0].clips.find(c => c.id === "c1")
        expect(c1 !== undefined && Math.abs(c1.speed - 2) < 1e-6).toBe(true)
        // The 2x chip is now active, the 1x chip is not.
        expect(getText("timeline-inspector-speedvalue-vt1")).toBe("2.00x")
        expectElement("timeline-inspector-chip-2-vt1").toHaveStyle({ backgroundColor: "#3fc7eb" })
    })

    test("Inspector empty-state keeps the panel width stable (#410 round 8)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        const emptyWidth = getRect("timeline-inspector-vt1").width
        click("timeline-clip-c1")  // select -> populated
        const filledWidth = getRect("timeline-inspector-vt1").width
        expect(Math.abs(emptyWidth - filledWidth) < 1).toBe(true)
    })

    test("Inspector text meets WCAG AA (header, value row, chip label) (#410 round 8)", async () => {
        await mountTimeline()
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c1")
        expectElement("timeline-inspector-source-vt1").toMeetWCAG("AA")
        expectElement("timeline-inspector-start-vt1").toMeetWCAG("AA")
        expectElement("timeline-inspector-chiplabel-1-vt1").toMeetWCAG("AA")
    })

    test("scrub drives + playback follows a downstream monitor transport (#410 round 5 item4)", async () => {
        const store = new PlaybackStore()
        const graph: Graph = {
            nodes: [
                { ...makeGraph().nodes[0], id: "vt1" },
                {
                    id: "vm1", type: "videoMonitor", x: 800, y: 60, width: 320, height: 180, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                    params: { loop: false },
                },
            ],
            connections: [
                { id: "c-vt-vm", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" },
            ],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} playbackStore={store} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)

        // Fake transport for vm1 (overwrites the monitor's real, session-less handle
        // via BFS-discovered id). We control its status to drive both directions.
        const seeks: number[] = []
        let paused = 0
        let fake = { time: 0, duration: 10, playing: true }
        store.registerVideoTransport("vm1", {
            seek: (t: number) => seeks.push(t),
            play: () => {},
            pause: () => { paused++; fake = { ...fake, playing: false } },
            getStatus: () => fake,
        })

        // (a) Scrubbing the ruler pauses the playing monitor + seeks it.
        drag("timeline-ruler-vt1", 80, 0)
        expect(paused > 0).toBe(true)
        expect(seeks.length > 0).toBe(true)
        expect(seeks[seeks.length - 1] >= seeks[0]).toBe(true)  // rightward drag -> non-decreasing times

        // (b) A playing monitor's published time drives the playhead.
        fake = { time: 3, duration: 10, playing: true }
        store.publishVideoTransport()
        await settle("Math.abs(parseFloat(getText('timeline-debug-playhead-vt1')) - 3) < 0.1", () => Math.abs(parseFloat(getText("timeline-debug-playhead-vt1")) - 3) < 0.1, { budgetMs: 2000 })
    })

    test("monitor registers a transport on mount + unregisters on unmount (#410 round 5 item4)", async () => {
        const store = new PlaybackStore()
        const monitorGraph: Graph = {
            nodes: [{
                id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 320, height: 180, label: "Monitor",
                inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                params: { loop: false },
            }],
            connections: [],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={monitorGraph} playbackStore={store} /></ContextMenuProvider>)
        await settle("store.videoTransportCount() === 1", () => store.videoTransportCount() === 1, { budgetMs: 2000 })
        // Remount without the monitor: the old monitor unmounts and unregisters.
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} playbackStore={store} /></ContextMenuProvider>)
        expect(store.videoTransportCount()).toBe(0)
    })

    test("layout audits clean at default and large sizes", async () => {
        await mountTimeline()
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)

        await mountTimeline(700, 300)
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

// What WindowsPointer itself does with a wheel message: injectScroll starts
// past it, at App::OnScroll.
describeIf(canSendNativeWheel, "Video Timeline: a Windows mouse wheel through the window procedure", () => {
    test("Shift+wheel pans the time; the plain wheel zooms toward the pointer", async () => {
        await mountTimeline()
        const off = () => parseFloat(getText("timeline-debug-offset-vt1"))
        const lanes = getRect("timeline-lanes-vt1")
        const x = Math.round(lanes.x + lanes.width * 0.6)
        const y = Math.round(lanes.y + lanes.height / 2)
        expect(off()).toBe(0)
        // Wheel toward you with Shift: later times.
        nativeWheel(x, y, -1, { shift: true })
        expect(off()).toBeGreaterThan(0.1)
        const before = getRect("timeline-clip-c1").width
        nativeWheel(x, y, 1)
        await settle("the clip to widen", () => getRect("timeline-clip-c1").width > before + 2, { budgetMs: 2000 })
    })
}, { platformGated: magerie.platform !== "windows" })

describe("Timeline click-to-select via a downstream monitor pick (#419 V1f)", () => {
    function pickGraph(topLaneDisabled = false): Graph {
        return {
            nodes: [
                {
                    ...makeGraph().nodes[0], id: "vt1",
                    params: {
                        width: 1000, height: 1000, fps: 30,
                        tracks: [
                            { clips: [tclip("c1", 0, 5)] },                                   // bottom lane (index 0)
                            { clips: [tclip("c2", 0, 2)], ...(topLaneDisabled ? { enabled: false } : {}) },  // top lane (index 1)
                        ],
                    },
                },
                {
                    id: "vm1", type: "videoMonitor", x: 800, y: 60, width: 320, height: 320, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                    params: { loop: false },
                },
            ],
            connections: [
                { id: "c-vt-vm", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" },
            ],
        }
    }

    test("pick selects the TOPMOST enabled video clip at the playhead; empty raster deselects", async () => {
        const store = new PlaybackStore()
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={pickGraph()} playbackStore={store} /></ContextMenuProvider>)
        await settle("!!store.getVideoPick('vm1')", () => !!store.getVideoPick("vm1"), { budgetMs: 2000 })
        const pick = store.getVideoPick("vm1")!

        // At t=1 the top lane's c2 [0,2) covers the raster center -> topmost wins.
        pick(0.5, 0.5, 1); flushAll()
        expect(getText("timeline-debug-selected-vt1")).toBe("c2")

        // At t=3 only c1 [0,5) (bottom lane) is live there.
        pick(0.5, 0.5, 3); flushAll()
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")

        // A click well outside every clip rect (past the letterbox) deselects.
        pick(5, 5, 3); flushAll()
        expect(getText("timeline-debug-selected-vt1")).toBe("none")
    })

    test("a clip on a DISABLED lane is not pickable (falls through to the lane below)", async () => {
        const store = new PlaybackStore()
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={pickGraph(true)} playbackStore={store} /></ContextMenuProvider>)
        await settle("!!store.getVideoPick('vm1')", () => !!store.getVideoPick("vm1"), { budgetMs: 2000 })
        const pick = store.getVideoPick("vm1")!
        // Top lane (c2) disabled: at t=1 the pick skips it and selects c1 below.
        pick(0.5, 0.5, 1); flushAll()
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")
    })
})

describe("resolveVideoDropSource (#423)", () => {
    type N = { id: string; type: string; params?: Record<string, unknown> }
    type C = { fromNodeId: string; toNodeId: string; toPortId: string }
    const conn = (from: string, to: string, port = `${to}-in-video`): C => ({ fromNodeId: from, toNodeId: to, toPortId: port })

    test("returns the node itself when it already carries a sourceGuid (0 hops)", () => {
        const nodes: N[] = [{ id: "vr", type: "videoRender", params: { sourceGuid: "g" } }]
        expect(resolveVideoDropSource("vr", nodes, [])?.id).toBe("vr")
    })

    test("walks 1 hop: a Monitor showing a Render resolves to the Render", () => {
        const nodes: N[] = [
            { id: "vr", type: "videoRender", params: { sourceGuid: "gR" } },
            { id: "vm", type: "videoMonitor", params: {} },
        ]
        const resolved = resolveVideoDropSource("vm", nodes, [conn("vr", "vm")])
        expect(resolved?.id).toBe("vr")
    })

    test("walks 2 hops: Monitor -> Monitor -> Render", () => {
        const nodes: N[] = [
            { id: "vr", type: "videoRender", params: { sourceGuid: "gR" } },
            { id: "vm2", type: "videoMonitor", params: {} },
            { id: "vm1", type: "videoMonitor", params: {} },
        ]
        const conns = [conn("vr", "vm2"), conn("vm2", "vm1")]
        expect(resolveVideoDropSource("vm1", nodes, conns)?.id).toBe("vr")
    })

    test("a cycle terminates and resolves to null", () => {
        const nodes: N[] = [
            { id: "a", type: "videoMonitor", params: {} },
            { id: "b", type: "videoMonitor", params: {} },
        ]
        const conns = [conn("a", "b"), conn("b", "a")]
        expect(resolveVideoDropSource("a", nodes, conns)).toBe(null)
    })

    test("a Monitor fed by a Timeline (no guid'd source upstream) resolves to null", () => {
        const nodes: N[] = [
            { id: "vt", type: "videoTimeline", params: {} },
            { id: "vm", type: "videoMonitor", params: {} },
        ]
        // Monitor <- Timeline; the timeline has no in-video feeder -> dead end.
        expect(resolveVideoDropSource("vm", nodes, [conn("vt", "vm")])).toBe(null)
    })

    test("a bare source with no guid and no feeder resolves to null", () => {
        expect(resolveVideoDropSource("vm", [{ id: "vm", type: "videoMonitor", params: {} }], [])).toBe(null)
    })
})

// View-state survival across remounts (#455 follow-up)
// Subgraph enter/exit remounts the board; the Timeline's zoom/offset live in
// component state and used to re-derive on mount, so an F-framed view came
// back different (user-reported). The module store in timelineChrome now
// preserves it. Unique node id: the store is process-lifetime, so this test
// must not touch other tests' timelines (vt1).

import { loadTimelineViewState, saveTimelineViewState } from "../src/node-graph/video/timelineView"


describe("timeline view-state survives remounts (#455)", () => {
    test("zoom set before a remount is restored; F-framed view is stable across nav", async () => {
        function viewGraph(): Graph {
            return {
                nodes: [{
                    id: "vt-view", type: "videoTimeline", x: 60, y: 60, width: 520, height: 260,
                    label: "Video Timeline",
                    inputs: [{ id: "vt-view-in-video-1", name: "Video 1", type: "video" }],
                    outputs: [{ id: "vt-view-out-video", name: "Video", type: "video" }],
                    params: { width: 1280, height: 720, fps: 30, tracks: [{ clips: [
                        { id: "vc1", sourceGuid: "gA", timelineStart: 2, duration: 3, sourceIn: 0, speed: 1 },
                    ] }] } as unknown as Record<string, unknown>,
                }],
                connections: [],
            }
        }
        magerie.setWindowSize(1400, 1200)
        // Same explicit documentKey across BOTH mounts = same document (what
        // subgraph enter/exit looks like); the wrapper otherwise mints a
        // fresh key per mount precisely so tests do not share view state.
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={viewGraph()} viewStateScope={424242} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-vc1').width > 0", () => getRect("timeline-clip-vc1").width > 0)
        const defaultPx = parseFloat(getText("timeline-debug-pxpersec-vt-view"))

        // Focus the clip via the menu (the F behavior): zoom changes.
        await openMenu("timeline-clip-vc1")
        click("context-menu-item-0")   // Focus
        await settle("the zoom to change", () =>
            Math.abs(parseFloat(getText("timeline-debug-pxpersec-vt-view")) - defaultPx) > 0.5)
        const framedPx = parseFloat(getText("timeline-debug-pxpersec-vt-view"))
        // The debug text rounds to one decimal; the store holds full precision.
        expect(Math.abs((loadTimelineViewState(424242, "vt-view")?.pxPerSec ?? 0) - framedPx) < 0.1).toBe(true)

        // REMOUNT (what subgraph enter/exit does): the framed view returns.
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={viewGraph()} viewStateScope={424242} /></ContextMenuProvider>)
        await settle("getRect('timeline-clip-vc1').width > 0", () => getRect("timeline-clip-vc1").width > 0)
        const restoredPx = parseFloat(getText("timeline-debug-pxpersec-vt-view"))
        expect(Math.abs(restoredPx - framedPx) < 0.01).toBe(true)

        // Unit: the store round-trips.
        saveTimelineViewState(7, "vt-view-x", 123, 4.5)
        expect(loadTimelineViewState(7, "vt-view-x")).toEqual({ pxPerSec: 123, offsetSec: 4.5 })
        expect(loadTimelineViewState(8, "vt-view-x")).toBe(undefined)   // scoped by document
    })
})
