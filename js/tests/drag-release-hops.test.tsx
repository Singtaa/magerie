// The release hops (#1314) and the pipeline's gesture flag. With no drag on,
// an async settle runs the ready nodes below it at once (2 ms per 8 ms), where
// a slice took one JS hop per frame; while a drag is on they wait, since there
// they cost 12% of frames. The gesture fast lane holds the flag. Pins:
// - the flag is on through a drag and off soon after it ends, however it ends:
//   a release, a release outside the window, the window losing focus, the
//   dragged node deleted, an error in the release commit. A flag stuck on
//   keeps the hops off for good;
// - no release hop runs during a drag; after one, they do, and a 24-op JS
//   chain's ops left at release (the node runs after it) run as hops more
//   than as async settles, where with the flag held on (the board without
//   the hops) every one is a settle, on the picture a fresh engine draws.
//   A settle is a JS round trip, a frame's wait; an op the hops reach runs
//   in place, and one past their 2 ms per 8 ms budget waits for the next
//   slice and settles. Each arm against its own ops left, in counts, not
//   times: hops cost the ops' own CPU, so a loaded box takes the ms gap
//   away (#1348) while the hops still do the work.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, settle } from "./framework"
import type { Graph } from "../src/node-graph"
import type { Connection } from "../src/graph-model"
import { isGPUAvailable } from "../src/pipeline"
import { FixtureBuilder } from "../src/fixtures/helpers"
import {
    DragBoard, buildPaintChain, dragBoardState, recordChanges, dragParam, shownBytes, freshBytes, frames, settleAfterRelease,
} from "./test-helpers/dragBoard"
import type { ChangeLog, DragEnd } from "./test-helpers/dragBoard"

const engine = () => dragBoardState.pipe!.engine
const hops = () => magerie.getActivityCounters?.()?.pipeline.releaseHops ?? 0
const settles = () => magerie.getActivityCounters?.()?.pipeline.asyncSettled ?? 0

async function mount(graph: Graph, end: string): Promise<ChangeLog> {
    dragBoardState.lastParams.clear()
    mountTestHarness(<DragBoard graph={graph} />)
    flushAll()
    const log = recordChanges()
    await settle("the board's first pass reaches its end", () => log.seen(end), { budgetMs: 15000 })
    return log
}

/** Settles a drag must see before its no-hop count means anything. A quiet
 *  Mac runs 300 in 1.5 s and a busy one has run 47 (#1484), so the drag goes
 *  on until they have run, not for a fixed time. */
const DRAG_SETTLES = 50
const DRAG_SETTLES_CAP_MS = 15000

/** 24 JavaScript-executor ops below a 256 Noise. */
function buildJsChain(): { graph: Graph, source: string, end: string } {
    const g = new FixtureBuilder()
    const source = g.addNode({ type: "noise", x: 100, y: 200, label: "Source", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 256, height: 256 } as never })
    let prev: ReturnType<typeof g.addNode> = source
    for (let i = 0; i < 24; i++) {
        const n = g.addNode({ type: i % 3 === 2 ? "blur" : "colorAdjust", x: 400 + (i % 8) * 300, y: 100 + Math.floor(i / 8) * 400, label: `Op ${i}` })
        g.connect(prev, "out-image", n, "in-image")
        prev = n
    }
    return { graph: g.build() as unknown as Graph, source: source.id, end: prev.id }
}

type End = "release" | "release outside the window" | "the window loses focus" | "the dragged node is deleted" | "an error in the release commit"

/** Drags `nodeId`'s `key` for 600 ms, then ends the drag as `how` says
 *  (`remove` takes the node off the board, 400 ms in). Returns whether the
 *  flag was on mid-drag and when the drag ended. */
