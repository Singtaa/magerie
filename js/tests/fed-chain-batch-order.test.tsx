// Levels into Blur, a render on Levels: within one pass, Levels' settle has
// to reach the engine before Blur's lowering reads it. An undo that lands
// Levels back on its rendered output (a cache hit) while Blur runs (its own
// param moved since) left Blur reading Levels' entry from the run before,
// when its render was stale: Blur took the render for its live video, so
// its preview and its next Render showed the render, not the source.

import { describeIf, test, expect, skip, missing } from "./framework"
import { FED_W, FED_H, FED_FPS, execNode, wire, proxyNode, redVideo, redGreenVideo, newEngine, sourcePaths } from "./test-helpers"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import { getRootGraphHandle } from "../src/graph-model"
import { fedFeedHash, RENDERED_VIDEO_PARAM } from "../src/video"
import type { FedVideoRender } from "../src/video"
import { signingPortId } from "../src/nodes"

/** Whether each settle of each of `nodeIds` from here on came from the cache. */
function settles(engine: NativePipelineEngine, nodeIds: string[]): Record<string, boolean[]> {
    const seen: Record<string, boolean[]> = Object.fromEntries(nodeIds.map(id => [id, []]))
    engine.on("nodeComplete", (r: { nodeId: string; fromCache: boolean }) => {
        seen[r.nodeId]?.push(r.fromCache)
    })
    return seen
}

describeIf(isGPUAvailable(), "a fed chain in one pass: the upper settle lands first", () => {
    test("undo a source swap under a rendered Levels while Blur runs: Blur plays the source live, not the render", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const a = await redVideo()
        const b = await redGreenVideo()
        const renderBytes = magerie.fs.readFileBuffer(a)
        if (!renderBytes.ok) throw new Error(`the render's bytes: ${renderBytes.error}`)
        const engine = newEngine(
            [proxyNode(a), execNode("lv", "levels", {}), execNode("bl", "blur", { radius: 1 })],
            [wire("w1", "proxy", "out-video", "lv", "in-image"), wire("w2", "lv", "out-image", "bl", "in-image")],
        )
        engine.setAssetReader(ref => ref === "assets/lv-render.mp4" ? renderBytes.value : null)
        const live = (id: string) => sourcePaths(engine.fedFilterLiveVideo(id, "out-image"))
        const output = () => JSON.stringify(engine.getNodeOutput("lv", "out-image") ?? null)
        try {
            await engine.execute()
            const feed = fedFeedHash(getRootGraphHandle()!.id, "lv", signingPortId)
            const render: FedVideoRender = {
                portId: "out-image", assetRef: "assets/lv-render.mp4", matteRef: "", sourceGuid: "lv-rendered",
                width: FED_W, height: FED_H, fps: FED_FPS, duration: 2, graphHash: feed, feedHash: feed,
            }
            engine.updateNodeParams("lv", { [RENDERED_VIDEO_PARAM]: render } as never)
            await engine.execute()
            // Liveness: Levels plays its render, and Blur still plays the source live.
            expect(output().includes("lv-rendered"), `Levels plays its render: ${output()}`).toBe(true)
            expect(live("bl"), "Blur plays the source live").toEqual([a])

            // The swap makes Levels' render stale; then Blur's own param moves.
            engine.updateNodeParams("proxy", { sourcePath: b, sourceGuid: "red-green-src" })
            await engine.execute()
            expect(output().includes("lv-rendered"), `a stale render does not play: ${output()}`).toBe(false)
            engine.updateNodeParams("bl", { radius: 2 })
            await engine.execute()

            const hits = settles(engine, ["lv", "bl"])
            engine.updateNodeParams("proxy", { sourcePath: a, sourceGuid: "red-src" })
            await engine.execute()
            expect(hits, "the undo: Levels from the cache, Blur runs").toEqual({ lv: [true], bl: [false] })
            expect(output().includes("lv-rendered"), `Levels plays its render again: ${output()}`).toBe(true)
            expect(live("bl"), "Blur plays the source live, not the render").toEqual([a])
        } finally {
            engine.dispose()
        }
    })
})
