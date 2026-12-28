// A moving picture dropped on a Video Timeline becomes a moving clip (#863).
//
// A drop asks whether Play would animate the dropped output, by the engine's
// own seed predicate. A picture that would not lands as a still, as before. One
// that would comes from the node that holds its bake: placed at once when
// rendered, rendered first when not, and when nothing holds it the drop makes
// an Image to Video fed by it (visible, ordinary, Alpha on), renders it and
// places the clip when the render lands.
//
// Layers pinned here:
//   - the plan: the time walk, the bake holder, the length rule, "can bake"
//   - the Frame's time flag: a static Frame is no longer re-run on a tick
//   - the board: the real wire drop and Alt-drag make, wire and render
//   - the engine: the hero chain (Time > Noise Y > Mask > Directional Warp's
//     Intensity) baked through the real pipeline moves inside the mask

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, beforeEach, mountTestHarness, getRect, elementExists, flushAll, advanceFrames, drag, settle, wallSleep, getText, missing, pointerSequence } from "./framework"
import { NodeGraphWithProviders, dragPortTo } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import {
    planTimelineDrop,
    timelineDropDurationSec,
    timeDrivenUpstream,
    IMAGE_BAKE_NODE_TYPE,
    TIMELINE_CHROME,
} from "../src/node-graph/videoNodeShared"
import {
    timelineCompositionEndSec,
} from "../src/video"
import { canBakeVideoType, isTimeDependentNode, isTimeSeedNode, imageHasTimeDependentFilter, naturalDurationOfNode, getNodeRegistry } from "../src/nodes"
import { pipelineConnections } from "../src/graph-model"
import { NativePipelineEngine, PlaybackStore, usePipeline, toExecutableNodes, type UsePipelineResult } from "../src/pipeline"
import { useVideoRender } from "../src/app"
import { STILL_DEFAULT_DURATION_SEC } from "../src/video"
import type { TimelineTrack } from "../src/video"
import type { Graph, GraphNode } from "../src/node-graph/types"
import type { Connection, FrameImageElement } from "../src/graph-model"
import type { ExecutableNode } from "../src/pipeline/types"
import { stagesLikeWrites } from "./test-helpers"
import { View } from "magerie-react"

// Graph builders

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

/** The hero plan's ripple: Time > Noise Y > Mask > Directional Warp's
 *  Intensity, warping a horizontal ramp. The mask hides the left half. */
function heroChain(at = { x: 60, y: 60 }): { nodes: GraphNode[]; connections: Connection[] } {
    const below = { x: at.x, y: at.y + 420 }
    const nodes = [
        createGraphNode({ type: "time", id: "time", x: below.x, y: below.y }),
        createGraphNode({ type: "noise", id: "noise", x: below.x + 220, y: below.y, params: { width: 64, height: 64 } }),
        createGraphNode({ type: "gradient", id: "half", x: below.x + 440, y: below.y, params: {
            width: 64, height: 64,
            // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
            colors: [{ position: 0, color: "#000000" }, { position: 0.5, color: "#000000" }, { position: 0.5, color: "#ffffff" }, { position: 1, color: "#ffffff" }],
        } }),
        createGraphNode({ type: "mask", id: "mask", x: below.x + 660, y: below.y }),
        createGraphNode({ type: "gradient", id: "ramp", x: below.x + 880, y: below.y, params: { width: 64, height: 64 } }),
        createGraphNode({ type: "directionalWarp", id: "warp", x: at.x, y: at.y }),
    ]
    const connections = [
        wire("c1", "time", "out-value", "noise", "in-param-offsetY"),
        wire("c2", "noise", "out-image", "mask", "in-image"),
        wire("c3", "half", "out-image", "mask", "in-mask"),
        wire("c4", "ramp", "out-image", "warp", "in-image"),
        wire("c5", "mask", "out-image", "warp", "in-intensity"),
    ]
    return { nodes, connections }
}

const node = (id: string, type: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ id, type, params, ...extra })
const twoStates = { states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }], activeState: 0 }

