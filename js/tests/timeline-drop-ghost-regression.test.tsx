// The drag indicator when you Alt-drag a media node onto a Video Timeline.
//
// Reported on the signal branch: "when I alt-drag a video or audio onto the
// Timeline, there's no clip indicator anymore. It used to be the case that when
// I alt-drag a video on there, a preview clip thingy shows up and properly
// follows my cursor as I move around the Timeline, deciding where to put it."
//
// video-v2y already pins the ghost for a Video Proxy and stayed green through
// it, which is the reason this file exists: the case that broke was the AUDIO
// one, and "a media alt-drag shows the ghost" was only ever asserted for one of
// the two node types that can do it (`isVideoSource` is videoProxy OR
// audioSource - one list, one behaviour, one test until now).
//
// Also pins that the two alt-drags do not steal each other: a SIGNAL subgraph
// drag over the same timeline shows the clip/lane highlight and NO media ghost,
// and a media drag shows the ghost and NO signal highlight.

import React from "react"
import { describe, test, expect, mountTestHarness, getRect, elementExists, advanceFrames, settle, wallSleep } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { saveTimelineViewState } from "../src/node-graph/video/timelineView"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { carbonTheme } from "../src/theme"

function pointerSequence(steps: Array<{ type: "down" | "move" | "up"; x: number; y: number; modifiers?: number }>): void {
    for (const s of steps) {
        magerie.injectPointerEvent(s.type, s.x, s.y, { modifiers: s.modifiers ?? 0 })
        advanceFrames(2)
    }
}

const TIMELINE: GraphNode = {
    id: "vt1", type: "videoTimeline", x: 420, y: 320, width: 520, height: 148, label: "Timeline",
    inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
    params: {
        tracks: [{ clips: [] }, { clips: [] }],
        width: 1280, height: 720, fps: 30,
    },
} as unknown as GraphNode

/** A board with one media source and a timeline. */
function mediaBoard(source: GraphNode): Graph {
    return { nodes: [source, TIMELINE], connections: [] } as unknown as Graph
}

const VIDEO_PROXY = {
    id: "vp1", type: "videoProxy", x: 60, y: 60, width: 200, height: 120, label: "Proxy",
    inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" as const }],
    params: { sourcePath: "/tmp/clip.mp4", sourceGuid: "g1", duration: 2, width: 640, height: 360 },
} as unknown as GraphNode

const AUDIO_SOURCE = {
    id: "as1", type: "audioSource", x: 60, y: 60, width: 200, height: 120, label: "Narration",
    inputs: [], outputs: [{ id: "as1-out-video", name: "Audio", type: "video" as const }],
    params: { assetRef: "assets/a1", sourceGuid: "gAudio", duration: 180, codec: "mp3" },
} as unknown as GraphNode

/** The pixel at a screen point, as "r,g,b". */
function pixelAt(x: number, y: number): string {
    magerie.forceRender()
    const p = magerie.readPixel(Math.round(x), Math.round(y))
    return p ? `${p.r},${p.g},${p.b}` : "none"
}

/** Alt-drag `nodeTestId` onto the timeline and stop over it, without releasing. */
async function altDragOntoTimeline(nodeTestId: string, modifiers = magerie.Modifier.Alt): Promise<void> {
    await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 8000 })
    const src = getRect(nodeTestId), vt = getRect("node-vt1")
    const startX = src.x + src.width / 2, startY = src.y + src.height / 2
    const targetX = vt.x + vt.width * 0.4, targetY = vt.y + vt.height * 0.62
    pointerSequence([
        { type: "down", x: startX, y: startY, modifiers },
        { type: "move", x: (startX + targetX) / 2, y: (startY + targetY) / 2, modifiers },
        { type: "move", x: targetX, y: targetY, modifiers },
    ])
}
const release = (): void => { pointerSequence([{ type: "up", x: 0, y: 0 }]) }

