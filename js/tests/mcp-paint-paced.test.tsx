// Paced MCP painting: in the running app an agent's
// strokes draw over frames at a visible speed, and the call resolves after
// the last one. Tests and headless runs stay instant.
//
// Two layers:
//   1. Unit: executePaintRequest over a recording mock bridge, with an
//      injected clock and a hand-pumped frame queue, so every timing
//      assertion is exact. Plus the createMCPContext wiring (no scheduler =
//      instant; one paced call at a time).
//   2. E2E (GPU): the real NodeGraph + production GraphCommandBridge, the
//      app's own per-frame stroke loop drawing the queued samples, measured
//      on screen with readPixel; and a real user pointer-down interrupting a
//      call mid-stroke.

import React, { useMemo, useRef } from "react"
import { describe, describeIf, test, expect, flushAll, mountTestHarness, advanceFrames, pointerSequence, hoverAt } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge, GraphNode } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { createMCPContext } from "../src/mcp"
import { executePaintRequest, DEFAULT_PAINT_SPEED, MIN_STROKE_SECONDS, MAX_PAINT_POINTS, MAX_PACED_INPUT_POINTS } from "../src/mcp/paint"
import type { PaintPacing } from "../src/mcp/paint"
import type { PaintRequest, PaintResult, MCPAppRefs } from "../src/mcp/types"
import { isGPUAvailable } from "../src/pipeline"

// Unit layer

const FRAME_MS = 16

type BridgeEvent = { frame: number; kind: "begin" | "move" | "end" | "flood" | "groupOpen" | "groupClose" }

/** A mock bridge that records every call with the frame it happened in, and
 *  a pacing whose clock and frames the test drives. */
function pacedRig(opts: { stroking?: () => boolean } = {}) {
    let frame = 0
    let clock = 0
    const events: BridgeEvent[] = []
    let interrupt: (() => void) | null = null
    let interruptCleared = false
    const bridge = {
        isStroking: () => opts.stroking?.() ?? false,
        getViewport: () => ({ x: 0, y: 0, scale: 1, width: 1200, height: 800 }),
        getPaintTarget: () => ({ texW: 1000, texH: 1000, scale: 1, offsetX: 0, offsetY: 0 }),
        beginPaintStroke: () => { events.push({ frame, kind: "begin" }) },
        continuePaintStroke: () => { events.push({ frame, kind: "move" }); return true },
        endPaintStroke: () => { events.push({ frame, kind: "end" }); return true },
        beginPaintGroup: () => { events.push({ frame, kind: "groupOpen" }) },
        endPaintGroup: () => { events.push({ frame, kind: "groupClose" }); return 1 },
        floodFillPaint: () => { events.push({ frame, kind: "flood" }); return { ok: true } },
        setAgentPaintInterrupt: (fn: (() => void) | null) => {
            interrupt = fn
            if (fn === null) interruptCleared = true
        },
    } as unknown as GraphCommandBridge
    const queue: Array<() => void> = []
    const pacing: PaintPacing = { schedule: (cb) => { queue.push(cb) }, now: () => clock, speed: DEFAULT_PAINT_SPEED }
    const graph: Graph = {
        nodes: [{ id: "img", type: "image", label: "img", x: 0, y: 0, width: 1000, height: 1000, inputs: [], outputs: [], params: {} } as unknown as GraphNode],
        connections: [],
    }
    /** Advance one display frame: the clock moves, the scheduled step runs. */
    const pump = () => {
        frame++
        clock += FRAME_MS
        const cbs = queue.splice(0)
        for (const cb of cbs) cb()
    }
    return {
        bridge, pacing, graph, events, pump,
        pending: () => queue.length,
        interrupt: () => interrupt,
        interruptCleared: () => interruptCleared,
        run: (req: Omit<PaintRequest, "nodeId">) => executePaintRequest(graph, bridge, { nodeId: "img", ...req }, undefined, pacing),
    }
}

/** Pump frames until the paced promise settles (bounded). */
async function drain(rig: ReturnType<typeof pacedRig>, out: PaintResult | Promise<PaintResult>, maxFrames = 2000): Promise<{ result: PaintResult; frames: number }> {
    if (!(out instanceof Promise)) throw new Error("expected a paced (Promise) result")
    let result: PaintResult | null = null
    void out.then(r => { result = r })
    let frames = 0
    while (!result && frames < maxFrames) {
        rig.pump()
        frames++
        await Promise.resolve()
        await Promise.resolve()
    }
    if (!result) throw new Error(`paced call did not settle in ${maxFrames} frames`)
    return { result, frames }
}

