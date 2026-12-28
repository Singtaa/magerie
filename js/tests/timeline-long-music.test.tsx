// A long music video on the Timeline (#991): a 19:42 mix under 10 s clips.
// Extend to End runs a clip to the composition's end in one step (looping it
// when its source runs out), F fits the whole composition however long, and a
// drop on a lane taken at that time never lands somewhere else silently.

import React from "react"
import { describe, test, expect, mountTestHarness, rightClick, click, getRect, getText, elementExists, pointerSequence, settle, expectElement, auditLayout } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { extendClipToEnd, findClip } from "../src/video"
import type { TimelineClip, TimelineTrack } from "../src/video"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

const MIX = 1182.49   // a real mix, 19:42

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

describe("Extend to End (#991)", () => {
    const tracks = (): TimelineTrack[] => [
        { clips: [tclip("mix", 0, MIX, { sourceGuid: "gMix", kind: "audio" })] },
        { clips: [tclip("rain", 0, 10, { sourceGuid: "gRain", loop: true })] },
        { clips: [tclip("pond", 0, 10, { sourceGuid: "gPond" })] },
    ]
    const src = (g: string) => ({ gMix: MIX, gRain: 2, gPond: 10, gLong: 5000 } as Record<string, number>)[g]

    test("a looped clip runs to the latest end of the other clips", () => {
        const next = extendClipToEnd(tracks(), "rain", src)!
        const c = findClip(next, "rain")!.clip
        expect(c.duration).toBeCloseTo(MIX, 6)
        expect(c.loop).toBe(true)
    })

    test("a clip whose source runs out first turns Loop on", () => {
        const c = findClip(extendClipToEnd(tracks(), "pond", src)!, "pond")!.clip
        expect(c.loop).toBe(true)
        expect(c.duration).toBeCloseTo(MIX, 6)
    })

    test("a source long enough reaches the end without looping", () => {
        const t = tracks()
        t[2].clips[0] = tclip("pond", 0, 10, { sourceGuid: "gLong" })
        const c = findClip(extendClipToEnd(t, "pond", src)!, "pond")!.clip
        expect(c.loop).toBe(undefined)
        expect(c.duration).toBeCloseTo(MIX, 6)
    })

    test("it stops at the next clip on its own lane", () => {
        const t = tracks()
        t[1].clips.push(tclip("later", 600, 10, { sourceGuid: "gRain" }))
        const c = findClip(extendClipToEnd(t, "rain", src)!, "rain")!.clip
        expect(c.duration).toBeCloseTo(600, 6)
    })

    test("nothing to do once the clip reaches the end, or for the clip that IS the end", () => {
        const done = extendClipToEnd(tracks(), "rain", src)!
        expect(extendClipToEnd(done, "rain", src)).toBe(null)
        expect(extendClipToEnd(tracks(), "mix", src)).toBe(null)
        expect(extendClipToEnd(tracks(), "nope", src)).toBe(null)
    })
})

function musicGraph(): Graph {
    return {
        nodes: [{
            id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 200, label: "Video Timeline",
            inputs: [1, 2, 3, 4].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
            params: {
                width: 1280, height: 720, fps: 30,
                tracks: [
                    { clips: [tclip("cMix", 0, MIX, { sourceGuid: "gB" })] },
                    { clips: [tclip("cRain", 0, 10, { loop: true })] },
                ],
            },
        }],
        connections: [],
    }
}

