// MCP P5 — transport control + read_output video frame capture.
//
// Pins the `transport` tool (play/pause/seek/step/status over the board's
// playback clock), its Video Monitor fan-out (seek/pause park every live
// session at the board time), the deterministic seekTime primitive against
// the REAL engine (Time nodes sample context.time on a seek — the bake
// pattern, since they output params.value while paused), and read_output's
// async video frame capture (topmost-clip source decode at `time`).

import React from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import { topmostVideoClipAt } from "../src/mcp/createContext"
import type { JSONRPCRequest, JSONRPCResponse, ToolCallResult } from "../src/mcp"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import type { VideoCompositionDesc } from "../src/video"
import { createGraphNode } from "../src/node-graph"
import type { NodeType, NodeParamsMap } from "../src/document"
import type { MCPAppRefs } from "../src/mcp/types"

// Mock refs

type TransportRefs = NonNullable<MCPAppRefs["transport"]>

function makeRefs(opts: {
    output?: unknown
    transport?: TransportRefs
    decodeVideoFrame?: MCPAppRefs["pipeline"]["decodeVideoFrame"]
    encodeThumbnail?: MCPAppRefs["pipeline"]["encodeThumbnail"]
    releaseTexture?: (id: string) => void
} = {}): MCPAppRefs {
    return {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: {
            getNodeOutput: () => opts.output ?? null,
            execute: () => {},
            decodeVideoFrame: opts.decodeVideoFrame,
            encodeThumbnail: opts.encodeThumbnail,
            releaseTexture: opts.releaseTexture,
        },
        transport: opts.transport,
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

/** A recording transport mock: `calls` collects every action in order. */
function makeTransport(initial: { playing?: boolean; time?: number } = {}) {
    const state = { playing: initial.playing ?? false, time: initial.time ?? 0 }
    const calls: string[] = []
    const monitors: Array<{ nodeId: string; handle: { seek(t: number): void; play(): void; pause(): void; getStatus(): { time: number; duration: number; playing: boolean; soundFailure?: string } | null } }> = []
    const transport: TransportRefs = {
        isPlaying: () => state.playing,
        getTime: () => state.time,
        play: () => { state.playing = true; calls.push("play") },
        pause: () => { state.playing = false; calls.push("pause") },
        seek: (t) => { state.time = t; calls.push(`seek:${t}`); return Promise.resolve() },
        monitors: () => monitors,
    }
    return { transport, state, calls, monitors }
}

function makeMonitor(nodeId: string, initial: { playing?: boolean; time?: number; soundFailure?: string; frameFailure?: string } = {}) {
    const st = { playing: initial.playing ?? false, time: initial.time ?? 0, soundFailure: initial.soundFailure, frameFailure: initial.frameFailure }
    const calls: string[] = []
    return {
        nodeId,
        calls,
        st,
        entry: {
            nodeId,
            handle: {
                seek: (t: number) => { st.time = t; calls.push(`seek:${t}`) },
                play: () => { st.playing = true; calls.push("play") },
                pause: () => { st.playing = false; calls.push("pause") },
                getStatus: () => ({ time: st.time, duration: 10, playing: st.playing, ...(st.soundFailure ? { soundFailure: st.soundFailure } : {}), ...(st.frameFailure ? { frameFailure: st.frameFailure } : {}) }),
            },
        },
    }
}

async function callTool(server: ReturnType<typeof createMCPServer>, name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const req: JSONRPCRequest = { jsonrpc: "2.0", id: 99, method: "tools/call", params: { name, arguments: args } }
    const res = await Promise.resolve(server.handleMessage(req)) as JSONRPCResponse
    return res.result as ToolCallResult
}

function initServer(refs: MCPAppRefs) {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    return server
}

// transport tool — semantics over mocked refs

describe("MCP transport tool — actions", () => {
    test("status is a pure read: state + monitor rows, no transport calls", async () => {
        const t = makeTransport({ playing: false, time: 1.25 })
        const mon = makeMonitor("mon1", { playing: true, time: 0.5 })
        t.monitors.push(mon.entry)
        const server = initServer(makeRefs({ transport: t.transport }))
        const result = await callTool(server, "transport", { action: "status" })
        const snap = result.structuredContent as { isPlaying: boolean; time: number; monitors: Array<{ nodeId: string; playing: boolean }> }
        expect(snap.isPlaying).toBe(false)
        expect(snap.time).toBe(1.25)
        expect(snap.monitors.length).toBe(1)
        expect(snap.monitors[0].nodeId).toBe("mon1")
        expect(snap.monitors[0].playing).toBe(true)
        expect(t.calls.length).toBe(0)
        expect(mon.calls.length).toBe(0)
    })

    test("status names a monitor whose sound failed, and only that one (#1104)", async () => {
        const t = makeTransport()
        const failed = makeMonitor("mon-failed", { playing: true, soundFailure: "the audio decoder did not answer within 2 seconds" })
        const fine = makeMonitor("mon-fine", { playing: true })
        t.monitors.push(failed.entry, fine.entry)
        const server = initServer(makeRefs({ transport: t.transport }))
        const result = await callTool(server, "transport", { action: "status" })
        const snap = result.structuredContent as { monitors: Array<{ nodeId: string; soundFailure?: string }> }
        expect(snap.monitors.map(m => m.nodeId)).toEqual(["mon-failed", "mon-fine"])
        expect(snap.monitors[0].soundFailure).toBe("the audio decoder did not answer within 2 seconds")
        // A monitor whose sound plays carries no soundFailure key at all.
        expect("soundFailure" in snap.monitors[1]).toBe(false)
    })

    test("status names a monitor whose picture could not be read, and only that one (#1476)", async () => {
        const t = makeTransport()
        const failed = makeMonitor("mon-failed", { frameFailure: "the video frame at 0.52 s could not be read" })
        const fine = makeMonitor("mon-fine")
        t.monitors.push(failed.entry, fine.entry)
        const server = initServer(makeRefs({ transport: t.transport }))
        const result = await callTool(server, "transport", { action: "status" })
        const snap = result.structuredContent as { monitors: Array<{ nodeId: string; frameFailure?: string }> }
        expect(snap.monitors.map(m => m.frameFailure ?? "none")).toEqual(["the video frame at 0.52 s could not be read", "none"])
        expect("frameFailure" in snap.monitors[1]).toBe(false)
    })

    test("play starts a paused clock; a second play is a no-op", async () => {
        const t = makeTransport()
        const server = initServer(makeRefs({ transport: t.transport }))
        const r1 = await callTool(server, "transport", { action: "play" })
        expect((r1.structuredContent as { isPlaying: boolean }).isPlaying).toBe(true)
        await callTool(server, "transport", { action: "play" })
        expect(t.calls).toEqual(["play"])
    })

    test("pause stops the clock and parks every monitor at the board time", async () => {
        const t = makeTransport({ playing: true, time: 2.5 })
        const playingMon = makeMonitor("m1", { playing: true, time: 9 })
        const pausedMon = makeMonitor("m2", { playing: false, time: 0 })
        t.monitors.push(playingMon.entry, pausedMon.entry)
        const server = initServer(makeRefs({ transport: t.transport }))
        const result = await callTool(server, "transport", { action: "pause" })
        const snap = result.structuredContent as { isPlaying: boolean; time: number }
        expect(snap.isPlaying).toBe(false)
        expect(snap.time).toBe(2.5)
        // Playing monitor pauses THEN seeks; already-paused one only seeks.
        expect(playingMon.calls).toEqual(["pause", "seek:2.5"])
        expect(pausedMon.calls).toEqual(["seek:2.5"])
    })

    test("seek pauses a live clock first, seeks it, and parks monitors at t", async () => {
        const t = makeTransport({ playing: true, time: 0.4 })
        const mon = makeMonitor("m1", { playing: true })
        t.monitors.push(mon.entry)
        const server = initServer(makeRefs({ transport: t.transport }))
        const result = await callTool(server, "transport", { action: "seek", time: 1.5 })
        const snap = result.structuredContent as { isPlaying: boolean; time: number }
        expect(snap.isPlaying).toBe(false)
        expect(snap.time).toBe(1.5)
        expect(t.calls).toEqual(["pause", "seek:1.5"])
        expect(mon.calls).toEqual(["pause", "seek:1.5"])
    })

    test("step advances by frames/fps from the current time (defaults 1 @ 30)", async () => {
        const t = makeTransport({ time: 2 })
        const server = initServer(makeRefs({ transport: t.transport }))
        const r1 = await callTool(server, "transport", { action: "step" })
        expect((r1.structuredContent as { time: number }).time).toBeCloseTo(2 + 1 / 30, 6)
        const r2 = await callTool(server, "transport", { action: "step", frames: 3, fps: 10 })
        expect((r2.structuredContent as { time: number }).time).toBeCloseTo(2 + 1 / 30 + 0.3, 6)
    })

    test("a negative step clamps at 0", async () => {
        const t = makeTransport({ time: 0.05 })
        const server = initServer(makeRefs({ transport: t.transport }))
        const result = await callTool(server, "transport", { action: "step", frames: -30 })
        expect((result.structuredContent as { time: number }).time).toBe(0)
    })
})

describe("MCP transport tool — validation (untyped JSON callers)", () => {
    test("seek without a finite non-negative time fails loudly", async () => {
        const t = makeTransport()
        const server = initServer(makeRefs({ transport: t.transport }))
        for (const args of [{ action: "seek" }, { action: "seek", time: -1 }, { action: "seek", time: "2" }]) {
            const result = await callTool(server, "transport", args as Record<string, unknown>)
            expect(result.isError).toBe(true)
        }
        expect(t.calls.length).toBe(0)
    })

    test("non-numeric frames / non-positive fps fail loudly", async () => {
        const t = makeTransport()
        const server = initServer(makeRefs({ transport: t.transport }))
        const r1 = await callTool(server, "transport", { action: "step", frames: "3" })
        expect(r1.isError).toBe(true)
        const r2 = await callTool(server, "transport", { action: "step", fps: 0 })
        expect(r2.isError).toBe(true)
    })

    test("unknown action fails loudly", async () => {
        const server = initServer(makeRefs({ transport: makeTransport().transport }))
        const result = await callTool(server, "transport", { action: "rewind" })
        expect(result.isError).toBe(true)
    })

    test("a context without a transport surface reports it as unavailable", async () => {
        const server = initServer(makeRefs({}))
        const result = await callTool(server, "transport", { action: "status" })
        expect(result.isError).toBe(true)
        expect((result.content[0] as { text: string }).text).toContain("Transport is unavailable")
    })

    test("the transport tool is listed", () => {
        const server = initServer(makeRefs({}))
        const res = server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }) as JSONRPCResponse
        const tools = (res.result as { tools: Array<{ name: string }> }).tools
        expect(tools.some(t => t.name === "transport")).toBe(true)
    })
})