const line = (x0: number, x1: number, y: number, n: number) =>
    Array.from({ length: n }, (_, k) => ({ x: x0 + (x1 - x0) * k / (n - 1), y }))

describe("paced paint: timing (unit)", () => {
    test("a stroke grows over frames and the call resolves after its last point", async () => {
        const rig = pacedRig()
        // 600 canvas px at 1200 px/s = 0.5 s = ~31 frames.
        const out = rig.run({ strokes: [{ points: line(100, 700, 100, 76) }] })
        expect(out instanceof Promise).toBe(true)
        // Nothing but the press has happened before the first frame.
        expect(rig.events.filter(e => e.kind === "begin").length).toBe(1)
        expect(rig.events.filter(e => e.kind === "end").length).toBe(0)
        const { result, frames } = await drain(rig, out)
        expect(result.ok).toBe(true)
        expect(result.paced).toBe(true)
        expect(result.landed).toBe(1)
        expect(result.undoEntries).toBe(1)
        const moveFrames = new Set(rig.events.filter(e => e.kind === "move").map(e => e.frame))
        const endFrame = rig.events.find(e => e.kind === "end")!.frame
        const expected = Math.round(0.5 * 1000 / FRAME_MS)
        expect(endFrame >= expected - 1 && endFrame <= expected + 1).toBe(true)
        // Points arrive spread across the frames, not in one burst.
        expect(moveFrames.size).toBeGreaterThan(20)
        expect(frames).toBe(endFrame)
        expect(rig.interruptCleared()).toBe(true)
    })

    test("a short dab is held for the floor, so it still reads as drawn", async () => {
        const rig = pacedRig()
        const { result } = await drain(rig, rig.run({ strokes: [{ points: [{ x: 10, y: 10 }, { x: 14, y: 10 }] }] }))
        expect(result.ok).toBe(true)
        const endFrame = rig.events.find(e => e.kind === "end")!.frame
        expect(endFrame).toBe(Math.ceil(MIN_STROKE_SECONDS * 1000 / FRAME_MS))
    })

    test("strokes draw one after another, in order", async () => {
        const rig = pacedRig()
        const { result } = await drain(rig, rig.run({
            strokes: [{ points: line(0, 240, 10, 31) }, { points: line(0, 240, 50, 31) }, { points: line(0, 240, 90, 31) }],
        }))
        expect(result.landed).toBe(3)
        expect(result.undoEntries).toBe(3)
        const begins = rig.events.filter(e => e.kind === "begin").map(e => e.frame)
        const ends = rig.events.filter(e => e.kind === "end").map(e => e.frame)
        // 240 px = 0.2 s = ~12-13 frames each; each begins after the last ended.
        for (let i = 1; i < 3; i++) expect(begins[i] >= ends[i - 1]).toBe(true)
        expect(ends[2]).toBeGreaterThan(30)
    })

    test("speed override changes the pace", async () => {
        const rig = pacedRig()
        rig.pacing.speed = 4000
        await drain(rig, rig.run({ strokes: [{ points: line(100, 900, 100, 101) }] }))
        // 800 px at 4000 px/s = 0.2 s.
        const endFrame = rig.events.find(e => e.kind === "end")!.frame
        expect(endFrame >= 12 && endFrame <= 14).toBe(true)
    })

    test("a fill sweeps: its scan path draws across many frames, and it is ONE undo entry", async () => {
        const rig = pacedRig()
        const { result } = await drain(rig, rig.run({
            size: 10,
            strokes: [{ fill: true, points: [{ x: 100, y: 100 }, { x: 500, y: 100 }, { x: 500, y: 400 }, { x: 100, y: 400 }] }],
        }))
        expect(result.undoEntries).toBe(1)
        expect(result.landed).toBe(1)
        // A convex fill expands to one zigzag scan path (paintFill.ts); its
        // points arrive over many frames, top to bottom.
        const moveFrames = new Set(rig.events.filter(e => e.kind === "move").map(e => e.frame))
        expect(moveFrames.size).toBeGreaterThan(20)
        // Timed on the OUTLINE (1400 px at 1200 px/s = 1.17 s = ~73 frames),
        // not the zigzag scan path (several thousand px, which would crawl).
        const endFrame = Math.max(...rig.events.filter(e => e.kind === "end").map(e => e.frame))
        expect(endFrame >= 72 && endFrame <= 74).toBe(true)
        expect(rig.events.filter(e => e.kind === "groupOpen").length).toBe(1)
        expect(rig.events.filter(e => e.kind === "groupClose").length).toBe(1)
    })

    test("a flood stays instant inside a paced call", async () => {
        const rig = pacedRig()
        const out = rig.run({ color: "#ff0000", strokes: [{ flood: { x: 5, y: 5 } }, { points: line(0, 600, 10, 50) }] })
        // The flood landed in the call itself, before any frame.
        expect(rig.events.filter(e => e.kind === "flood" && e.frame === 0).length).toBe(1)
        const { result } = await drain(rig, out)
        expect(result.landed).toBe(2)
        expect(result.undoEntries).toBe(2)
    })

    test("no pacing (tests, headless) and pace: instant stay synchronous", () => {
        const rig = pacedRig()
        const sync = executePaintRequest(rig.graph, rig.bridge, { nodeId: "img", strokes: [{ points: line(0, 600, 10, 50) }] })
        expect(sync instanceof Promise).toBe(false)
        expect((sync as PaintResult).ok).toBe(true)
        expect((sync as PaintResult).paced).toBe(undefined)
        expect(rig.events.filter(e => e.kind === "end").length).toBe(1)
        expect(rig.pending()).toBe(0)
    })

    test("the user wins: an interrupt ends the stroke in flight and reports what landed", async () => {
        const rig = pacedRig()
        const out = rig.run({ strokes: [{ points: line(0, 240, 10, 31) }, { points: line(0, 600, 50, 76) }, { points: line(0, 600, 90, 76) }] })
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        // Past the first stroke (~13 frames), into the second.
        for (let i = 0; i < 20; i++) rig.pump()
        const beginsBefore = rig.events.filter(e => e.kind === "begin").length
        expect(beginsBefore).toBe(2)
        expect(rig.events.filter(e => e.kind === "end").length).toBe(1)
        rig.interrupt()!()
        await Promise.resolve()
        await Promise.resolve()
        expect(result).not.toBe(null)
        const r = result as unknown as PaintResult
        expect(r.ok).toBe(true)
        expect(r.interrupted).toBe(true)
        expect(r.landed).toBe(2)
        expect(r.undoEntries).toBe(2)
        // The stroke in flight ENDED (it lands), and nothing starts after.
        expect(rig.events.filter(e => e.kind === "end").length).toBe(2)
        for (let i = 0; i < 40; i++) rig.pump()
        expect(rig.events.filter(e => e.kind === "begin").length).toBe(2)
        expect(rig.interruptCleared()).toBe(true)
    })

    test("a user stroke already in progress before an agent stroke begins also interrupts", async () => {
        let userStroking = false
        const rig = pacedRig({ stroking: () => userStroking })
        const out = rig.run({ strokes: [{ points: line(0, 240, 10, 31) }, { points: line(0, 240, 50, 31) }] })
        // The user starts a stroke while the agent's first is still drawing
        // (only the moment the agent would BEGIN its next stroke checks).
        rig.pump()
        expect(rig.events.filter(e => e.kind === "end").length).toBe(0)
        userStroking = true
        const { result } = await drain(rig, out)
        expect(result.interrupted).toBe(true)
        expect(result.landed).toBe(1)
        expect(rig.events.filter(e => e.kind === "begin").length).toBe(1)
    })
})