// The plan

describe("Time-driven drop: the plan", () => {
    test("a picture Play would not animate lands as a still, as before", () => {
        const nodes = [node("noise", "noise"), node("blur", "blur")]
        const conns = [{ fromNodeId: "noise", fromPortId: "noise-out-image", toNodeId: "blur", toPortId: "blur-in-image" }]
        const plan = planTimelineDrop("blur", "image", nodes, conns)
        expect(plan?.kind).toBe("still")
        expect(plan?.durationSec).toBe(STILL_DEFAULT_DURATION_SEC)
    })

    test("the hero chain moves, so the drop makes an Image to Video fed by the Warp", () => {
        const { nodes, connections } = heroChain()
        const plan = planTimelineDrop("warp", "image", nodes, connections, "warp-out-image")
        expect(plan?.kind).toBe("make")
        if (plan?.kind !== "make") return
        expect(plan.feed).toEqual({ nodeId: "warp", portId: "warp-out-image" })
        // A Time node runs on: no natural length, so it fills the composition.
        expect(plan.fillsComposition).toBe(true)
        expect(plan.durationSec).toBe(STILL_DEFAULT_DURATION_SEC)
        expect(IMAGE_BAKE_NODE_TYPE).toBe("videoRender")
    })

    test("Particles: Still is a still, Flow makes a bake, a Loop is the clip's length", () => {
        const plan = (params: Record<string, unknown>) => planTimelineDrop("p", "image", [node("p", "particles", params)], [])
        expect(plan({ motion: "still", loop: 4 })?.kind).toBe("still")
        const flow = plan({ motion: "flow", loop: 0 })
        expect(flow?.kind === "make" && flow.fillsComposition).toBe(true)
        const looped = plan({ motion: "flow", loop: 4 })
        expect(looped?.kind === "make" && !looped.fillsComposition && looped.durationSec === 4).toBe(true)
    })

    test("a natural length counts only when every time seed upstream declares the same one", () => {
        const into = (...from: string[]) => from.map((f, i) => ({ fromNodeId: f, fromPortId: `${f}-out-image`, toNodeId: "mix", toPortId: `mix-in-${i === 0 ? "a" : "b"}` }))
        const js = (sec: number) => node("js", "javascript", { code: `//@duration ${sec}\n` })
        const looped = node("p", "particles", { motion: "flow", loop: 4 })
        expect(timeDrivenUpstream("mix", [node("mix", "blend"), looped, js(4)], into("p", "js"))).toEqual({ driven: true, naturalSec: 4 })
        expect(timeDrivenUpstream("mix", [node("mix", "blend"), looped, js(3)], into("p", "js"))).toEqual({ driven: true, naturalSec: null })
        // A Time node runs on, so the composite has no length of its own.
        const timed = [node("mix", "blend"), looped, node("noise", "noise"), node("time", "time")]
        const timedConns = [...into("p", "noise"), { fromNodeId: "time", fromPortId: "time-out-value", toNodeId: "noise", toPortId: "noise-in-param-offsetY" }]
        expect(timeDrivenUpstream("mix", timed, timedConns)).toEqual({ driven: true, naturalSec: null })
        expect(timeDrivenUpstream("mix", [node("mix", "blend"), node("noise", "noise")], into("noise"))).toEqual({ driven: false, naturalSec: null })
        // The capability reads per node.
        expect(naturalDurationOfNode(js(2.5))).toBe(2.5)
        expect(naturalDurationOfNode(node("js", "javascript", { code: "// no directive\n" }))).toBe(null)
        expect(naturalDurationOfNode(node("time", "time"))).toBe(null)
    })

    test("a Renderer drawing a script is as long as the script: its //@duration, through the Renderer", () => {
        const chain = (code: string) => ({
            nodes: [node("js", "javascript", { code: `//@output renderer2d out\n${code}out.draw(() => {})` }), node("r2d", "renderer2d")],
            conns: [{ fromNodeId: "js", fromPortId: "js-out-out", toNodeId: "r2d", toPortId: "r2d-in-renderer2d" }],
        })
        const timed = chain("//@duration 2.5\n")
        const plan = planTimelineDrop("r2d", "image", timed.nodes, timed.conns, "r2d-out-image")
        expect(plan?.kind === "make" ? `${plan.durationSec}:${plan.fillsComposition}` : plan?.kind).toBe("2.5:false")
        // Without a directive the script runs on, and so does its picture.
        const open = chain("")
        expect(timeDrivenUpstream("r2d", open.nodes, open.conns, "r2d-out-image")).toEqual({ driven: true, naturalSec: null })
    })

    test("a Frame: a static one is a still, an animated one holds its own bake", () => {
        expect(planTimelineDrop("fr", "image", [node("fr", "vectorFrame", {})], [])?.kind).toBe("still")
        const unrendered = planTimelineDrop("fr", "image", [node("fr", "vectorFrame", { ...twoStates, sourceGuid: "" })], [])
        expect(unrendered?.kind === "render" ? unrendered.source.id : "").toBe("fr")
        const rendered = planTimelineDrop("fr", "image", [node("fr", "vectorFrame", { ...twoStates, sourceGuid: "gFr", bakeDurationSec: 1 })], [])
        expect(rendered?.kind === "clip" ? `${rendered.source.id}:${rendered.durationSec}` : "").toBe("fr:1")
    })

    test("an output that already feeds an Image to Video reuses it", () => {
        const nodes = [node("time", "time"), node("noise", "noise"), node("vr", "videoRender", { sourceGuid: "", durationSec: 2 })]
        const conns = [
            { fromNodeId: "time", fromPortId: "time-out-value", toNodeId: "noise", toPortId: "noise-in-param-offsetY" },
            { fromNodeId: "noise", fromPortId: "noise-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
        ]
        const plan = planTimelineDrop("noise", "image", nodes, conns, "noise-out-image")
        expect(plan?.kind === "render" ? `${plan.source.id}:${plan.durationSec}` : "").toBe("vr:2")
        nodes[2].params = { sourceGuid: "gVr", bakeDurationSec: 2 }
        expect(planTimelineDrop("noise", "image", nodes, conns, "noise-out-image")?.kind).toBe("clip")
        // Another output of the same node is another picture: its own bake.
        expect(planTimelineDrop("noise", "image", nodes, conns, "noise-out-height")?.kind).toBe("make")
    })

    test("an Image node whose layer filter moves is a time seed, as the engine counts it", () => {
        const filter = (inner: string) => node("f", "subgraph", {}, { subgraph: { nodes: [{ id: "i", type: inner, params: {} }], connections: [] } })
        const img = node("img", "image", { layers: [{ id: "L1", filterNodeId: "f" }] })
        for (const [inner, moves] of [["time", true], ["blur", false]] as const) {
            const nodes = [img, filter(inner)]
            const byId = (id: string) => nodes.find(n => n.id === id)
            expect(imageHasTimeDependentFilter(img, byId)).toBe(moves)
            expect(isTimeSeedNode(img, byId)).toBe(moves)
            expect(planTimelineDrop("img", "image", nodes, [])?.kind).toBe(moves ? "make" : "still")
        }
    })

    test("a node-sourced Frame member reaches the walk through the engine's edge set", () => {
        const frame = createGraphNode({ type: "vectorFrame", id: "fr", x: 0, y: 0 })
        const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 0 })
        const time = createGraphNode({ type: "time", id: "time", x: 0, y: 0 })
        const nodes = [frame, noise, time]
        const conns = [wire("c1", "time", "out-value", "noise", "in-param-offsetY")]
        const images = [{ id: "el1", frameId: "fr", source: { kind: "node", nodeId: "noise" } }] as unknown as FrameImageElement[]
        // The board's wires alone never reach the Frame...
        expect(planTimelineDrop("fr", "image", nodes, conns)?.kind).toBe("still")
        // ...the engine's do. The Frame is static, so a made bake holds it.
        expect(planTimelineDrop("fr", "image", nodes, pipelineConnections(nodes, conns, images))?.kind).toBe("make")
    })

    test("the length: the rest of the composition from the drop, else a still's", () => {
        const make = { kind: "make" as const, feed: { nodeId: "w", portId: "w-out-image" }, durationSec: STILL_DEFAULT_DURATION_SEC, fillsComposition: true }
        const tracks = [{ clips: [{ timelineStart: 0, duration: 10 }] }, { clips: [{ timelineStart: 2, duration: 3 }] }]
        expect(timelineCompositionEndSec(tracks)).toBe(10)
        expect(timelineCompositionEndSec([{ clips: [] }])).toBe(0)
        expect(timelineDropDurationSec(make, tracks, 0)).toBe(10)
        expect(timelineDropDurationSec(make, tracks, 3.5)).toBe(6.5)
        // Past the end, on an empty Timeline, or off the lanes: a still's length.
        expect(timelineDropDurationSec(make, tracks, 10)).toBe(STILL_DEFAULT_DURATION_SEC)
        expect(timelineDropDurationSec(make, [{ clips: [] }], 0)).toBe(STILL_DEFAULT_DURATION_SEC)
        expect(timelineDropDurationSec(make, tracks, null)).toBe(STILL_DEFAULT_DURATION_SEC)
        // A natural length is the length wherever it lands.
        expect(timelineDropDurationSec({ ...make, durationSec: 4, fillsComposition: false }, tracks, 0)).toBe(4)
        expect(timelineDropDurationSec({ kind: "still", durationSec: 5 }, tracks, 0)).toBe(5)
    })

    test("\"can bake\" is a video output and a Render: the five types the old list named", () => {
        const baking = getNodeRegistry().getAll().map(d => d.type).filter(t => canBakeVideoType(t)).sort()
        expect(baking).toEqual(["flipbook", "framesToVideo", "vectorFrame", "videoRender", "videoTimelapse"])
        // A video output with no Render passes through; a Render needs a video out.
        expect(canBakeVideoType("videoMonitor")).toBe(false)
        expect(canBakeVideoType("image")).toBe(false)
    })
})

