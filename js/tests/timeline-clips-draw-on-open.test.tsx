// A Timeline's clips draw their filmstrips as soon as their sources publish,
// with no pointer over the Timeline. On
// open the first execute publishes each source's video output after the board
// has mounted; the Timeline reads its sources from those outputs, so it must
// hear them land, not wait for the next re-render a hover happens to cause.

import React from "react"
import { describe, test, expect, mountTestHarness, getRect, elementExists, settle, flushAll } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"
import { _resetFilmstripCacheForTests, _seedFilmstripCacheForTests } from "../src/node-graph/testing"

const PATH = "/nope/open-strip.mp4"

function graph(): Graph {
    const params: VideoTimelineParams = {
        width: 1280, height: 720, fps: 30,
        tracks: [{ clips: [
            { id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 } as TimelineClip,
        ] }],
    }
    return {
        nodes: [
            {
                id: "vp1", type: "videoProxy", x: 60, y: 420, width: 200, height: 130, label: "Clip A",
                inputs: [],
                outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                params: {
                    sourcePath: PATH, sourceGuid: "gA",
                    duration: 2, fps: 8, width: 64, height: 36, rotation: 0,
                    hasAudio: false, codec: "avc1",
                    proxyRef: "", proxyEnabled: false, proxyHeight: 540,
                },
            },
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260,
                label: "Video Timeline",
                inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: { ...params },
            },
        ],
        connections: [
            { id: "cx1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" },
        ],
    }
}

/** What the first execute publishes for the clip. */
function publishSource(store: PlaybackStore): void {
    const desc = JSON.stringify({
        schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path: PATH, guid: "gA" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    })
    store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map([["vp1", desc]]) })
}

describe("Timeline clips draw on open (usability item 12)", () => {
    test("a clip draws its filmstrip once its source publishes, with no hover", async () => {
        _resetFilmstripCacheForTests()
        _seedFilmstripCacheForTests(PATH, { textureId: "fake-strip", width: 228, height: 36, tileWidth: 57, tileCount: 4 })
        const store = new PlaybackStore()
        store.update(createEmptyPlaybackSnapshot())
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={graph()} playbackStore={store} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        // Before the execute publishes: the source is unknown, so a plain pill.
        expect(elementExists("timeline-clip-filmstrip-c1")).toBe(false)

        publishSource(store)
        flushAll()
        await settle("the clip's filmstrip", () => elementExists("timeline-clip-filmstrip-c1"), { budgetMs: 1500 })
        expect(elementExists("timeline-clip-filmstrip-c1")).toBe(true)
        _resetFilmstripCacheForTests()
    })
})