async function openMenu(targetTestId: string): Promise<void> {
    rightClick(targetTestId)
    await settle("the context menu", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
}

const lastTracks = (actions: NodeGraphAction[]): TimelineTrack[] | undefined => {
    for (let i = actions.length - 1; i >= 0; i--) {
        const a = actions[i]
        if (a.type === "paramChange" && a.nodeId === "vt1" && a.paramKey === "tracks") return a.value as TimelineTrack[]
    }
    return undefined
}

describe("a 19:42 mix on the Timeline (#991)", () => {
    test("Fit shows the whole mix, with a readable ruler", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={musicGraph()} /></ContextMenuProvider>)
        await settle("the Timeline", () => getRect("timeline-clip-cRain").width > 0)
        await openMenu("timeline-ruler-vt1")
        expect(getText("context-menu-item-4-label")).toBe("Fit")
        click("context-menu-item-4")
        await settle("the zoom below the old 4 px/s floor", () => parseFloat(getText("timeline-debug-pxpersec-vt1")) < 4)
        const lanes = getRect("timeline-lanes-vt1")
        const mix = getRect("timeline-clip-cMix")
        // The mix's whole length is on screen: its end sits inside the lanes,
        // at their right edge less Fit's margin.
        expect(mix.x + mix.width).toBeLessThan(lanes.x + lanes.width + 1)
        expect(mix.x + mix.width).toBeGreaterThan(lanes.x + lanes.width - 16)
        // Coarse ticks: 5 min steps, labelled, inside the ruler.
        expectElement("timeline-tick-vt1-3000").toBeVisible()
        expect(getText("timeline-tick-vt1-3000")).toBe("5:00")
        expectElement("timeline-tick-vt1-3000").toBeInsideOf("timeline-ruler-vt1")
        expectElement("timeline-tick-vt1-3000").toMeetWCAG("AA")
        expect(elementExists("timeline-tick-vt1-600")).toBe(false)   // no 1 min ticks crowding it
        expect(auditLayout("node-vt1").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Extend to End on a 10 s loop runs it to the mix's end in one step", async () => {
        magerie.setWindowSize(1400, 1200)
        const actions: NodeGraphAction[] = []
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={musicGraph()} onAction={(a) => actions.push(a)} /></ContextMenuProvider>)
        await settle("the Timeline", () => getRect("timeline-clip-cRain").width > 0)
        await openMenu("timeline-clip-cRain")
        expect(getText("context-menu-item-4-label")).toBe("Extend to End")
        click("context-menu-item-4")
        await settle("the tracks commit", () => lastTracks(actions) !== undefined)
        const rain = findClip(lastTracks(actions)!, "cRain")!.clip
        expect(rain.duration).toBeCloseTo(MIX, 6)
        expect(rain.loop).toBe(true)
        // The board shows it: the pill now runs as far as the mix's.
        await settle("the pill grows", () => getRect("timeline-clip-cRain").width > getRect("timeline-clip-cMix").width - 2)
    })
})

function dropGraph(): Graph {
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
                    // Both lanes are taken from 0 to 10 s, as on the hero board.
                    tracks: [
                        { clips: [{ id: "c1", sourceGuid: "g1", timelineStart: 0, duration: 10, sourceIn: 0, speed: 1, loop: true }] },
                        { clips: [{ id: "c2", sourceGuid: "g1", timelineStart: 0, duration: 10, sourceIn: 0, speed: 1, loop: true }] },
                    ],
                    width: 1280, height: 720, fps: 30,
                },
            },
        ],
        connections: [{ id: "mc1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1", managed: true }],
    }
}

describe("a drop on a taken lane (#991)", () => {
    test("lands at the pointed time on a new lane above, not after the clip", async () => {
        magerie.setWindowSize(1400, 1200)
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={dropGraph()} onAction={(a) => actions.push(a)} />)
        await settle("the Timeline", () => getRect("timeline-clip-c2").width > 0)
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,1")
        const vp = getRect("node-vp1"), lane = getRect("timeline-lane-vt1-1"), c2 = getRect("timeline-clip-c2")
        // Over the top lane, a quarter of the way into its 10 s clip.
        const targetX = c2.x + c2.width * 0.25, targetY = lane.y + lane.height / 2
        const startX = vp.x + vp.width / 2, startY = vp.y + vp.height / 2
        pointerSequence([
            { type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt },
            { type: "move", x: (startX + targetX) / 2, y: (startY + targetY) / 2, modifiers: magerie.Modifier.Alt },
            { type: "move", x: targetX, y: targetY, modifiers: magerie.Modifier.Alt },
            { type: "up", x: targetX, y: targetY, modifiers: magerie.Modifier.Alt },
        ])
        await settle("a third lane", () => getText("timeline-debug-trackcounts-vt1") === "1,1,1")
        const tracks = lastTracks(actions)!
        const added = tracks[2].clips[0]
        // Where it was dropped (about 2.5 s in), not at the taken lane's end (10 s).
        expect(added.timelineStart).toBeGreaterThan(1)
        expect(added.timelineStart).toBeLessThan(5)
        // And it says so.
        await settle("the toast", () => elementExists("timeline-toast-text-vt1"))
        expect(getText("timeline-toast-text-vt1")).toContain("Added a lane above it")
    })
})