// The Frame's time flag

describe("Time-driven drop: a static Frame is not re-run on a playback tick", () => {
    test("the flag is exact: static Frames are not time seeds, animated ones are", () => {
        expect(isTimeDependentNode({ type: "vectorFrame", params: {} })).toBe(false)
        expect(isTimeDependentNode({ type: "vectorFrame", params: { states: [{ id: "s0", holdSec: 1, overrides: {} }] } })).toBe(false)
        expect(isTimeDependentNode({ type: "vectorFrame", params: twoStates })).toBe(true)
        expect(naturalDurationOfNode({ type: "vectorFrame", params: {} })).toBe(null)
        expect((naturalDurationOfNode({ type: "vectorFrame", params: twoStates }) ?? 0) > 0).toBe(true)
    })

    let engine: NativePipelineEngine
    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })
    const frameExec = (id: string, params: Record<string, unknown> = {}): ExecutableNode => {
        const n = createGraphNode({ type: "vectorFrame", id, x: 0, y: 0 })
        return { ...n, params: { ...(n.params as Record<string, unknown>), ...params } } as unknown as ExecutableNode
    }
    async function tickState(id: string): Promise<string | undefined> {
        await engine.execute()
        expect(engine.getState().nodeStates.get(id)).toBe("clean")    // liveness: it ran
        engine.setIsPlaying(true)
        engine.setTime(0.75)
        engine.invalidateTimeNodes()
        return engine.getState().nodeStates.get(id)
    }

    test("a static Frame stays clean on a tick; an animated one is re-run; adding a state joins the tick set", async () => {
        engine.setGraph([frameExec("still")], [])
        expect(await tickState("still")).toBe("clean")
        engine.setGraph([frameExec("moving", twoStates)], [])
        expect(await tickState("moving")).toBe("dirty")
        engine.setIsPlaying(false)
        engine.setGraph([frameExec("f")], [])
        expect(await tickState("f")).toBe("clean")
        engine.setIsPlaying(false)
        engine.updateNodeParams("f", twoStates as never)
        expect(await tickState("f")).toBe("dirty")
    })
})

