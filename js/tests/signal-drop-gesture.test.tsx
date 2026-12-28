// The Alt-drag gestures that apply a signal subgraph (docs/signal-design.md v2),
// driven with REAL injected pointer input.
//
// Everything else about these drops is tested at the ops layer
// (signal-apply-subgraph.test). What only a real drag can cover is
// `signalDropTarget`: which pill the pointer is over, which LANE it is over
// when it is over no pill, and whether the modifier read at hit-test time
// matches the one the commit uses. That last one is the whole reason the hover
// preview can be trusted - if they disagreed, the highlight would lie.
//
// So the load-bearing assertion here is: THE SET LIT BEFORE RELEASE EQUALS THE
// SET THE COMMIT TOUCHED.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, getRect, elementExists, settle, wallSleep, pointerSequence } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import type { Graph } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"

interface ClipSpec { id: string; start: number; ref?: string }

/** A board with a Speech Gate and a timeline whose lane 0 holds `clips`. */
function board(clips: ClipSpec[], preset: GraphNode): Graph {
    return {
        nodes: [
            preset,
            {
                id: "vt1", type: "videoTimeline", x: 40, y: 40, width: 560, height: 260,
                label: "Video Timeline",
                inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: {
                    width: 1280, height: 720, fps: 30,
                    tracks: [
                        { clips: clips.map(c => ({
                            id: c.id, sourceGuid: "gA", timelineStart: c.start, duration: 2,
                            sourceIn: 0, speed: 1, kind: "audio",
                            ...(c.ref ? { signalGraph: { ref: c.ref } } : {}),
                        })) },
                        { clips: [] },
                    ],
                } as unknown as Record<string, unknown>,
            },
        ],
        connections: [],
    }
}

/** Refs on lane 0, read out of the LIVE graph via the action log. */
type TracksParam = Array<{ clips: Array<{ id: string; signalGraph?: { ref: string } }> }>