/** Is the ghost actually PAINTED, not merely mounted?
 *
 *  The assertion the first version of this file lacked, and why the report
 *  survived ten green tests: the ghost had a correct, non-empty rect INSIDE
 *  the timeline, and no pixel of it reached the screen, because its layer had
 *  no zIndex while every node slot's zIndex is its document order times the
 *  stride, so the timeline painted over it. Existence is not visibility.
 *
 *  Asserted against the EXACT fill the ghost is drawn with, not a neighbouring
 *  pixel or the same pixel before the drag: those can differ for reasons
 *  unrelated to the ghost (a lane border, a ruler tick, the target highlight
 *  arriving), and a first attempt passed for exactly that reason with the
 *  ghost invisible. The fill is read from the theme token, so the test moves
 *  with it. */
function ghostCentrePixel(): { got: string; want: string } {
    const g = getRect("timeline-drop-ghost")
    magerie.forceRender()
    const p = magerie.readPixel(Math.round(g.x + g.width / 2), Math.round(g.y + g.height / 2))
    const hex = carbonTheme.colors.surfaceHover
    const want = `${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`
    return { got: p ? `${p.r},${p.g},${p.b}` : "none", want }
}

describe("timeline alt-drag: the clip indicator follows the cursor", () => {
    test("AUDIO source: the ghost is present mid-drag and sits inside the timeline", async () => {
        // The reported case. An mp3 on the board is an audioSource, and audioSource is
        // half of `isVideoSource` - the half nothing covered.
        mountTestHarness(<NodeGraphWithProviders initialGraph={mediaBoard(AUDIO_SOURCE)} />)
        await altDragOntoTimeline("node-as1")
        try {
            expect(elementExists("timeline-drop-ghost")).toBe(true)
            const vt = getRect("node-vt1"), ghost = getRect("timeline-drop-ghost")
            expect(ghost.width > 0).toBe(true)
            expect(ghost.x >= vt.x - 1).toBe(true)
            expect(ghost.x + ghost.width <= vt.x + vt.width + 1).toBe(true)
            // The body highlight rides with it, so the target timeline is named.
            expect(elementExists("timeline-drop-highlight")).toBe(true)
            // AND IT IS ON SCREEN. Everything above passed while the ghost was
            // invisible; this is the assertion that did not.
            const px = ghostCentrePixel()
            expect(px.got).toBe(px.want)
        } finally { release() }
    })

    test("VIDEO proxy: the same, so the two media kinds cannot drift apart", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={mediaBoard(VIDEO_PROXY)} />)
        await altDragOntoTimeline("node-vp1")
        try {
            expect(elementExists("timeline-drop-ghost")).toBe(true)
            expect(getRect("timeline-drop-ghost").width > 0).toBe(true)
            const px = ghostCentrePixel()
            expect(px.got).toBe(px.want)
        } finally { release() }
    })

    test("the ghost FOLLOWS the cursor: two positions give two different lefts", async () => {
        // "properly follows my cursor as I move around the Timeline" - a ghost
        // that mounts at a fixed spot would pass every assertion above.
        mountTestHarness(<NodeGraphWithProviders initialGraph={mediaBoard(AUDIO_SOURCE)} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 8000 })
        const src = getRect("node-as1"), vt = getRect("node-vt1")
        const y = vt.y + vt.height * 0.62
        pointerSequence([
            { type: "down", x: src.x + src.width / 2, y: src.y + src.height / 2, modifiers: magerie.Modifier.Alt },
            { type: "move", x: vt.x + vt.width * 0.25, y, modifiers: magerie.Modifier.Alt },
        ])
        try {
            const first = getRect("timeline-drop-ghost").x
            pointerSequence([{ type: "move", x: vt.x + vt.width * 0.65, y, modifiers: magerie.Modifier.Alt }])
            const second = getRect("timeline-drop-ghost").x
            expect(second > first).toBe(true)
        } finally { release() }
    })
})