// The board

type Action = {
    type: string; paramKey?: string; value?: unknown; nodeId?: string; nodeType?: string; buttonKey?: string
    nodes?: GraphNode[]; connections?: Connection[]
    connection?: { fromNodeId: string; toNodeId: string; toPortId: string; managed?: boolean }
}

/** A 3 s plate on the bottom lane (no wire: only its length matters here). */
function timelineNode(x: number, extraClips = true): GraphNode {
    const vt = createGraphNode({ type: "videoTimeline", x, y: 60, id: "vt1", label: "Timeline" })
    vt.width = 520
    const plate = { id: "plate", sourceGuid: "gPlate", timelineStart: 0, duration: 3, sourceIn: 0, speed: 1 }
    vt.params = { ...(vt.params as Record<string, unknown>), tracks: [{ clips: extraClips ? [plate] : [] }, { clips: [] }], width: 1280, height: 720, fps: 30 } as never
    return vt
}

function heroBoard(): Graph {
    const { nodes, connections } = heroChain()
    return { nodes: [...nodes, timelineNode(560)], connections }
}

const clipCount = () => { try { return getText("timeline-debug-clipcount-vt1") } catch { return "" } }
function lastTracks(actions: Action[]): TimelineTrack[] {
    return (actions.filter(a => a.type === "paramChange" && a.paramKey === "tracks").pop()?.value ?? []) as TimelineTrack[]
}
/** A point `x` px into the TOP lane (track 1), clear of the plate. */
function topLanePoint(x: number) {
    const vt = getRect("node-vt1")
    return { x: vt.x + TIMELINE_CHROME.gutterWidth + x, y: vt.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 0.5 }
}
/** The ghost's resolved time (seconds) mid-drag, printed to 0.01 s. */
const ghostTime = () => Number(getText("timeline-drop-debug").split(":")[2])
const GHOST_EPS = 0.006

