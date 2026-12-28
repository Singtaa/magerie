// A frame that changes only the window outside the board draws the board from
// a kept picture (#1116).
//
// A recording's 1 Hz clock cost 53 ms a frame on a 308-node board: every
// frame drew the whole board, though the clock is the only thing that
// changed. The board's View sets retainLayer: once a frame passes with no
// change under it, the renderer keeps what it drew (one single-sample copy
// of the frame target), and later frames draw that picture as one quad
// until something under the board marks.
//
// The red-first claim counts vertices: a clock tick on a 60-node board
// draws no more than the same window with an empty View where the board is.
// The pixel claims compare the picture with the same scene drawn in full
// (invalidateRetainedLayers: a paint change no element names, so every
// picture redraws).
//
// A change from outside the claim redraws the board, by design: a paint change
// no element names (a window or screen change, a texture an earlier test's
// work frees late) or a mark under the board (a late timer of its own), and a
// shared machine makes them at any time (#1163). A claim about a quiet tick
// runs in quietly(): a try such a change reached is retried after the board
// settles again, a bounded number of times, so a tick that always marks the
// board still fails.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, flushAll, advanceFrames } from "./framework"
import { mountTestHarness, getRect, readRegion, diffPixels } from "./framework"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

// Enough that drawing the board dwarfs the window around it (the liveness
// check asks 1000 vertices); the claims are counts, not times, so they don't
// need the 308 nodes of the board that was slow.
const NODES = 60

function board(n: number): Graph {
    const nodes = []
    for (let i = 0; i < n; i++) {
        nodes.push(createGraphNode({ type: "math", id: `m${i}`, x: 40 + (i % 10) * 150, y: 40 + Math.floor(i / 10) * 170 }))
    }
    const connections = []
    for (let i = 0; i + 1 < n; i += 2) {
        const from = nodes[i], to = nodes[i + 1]
        connections.push({ id: `c${i}`, fromNodeId: from.id, fromPortId: from.outputs[0].id, toNodeId: to.id, toPortId: to.inputs[0].id })
    }
    return { nodes, connections }
}

let setSeconds: ((s: number) => void) | null = null
let applyChange: ((g: (prev: Graph) => Graph) => void) | null = null

function Clock() {
    const [s, set] = useState(0)
    setSeconds = set
    return <Text testID="rl-clock" style={{ color: "#f0f0f0", fontSize: 12 }}>{`00:00:${String(s).padStart(2, "0")}`}</Text>
}

function Board({ initial }: { initial: Graph }) {
    const [graph, setGraph] = useState(initial)
    applyChange = setGraph
    return <NodeGraph initialGraph={graph} />
}

/** A titlebar with a clock over the board, or over an empty View of the
 *  board's colour (the baseline: what the window costs without the board). */
function Window({ withBoard }: { withBoard: boolean }) {
    return (
        <View testID="rl-root" style={{ flex: 1, backgroundColor: "#181818" }}>
            <View testID="rl-bar" style={{ height: 28, paddingLeft: 12, justifyContent: "center", backgroundColor: "#202020" }}>
                <Clock />
            </View>
            <View testID="rl-board" style={{ flex: 1 }}>
                {withBoard ? <Board initial={board(NODES)} /> : <View style={{ flex: 1, backgroundColor: "#101010" }} />}
            </View>
        </View>
    )
}

function vertices(): number {
    const stats = magerie.getRenderStats()
    if (!stats) throw new Error("render stats unavailable")
    return stats.totalVertices
}

function counters() {
    const c = magerie.getActivityCounters()
    if (!c) throw new Error("activity counters unavailable")
    return c
}

/** Mount and let the window settle: frames until the board's picture stands
 *  in for it (a frame with no change under the board keeps it, the next draws
 *  it; the board's first frames still measure). Bounded, so a build without
 *  retained layers reaches the claims and fails them. */
function mountSettled(withBoard: boolean) {
    mountTestHarness(<Window withBoard={withBoard} />)
    advanceFrames(3)
    flushAll()
    settle()
}

/** Frames until the board's picture stands in for it, bounded. */
function settle() {
    for (let i = 0; i < 20; i++) {
        const before = counters().retainSnapshotDraws
        magerie.forceRender()
        if (counters().retainSnapshotDraws > before) break
    }
}

let second = 0

/** One clock tick, drawn: the frame's vertex count. */
function tick(): number {
    setSeconds!(++second)
    flushAll()
    magerie.forceRender()
    return vertices()
}

const QUIET_TRIES = 5

/** Frames a mark reached the board: an app-wide paint change or a change
 *  under it. In a claim's quiet frames, only an outside change marks it. */
function outsideChanges(): number {
    return counters().retainMarks
}

/** Run a claim's frames with nothing changing the board from outside: a try
 *  that a change reached is retried once the board has settled again. The
 *  window opens when run starts, or when it calls open() (after a change the
 *  claim makes itself). The first try meets a change, as a shared machine
 *  makes them: a simulated screen change, so every run takes the retry. */
