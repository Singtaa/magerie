// Timeline stills at every level (#894 sweep, item 6).
//
// A still clip plays a tiny H.264 the App encodes from the image wired into
// the Timeline (app/useTimelineStills), handed over as instance state. The
// hook scanned the level on screen only: a Timeline inside a Subgraph nobody
// entered never got its still, and leaving a Subgraph deleted the cached
// files of the Timeline inside while its state still named them.
//
// The real hook against a fake engine, as timeline-stills.test.tsx drives
// it, that also answers getInteriorOutput by path. Each first wait watches
// the hook's encodes (#895): a red says whether they finished, and names any
// that finished with no file.

import React from "react"
import { describe, test, expect, skip, afterEach, mountTestHarness, wallSleep, settle, missing } from "./framework"
import { useTimelineStills } from "../src/app"
import { PlaybackStore } from "../src/pipeline"
import { TIMELINE_STILLS_STATE_KEY } from "../src/video"
import type { TimelineStillSource } from "../src/video"
import type { NodeExecutionResult, NodeOutput } from "../src/pipeline"
import { trackStillEncodes } from "./test-helpers"
import type { StillEncodes } from "./test-helpers"

const W = 64
const H = 48

const textures: string[] = []

function stillTexture(): string {
    const px = new Uint8Array(W * H * 4)
    for (let i = 0; i < px.length; i += 4) { px[i + 1] = 255; px[i + 3] = 255 }
    const tex = magerie.gpu!.createTextureFromRGBA(px, W, H)
    textures.push(tex)
    return tex
}

interface Level {
    nodes: Array<{ id: string; type: string; subgraph?: Level }>
    connections: Array<{ fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }>
}

/** img1 -> vt1's first image port. */
const stillLevel = (): Level => ({
    nodes: [{ id: "img1", type: "image" }, { id: "vt1", type: "videoTimeline" }],
    connections: [{ fromNodeId: "img1", fromPortId: "img1-out-image", toNodeId: "vt1", toPortId: "vt1-in-image-1" }],
})

/** The root: one Subgraph, `sg`, holding the still level. */
const rootWithInside = (): Level => ({ nodes: [{ id: "sg", type: "subgraph", subgraph: stillLevel() }], connections: [] })

/** img1's output by either port id form, as the real engine answers (#1049). */
const img1Answers = (nodeId: string, portId: string) => nodeId === "img1" && (portId === "out-image" || portId === "img1-out-image")

/** The REAL hook against a fake engine: the picture is there at the root and,
 *  by path, inside `sg`, for the output `answers` names (default img1's). */
function mountStillsHook(tex: string, level: Level, getDocumentGraph?: () => Level, answers = img1Answers) {
    const state = new Map<string, unknown>()
    const completions = new Set<(r: NodeExecutionResult) => void>()
    const complete = (nodeId: string) => { for (const cb of completions) cb({ nodeId, outputs: [], duration: 0, fromCache: false }) }
    const picture = { type: "image", handle: { id: "h", isGPU: true, textureId: tex, width: W, height: H, refCount: 1 } } as unknown as NodeOutput
    const engine = {
        on: (_type: "nodeComplete", cb: (r: NodeExecutionResult) => void) => { completions.add(cb); return () => { completions.delete(cb) } },
        getNodeOutput: (nodeId: string, portId: string) => answers(nodeId, portId) && graphRef.current.nodes.some(n => n.id === nodeId) ? picture : null,
        getInteriorOutput: (path: readonly string[], nodeId: string, portId: string) =>
            path.length === 1 && path[0] === "sg" && answers(nodeId, portId) ? picture : null,
        invalidateNodeOutput: () => {},
        getNodeInstanceState: <T,>(nodeId: string, key: string) => state.get(`${nodeId}|${key}`) as T | undefined,
        setNodeInstanceState: (nodeId: string, key: string, value: unknown) => { state.set(`${nodeId}|${key}`, value) },
    }
    const store = new PlaybackStore()
    const graphRef = { current: level }
    function Probe() { useTimelineStills({ pipelineEngine: engine, playbackStore: store, graphRef, getDocumentGraph }); return null }
    mountTestHarness(<Probe />)
    const still = () => engine.getNodeInstanceState<Record<string, TimelineStillSource>>("vt1", TIMELINE_STILLS_STATE_KEY)?.["in-image-1"]
    return { complete, graphRef, still }
}