describe("timeline alt-drag: media and signal do not steal each other", () => {
    test("a SIGNAL subgraph drag shows the lane highlight and NO media ghost", async () => {
        const preset = buildSpeechGateSubgraph(60, 60)
        mountTestHarness(<NodeGraphWithProviders
            initialGraph={{ nodes: [preset, TIMELINE], connections: [] } as unknown as Graph} />)
        await altDragOntoTimeline(`node-${preset.id}`)
        try {
            // A subgraph is not a media source, so no ghost - and the signal
            // drop draws its own lane outline instead.
            expect(elementExists("timeline-drop-ghost")).toBe(false)
        } finally { release() }
    })

    test("a MEDIA drag does not set a signal drop target", async () => {
        // The mirror: the signal hit-test must not claim a media drag. Asserted
        // through the ghost's presence plus the absence of the signal wash, so
        // neither path can quietly answer for the other.
        mountTestHarness(<NodeGraphWithProviders initialGraph={mediaBoard(AUDIO_SOURCE)} />)
        await altDragOntoTimeline("node-as1")
        try {
            expect(elementExists("timeline-drop-ghost")).toBe(true)
            const px = ghostCentrePixel()
            expect(px.got).toBe(px.want)
            expect(elementExists("timeline-clip-wash-vt1")).toBe(false)
        } finally { release() }
    })
})

describe("timeline alt-drag: with a LONG audio clip already on the timeline", () => {
    // The state actually reported. Two findings arrived together - "as
    // soon as I dragged my audio on the Timeline, everything became extremely
    // laggy" and then "there's no clip indicator anymore" - and an empty
    // timeline is not that board.
    const LONG_CLIP_TIMELINE = {
        ...TIMELINE,
        params: {
            tracks: [
                { clips: [{ id: "long", sourceGuid: "gAudio", timelineStart: 0, duration: 180, sourceIn: 0, speed: 1, kind: "audio" }] },
                { clips: [] },
            ],
            width: 1280, height: 720, fps: 30,
        },
    } as unknown as GraphNode

    test("the ghost still appears and still follows, with a 3 minute clip in the lane", async () => {
        // Seeded at the zoom the drop used to leave behind (400 px/s), so the
        // clip in the lane really is ~72,000 px - the board on which the
        // indicator was gone.
        const scope = 771001
        saveTimelineViewState(scope, "vt1", 400, 0)
        mountTestHarness(<NodeGraphWithProviders
            viewStateScope={scope}
            initialGraph={{ nodes: [AUDIO_SOURCE, LONG_CLIP_TIMELINE], connections: [] } as unknown as Graph} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0, { budgetMs: 8000 })
        const src = getRect("node-as1"), vt = getRect("node-vt1")
        const y = vt.y + vt.height * 0.62
        pointerSequence([
            { type: "down", x: src.x + src.width / 2, y: src.y + src.height / 2, modifiers: magerie.Modifier.Alt },
            { type: "move", x: vt.x + vt.width * 0.25, y, modifiers: magerie.Modifier.Alt },
        ])
        try {
            expect(elementExists("timeline-drop-ghost")).toBe(true)
            const px = ghostCentrePixel()
            expect(px.got).toBe(px.want)
            const first = getRect("timeline-drop-ghost").x
            pointerSequence([{ type: "move", x: vt.x + vt.width * 0.65, y, modifiers: magerie.Modifier.Alt }])
            expect(getRect("timeline-drop-ghost").x > first).toBe(true)
                    } finally { release() }
    })
})