// Item 22 (agent review): a paced call's cap counts the agent's own points
//
// An instant call runs on the main thread in one go, so its 2000-point cap
// counts fill expansion (the freeze guard). A paced call spreads the work
// over frames: it counts only the agent's own points (polyline points,
// polygon vertices, one per flood), up to MAX_PACED_INPUT_POINTS. In a
// lily-pond run a 7,415-point first batch of traced fills was refused and
// the agent re-sent 904 fills over 24 calls.

/** Three canvas-sized square fills at a tiny brush: 12 input points that
 *  expand to thousands of scan-line points. */
const bigFills = () => [0, 1, 2].map(k => ({
    fill: true,
    points: [{ x: 0, y: k }, { x: 1000, y: k }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }],
}))

describe("paced paint: the point cap (unit, item 22)", () => {
    test("a paced call counts only the agent's own points: fills far past the instant cap are accepted", async () => {
        const rig = pacedRig()
        const out = rig.run({ size: 2, strokes: bigFills() })
        expect(out instanceof Promise).toBe(true)
        const { result } = await drain(rig, out, 4000)
        expect(`paced: ${result.ok ? "ok" : result.error}`).toBe("paced: ok")
        // Liveness: the expansion really is past the instant cap.
        expect(result.points! > MAX_PAINT_POINTS).toBe(true)
        expect(result.landed).toBe(3)
    })

    test("the same batch as an INSTANT call is still refused (the freeze guard), and says why", () => {
        const rig = pacedRig()
        const out = executePaintRequest(rig.graph, rig.bridge, { nodeId: "img", size: 2, strokes: bigFills() })
        expect(out instanceof Promise).toBe(false)
        const r = out as PaintResult
        expect(r.ok).toBe(false)
        expect(`${r.error}`.includes("instant")).toBe(true)
        expect(rig.events.length).toBe(0)
    })

    test("a paced call over the input cap is refused before anything lands", () => {
        const rig = pacedRig()
        const over = MAX_PACED_INPUT_POINTS + 1
        const out = rig.run({ strokes: [{ points: line(0, 900, 10, over) }] })
        expect(out instanceof Promise).toBe(false)
        const r = out as PaintResult
        expect(r.ok).toBe(false)
        expect(`${r.error}`.includes(String(over)) && `${r.error}`.includes(String(MAX_PACED_INPUT_POINTS))).toBe(true)
        expect(rig.events.length).toBe(0)
        // Liveness: one point fewer is a live call.
        expect(rig.run({ strokes: [{ points: line(0, 900, 10, MAX_PACED_INPUT_POINTS) }] }) instanceof Promise).toBe(true)
    })

    test("a stroke's end and the next stroke's begin land on different frames", async () => {
        // Measured on the real board with ~900 fills: end (commit) + group
        // close + next begin (stamp plans) cost ~13 ms on one frame at every
        // boundary; split, the worst boundary frame is about half that.
        const rig = pacedRig()
        await drain(rig, rig.run({
            size: 10,
            strokes: [
                { fill: true, points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }] },
                { points: line(0, 240, 500, 31) },
                { fill: true, points: [{ x: 300, y: 300 }, { x: 400, y: 300 }, { x: 400, y: 400 }, { x: 300, y: 400 }] },
            ],
        }))
        const ends = rig.events.filter(e => e.kind === "end").map(e => e.frame)
        const begins = rig.events.filter(e => e.kind === "begin").map(e => e.frame)
        const closes = rig.events.filter(e => e.kind === "groupClose").map(e => e.frame)
        // Logical ends: the last end before each next begin.
        for (let i = 1; i < begins.length; i++) {
            const prevEnd = Math.max(...ends.filter(f => f <= begins[i]))
            expect(`begin ${i} at frame ${begins[i]} after the previous end at ${prevEnd}: ${begins[i] > prevEnd}`)
                .toBe(`begin ${i} at frame ${begins[i]} after the previous end at ${prevEnd}: true`)
        }
        // A fill's group closes on the frame it ends, not with the next begin.
        expect(closes.length).toBe(2)
        for (const c of closes) expect(ends.includes(c)).toBe(true)
    })
})