// read_output — video frame capture (async decode path)

function videoOutput(desc: VideoCompositionDesc) {
    return { type: "video", descriptor: desc }
}

function singleClipDesc(over: Partial<VideoCompositionDesc> = {}, clipOver: Record<string, unknown> = {}): VideoCompositionDesc {
    return {
        width: 640, height: 360, fps: 30, duration: 3,
        tracks: [{
            clips: [{
                sourceRef: { path: "/tmp/clip-a.mp4", guid: "g-a" },
                timelineStart: 0, duration: 3, sourceIn: 0, speed: 1,
                ...clipOver,
            }],
        }],
        ...over,
    }
}

describe("MCP read_output — video frame capture", () => {
    test("decodes the frame at `time`, thumbnails it, and releases the texture", async () => {
        const decoded: Array<{ path: string; t: number; maxDim: number }> = []
        const released: string[] = []
        const ctx = createMCPContext(makeRefs({
            output: videoOutput(singleClipDesc()),
            decodeVideoFrame: (path, t, maxDim) => {
                decoded.push({ path, t, maxDim })
                return Promise.resolve({ textureId: "vtex-1", width: 256, height: 144 })
            },
            encodeThumbnail: () => ({ base64: "FRAMEJPG", mime: "image/jpeg" }),
            releaseTexture: (id) => { released.push(id) },
        }))
        const out = await ctx.getNodeOutput("main", "vid1", "out-video", 256, 1.25)
        expect(out?.video?.frameTime).toBeCloseTo(1.25, 6)
        expect(out?.video?.duration).toBe(3)
        expect(out?.image?.width).toBe(256)
        expect(out?.image?.thumbnail).toBe("FRAMEJPG")
        expect(decoded).toEqual([{ path: "/tmp/clip-a.mp4", t: 1.25, maxDim: 256 }])
        expect(released).toEqual(["vtex-1"])
    })

    test("maps timeline time through sourceIn/speed to the source time", async () => {
        const decoded: number[] = []
        const ctx = createMCPContext(makeRefs({
            output: videoOutput(singleClipDesc({}, { timelineStart: 1, duration: 2, sourceIn: 5, speed: 2 })),
            decodeVideoFrame: (_p, t) => { decoded.push(t); return Promise.resolve({ textureId: "x", width: 8, height: 8 }) },
        }))
        // srcTime = sourceIn + (t - timelineStart) * speed = 5 + (2 - 1) * 2 = 7
        await ctx.getNodeOutput("main", "vid1", "out-video", 128, 2)
        expect(decoded.length).toBe(1)
        expect(decoded[0]).toBeCloseTo(7, 6)
    })

    test("the topmost video track wins; audio tracks are skipped", async () => {
        const decoded: string[] = []
        const desc: VideoCompositionDesc = {
            width: 640, height: 360, fps: 30, duration: 3,
            tracks: [
                { clips: [{ sourceRef: { path: "/tmp/bottom.mp4", guid: "gb" }, timelineStart: 0, duration: 3, sourceIn: 0, speed: 1 }] },
                { clips: [{ sourceRef: { path: "/tmp/top.mp4", guid: "gt" }, timelineStart: 0, duration: 3, sourceIn: 0, speed: 1 }] },
                { kind: "audio", clips: [{ sourceRef: { path: "/tmp/audio.m4a", guid: "ga" }, timelineStart: 0, duration: 3, sourceIn: 0, speed: 1, kind: "audio" }] },
            ],
        }
        const ctx = createMCPContext(makeRefs({
            output: videoOutput(desc),
            decodeVideoFrame: (path) => { decoded.push(path); return Promise.resolve({ textureId: "x", width: 8, height: 8 }) },
        }))
        await ctx.getNodeOutput("main", "vid1", "out-video", 128, 1)
        expect(decoded).toEqual(["/tmp/top.mp4"])
    })

    test("a time past the composition end clamps inside the timeline", async () => {
        const decoded: number[] = []
        const ctx = createMCPContext(makeRefs({
            output: videoOutput(singleClipDesc()),
            decodeVideoFrame: (_p, t) => { decoded.push(t); return Promise.resolve({ textureId: "x", width: 8, height: 8 }) },
        }))
        const out = await ctx.getNodeOutput("main", "vid1", "out-video", 128, 99)
        expect(decoded.length).toBe(1)
        expect(decoded[0]).toBeGreaterThan(2.99)
        expect(out?.video?.frameTime).toBeGreaterThan(2.99)
    })

    test("thumbnailSize 0 skips the decode entirely (sync summary)", () => {
        let called = false
        const ctx = createMCPContext(makeRefs({
            output: videoOutput(singleClipDesc()),
            decodeVideoFrame: () => { called = true; return Promise.resolve(undefined) },
        }))
        const out = ctx.getNodeOutput("main", "vid1", "out-video", 0, 1)
        expect(out instanceof Promise).toBe(false)
        expect((out as { video?: { duration: number } })?.video?.duration).toBe(3)
        expect(called).toBe(false)
    })

    test("a failed decode still returns the composition summary (no image)", async () => {
        const ctx = createMCPContext(makeRefs({
            output: videoOutput(singleClipDesc()),
            decodeVideoFrame: () => Promise.resolve(undefined),
        }))
        const out = await ctx.getNodeOutput("main", "vid1", "out-video", 128, 1)
        expect(out?.video?.duration).toBe(3)
        expect(out?.video?.frameTime).toBe(undefined)
        expect(out?.image).toBe(undefined)
    })

    test("refs without a decoder keep the pre-P5 sync summary shape", () => {
        const ctx = createMCPContext(makeRefs({ output: videoOutput(singleClipDesc()) }))
        const out = ctx.getNodeOutput("main", "vid1", "out-video", 256, 1)
        expect(out instanceof Promise).toBe(false)
        expect((out as { video?: { clipCount: number } })?.video?.clipCount).toBe(1)
    })

    test("read_output tool awaits the decode and emits the frame as an image block", async () => {
        const server = initServer(makeRefs({
            output: videoOutput(singleClipDesc()),
            decodeVideoFrame: () => Promise.resolve({ textureId: "vtex", width: 128, height: 72 }),
            encodeThumbnail: () => ({ base64: "VIDFRAME", mime: "image/jpeg" }),
        }))
        const result = await callTool(server, "read_output", { nodeId: "vid1", time: 0.5 })
        const image = result.content.find(c => c.type === "image") as { data: string } | undefined
        expect(image?.data).toBe("VIDFRAME")
        const structured = result.structuredContent as { video?: { frameTime?: number } }
        expect(structured.video?.frameTime).toBeCloseTo(0.5, 6)
    })
})