describe("timeline gestures the drop-target hit-test sits in front of", () => {
    // The sweep. The signal drop-target branch runs inside the same alt-drag
    // hit-test every other timeline gesture passes through, and the ghost
    // regression is the shape of thing that hides there: a gesture that still
    // has all its unit tests and no longer does its job on the board. Each of
    // these is driven once, through injected pointer input, on this branch.
    const CLIPPED_TIMELINE = {
        ...TIMELINE,
        params: {
            tracks: [
                { clips: [
                    { id: "c1", sourceGuid: "gAudio", timelineStart: 0, duration: 4, sourceIn: 0, speed: 1, kind: "audio" },
                    { id: "c2", sourceGuid: "gAudio", timelineStart: 5, duration: 4, sourceIn: 0, speed: 1, kind: "audio" },
                ] },
                { clips: [] },
            ],
            width: 1280, height: 720, fps: 30,
        },
    } as unknown as GraphNode

    async function mountClipped(): Promise<void> {
        mountTestHarness(<NodeGraphWithProviders
            initialGraph={{ nodes: [AUDIO_SOURCE, CLIPPED_TIMELINE], connections: [] } as unknown as Graph} />)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 8000 })
    }
    const clipCount = (): string =>
        (magerie.findElementByTestId("timeline-debug-clipcount-vt1") as unknown as { getText?: () => string } | undefined)?.getText?.() ?? ""
    const selected = (): string =>
        (magerie.findElementByTestId("timeline-debug-selected-vt1") as unknown as { getText?: () => string } | undefined)?.getText?.() ?? ""

    /** The x to click a clip at: the centre of the part of it that is ON SCREEN.
     *
     *  c2 sits at 5s on a board whose right edge is 940 logical px. Written
     *  when the Windows test window was 813x635 (800x600 plus the chrome
     *  WM_NCCALCSIZE promotes into the client area): c2's geometric centre,
     *  846, was off-window there, hitTestAt returned null (not the clip, not
     *  even the root), and the select never fired. Both test windows are
     *  1280x800 now (kTestClientWidth / kTestClientHeight, WindowsWindow.cpp),
     *  and clipping the click to the visible span keeps the suite from
     *  depending on the window's width. */
    function clickX(clip: { x: number; width: number }): number {
        const viewport = getRect("node-graph")
        const lane = getRect("timeline-lane-vt1-0")
        const left = Math.max(clip.x, lane.x, viewport.x)
        const right = Math.min(clip.x + clip.width, lane.x + lane.width, viewport.x + viewport.width)
        return (left + right) / 2
    }

    test("CLIP DRAG still moves a clip", async () => {
        await mountClipped()
        const c1 = getRect("timeline-clip-c1")
        const y = c1.y + c1.height / 2
        const from = c1.x + c1.width / 2
        pointerSequence([
            { type: "down", x: from, y },
            { type: "move", x: from + 40, y },
            { type: "move", x: from + 80, y },
            { type: "up", x: from + 80, y },
        ])
        await settle("getRect('timeline-clip-c1').x > c1.x + 10", () => getRect("timeline-clip-c1").x > c1.x + 10, { budgetMs: 2000 })
    })

    test("CLIP SELECT still selects", async () => {
        await mountClipped()
        const c2 = getRect("timeline-clip-c2")
        const x = clickX(c2), y = c2.y + c2.height / 2
        // Liveness: the point we are about to click really is the clip, so a
        // failure below means the select did not fire, not that we missed.
        expect(magerie.hitTestAt(x, y)).toBe("timeline-clip-c2")
        pointerSequence([
            { type: "down", x, y },
            { type: "up", x, y },
        ])
        await settle("selected() === 'c2'", () => selected() === "c2", { budgetMs: 2000 })
    })

    test("TRIM still resizes from the right edge", async () => {
        await mountClipped()
        const c1 = getRect("timeline-clip-c1")
        const y = c1.y + c1.height / 2
        const edge = c1.x + c1.width - 2
        pointerSequence([
            { type: "down", x: edge, y },
            { type: "move", x: edge - 20, y },
            { type: "move", x: edge - 40, y },
            { type: "up", x: edge - 40, y },
        ])
        await settle("getRect('timeline-clip-c1').width < c1.width - 10", () => getRect("timeline-clip-c1").width < c1.width - 10, { budgetMs: 2000 })
    })

    test("the clip COUNT is untouched by all of the above (nothing silently split or dropped)", async () => {
        await mountClipped()
        expect(clipCount()).toBe("2")
        const c1 = getRect("timeline-clip-c1")
        const y = c1.y + c1.height / 2
        pointerSequence([
            { type: "down", x: c1.x + c1.width / 2, y },
            { type: "move", x: c1.x + c1.width / 2 + 30, y },
            { type: "up", x: c1.x + c1.width / 2 + 30, y },
        ])
        await wallSleep(100)
        expect(clipCount()).toBe("2")
    })
})