describe("paced paint: a user gesture anywhere yields (unit)", () => {
    test("the pointer-capture poll interrupts a press no board handler saw", async () => {
        // A design-tool layer or a panel slider takes the press, so neither
        // the board's nor a node's pointer-down fires; the capture flag is
        // what the paced call sees on its next frame.
        const rig = pacedRig()
        let captured = false
        rig.pacing.userActive = () => captured
        const out = rig.run({ strokes: [{ points: line(0, 240, 10, 31) }, { points: line(0, 600, 50, 76) }] })
        for (let i = 0; i < 16; i++) rig.pump()
        expect(rig.events.filter(e => e.kind === "begin").length).toBe(2)
        captured = true
        const { result } = await drain(rig, out)
        expect(result.interrupted).toBe(true)
        expect(result.landed).toBe(2)
        expect(rig.events.filter(e => e.kind === "end").length).toBe(2)
        expect(rig.interruptCleared()).toBe(true)
    })
})

describe("paced paint: MCP context wiring (unit)", () => {
    function contextRig(schedule?: (cb: () => void) => void) {
        const rig = pacedRig()
        const refs: MCPAppRefs = {
            getGraph: () => rig.graph,
            getDocumentName: () => "t.mage", getFilePath: () => null, getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => rig.bridge,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
            ...(schedule ? { schedulePaintFrame: schedule } : {}),
        }
        return { rig, ctx: createMCPContext(refs) }
    }

    test("no scheduler wired (test / headless refs): paint is synchronous", () => {
        const { ctx } = contextRig()
        const out = ctx.paintStrokes("main", { nodeId: "img", strokes: [{ points: line(0, 100, 10, 10) }] })
        expect(out instanceof Promise).toBe(false)
        expect((out as PaintResult).ok).toBe(true)
    })

    test("with a scheduler the call is paced; pace: instant opts out; a second call waits its turn", async () => {
        const queue: Array<() => void> = []
        const { ctx } = contextRig(cb => { queue.push(cb) })
        const instant = ctx.paintStrokes("main", { nodeId: "img", pace: "instant", strokes: [{ points: line(0, 100, 10, 10) }] })
        expect(instant instanceof Promise).toBe(false)

        const paced = ctx.paintStrokes("main", { nodeId: "img", speed: 20000, strokes: [{ points: line(0, 100, 10, 10) }] })
        expect(paced instanceof Promise).toBe(true)
        const busy = ctx.paintStrokes("main", { nodeId: "img", strokes: [{ points: line(0, 100, 10, 10) }] })
        expect(busy instanceof Promise).toBe(false)
        expect((busy as PaintResult).ok).toBe(false)
        expect((busy as PaintResult).error ?? "").toContain("still drawing")

        // Wall clock here (createContext's pacing uses Date.now): the floor
        // is 0.15 s, so pump until it settles, bounded.
        let settled: PaintResult | null = null
        void (paced as Promise<PaintResult>).then(r => { settled = r })
        const start = Date.now()
        while (!settled && Date.now() - start < 3000) {
            for (const cb of queue.splice(0)) cb()
            await Promise.resolve()
        }
        expect(settled).not.toBe(null)
        expect((settled as unknown as PaintResult).paced).toBe(true)
        const after = ctx.paintStrokes("main", { nodeId: "img", pace: "instant", strokes: [{ points: line(0, 100, 10, 10) }] })
        expect((after as PaintResult).ok).toBe(true)
    })
})