const canEncode = () => !!magerie.gpu && magerie.video.isAvailable() && magerie.video.capabilities().export

/** The first still lands, and any encode that finished with no file was
 *  encoded again (#895: the real encoder can drop a still's only frame). */
async function firstStill(encodes: StillEncodes, still: () => TimelineStillSource | undefined): Promise<void> {
    await settle("the still", () => !!still(), { diagnose: encodes.describe })
    expect(encodes.unrecovered()).toEqual([])
}

describe("Timeline stills at every level", () => {
    afterEach(() => { for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t) })

    test("control, on the board: the Timeline gets its still", async () => {
        if (!canEncode()) return skip(missing("gpu", "video-export"))
        const encodes = trackStillEncodes()
        const { still } = mountStillsHook(stillTexture(), stillLevel())
        await firstStill(encodes, still)
    })

    test("a Timeline inside a Subgraph nobody entered gets its still", async () => {
        if (!canEncode()) return skip(missing("gpu", "video-export"))
        const encodes = trackStillEncodes()
        const { still } = mountStillsHook(stillTexture(), rootWithInside())
        await firstStill(encodes, still)
        expect(magerie.fs.exists(still()!.path) ? "file there" : "file gone").toBe("file there")
    })

    // A Subgraph's outputs are its own ports, stored only under their
    // prefixed ids. The hook read them by a short id it made up, and got
    // nothing (#1049).
    test("a Subgraph's picture wired into the Timeline becomes its still", async () => {
        if (!canEncode()) return skip(missing("gpu", "video-export"))
        const level: Level = {
            nodes: [{ id: "sg", type: "subgraph", subgraph: { nodes: [], connections: [] } }, { id: "vt1", type: "videoTimeline" }],
            connections: [{ fromNodeId: "sg", fromPortId: "sg-out-inner", toNodeId: "vt1", toPortId: "vt1-in-image-1" }],
        }
        const encodes = trackStillEncodes()
        const { still } = mountStillsHook(stillTexture(), level, undefined, (nodeId, portId) => nodeId === "sg" && portId === "sg-out-inner")
        await firstStill(encodes, still)
    })

    test("leaving a Subgraph keeps the still of the Timeline inside", async () => {
        if (!canEncode()) return skip(missing("gpu", "video-export"))
        // Inside `sg`: the level on screen is its inside.
        const encodes = trackStillEncodes()
        const { complete, graphRef, still } = mountStillsHook(stillTexture(), stillLevel())
        await firstStill(encodes, still)
        const path = still()!.path
        // Back out to the root, and a pass completes there.
        graphRef.current = rootWithInside()
        complete("sg")
        await wallSleep(50)
        // Liveness: the hook ran its sync on the new level.
        expect(graphRef.current.nodes[0].id).toBe("sg")
        const named = still()?.path
        expect(!named ? "state cleared" : magerie.fs.exists(named) ? "names a file that is there" : "names a deleted file")
            .toBe("names a file that is there")
        expect(named).toBe(path)
    })

    test("entering a Subgraph keeps the still of a Timeline on the level left", async () => {
        if (!canEncode()) return skip(missing("gpu", "video-export"))
        // The root holds the still level beside a Subgraph `other`.
        const root: Level = { ...stillLevel(), nodes: [...stillLevel().nodes, { id: "other", type: "subgraph", subgraph: { nodes: [], connections: [] } }] }
        let document = root
        const encodes = trackStillEncodes()
        const { complete, graphRef, still } = mountStillsHook(stillTexture(), root, () => document)
        await firstStill(encodes, still)
        const path = still()!.path
        // Into `other`: the level on screen is its (empty) inside; the
        // document is still the root.
        graphRef.current = { nodes: [], connections: [] }
        document = root
        complete("x")
        await wallSleep(50)
        expect(magerie.fs.exists(path) ? "file there" : "file deleted").toBe("file there")
        expect(still()?.path).toBe(path)
    })
})
