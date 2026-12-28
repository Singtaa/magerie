// Only dirty nodes settle, so a cache hit is still a change for what a node
// shows: an undo or a revert lands a node back on an earlier output without
// running it. Two engine-side readers must not skip such settles, or they keep
// the state of the run before: a fed filter's live video (#1060 R2, what its
// preview and its next Render read) and a Levels' input histogram (#508).

import { describeIf, test, expect, skip, missing, settle } from "./framework"
import { execNode, wire, proxyNode, redVideo, redGreenVideo, newEngine, sourcePaths } from "./test-helpers"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"

/** Whether each settle of `nodeId` from here on came from the cache. */
function settles(engine: NativePipelineEngine, nodeId: string): boolean[] {
    const seen: boolean[] = []
    engine.on("nodeComplete", (r: { nodeId: string; fromCache: boolean }) => {
        if (r.nodeId === nodeId) seen.push(r.fromCache)
    })
    return seen
}

describeIf(isGPUAvailable(), "a cache hit is a change: a fed filter's live video", () => {
    test("undo a source swap above Levels: its live video is the first clip again", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const a = await redVideo()
        const b = await redGreenVideo()
        const engine = newEngine([proxyNode(a), execNode("lv", "levels", {})], [wire("w1", "proxy", "out-video", "lv", "in-image")])
        const live = () => sourcePaths(engine.fedFilterLiveVideo("lv", "out-image"))
        try {
            await engine.execute()
            expect(live(), "live video plays the first clip").toEqual([a])
            engine.updateNodeParams("proxy", { sourcePath: b, sourceGuid: "red-green-src" })
            await engine.execute()
            // Liveness: the swap reached the filter's live video.
            expect(live(), "after the swap, live video plays the second clip").toEqual([b])
            const hits = settles(engine, "lv")
            engine.updateNodeParams("proxy", { sourcePath: a, sourceGuid: "red-src" })
            await engine.execute()
            expect(hits, "the undo is a cache hit for Levels").toEqual([true])
            expect(live(), "after the undo, live video plays the first clip again").toEqual([a])
        } finally {
            engine.dispose()
        }
    })
})

describeIf(isGPUAvailable(), "a cache hit is a change: Levels' input histogram", () => {
    test("a source colour and back: the histogram is the first colour's again", async () => {
        const engine = newEngine(
            [execNode("s1", "solidColor", { color: "#808080", width: 8, height: 8 }), execNode("lv1", "levels", {})],
            [wire("w1", "s1", "out-image", "lv1", "in-image")],
        )
        const bin = (i: number) => engine.getNodeInstanceState<number[]>("lv1", "histogram")?.[i]
        // The bins land a frame or so after the run (#1308).
        const lands = (what: string, i: number) => settle(what, () => bin(i) === 64, { pump: "frames" })
        try {
            await engine.execute()
            await lands("mid grey: all 64 pixels in bin 128", 128)
            engine.updateNodeParams("s1", { color: "#ffffff" })
            await engine.execute()
            // Liveness: the change reached the histogram.
            await lands("white: all 64 pixels in bin 255", 255)
            const hits = settles(engine, "lv1")
            engine.updateNodeParams("s1", { color: "#808080" })
            await engine.execute()
            expect(hits, "the revert is a cache hit for Levels").toEqual([true])
            await lands("mid grey again: bin 128 full", 128)
            expect([bin(128), bin(255)], "mid grey again: bin 128 full, bin 255 empty").toEqual([64, 0])
        } finally {
            engine.dispose()
        }
    })
})