// E2E layer: the real board draws the paced samples frame by frame

let bridge: GraphCommandBridge | null = null
let boardGraph: Graph | null = null

function Board({ toolMode, designTool }: { toolMode?: "select" | "brush"; designTool?: "pointer" }) {
    const actionLog = useRef(new ActionLog()).current
    const graph = useMemo<Graph>(() => {
        const n = createGraphNode({ type: "image", x: 80, y: 80, id: "img" }) as GraphNode
        return { nodes: [{ ...n, width: 420, height: 420 }], connections: [] }
    }, [])
    boardGraph = graph
    return (
        <View style={{ width: "100%", height: "100%" }}>
            <NodeGraph initialGraph={graph} actionLog={actionLog} toolMode={toolMode} activeDesignTool={designTool ?? null} onBridgeReady={b => { if (b) bridge = b }} />
        </View>
    )
}

function mountBoard(toolMode?: "select" | "brush", designTool?: "pointer"): GraphCommandBridge {
    bridge = null
    mountTestHarness(<Board toolMode={toolMode} designTool={designTool} />)
    flushAll()
    if (!bridge) throw new Error("board bridge not ready")
    return bridge
}

/** Screen position of canvas px (x, y): the chain paint.ts inverts. */
function toScreen(b: GraphCommandBridge, x: number, y: number) {
    const t = b.getPaintTarget("img")!
    const n = boardGraph!.nodes[0]
    const vp = b.getViewport()
    return { x: (n.x + t.offsetX + x * t.scale) * vp.scale + vp.x, y: (n.y + t.offsetY + y * t.scale) * vp.scale + vp.y }
}

/** How many of 10 probes along a row read as red on screen. */
function redCoverage(b: GraphCommandBridge, y: number): number {
    const t = b.getPaintTarget("img")!
    magerie.forceRender()
    let n = 0
    for (let k = 0; k < 10; k++) {
        const s = toScreen(b, t.texW * (0.12 + 0.76 * k / 9), y)
        const p = magerie.readPixel(Math.round(s.x), Math.round(s.y))
        if (p && p.r > 150 && p.g < 90 && p.b < 90) n++
    }
    return n
}

/** A pacing on the test's own frame counter: each `frame()` advances the
 *  app one display frame (its stroke loop drains what we queued) and runs
 *  the paced step. */
