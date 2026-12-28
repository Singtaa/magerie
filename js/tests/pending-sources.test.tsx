// Every node that makes video by its Render names itself pending until it has
// rendered (#1060): its video has nothing to play, and a Monitor it feeds
// offers that Render, as a Monitor below an unrendered Flipbook does
// (flipbook-into-filter.test). A Frame that does not animate has nothing to
// render, so its video stays empty.

import { describe, test, expect } from "./framework"
import { createMockContext, execNode, newEngine, videoOut, wire } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"
import type { PortOutput } from "../src/pipeline"

const animatedFrame = { width: 200, height: 150, states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }] }

const SOURCES: Array<{ type: string; params: Record<string, unknown> }> = [
    { type: "videoRender", params: {} },
    { type: "framesToVideo", params: {} },
    { type: "videoTimelapse", params: {} },
    { type: "vectorFrame", params: animatedFrame },
]

async function videoOf(type: string, params: Record<string, unknown>): Promise<PortOutput["output"]> {
    const def = getNodeRegistry().get(type)!
    const outputs = await def.execute({ ...(def.getDefaultParams() as Record<string, unknown>), ...params } as never, createMockContext({ nodeId: "src" }))
    const out = outputs.find(o => o.portId === "out-video")
    if (!out) throw new Error(`${type} has no out-video`)
    return out.output
}

describe("pending sources: a node that renders video, before its Render", () => {
    for (const { type, params } of SOURCES) {
        test(`${type}: a video with nothing to play that names it`, async () => {
            const video = await videoOf(type, params)
            expect(video.type).toBe("video")
            if (video.type !== "video") return
            expect(video.descriptor.tracks.length).toBe(0)
            expect(JSON.stringify(video.descriptor.pending)).toBe(JSON.stringify({ nodeId: "src", nodeType: type }))
        })
    }

    test("a Frame that does not animate has nothing to render: its video stays empty", async () => {
        // Liveness: the same Frame, animated, names itself (above).
        expect((await videoOf("vectorFrame", animatedFrame)).type).toBe("video")
        expect((await videoOf("vectorFrame", { width: 200, height: 150 })).type).toBe("empty")
    })

    test("the Monitor's video names the source it is waiting for", async () => {
        const engine = newEngine(
            [execNode("ftv", "framesToVideo", {}), execNode("mon", "videoMonitor", {})],
            [wire("c1", "ftv", "out-video", "mon", "in-video")])
        try {
            await engine.execute()
            const played = videoOut(engine, "mon", "out-video")
            expect(played.tracks.length).toBe(0)
            expect(JSON.stringify(played.pending)).toBe(JSON.stringify({ nodeId: "ftv", nodeType: "framesToVideo" }))
        } finally {
            engine.dispose()
        }
    })
})
