// A clip's exact Start and Duration, typed in the Inspector.
//
// A clip's length can be set in numbers, not only by dragging its right edge.
// The Inspector's Start and Duration were read-only text; they are now the
// click-to-type fields the Frame's keyed values use (NumberControl: Enter
// commits as one undo step, Escape cancels, a drag scrubs). Typed edits are
// the clip gestures' own: Duration is the right-edge trim (trimClipEnd), so
// past the source only a looping clip goes; Start moves the clip as the arrow
// nudge does (nudgeClip), clamped into the gap its neighbours leave.

import React from "react"
import { describe, test, expect, mountTestHarness, click, clearInput, type, pressKey, flushAll, getText, settle, getRect, elementExists, getTextElement } from "./framework"
import { actionLog } from "./test-helpers"
import type { ActionLog } from "./test-helpers"
import { ContextMenuProvider } from "../src/components"
import { defaultTheme } from "../src/theme"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

/** A 2 s source wired in. Track 0: c3, looping. Track 1: c1 (0.8 s of the
 *  source from 0.5 s, so 1.5 s is all it has) and c2 at 3 s. */
async function mount(): Promise<ActionLog<NodeGraphAction>> {
    magerie.setWindowSize(1400, 1200)
    const desc = JSON.stringify({
        schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path: "/nope/timing-fake.mp4", guid: "gA" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    })
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = { ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vp1", desc]]) }
    store.update(snap)
    const graph: Graph = {
        nodes: [
            {
                id: "vp1", type: "videoProxy", x: 60, y: 420, width: 200, height: 130, label: "Clip A",
                inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                params: {
                    sourcePath: "/nope/timing-fake.mp4", sourceGuid: "gA",
                    duration: 2, fps: 8, width: 64, height: 36, rotation: 0,
                    hasAudio: false, codec: "avc1", proxyRef: "", proxyEnabled: false, proxyHeight: 540,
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
                        { clips: [tclip("c3", 0, 1, { loop: true })] },
                        { clips: [tclip("c1", 0, 0.8, { sourceIn: 0.5 }), tclip("c2", 3, 0.5)] },
                    ],
                } satisfies VideoTimelineParams,
            },
        ],
        connections: [{ id: "cx1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" }],
    }
    const actions = actionLog<NodeGraphAction>()
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} playbackStore={store} onAction={actions.push} />
        </ContextMenuProvider>,
    )
    await settle("clips laid out", () => getRect("timeline-clip-c1").width > 0 && getRect("timeline-clip-c3").width > 0)
    return actions
}

/** Select a clip and open the Inspector on it. */
function inspect(clipId: string): void {
    click(`timeline-clip-${clipId}`)
    flushAll()
    if (!elementExists("timeline-inspector-vt1")) click("timeline-inspector-badge-vt1")
    flushAll()
    expect(getText("timeline-debug-selected-vt1")).toBe(clipId)
}

function typeInto(valueTestID: string, text: string, key: "Enter" | "Escape" = "Enter"): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey(key, key)
    flushAll()
}

/** Committed (not interim) tracks edits: each is one undo entry. */
const commits = (actions: ActionLog<NodeGraphAction>) =>
    actions.ofType("paramChange").filter(a => a.paramKey === "tracks" && !a.interim).length

describe("Timeline Inspector: typed Start and Duration", () => {
    test("Duration takes an exact time as one undo step, stops at the source end like the right-edge drag, and Escape cancels", async () => {
        const actions = await mount()
        inspect("c1")
        expect(getText("timeline-inspector-duration-vt1")).toBe("0.80s")

        const before = commits(actions)
        typeInto("timeline-inspector-duration-vt1", "1.25")
        expect(getText("timeline-inspector-duration-vt1")).toBe("1.25s")
        expect(`commits for one typed edit: ${commits(actions) - before}`).toBe("commits for one typed edit: 1")

        // 0.5 s in, a 2 s source has 1.5 s left: the drag's clamp.
        typeInto("timeline-inspector-duration-vt1", "1:00")
        expect(getText("timeline-inspector-duration-vt1")).toBe("1.50s")

        const settled = commits(actions)
        typeInto("timeline-inspector-duration-vt1", "0.3", "Escape")
        expect(getText("timeline-inspector-duration-vt1")).toBe("1.50s")
        expect(`commits after Escape: ${commits(actions) - settled}`).toBe("commits after Escape: 0")
    })

    test("a looping clip's Duration goes past its source", async () => {
        await mount()
        inspect("c3")
        typeInto("timeline-inspector-duration-vt1", "6.5")
        expect(getText("timeline-inspector-duration-vt1")).toBe("6.50s")
    })

    test("Start moves the clip to an exact time, clamped into the gap its neighbours leave", async () => {
        await mount()
        inspect("c2")
        expect(getText("timeline-inspector-start-vt1")).toBe("3.00s")
        typeInto("timeline-inspector-start-vt1", "2.5")
        expect(getText("timeline-inspector-start-vt1")).toBe("2.50s")
        // The length stays: a move, not a trim.
        expect(getText("timeline-inspector-duration-vt1")).toBe("0.50s")
        // c1 ends at 0.8 s: asked for 0.2, it lands flush there.
        typeInto("timeline-inspector-start-vt1", "0.2")
        expect(getText("timeline-inspector-start-vt1")).toBe("0.80s")
    })

    test("Start and Duration read at the Inspector's text size, label secondary, not the node body's", async () => {
        await mount()
        inspect("c1")
        // Speed's value is one of the Inspector's own rows.
        const panelSize = getTextElement("timeline-inspector-speedvalue-vt1").getFontSize()
        expect(panelSize).toBeGreaterThan(0)
        const sizeOf = (id: string) => `${id} ${getTextElement(id).getFontSize()}`
        const ids = ["start", "duration"].flatMap(k => [`timeline-inspector-${k}-vt1-label`, `timeline-inspector-${k}-vt1`])
        expect(ids.map(sizeOf).join(", ")).toBe(ids.map(id => `${id} ${panelSize}`).join(", "))
        const ink = getTextElement("timeline-inspector-duration-vt1-label").getTextColor()
        const hex = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0")
        expect(`#${hex(ink.r)}${hex(ink.g)}${hex(ink.b)}`).toBe(defaultTheme.colors.textSecondary.toLowerCase())
    })
})