function boardPacing() {
    const queue: Array<() => void> = []
    let clock = 0
    const pacing: PaintPacing = { schedule: cb => { queue.push(cb) }, now: () => clock, speed: DEFAULT_PAINT_SPEED }
    const frame = () => {
        clock += FRAME_MS
        for (const cb of queue.splice(0)) cb()
        advanceFrames(1)
    }
    return { pacing, frame }
}

describeIf(isGPUAvailable(), "paced paint: on the real board (e2e)", () => {
    test("a paced stroke appears progressively on screen; an instant one in a single frame", async () => {
        const b = mountBoard()
        const t = b.getPaintTarget("img")!
        const y = t.texH * 0.5
        const { pacing, frame } = boardPacing()
        const req: PaintRequest = { nodeId: "img", color: "#ff0000", size: 10, strokes: [{ points: line(t.texW * 0.1, t.texW * 0.9, y, 60) }], thumbnailSize: 0 }
        const out = executePaintRequest(boardGraph!, b, req, undefined, pacing)
        expect(out instanceof Promise).toBe(true)
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        const seen: number[] = []
        for (let i = 0; i < 60 && !result; i++) {
            frame()
            seen.push(redCoverage(b, y))
            await Promise.resolve()
        }
        expect(result).not.toBe(null)
        expect((result as unknown as PaintResult).paced).toBe(true)
        // Grew over frames: partial in the middle, complete at the end.
        expect(seen[2]).toBeGreaterThan(0)
        expect(seen[2]).toBeLessThan(6)
        expect(seen.filter(c => c > 0 && c < 10).length).toBeGreaterThan(5)
        advanceFrames(2)
        expect(redCoverage(b, y)).toBe(10)

        // The same stroke without pacing lands whole on the next frame.
        const y2 = t.texH * 0.75
        const sync = executePaintRequest(boardGraph!, b, { ...req, strokes: [{ points: line(t.texW * 0.1, t.texW * 0.9, y2, 60) }] })
        expect(sync instanceof Promise).toBe(false)
        expect(redCoverage(b, y2)).toBe(10)
    })

    test("a user pointer-down on the board interrupts: the agent stroke stops where it was", async () => {
        const b = mountBoard("brush")
        const t = b.getPaintTarget("img")!
        const y = t.texH * 0.3
        const { pacing, frame } = boardPacing()
        const out = executePaintRequest(boardGraph!, b, {
            nodeId: "img", color: "#ff0000", size: 10, thumbnailSize: 0,
            strokes: [{ points: line(t.texW * 0.1, t.texW * 0.9, y, 60) }, { points: line(t.texW * 0.1, t.texW * 0.9, t.texH * 0.6, 60) }],
        }, undefined, pacing)
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        for (let i = 0; i < 12; i++) frame()
        const partial = redCoverage(b, y)
        expect(partial).toBeGreaterThan(0)
        expect(partial).toBeLessThan(10)

        // The user presses on the board, below the agent's rows.
        const press = toScreen(b, t.texW * 0.5, t.texH * 0.85)
        pointerSequence([{ type: "down", x: press.x, y: press.y, pressure: 0.8 }])
        await Promise.resolve()
        await Promise.resolve()
        expect(result).not.toBe(null)
        const r = result as unknown as PaintResult
        expect(r.interrupted).toBe(true)
        expect(r.landed).toBe(1)
        pointerSequence([{ type: "up", x: press.x, y: press.y }])
        // Nothing more of the agent's drawing arrives: the first row stays
        // where it was cut, the second row never starts.
        for (let i = 0; i < 40; i++) frame()
        expect(redCoverage(b, y)).toBeLessThan(10)
        expect(redCoverage(b, t.texH * 0.6)).toBe(0)
        expect(b.isStroking()).toBe(false)
    })

    test("a hover moving over the board mid-stroke leaves the agent's stroke alone", async () => {
        // Someone at the machine moves the mouse while an agent draws: the
        // move is a hover (no button), so the agent's line neither jumps to
        // the cursor nor stops.
        const b = mountBoard()
        const t = b.getPaintTarget("img")!
        const y = t.texH * 0.3
        const { pacing, frame } = boardPacing()
        const out = executePaintRequest(boardGraph!, b, {
            nodeId: "img", color: "#ff0000", size: 10, thumbnailSize: 0,
            strokes: [{ points: line(t.texW * 0.1, t.texW * 0.9, y, 60) }],
        }, undefined, pacing)
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        for (let i = 0; i < 12; i++) frame()
        expect(b.isStroking()).toBe(true)
        for (let k = 0; k < 8; k++) {
            const s = toScreen(b, t.texW * (0.2 + 0.08 * k), t.texH * 0.8)
            expect(hoverAt(s.x, s.y)).toBe(true)
            frame()
        }
        for (let i = 0; i < 60 && !result; i++) {
            frame()
            await Promise.resolve()
        }
        expect(result).not.toBe(null)
        const r = result as unknown as PaintResult
        expect(r.interrupted).toBe(undefined)
        expect(r.landed).toBe(1)
        advanceFrames(2)
        expect(redCoverage(b, y)).toBe(10)
        // Nothing where the cursor went, nor between it and the agent's row.
        expect(redCoverage(b, t.texH * 0.8)).toBe(0)
        expect(redCoverage(b, t.texH * 0.55)).toBe(0)
    })

    test("with the pointer tool, a press ON the image node interrupts too", async () => {
        // The node's own drag hook takes that press (stopPropagation), so the
        // board's onPointerDown never sees it: the node drag-start must yield.
        const b = mountBoard("select")
        const t = b.getPaintTarget("img")!
        const { pacing, frame } = boardPacing()
        const out = executePaintRequest(boardGraph!, b, {
            nodeId: "img", color: "#ff0000", size: 10, thumbnailSize: 0,
            strokes: [{ points: line(t.texW * 0.1, t.texW * 0.9, t.texH * 0.3, 60) }, { points: line(t.texW * 0.1, t.texW * 0.9, t.texH * 0.6, 60) }],
        }, undefined, pacing)
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        for (let i = 0; i < 12; i++) frame()
        expect(result).toBe(null)
        const press = toScreen(b, t.texW * 0.5, t.texH * 0.85)
        pointerSequence([{ type: "down", x: press.x, y: press.y }])
        pointerSequence([{ type: "up", x: press.x, y: press.y }])
        await Promise.resolve()
        await Promise.resolve()
        expect(result).not.toBe(null)
        expect((result as unknown as PaintResult).interrupted).toBe(true)
        expect((result as unknown as PaintResult).landed).toBe(1)
        for (let i = 0; i < 40; i++) frame()
        expect(redCoverage(b, t.texH * 0.6)).toBe(0)
    })

    test("the app's design pointer on: a held press on the node interrupts", async () => {
        // The running app's pointer tool is the DESIGN pointer. Here the
        // press still reaches the node's drag-start hook; the capture poll is
        // wired too (as the app wires it), so either route may fire first.
        const b = mountBoard("select", "pointer")
        const t = b.getPaintTarget("img")!
        const { pacing, frame } = boardPacing()
        pacing.userActive = () => magerie.window?.isPointerCaptured?.() ?? false
        const out = executePaintRequest(boardGraph!, b, {
            nodeId: "img", color: "#ff0000", size: 10, thumbnailSize: 0,
            strokes: [{ points: line(t.texW * 0.1, t.texW * 0.9, t.texH * 0.3, 60) }, { points: line(t.texW * 0.1, t.texW * 0.9, t.texH * 0.6, 60) }],
        }, undefined, pacing)
        let result: PaintResult | null = null
        void (out as Promise<PaintResult>).then(r => { result = r })
        for (let i = 0; i < 12; i++) frame()
        expect(result).toBe(null)
        const press = toScreen(b, t.texW * 0.5, t.texH * 0.85)
        pointerSequence([{ type: "down", x: press.x, y: press.y }])
        // Liveness: the press really is held by someone.
        expect(magerie.window?.isPointerCaptured?.() ?? false).toBe(true)
        frame()
        await Promise.resolve()
        await Promise.resolve()
        pointerSequence([{ type: "up", x: press.x, y: press.y }])
        expect(result).not.toBe(null)
        expect((result as unknown as PaintResult).interrupted).toBe(true)
        expect((result as unknown as PaintResult).landed).toBe(1)
    })
})