describe("topmostVideoClipAt", () => {
    test("returns null when no video clip covers t", () => {
        const desc = singleClipDesc()
        expect(topmostVideoClipAt(desc, 5)).toBeNull()
        expect(topmostVideoClipAt({ ...desc, tracks: [] }, 0)).toBeNull()
    })

    test("clip ranges are half-open: the exact end time misses", () => {
        const desc = singleClipDesc()
        expect(topmostVideoClipAt(desc, 3)).toBeNull()
        expect(topmostVideoClipAt(desc, 2.999)).toBeTruthy()
    })
})

// Deterministic seek against the REAL engine (usePipeline.seekTime)

/** Registry-built Time node (the playback-downstream-refresh template). */
function timeNode(id: string): ExecutableNode {
    const node = createGraphNode({ type: "time", x: 0, y: 0, id })
    return { ...node, type: node.type as NodeType, params: { ...(node.params ?? {}), value: 0, speed: 1 } as NodeParamsMap[NodeType] }
}

describe("MCP transport — deterministic seek e2e (real engine)", () => {
    test("seek executes Time nodes AT t (playing signal up), then restores the paused clock", async () => {
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        pipe!.setGraph([timeNode("time1")], [])
        await pipe!.execute()
        // Paused baseline: a Time node outputs params.value (0), not the clock.
        const before = pipe!.getNodeOutput("time1", "out-value")
        expect(before && before.type === "number" ? before.value : null).toBe(0)

        // Build the same MCPContext wiring useMCPServer produces, over the
        // real pipeline surfaces.
        const refs = makeRefs({})
        refs.pipeline.getNodeOutput = (nodeId, portId) => pipe!.getNodeOutput(nodeId, portId ?? "out-value")
        refs.transport = {
            isPlaying: () => pipe!.playbackStore.isPlaying,
            getTime: () => pipe!.playbackStore.getSnapshot().currentTime,
            play: () => pipe!.play(),
            pause: () => pipe!.pause(),
            seek: (t) => pipe!.seekTime(t),
            monitors: () => pipe!.playbackStore.getVideoTransportIds().flatMap(nodeId => {
                const handle = pipe!.playbackStore.getVideoTransport(nodeId)
                return handle ? [{ nodeId, handle }] : []
            }),
        }
        const ctx = createMCPContext(refs)

        // Seek to t=2: the Time node's cached output must be the CLOCK value
        // (2 * speed 1), which only happens when the seek raises the playing
        // signal for its execute (Time nodes output params.value while paused).
        const snap = await ctx.transportAction("main", "seek", { time: 2 })
        expect(snap?.isPlaying).toBe(false)
        expect(snap?.time).toBe(2)
        const after = ctx.getNodeOutput("main", "time1", "out-value", 0)
        expect(after && !(after instanceof Promise) && after.type === "number" ? after.value : null).toBe(2)
        // The board clock agrees (read_output's renderer2d `time` default and
        // Monitors both key off this store value).
        expect(pipe!.playbackStore.getSnapshot().currentTime).toBe(2)
        // And the engine is back to the paused signal: a fresh execute at the
        // same time returns the Time node to its manual params.value.
        pipe!.engine.invalidateTimeNodes()
        await pipe!.engine.execute()
        const paused = pipe!.getNodeOutput("time1", "out-value")
        expect(paused && paused.type === "number" ? paused.value : null).toBe(0)
    })

    test("step composes with seek over the real store; monitors get parked", async () => {
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        pipe!.setGraph([timeNode("time1")], [])

        const monitorCalls: string[] = []
        let monPlaying = true
        const unregister = pipe!.playbackStore.registerVideoTransport("mon1", {
            seek: (t) => { monitorCalls.push(`seek:${t.toFixed(3)}`) },
            play: () => { monPlaying = true },
            pause: () => { monPlaying = false; monitorCalls.push("pause") },
            getStatus: () => ({ time: 0, duration: 10, playing: monPlaying }),
        })

        const refs = makeRefs({})
        refs.transport = {
            isPlaying: () => pipe!.playbackStore.isPlaying,
            getTime: () => pipe!.playbackStore.getSnapshot().currentTime,
            play: () => pipe!.play(),
            pause: () => pipe!.pause(),
            seek: (t) => pipe!.seekTime(t),
            monitors: () => pipe!.playbackStore.getVideoTransportIds().flatMap(nodeId => {
                const handle = pipe!.playbackStore.getVideoTransport(nodeId)
                return handle ? [{ nodeId, handle }] : []
            }),
        }
        const ctx = createMCPContext(refs)

        await ctx.transportAction("main", "seek", { time: 1 })
        // The playing monitor was paused, then parked at the board time.
        expect(monitorCalls).toEqual(["pause", "seek:1.000"])

        const stepped = await ctx.transportAction("main", "step", { frames: 3, fps: 10 })
        expect(stepped?.time).toBeCloseTo(1.3, 6)
        expect(pipe!.playbackStore.getSnapshot().currentTime).toBeCloseTo(1.3, 6)
        expect(monitorCalls[monitorCalls.length - 1]).toBe("seek:1.300")
        unregister()
    })

    test("play/pause toggle the real playback loop through the context", async () => {
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        pipe!.setGraph([timeNode("time1")], [])

        const refs = makeRefs({})
        refs.transport = {
            isPlaying: () => pipe!.playbackStore.isPlaying,
            getTime: () => pipe!.playbackStore.getSnapshot().currentTime,
            play: () => pipe!.play(),
            pause: () => pipe!.pause(),
            seek: (t) => pipe!.seekTime(t),
        }
        const ctx = createMCPContext(refs)

        const played = await ctx.transportAction("main", "play", {})
        expect(played?.isPlaying).toBe(true)
        expect(pipe!.playbackStore.isPlaying).toBe(true)
        const paused = await ctx.transportAction("main", "pause", {})
        expect(paused?.isPlaying).toBe(false)
        expect(pipe!.playbackStore.isPlaying).toBe(false)
    })
})