/** What the playback store holds once `nodeId`'s Render lands. */
function publishRender(store: PlaybackStore, nodeId: string, durationSec: number) {
    const desc = {
        schemaVersion: 2, width: 64, height: 64, fps: 30, duration: durationSec,
        tracks: [{ clips: [{ sourceRef: { path: "/t/ripple.mp4", guid: "gRipple", hasAudio: false }, timelineStart: 0, duration: durationSec, sourceIn: 0, speed: 1 }] }],
    }
    store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map([[nodeId, JSON.stringify(desc)]]) })
}

const madeBakes = (actions: Action[]) => actions.filter(a => a.type === "addNodes").flatMap(a => a.nodes ?? []).filter(n => n.type === IMAGE_BAKE_NODE_TYPE)
const pressed = (actions: Action[], nodeId: string) => actions.some(a => a.type === "nodeButtonPress" && a.nodeId === nodeId && a.buttonKey === "renderButton")

describe("Time-driven drop: dropping onto the Timeline", () => {
    test("the Warp's wire makes an Image to Video, wires it, renders it, and the clip lands", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const store = new PlaybackStore()
        mountTestHarness(<NodeGraphWithProviders initialGraph={heroBoard()} playbackStore={store} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-warp').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-warp").width > 0)

        const p = topLanePoint(40)
        expect(dragPortTo("warp", "warp-out-image", p.x, p.y)).toBe(true)
        expect(elementExists("timeline-drop-ghost")).toBe(true)
        const t = ghostTime()
        pointerSequence([{ type: "up", x: p.x, y: p.y }])

        // The Render starts as the real one does: a progress entry goes
        // active. The wait drops a drop whose Render never starts after a
        // grace on the timer clock, and in a full run other suites' async
        // work moves that clock while this test awaits (#671: k17b's Windows
        // shard 4 moved it past the 3 s grace in 25 ms of wall time, before
        // the press). So the entry starts here, before the first await.
        const progress = magerie.progress?.start("Rendering video", 1)
        let bake: ReturnType<typeof madeBakes>[number]
        let bp: { durationSec: number }
        try {
            // One undo entry: the bake beside the Warp, fed by it. Its
            // Timeline wire comes with the clip.
            const adds = actions.filter(a => a.type === "addNodes")
            expect(adds.length).toBe(1)
            bake = madeBakes(actions)[0]
            expect(bake?.type).toBe("videoRender")
            bp = bake.params as unknown as { durationSec: number }
            // The rest of the 3 s composition from where it lands.
            expect(Math.abs(bp.durationSec - (3 - t)) < GHOST_EPS).toBe(true)
            const [feed, ...more] = adds[0].connections ?? []
            expect(`${feed?.fromNodeId}>${feed?.toNodeId}`).toBe(`warp>${bake.id}`)
            expect(feed?.fromPortId).toBe("warp-out-image")
            expect(feed?.managed).toBe(undefined)
            expect(more.length).toBe(0)
            // No still: the image ports stay free.
            expect(actions.some(a => a.connection?.toPortId?.includes("in-image"))).toBe(false)

            // The timeline says so at once, and it renders a tick later. The
            // toast lives 2 s on the timer clock, so it is read before any wait.
            expect(getText("timeline-toast-text-vt1").startsWith("Rendering Image to Video")).toBe(true)
            await settle("pressed(actions, bake.id)", () => pressed(actions, bake.id), { budgetMs: 2000 })
            expect(clipCount()).toBe("1")    // the plate

            // The clock past the grace on purpose: a started Render is what
            // keeps the wait.
            flushAll()
            magerie.advanceTime(3500)
            flushAll()
            publishRender(store, bake.id, bp.durationSec)
            await settle("clipCount() === '2'", () => clipCount() === "2", { budgetMs: 2000 })
        } finally {
            if (progress !== undefined) magerie.progress?.done(progress)
        }
        const managed = actions.find(a => a.type === "addConnection" && a.connection?.toPortId === "vt1-in-video-1")?.connection
        expect(`${managed?.fromNodeId}>${managed?.toPortId}`).toBe(`${bake.id}>vt1-in-video-1`)
        expect(managed?.managed).toBe(true)
        const clip = lastTracks(actions)[1]?.clips[0]
        expect(clip?.sourceGuid).toBe("gRipple")
        expect(clip?.speed).toBe(1)
        expect(Math.abs((clip?.duration ?? 0) - bp.durationSec) < 1e-6).toBe(true)
        expect(Math.abs((clip?.timelineStart ?? -1) - t) < GHOST_EPS).toBe(true)
        // The clip ends with the composition.
        expect(Math.abs((clip?.timelineStart ?? 0) + (clip?.duration ?? 0) - 3) < 1e-6).toBe(true)
    })

    test("dropping the same picture again reuses the bake it made", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={heroBoard()} playbackStore={new PlaybackStore()} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-warp').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-warp").width > 0)

        for (const x of [40, 200]) {
            const p = topLanePoint(x)
            expect(dragPortTo("warp", "warp-out-image", p.x, p.y)).toBe(true)
            pointerSequence([{ type: "up", x: p.x, y: p.y }])
        }
        const bakes = madeBakes(actions)
        expect(bakes.length).toBe(1)
        // The second drop pressed the same node's Render again.
        await settle("the second bake press", () => actions.filter(a => a.type === "nodeButtonPress" && a.nodeId === bakes[0].id).length === 2, { budgetMs: 2000 })
    })

    test("Alt-drag of an Image node fed by a moving picture makes the same bake", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const { nodes, connections } = heroChain({ x: 60, y: 300 })
        const img = createGraphNode({ type: "image", x: 60, y: 60, id: "img1", label: "Water" })
        const graph: Graph = {
            nodes: [...nodes, img, timelineNode(560)],
            connections: [...connections, wire("c6", "warp", "out-image", "img1", "in-image")],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} playbackStore={new PlaybackStore()} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-img1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-img1").width > 0)

        const r = getRect("node-img1")
        const p = topLanePoint(40)
        drag("node-img1", p.x - (r.x + r.width / 2), p.y - (r.y + r.height / 2), { modifiers: magerie.Modifier.Alt })
        flushAll()

        const bake = madeBakes(actions)[0]
        expect(bake?.type).toBe("videoRender")
        const feed = actions.find(a => a.type === "addNodes")?.connections?.[0]
        expect(`${feed?.fromNodeId}>${feed?.toNodeId}`).toBe(`img1>${bake?.id}`)
        await settle("pressed(actions, bake.id)", () => pressed(actions, bake.id), { budgetMs: 2000 })
        // A send-to-timeline gesture: the Image stays put, no still wire.
        expect(Math.abs(getRect("node-img1").x - r.x) < 2).toBe(true)
        expect(actions.some(a => a.connection?.toPortId === "vt1-in-image-1")).toBe(false)
    })

    // The bake's Render press waits a tick for the pipeline; a board that
    // closes inside that tick presses nothing, and leaves no timer (#897).
    test("a board that closes before the bake's press tick presses nothing", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={heroBoard()} playbackStore={new PlaybackStore()} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-warp').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-warp").width > 0)
        const p = topLanePoint(40)
        expect(dragPortTo("warp", "warp-out-image", p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        const presses = () => magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === "pressBakeRender").length
        const bake = madeBakes(actions)[0]
        const armed = presses()
        mountTestHarness(<View />)
        const left = presses()
        magerie.advanceTime(1)
        flushAll()
        expect(`bake: ${!!bake}, armed: ${armed}, left: ${left}, pressed: ${pressed(actions, bake?.id ?? "")}`)
            .toBe("bake: true, armed: 1, left: 0, pressed: false")
    })

    test("a Timeline with every video input taken makes no node", async () => {
        if (!magerie.video.capabilities().export) return skip(missing("video-export"))
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const board = heroBoard()
        for (let i = 1; i <= 6; i++) {
            board.nodes.push(createGraphNode({ type: "videoProxy", id: `px${i}`, x: 1400, y: 60 + i * 200 }))
            board.connections.push({ ...wire(`cp${i}`, `px${i}`, "out-video", "vt1", `in-video-${i}`), managed: true })
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={board} playbackStore={new PlaybackStore()} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-warp').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-warp").width > 0)

        const p = topLanePoint(40)
        expect(dragPortTo("warp", "warp-out-image", p.x, p.y)).toBe(true)
        // Liveness: the drag reached the lanes.
        expect(elementExists("timeline-drop-highlight")).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        await wallSleep(30)
        flushAll()
        expect(madeBakes(actions).length).toBe(0)
        expect(actions.some(a => a.type === "nodeButtonPress")).toBe(false)
        expect(clipCount()).toBe("1")
    })
})