// Item 15 (agent review): a view gesture does not stop the drawing
//
// Watching an agent draw means panning and zooming to follow it. A pan
// (middle drag, Space+drag), a trackpad scroll or a pinch changes only the
// view, so it must not end the paced call. An EDITING press still wins (the
// tests above). The capture poll is wired as the app wires it: a pan captures
// the pointer too, so the poll alone would stop the call.

/** Run a two-row paced call on the real board, perform `gesture` between
 *  frames once the first row is under way, then let the call finish. */
async function paintThrough(gesture: (frame: () => void) => void) {
    const b = mountBoard("brush")
    const t = b.getPaintTarget("img")!
    const rows = [t.texH * 0.3, t.texH * 0.6]
    const { pacing, frame } = boardPacing()
    pacing.userActive = () => magerie.window?.isPointerCaptured?.() ?? false
    const out = executePaintRequest(boardGraph!, b, {
        nodeId: "img", color: "#ff0000", size: 10, thumbnailSize: 0,
        strokes: rows.map(y => ({ points: line(t.texW * 0.1, t.texW * 0.9, y, 60) })),
    }, undefined, pacing)
    let result: PaintResult | null = null
    void (out as Promise<PaintResult>).then(r => { result = r })
    for (let i = 0; i < 8; i++) frame()
    // Liveness: the call is mid-stroke when the gesture starts.
    expect(`before the gesture: ${result === null && b.isStroking() ? "drawing" : "NOT drawing"}`).toBe("before the gesture: drawing")
    const vpBefore = { ...b.getViewport() }
    gesture(frame)
    const vpAfter = { ...b.getViewport() }
    for (let i = 0; i < 200 && !result; i++) {
        frame()
        await Promise.resolve()
    }
    return { b, rows, result: result as PaintResult | null, vpBefore, vpAfter }
}