function quietly<T>(run: (open: () => void) => T): T {
    for (let tries = 1; ; tries++) {
        let from = outsideChanges()
        if (tries === 1 && typeof magerie._simulateScreenChangeForTests === "function") magerie._simulateScreenChangeForTests()
        const result = run(() => { from = outsideChanges() })
        if (outsideChanges() === from) return result
        if (tries >= QUIET_TRIES) throw new Error(`each of ${tries} tries saw a change reach the board from outside the claim`)
        settle()
    }
}

/** The board's device pixels as the app draws them now, and as the same scene
 *  drawn in full. */
function boardAgainstFullRedraw() {
    const area = getRect("rl-board")
    const shown = readRegion(area, { device: true })
    magerie.invalidateRetainedLayers()
    const full = readRegion(area, { device: true })
    return { shown, full }
}

describe("retained board layer (#1116)", () => {
    test("a clock tick on a 60-node board draws no board element", () => {
        mountSettled(false)
        tick()
        const baseline = tick()

        mountSettled(true)
        // Liveness: a frame that draws the board draws far more than the
        // baseline (the board is on screen and busy).
        magerie.invalidateRetainedLayers()
        magerie.forceRender()
        const fullBoard = vertices()
        expect(fullBoard).toBeGreaterThan(baseline + 1000)
        // The target: the clock changed, the board did not, so the frame
        // costs what the window costs without the board (its picture is one
        // quad, as the empty View's fill is). The first tick is quiet: it
        // keeps the picture.
        const tickVertices = quietly(() => {
            tick()
            return tick()
        })
        expect(tickVertices).toBeLessThanOrEqual(baseline + 4)
        expect(getRect("rl-clock").width).toBeGreaterThan(0)
    })

    test("the board's picture draws the pixels the board draws", () => {
        mountSettled(true)
        const { before, after } = quietly(() => {
            const before = counters()
            tick()
            return { before, after: counters() }
        })
        // Liveness: the tick frame drew the picture.
        expect(after.retainSnapshotDraws - before.retainSnapshotDraws).toBe(1)
        expect(after.retainFullDraws - before.retainFullDraws).toBe(0)
        const { shown, full } = boardAgainstFullRedraw()
        expect(diffPixels(shown, full).count).toBe(0)
        // One picture, no bigger than the frame target (the window, RGBA8).
        const scale = magerie.getDevicePixelRatio()
        const win = getRect("rl-root")
        expect(after.retainBytes).toBeGreaterThan(0)
        expect(after.retainBytes).toBeLessThanOrEqual(Math.ceil(win.width * scale) * Math.ceil(win.height * scale) * 4)
    })

    test("a change on the board after its picture was kept shows on the next frame", () => {
        mountSettled(true)
        const before = counters()
        // A node moves: a graph change through React, inside the board.
        applyChange!(g => ({ ...g, nodes: g.nodes.map(nd => (nd.id === "m0" ? { ...nd, x: nd.x + 60, y: nd.y + 40 } : nd)) }))
        flushAll()
        magerie.forceRender()
        const after = counters()
        // The move drew the board, not its picture.
        expect(after.retainFullDraws - before.retainFullDraws).toBeGreaterThan(0)
        const { shown, full } = boardAgainstFullRedraw()
        expect(diffPixels(shown, full).count).toBe(0)
    })

    test("a board that sat still keeps its picture through ticks, and drops it on a change", () => {
        mountSettled(true)
        const { a, b } = quietly(() => {
            const a = counters()
            tick()
            tick()
            tick()
            return { a, b: counters() }
        })
        expect(b.retainSnapshotDraws - a.retainSnapshotDraws).toBe(3)
        expect(b.retainCaptures - a.retainCaptures).toBe(0)
        // Quiet again: one frame draws and keeps, the next draws the picture.
        // The retain check's eager mode keeps after the change's own draw
        // (MAGERIE_RETAIN_CHECK=eager), so both ticks draw the picture there.
        const eager = magerie.getenv?.("MAGERIE_RETAIN_CHECK") === "eager"
        const { b2, c, d } = quietly(open => {
            const b2 = counters()
            applyChange!(g => ({ ...g, nodes: g.nodes.map(nd => (nd.id === "m2" ? { ...nd, y: nd.y + 30 } : nd)) }))
            flushAll()
            magerie.forceRender()
            const c = counters()
            open()
            tick()
            tick()
            return { b2, c, d: counters() }
        })
        expect(c.retainSnapshotDraws - b2.retainSnapshotDraws).toBe(0)
        expect(d.retainCaptures - b2.retainCaptures).toBe(1)
        expect(d.retainSnapshotDraws - c.retainSnapshotDraws).toBe(eager ? 2 : 1)
        const { shown, full } = boardAgainstFullRedraw()
        expect(diffPixels(shown, full).count).toBe(0)
    })
})