// The engine: the made bake moves inside the mask

interface BakeApi {
    render: (nodeId: string) => void
    persisted: React.MutableRefObject<Array<{ paramKey?: string; value?: unknown }>>
    capturePath: string
}

/** The real pipeline and the real Render hook, over the board's graph. */
function BakeHarness({ graph, onReady }: { graph: Graph; onReady: (api: BakeApi) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const playbackStore = useMemo(() => new PlaybackStore(), [])
    const graphRef = useRef<Graph>(graph)
    const persisted = useRef<Array<{ paramKey?: string; value?: unknown }>>([])
    const dispatchGraphActionRef = useRef((a: { nodeId?: string; paramKey?: string; value?: unknown }) => {
        persisted.current.push(a)
        if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
    })
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-863-e2e"), [])
    const capturePath = useMemo(() => magerie.fs.join(captureDir, `ripple-${Date.now()}.mp4`), [captureDir])
    // The colour stream is the first asset embedded; the matte follows.
    const docHandleRef = useRef(stagesLikeWrites({ writeAsset: (_id: string, _type: string, data: ArrayBuffer) => {
        magerie.fs.mkdir(captureDir, true)
        if (!magerie.fs.exists(capturePath)) magerie.fs.writeFileBuffer(capturePath, data)
        return true
    } }))
    const { handleVideoRenderFromNode } = useVideoRender({
        pipelineEngine: pipe.engine, playbackStore,
        graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never,
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        pipe.setGraph(toExecutableNodes(graph.nodes), graph.connections)
        onReady({ render: handleVideoRenderFromNode, persisted, capturePath })
    }, [])
    return null
}

describe("Time-driven drop: the hero ripple renders as a moving clip", () => {
    test("drop the Warp on a lane: frames 1 s apart differ inside the mask and match outside", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu || !magerie.video.capabilities().export) return skip(missing("video", "gpu"))
        magerie.setWindowSize(1400, 900)

        // 1. The person's gesture, on the board.
        const actions: Action[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={heroBoard()} playbackStore={new PlaybackStore()} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-warp').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-warp").width > 0)
        const p = topLanePoint(20)
        expect(dragPortTo("warp", "warp-out-image", p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        const add = actions.find(a => a.type === "addNodes")
        const bake = add?.nodes?.[0]
        expect(bake?.type).toBe("videoRender")
        if (!bake || !add?.connections) throw new Error("the drop added no videoRender node with connections")
        const durationSec = (bake.params as unknown as { durationSec: number }).durationSec
        expect(durationSec > 1.5).toBe(true)

        // 2. Its Render, through the real pipeline, on the graph the drop made.
        const { nodes, connections } = heroChain()
        let api: BakeApi | null = null
        mountTestHarness(<BakeHarness graph={{ nodes: [...nodes, bake], connections: [...connections, add.connections[0]] }} onReady={(a) => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(5)
        await wallSleep(80)
        flushAll()
        api!.render(bake.id)
        await settle("api!.persisted.current.some(x => x.paramKey === 'assetRef')", () => api!.persisted.current.some(x => x.paramKey === "assetRef"), { budgetMs: 30000 })
        expect(magerie.fs.exists(api!.capturePath)).toBe(true)

        // 3. Two frames 1 s apart.
        const thumbAt = (t: number) => new Promise<{ textureId: string; width: number; height: number } | null>(
            (res) => magerie.video.thumbnail(api!.capturePath, t, 64, res))
        const a = await thumbAt(0.2)
        const b = await thumbAt(1.2)
        expect(a).not.toBe(null)
        expect(b).not.toBe(null)
        if (!a || !b) return
        const ra = magerie.gpu.readbackTexture(a.textureId)!
        const rb = magerie.gpu.readbackTexture(b.textureId)!
        const w = a.width, h = a.height
        expect(`${b.width}x${b.height}`).toBe(`${w}x${h}`)
        // Mean channel difference over a column band (the mask's edge and the
        // warp's reach left out).
        const bandDiff = (x0: number, x1: number) => {
            let sum = 0, n = 0
            for (let y = 0; y < h; y++) for (let x = Math.floor(x0 * w); x < Math.floor(x1 * w); x++) {
                const i = (y * w + x) * 4
                for (let c = 0; c < 3; c++) { sum += Math.abs(ra.data[i + c] - rb.data[i + c]); n++ }
            }
            return sum / Math.max(1, n)
        }
        const inside = bandDiff(0.6, 0.95)
        const outside = bandDiff(0.05, 0.4)
        console.log(`[863-e2e] ${w}x${h} inside=${inside.toFixed(2)} outside=${outside.toFixed(2)} dur=${durationSec.toFixed(3)}`)
        expect(inside > 4).toBe(true)
        expect(outside < 1.5).toBe(true)
        magerie.gpu.releaseTexture(a.textureId)
        magerie.gpu.releaseTexture(b.textureId)
        magerie.fs.delete(api!.capturePath)
    })
})