function expectDrawnThrough(name: string, run: Awaited<ReturnType<typeof paintThrough>>) {
    const { b, rows, result, vpBefore, vpAfter } = run
    const moved = vpAfter.x !== vpBefore.x || vpAfter.y !== vpBefore.y || vpAfter.scale !== vpBefore.scale
    expect(`${name}: the view ${moved ? "changed" : "DID NOT CHANGE"}`).toBe(`${name}: the view changed`)
    expect(`${name}: call ${result ? (result.interrupted ? "INTERRUPTED" : "finished") : "NEVER FINISHED"}`).toBe(`${name}: call finished`)
    expect(`${name}: strokes landed ${result?.landed}`).toBe(`${name}: strokes landed 2`)
    advanceFrames(2)
    expect(`${name}: rows drawn ${rows.map(y => redCoverage(b, y)).join("/")}`).toBe(`${name}: rows drawn 10/10`)
}

describeIf(isGPUAvailable(), "paced paint: a view gesture does not stop the drawing (e2e, item 15)", () => {
    test("a middle-button drag pans the board and the agent keeps drawing", async () => {
        const run = await paintThrough(frame => {
            pointerSequence([{ type: "down", x: 680, y: 520, button: 1 }])
            // Liveness: the pan holds the pointer, which the poll sees.
            expect(`middle drag captured: ${magerie.window?.isPointerCaptured?.() ?? false}`).toBe("middle drag captured: true")
            for (let k = 1; k <= 4; k++) {
                frame()
                pointerSequence([{ type: "move", x: 680 - k * 8, y: 520 - k * 6 }])
            }
            pointerSequence([{ type: "up", x: 648, y: 496, button: 1 }])
        })
        expectDrawnThrough("middle drag", run)
    })

    test("a Space+drag pans the board and the agent keeps drawing", async () => {
        const run = await paintThrough(frame => {
            magerie.injectKeyboardEvent("down", " ", "Space")
            flushAll()
            pointerSequence([{ type: "down", x: 680, y: 520 }])
            expect(`space drag captured: ${magerie.window?.isPointerCaptured?.() ?? false}`).toBe("space drag captured: true")
            for (let k = 1; k <= 4; k++) {
                frame()
                pointerSequence([{ type: "move", x: 680 - k * 8, y: 520 - k * 6 }])
            }
            pointerSequence([{ type: "up", x: 648, y: 496 }])
            magerie.injectKeyboardEvent("up", " ", "Space")
            flushAll()
        })
        expectDrawnThrough("space drag", run)
    })

    test("a trackpad scroll and a pinch change the view and the agent keeps drawing", async () => {
        const run = await paintThrough(frame => {
            for (let k = 0; k < 3; k++) {
                magerie.injectScroll(680, 520, -6, -4)
                flushAll()
                frame()
            }
            magerie.injectMagnifyOnElement("node-graph", 0.05)
            flushAll()
            frame()
        })
        expectDrawnThrough("scroll + pinch", run)
    })
})