describe("signal subgraph: the real Alt-drag", () => {
    /** Mount, returning the preset + a live view of the committed tracks. */
    async function mount(clips: ClipSpec[]) {
        magerie.setWindowSize(1500, 1100)
        const preset = buildSpeechGateSubgraph(120, 760)
        const commits: Array<{ nodeId: string; paramKey: string; value: unknown }> = []
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders
                    initialGraph={board(clips, preset)}
                    onAction={(a) => {
                        const act = a as { type: string; nodeId?: string; paramKey?: string; value?: unknown; interim?: boolean }
                        if (act.type === "paramChange" && act.paramKey === "tracks" && !act.interim) {
                            commits.push({ nodeId: act.nodeId!, paramKey: act.paramKey!, value: act.value })
                        }
                    }}
                />
            </ContextMenuProvider>,
        )
        await settle("getRect(`timeline-clip-${clips[0].id}`).width > 0", () => getRect(`timeline-clip-${clips[0].id}`).width > 0, { budgetMs: 8000 })
        return {
            preset,
            commits,
            /** Refs on lane 0 as of the LAST tracks commit. */
            refsAfter: () => {
                const last = commits[commits.length - 1]
                if (!last) return null
                return (last.value as TracksParam)[0].clips.map(c => c.signalGraph?.ref)
            },
        }
    }

    /** A point on lane 0 that is EMPTY lane area, whatever the zoom: the gap
     *  between two clips. The timeline always fits its content to the node
     *  width, so "past the last clip" is not reliably empty - the gap is. */
    function gapPoint(leftClipId: string, rightClipId: string): { x: number; y: number } {
        const l = getRect(`timeline-clip-${leftClipId}`)
        const r = getRect(`timeline-clip-${rightClipId}`)
        const x = (l.x + l.width + r.x) / 2
        expect(x > l.x + l.width).toBe(true)   // the gap is real, not a zero-width seam
        expect(x < r.x).toBe(true)
        return { x, y: l.y + l.height / 2 }
    }

    /** Alt-drag the preset node onto (tx, ty), pausing mid-drag so the hover
     *  highlight can be read BEFORE release. Returns the lit clip ids. */
    function altDragOnto(presetId: string, tx: number, ty: number, shift: boolean, clipIds: string[]): string[] {
        // Drag from the TITLE PILL: a Subgraph wrapper suppresses its auto
        // header, and its body is the double-click-to-enter surface, so the
        // pill is the drag handle a user actually grabs.
        const src = elementExists(`node-title-pill-${presetId}`)
            ? getRect(`node-title-pill-${presetId}`)
            : getRect(`node-${presetId}`)
        const sx = src.x + src.width / 2
        const sy = src.y + src.height / 2
        const mods = magerie.Modifier.Alt | (shift ? magerie.Modifier.Shift : 0)
        const opts = { modifiers: mods }
        pointerSequence([{ type: "down", x: sx, y: sy, ...opts }])
        // Past the drag threshold first, then onto the target.
        pointerSequence([{ type: "move", x: sx + 30, y: sy - 30, ...opts }])
        advanceFrames(2)
        pointerSequence([{ type: "move", x: tx, y: ty, ...opts }])
        advanceFrames(2)

        // READ THE HIGHLIGHT before letting go. This is the assertion the
        // gesture exists to support: what is lit must be what gets touched.
        const lit = clipIds.filter(id => elementExists(`timeline-clip-signalwash-${id}`))

        pointerSequence([{ type: "up", x: tx, y: ty, ...opts }])
        advanceFrames(3)
        return lit
    }

    test("onto a CLIP: only that clip lights, and only that clip is touched", async () => {
        const { preset, refsAfter } = await mount([{ id: "a", start: 0 }, { id: "b", start: 3 }])
        const target = getRect("timeline-clip-b")
        const lit = altDragOnto(preset.id, target.x + target.width / 2, target.y + target.height / 2, false, ["a", "b"])

        expect(lit).toEqual(["b"])
        await settle("refsAfter() !== null", () => refsAfter() !== null, { budgetMs: 3000 })
        expect(refsAfter()).toEqual([undefined, preset.id])
        // No chip: a clip CARRYING a subgraph publishes a channel, it is not
        // itself driven by one. The chip belongs to a clip with a BINDING.
        expect(elementExists("timeline-clip-signal-b")).toBe(false)
    })

    test("onto EMPTY LANE area: the whole track lights, and the whole track is touched", async () => {
        const { preset, refsAfter } = await mount([{ id: "a", start: 0 }, { id: "b", start: 3 }])
        // A point on lane 0 that is past both clips (they end at 5s).
        const p = gapPoint("a", "b")
        const lit = altDragOnto(preset.id, p.x, p.y, false, ["a", "b"])

        expect(lit.sort()).toEqual(["a", "b"])
        await settle("refsAfter() !== null", () => refsAfter() !== null, { budgetMs: 3000 })
        expect(refsAfter()).toEqual([preset.id, preset.id])
    })

    test("Alt+Shift onto a MIXED track lights only the unbound ones, and touches only those", async () => {
        // "other" stands for a different subgraph already on clip b. Plain Alt
        // would replace it; Shift must not.
        const { preset, refsAfter } = await mount([
            { id: "a", start: 0 }, { id: "b", start: 3, ref: "other" }, { id: "c", start: 6 },
        ])
        const p = gapPoint("a", "b")
        const lit = altDragOnto(preset.id, p.x, p.y, true, ["a", "b", "c"])

        expect(lit.sort()).toEqual(["a", "c"])
        await settle("refsAfter() !== null", () => refsAfter() !== null, { budgetMs: 3000 })
        expect(refsAfter()).toEqual([preset.id, "other", preset.id])
    })

    test("plain Alt onto the SAME mixed track REPLACES - the difference Shift exists for", async () => {
        const { preset, refsAfter } = await mount([
            { id: "a", start: 0 }, { id: "b", start: 3, ref: "other" }, { id: "c", start: 6 },
        ])
        const p = gapPoint("a", "b")
        const lit = altDragOnto(preset.id, p.x, p.y, false, ["a", "b", "c"])

        expect(lit.sort()).toEqual(["a", "b", "c"])
        await settle("refsAfter() !== null", () => refsAfter() !== null, { budgetMs: 3000 })
        expect(refsAfter()).toEqual([preset.id, preset.id, preset.id])
    })

    test("a track drop is ONE undo step, however many clips it touched", async () => {
        const { preset, commits, refsAfter } = await mount([
            { id: "a", start: 0 }, { id: "b", start: 3 }, { id: "c", start: 6 },
        ])
        const p = gapPoint("a", "b")
        altDragOnto(preset.id, p.x, p.y, false, ["a", "b", "c"])
        await settle("refsAfter() !== null", () => refsAfter() !== null, { budgetMs: 3000 })
        expect(refsAfter()).toEqual([preset.id, preset.id, preset.id])
        // Three clips changed, ONE tracks commit - so one history entry.
        expect(commits.length).toBe(1)
    })

    test("dropped on the node BODY away from any lane: nothing lights, nothing commits", async () => {
        // The negative case that keeps the lane hit-test honest. The ruler
        // strip is inside the node but is not a lane.
        const { preset, commits } = await mount([{ id: "a", start: 0 }])
        const ruler = getRect("timeline-ruler-vt1")
        const lit = altDragOnto(preset.id, ruler.x + ruler.width / 2, ruler.y + 2, false, ["a"])
        expect(lit).toEqual([])
        await wallSleep(200)
        expect(commits.length).toBe(0)
    })
})