async function dragThenEnd(nodeId: string, key: string, how: End, remove?: () => void): Promise<{ onMidDrag: boolean, endedAt: number }> {
    const realUpdate = engine().updateNodeParams.bind(engine())
    let threw = false
    if (how === "an error in the release commit") {
        // The commit's param write throws; the interim ones go through.
        let n = 0
        engine().updateNodeParams = ((id: string, params: Record<string, unknown>) => {
            if (++n > 1 && !engine().isGestureActive()) { threw = true; throw new Error("the release commit failed (test)") }
            return realUpdate(id, params as never)
        }) as typeof realUpdate
    }
    let onMidDrag = false
    const during = () => {
        onMidDrag = engine().isGestureActive()
        // The board's own Delete waits out a drag (useGraphCommandBridge's
        // isGraphMutationBlocked), so the node goes from outside: an agent's
        // edit, a document swapped in. The hand moves on over nothing.
        remove?.()
    }
    const end: DragEnd = how === "release outside the window" ? "up outside the window" : how === "the window loses focus" ? "no up" : "up"
    await dragParam(nodeId, key, 600, during, remove ? 400 : 300, end)
    // The OS sends no up after a focus loss: the hand lets go over another app.
    if (how === "the window loses focus") expect(magerie.injectWindowDeactivate()).toBe(true)
    const endedAt = Date.now()
    if (remove) {
        flushAll()
        if (magerie.findElementByTestId(`param-track-${nodeId}-${key}`)) throw new Error("liveness: the dragged node is still on the board")
    }
    if (how === "an error in the release commit") {
        await settle("the release commit ran", () => threw, { budgetMs: 2000 })
        engine().updateNodeParams = realUpdate
    }
    return { onMidDrag, endedAt }
}

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "release hops and the gesture flag (#1314)", () => {
    const ends: End[] = [
        "release", "release outside the window", "the window loses focus", "the dragged node is deleted", "an error in the release commit",
    ]
    for (const how of ends) {
        test(`the flag clears when ${how === "release" ? "the drag is released" : how}`, { timeout: 30000 }, async () => {
            const graph = buildPaintChain()
            const of = (type: string) => graph.nodes.find(n => n.type === type)!
            const source = of("noise")
            const end = of("materialPreview").id
            const log = await mount(graph, end)
            // Deleted: the HSL node mid-chain, its neighbours joined around it.
            const hsl = of("hslAdjust").id
            const remove = () => {
                const pipe = dragBoardState.pipe!
                const bridge: Connection = { id: "c-bridge", fromNodeId: of("colorAdjust").id, fromPortId: `${of("colorAdjust").id}-out-image`, toNodeId: of("dropShadow").id, toPortId: `${of("dropShadow").id}-in-image` }
                const kept = graph.connections.filter(c => c.fromNodeId !== hsl && c.toNodeId !== hsl)
                for (const c of graph.connections) if (!kept.includes(c)) pipe.removeConnection(c.id)
                pipe.removeNode(hsl)
                pipe.addConnection(bridge)
                dragBoardState.showGraph({ ...graph, nodes: graph.nodes.filter(n => n.id !== hsl), connections: [...kept, bridge] })
            }
            const deleted = how === "the dragged node is deleted"
            const { onMidDrag, endedAt } = deleted
                ? await dragThenEnd(hsl, "hue", how, remove)
                : await dragThenEnd(source.id, "scale", how)
            expect(onMidDrag).toBe(true)
            // The watchdog (250 ms) is the slowest end.
            let clearedAt = 0
            await settle(`the gesture flag clears after "${how}"`, () => {
                if (engine().isGestureActive()) return false
                clearedAt = Date.now()
                return true
            }, { budgetMs: 1500 })
            console.log(`[release-hops] ${how}: flag off +${clearedAt - endedAt} ms`)
            expect(clearedAt - endedAt).toBeLessThan(800)
            // The board still runs: a param change after the end reaches the end node.
            const before = log.last(end)
            engine().updateNodeParams(source.id, { scale: 9 } as never)
            await settle("a change after the drag reaches the board's end", () => log.last(end) > before, { budgetMs: 10000 })
            if (how === "the window loses focus") magerie._sendOSFocusForTests?.(true)
        })
    }

    test("no hop during a drag; after it, the hops carry the ops left at release", { timeout: 90000 }, async () => {
        const { graph, source, end } = buildJsChain()
        const log = await mount(graph, end)
        const realSet = engine().setGestureActive.bind(engine())
        const arms: Array<"hops" | "held on"> = ["held on", "hops", "hops", "held on"]
        const land: Record<string, number[]> = { "hops": [], "held on": [] }
        const after: Record<string, number[]> = { "hops": [], "held on": [] }
        for (const arm of arms) {
            // "held on": the flag never clears, so no hop runs: the board as it was.
            engine().setGestureActive = arm === "held on" ? () => realSet(true) : realSet
            const h0 = hops()
            const s0 = settles()
            const drag = await dragParam(source, "scale", { ms: 1500, frames: 0, capMs: DRAG_SETTLES_CAP_MS, until: () => settles() - s0 > DRAG_SETTLES })
            const fRelease = frames()
            const duringHops = hops() - h0
            const duringSettles = settles() - s0
            // Until the board is idle and the end quiet, 1.5 s at most ("held on"
            // keeps the flag on, so its idle does not wait for the flag).
            await settleAfterRelease(drag.t1, log, [end], { capMs: 1500, gesture: arm !== "held on" })
            engine().setGestureActive = realSet
            realSet(false)
            const ms = log.last(end) - drag.t1
            const settlesAfter = settles() - s0 - duringSettles
            const hopsAfter = hops() - h0 - duringHops
            const opsLeft = settlesAfter + hopsAfter
            land[arm].push(ms)
            after[arm].push(settlesAfter)
            console.log(`[release-hops] ${arm}: end lands +${ms} ms and ${log.lastFrame(end) - fRelease} frames after release; ${duringSettles} settles and ${duringHops} hops during the ${drag.t1 - drag.t0} ms drag; ops left ${opsLeft}: ${settlesAfter} settles (${(settlesAfter / Math.max(1, opsLeft)).toFixed(2)}) and ${hopsAfter} hops`)
            expect(duringSettles).toBeGreaterThan(DRAG_SETTLES)
            expect(duringHops).toBe(0)
            // Liveness: the release left the chain ops to run, down to its
            // end. How many varies with where the chain stood at release (10-31
            // held on, 34-68 with the hops), so no count is pinned.
            expect(ms).toBeGreaterThan(0)
            expect(opsLeft).toBeGreaterThan(0)
            if (arm === "held on") {
                // Without the hops every op left is a settle.
                expect(hops() - h0).toBe(0)
            } else {
                // A settle in a fresh budget window runs one hop at least, so
                // hops carry the most of the ops left whatever an op costs.
                // Settles' share 0.07-0.18 (Mac alone and 4-wide, a Windows
                // full, 25 Nov); hops off, 1.
                expect(settlesAfter).toBeLessThan(opsLeft * 0.5)
            }
            const want = await freshBytes(graph.nodes, graph.connections, [end])
            expect(shownBytes(end) === want[0]).toBe(true)
        }
        const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length
        console.log(`[release-hops] mean: hops +${mean(land["hops"]).toFixed(0)} ms and ${mean(after["hops"]).toFixed(1)} settles, held on +${mean(land["held on"]).toFixed(0)} ms and ${mean(after["held on"]).toFixed(1)} settles`)
        // Logged, not pinned: the ms ratio went red twice in a Windows full
        // (#1348: a hops arm at 232 ms beside held on at 201-216).
    })
})
