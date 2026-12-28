// #1060 P2d: a Timeline clip no longer carries its own filters or a Freeze.
// A filter goes on the video before the Timeline (a filter fed a video), and
// a filtered video's region steps ride every clip that plays it. An old
// board's clip `filters` / `frozen` load and are ignored, with no converter.
// A clip that can't keep up points at Render on the filter that feeds it.

import React from "react"
import { describe, test, expect, describeIf, mountTestHarness, settle, skip, missing, click, elementExists, getRect, getText, stubNative } from "./framework"
import { actionLog, writeTestVideo, solidFrame } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { isGPUAvailable, NativePipelineEngine, PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import { encodeRegionRef, filteredSourceGuid } from "../src/video"
import type { VideoCompositionDesc } from "../src/video"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

const W = 64
const H = 48
const FPS = 8

function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

describe("Timeline clip filters and Freeze are gone (#1060 P2d)", () => {
    test("the Timeline offers agents no Freeze button", () => {
        const def = getNodeRegistry().get("videoTimeline")!
        // Liveness: the definition is the Timeline's.
        expect(def.type).toBe("videoTimeline")
        expect((def.agentSurface?.buttons ?? []).some(b => b.key.startsWith("freezeClip"))).toBe(false)
    })
})

describeIf(isGPUAvailable(), "an old board's clip filters and Freeze (#1060 P2d)", () => {
    test("load and are ignored: the clip plays its own source, with no filters and no companion", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-clip-filters-gone")
        magerie.fs.mkdir(dir, true)
        const path = await writeTestVideo(magerie.fs.join(dir, `red-${Date.now()}.mp4`), solidFrame(W, H, [200, 0, 0]),
            { width: W, height: H, fps: FPS, frames: 2 * FPS })
        const proxy = execNode("proxy", "videoProxy", {
            sourcePath: path, sourceGuid: "red-src", duration: 2, fps: FPS, width: W, height: H,
            rotation: 0, hasAudio: true, codec: "avc1",
        })
        const timeline = execNode("tl", "videoTimeline", {
            width: W, height: H, fps: FPS,
            tracks: [{ clips: [{
                id: "k1", sourceGuid: "red-src", timelineStart: 0, duration: 1, sourceIn: 0, speed: 1,
                // What an old board stored.
                filters: [{ ref: "subF" }],
                frozen: { assetRef: "assets/old-freeze", sourceIn: 0, duration: 1, speed: 1 },
            }] }],
        })
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph([proxy, timeline], [{ id: "c1", fromNodeId: "proxy", fromPortId: "proxy-out-video", toNodeId: "tl", toPortId: "tl-in-video-1" }])
        try {
            await engine.execute()
            const out = engine.getNodeOutput("tl", "out-video")
            // Liveness: the Timeline composed its clip.
            expect(out?.type).toBe("video")
            const desc = (out as { descriptor: VideoCompositionDesc }).descriptor
            expect(desc.tracks.length).toBe(1)
            const clip = desc.tracks[0].clips[0]
            expect(clip.sourceRef.guid).toBe("red-src")
            expect(clip.filters).toBeUndefined()
        } finally {
            engine.dispose()
            try { magerie.fs.delete(path) } catch { /* temp sweep */ }
        }
    })
})

// A filtered video fed into the Timeline: Soft Blur's region step rides clip
// c1. The engine reports the clip's token as degraded.
function seamBoard(): { graph: Graph; store: PlaybackStore; token: string } {
    const step = encodeRegionRef({ g: "root", in: [["blur1", "blur1-in-image"]], out: ["blur1", "blur1-out-image"] })
    const fed: VideoCompositionDesc = {
        schemaVersion: 2, width: 1280, height: 720, fps: 30, duration: 4,
        tracks: [{ clips: [{ sourceRef: { path: "/tmp/red.mp4", guid: "red-src" }, timelineStart: 0, duration: 4, sourceIn: 0, speed: 1 }] }],
        filters: [{ ref: step }],
    } as VideoCompositionDesc
    const blur = createGraphNode({ type: "blur", id: "blur1", label: "Soft Blur", x: 60, y: 420 })
    const timeline = createGraphNode({ type: "videoTimeline", id: "vt1", label: "Video Timeline", x: 60, y: 60, width: 520, height: 260 })
    timeline.params = {
        ...timeline.params, width: 1280, height: 720, fps: 30,
        tracks: [{ clips: [{ id: "c1", sourceGuid: filteredSourceGuid("red-src", fed), timelineStart: 0, duration: 4, sourceIn: 0, speed: 1 }] }],
    }
    const store = new PlaybackStore()
    store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["blur1", JSON.stringify(fed)]]) })
    return {
        graph: {
            nodes: [timeline, blur],
            connections: [{ id: "w1", fromNodeId: "blur1", fromPortId: "blur1-out-image", toNodeId: "vt1", toPortId: "vt1-in-video-1" }],
        },
        store,
        token: step,
    }
}

describe("a clip that can't keep up points at Render (#1060 P2d)", () => {
    test("the Inspector names the filter that feeds the clip, and its press asks that filter to Render", async () => {
        magerie.setWindowSize(1400, 1200)
        const { graph, store, token } = seamBoard()
        stubNative(magerie.video, "getLiveDegradedRefs", () => [token])
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} playbackStore={store} onAction={actions.push} />)
        await settle("the clip pill", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-clip-c1")
        click("timeline-inspector-badge-vt1")
        // Liveness: the Inspector is open on the clip.
        await settle("the Inspector", () => elementExists("timeline-inspector-vt1"))
        await settle("the Render hint", () => elementExists("timeline-inspector-render-hint-vt1"), { budgetMs: 3000 })
        expect(getText("timeline-inspector-render-hint-text-vt1")).toBe("Can't keep up: Render Soft Blur")
        expect(elementExists("timeline-inspector-freeze-vt1")).toBe(false)

        click("timeline-inspector-render-hint-vt1")
        const presses = actions.ofType("nodeButtonPress")
        expect(presses.map(a => `${a.nodeId} ${a.nodeType} ${a.buttonKey}`)).toEqual(["blur1 blur renderVideoButton"])
    })
})
