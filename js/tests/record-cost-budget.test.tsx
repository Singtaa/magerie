// Record Mode's running cost, as light and efficient as possible
// (docs/design/record-mode.md "What recording costs while it runs"). The
// recorder's own main-thread time a frame (an App::Update) stays under its
// budget on a heavy board through a pen-rate stroke, checkpoints included;
// and the writer's disk work stays one transaction a pass however many
// small payloads a terminal hands it.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames } from "./framework"
import type { NativeTakeResult, NativeTakeCost } from "../src/magerie-record"
import type { GraphNodeData, GraphConnectionData } from "../src/magerie-graph"
import { View } from "../src/magerie-react"
import { createDocument } from "../src/document"

const fs = () => magerie.fs
const rec = () => magerie.record!

let dir = ""
let seq = 0

function freshDir(): void {
    dir = fs().join(fs().processCacheDir("record-cost-budget"), `case-${Date.now()}-${++seq}`)
    fs().mkdir(dir, true)
}

function boardFile(): string {
    const board = fs().join(dir, "Pad.mage")
    const created = createDocument(board, "Pad")
    if (!created.ok) throw new Error(created.error.message)
    created.value.close()
    return board
}

function start(board: string): void {
    expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
}

function stopped(): NativeTakeResult {
    rec().stop("call")
    return rec()._finishEndingForTests!()!
}

type TakeCost = NativeTakeCost

function takeCost(take: string): TakeCost {
    const meta = Object.fromEntries((rec().readTable(take, "take_meta") ?? []).map((r) => [String(r.key), String(r.value)]))
    return JSON.parse(meta.cost) as TakeCost
}

// 308 nodes with params about the size of a real node's (the cold review's
// board, record-cold-review.test.tsx).
function heavyNodes(): GraphNodeData[] {
    return Array.from({ length: 308 }, (_, i) => ({
        id: `n${i}`, type: "noise", x: (i % 20) * 300, y: Math.floor(i / 20) * 300,
        params: {
            scale: 1, octaves: 4, persistence: 0.5, lacunarity: 2, seed: i, type: "perlin", invert: false,
            stops: [{ p: 0, c: "#000000" }, { p: 0.5, c: "#7f7f7f" }, { p: 1, c: "#ffffff" }],
            outputWidth: 1024, outputHeight: 1024, label: `Noise ${i}`, blendMode: "normal", opacity: 1,
        },
    }))
}

// A wire from each node to the next, as a heavy board's chains are.
function heavyWires(count: number): GraphConnectionData[] {
    return Array.from({ length: count - 1 }, (_, i) => ({ id: `c${i}`, fromNodeId: `n${i}`, fromPortId: "output", toNodeId: `n${i + 1}`, toPortId: "input" }))
}

describe("Record Mode: what recording costs a frame", () => {
    afterEach(() => {
        if (rec().isRecording()) stopped()
    })

    // The budget a frame: the recorder's own work in one App::Update. A
    // pen at 240 Hz is 4 events a 60 Hz frame; a checkpoint comes once a
    // second after activity, a keyframe every 10 s. The bar for the pen, the
    // pointer and the brush, whose cost does not grow with the board.
    const FRAME_P99_US = 100
    // A whole-graph push has its own line: it walks every
    // node and wire, so it scales with the graph and a frame holding one on
    // a heavy board is over the frame bar by design. At 308 nodes and 307
    // wires it measures 21-38 us a push here (CPU time; 43-48 in the app,
    // where a slider frame's p99 is about 200 us against the app's own
    // 13 ms frame). 50 us a push at this size is the line on the Mac.
    const WALL_CLOCK = magerie.platform === "windows"
    // Windows has its own measured lines for the slider case: its cost clock
    // is wall time (os::ThreadCpuTimeNs has no Windows clock), on another
    // machine and compiler, so whatever shares the box is in the number.
    // Measured 10 Nov, best of three: the push 56 us alone and 70-81 beside
    // two light jobs, the checkpoint 57-73, the frame p99 107-160. Its lines
    // sit about twice its quiet reading, to hold through a 4-shard suite;
    // the Mac's lines are the tight ones.
    const PUSH_308_MEAN_US = WALL_CLOCK ? 150 : 50
    const SLIDER_CHECKPOINT_MEAN_US = WALL_CLOCK ? 150 : FRAME_P99_US
    // The slider has its own line too: a slider frame on
    // this board, pushes, action notes and the once-a-second checkpoint
    // together, p99 under 200 us (0.2 ms). The app measures 192-243 with
    // about 1.5 pushes a frame; a frame here holds one push and reads
    // 55-85 (100-120 with a full suite beside it).
    const SLIDER_308_FRAME_P99_US = WALL_CLOCK ? 300 : 200
    const FRAMES = 660  // 11 s of take time at 60 Hz: 11 checkpoints, a keyframe
    const MOVES_A_FRAME = 4

    test("a pen-rate stroke on a 308-node board: p99 under 100 us a frame, checkpoints and the keyframe included", () => {
        freshDir()
        mountTestHarness(<View testID="pad" style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600 }} />)
        flushAll()
        const graph = magerie.graph.create()!
        graph.setGraph(heavyNodes(), [])
        start(boardFile())
        for (let f = 0; f < FRAMES; f++) {
            for (let k = 0; k < MOVES_A_FRAME; k++) magerie.injectHover(100 + ((f * MOVES_A_FRAME + k) % 600), 100 + (f % 400))
            rec()._advanceClockForTests!(1000 / 60)
            advanceFrames(1)
        }
        const live = rec().status()!.cost
        const take = stopped().path
        graph.release()
        const cost = takeCost(take)
        // eslint-disable-next-line no-console
        console.log(`[record-cost] ${cost.frames} frames, ${cost.framesWithWork} with work: p50 ${cost.frameP50Us} us, p99 ${cost.frameP99Us} us (wall ${cost.frameWallP99Us}), max ${cost.frameMaxUs} us (in ${cost.maxIn}), ${cost.framesOverBudget} over ${FRAME_P99_US} us; hooks ${JSON.stringify(cost.byHook)}; writer ${JSON.stringify(cost.writer)}`)
        // Liveness: every frame closed, the moves and the checkpoints recorded.
        expect(live.frames!).toBeGreaterThanOrEqual(FRAMES)
        expect(cost.byHook!.pointer.calls).toBeGreaterThanOrEqual(FRAMES * MOVES_A_FRAME)
        expect(cost.byHook!.checkpoint.calls).toBeGreaterThanOrEqual(10)
        expect(cost.frameP99Us!).toBeLessThan(FRAME_P99_US)
        // The checkpoint's mean on its own (306 us before the incremental
        // hash and the off-thread encode, about 6 after, 9 Nov): under the frame
        // budget, so a checkpoint frame is not an outlier.
        expect(cost.byHook!.checkpoint.meanUs).toBeLessThan(FRAME_P99_US)
    })

    test("a slider drag on a 308-node board: the frame p99 and a whole-graph push under their own lines, a checkpoint after a real change under the frame budget", () => {
        // 10 s of drag at 60 Hz: each step moves one param and pushes the
        // whole graph, as the board's sync does; 10 checkpoints, each after
        // a real change. A push and a checkpoint share a frame once a
        // second, so the frame p99 is held to the slider's line, not the
        // pen's (the real app's numbers: docs/design/record-mode.md "What
        // recording costs while it runs"). Each bar takes the best of three
        // takes, as the suite's shards run beside this one. The checkpoint's
        // own mean: 190-199 us before the second round's cuts, 40-60 after
        // (10 Nov).
        const STEPS = 600
        const checkpoints: number[] = []
        const pushes: number[] = []
        const frames: number[] = []
        for (let run = 0; run < 3; run++) {
            freshDir()
            mountTestHarness(<View testID="pad" style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600 }} />)
            flushAll()
            const graph = magerie.graph.create()!
            const nodes = heavyNodes()
            const wires = heavyWires(nodes.length)
            graph.setGraph(nodes, wires)
            start(boardFile())
            for (let f = 0; f < STEPS; f++) {
                nodes[40] = { ...nodes[40], params: { ...(nodes[40].params as Record<string, unknown>), scale: 1 + f / 100 + run } }
                graph.setGraph(nodes, wires)
                rec()._advanceClockForTests!(1000 / 60)
                advanceFrames(1)
            }
            const take = stopped().path
            graph.release()
            const cost = takeCost(take)
            // eslint-disable-next-line no-console
            console.log(`[record-cost] slider ${cost.frames} frames, ${cost.framesWithWork} with work: p50 ${cost.frameP50Us} us, p99 ${cost.frameP99Us} us (wall ${cost.frameWallP99Us}), max ${cost.frameMaxUs} us (in ${cost.maxIn}), ${cost.framesOverBudget} over; hooks ${JSON.stringify(cost.byHook)}`)
            // Liveness: a push a step, each a params delta, and the checkpoints.
            expect(cost.byHook!.graph.calls).toBeGreaterThanOrEqual(STEPS)
            expect((rec().readTable(take, "take_deltas") ?? []).filter((r) => String(r.kind) === "params").length).toBeGreaterThanOrEqual(STEPS - 1)
            expect(cost.byHook!.checkpoint.calls).toBeGreaterThanOrEqual(9)
            checkpoints.push(cost.byHook!.checkpoint.meanUs)
            pushes.push(cost.byHook!.graph.meanUs)
            frames.push(cost.frameP99Us!)
        }
        expect(Math.min(...frames)).toBeLessThan(SLIDER_308_FRAME_P99_US)
        expect(Math.min(...checkpoints)).toBeLessThan(SLIDER_CHECKPOINT_MEAN_US)
        expect(Math.min(...pushes)).toBeLessThan(PUSH_308_MEAN_US)
    })

    test("a checkpoint that skips an unchanged board still lists the edit and the removal that follow", () => {
        freshDir()
        mountTestHarness(<View testID="pad" style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600 }} />)
        flushAll()
        const graph = magerie.graph.create()!
        graph.setGraph(heavyNodes().slice(0, 20), [])
        start(boardFile())
        const second = (moves: number) => {
            for (let f = 0; f < 60; f++) {
                if (f < moves) magerie.injectHover(100 + f, 100)
                rec()._advanceClockForTests!(1000 / 60)
                advanceFrames(1)
            }
        }
        second(10)
        second(10)
        graph.setNodeParams("n5", { ...(heavyNodes()[5].params as Record<string, unknown>), seed: 999 })
        second(10)
        graph.removeNode("n7")
        second(10)
        graph.moveNode("n3", 4321, 1234)
        second(10)
        const take = stopped().path
        graph.release()
        const rows = (rec().readTable(take, "take_checkpoints") ?? []).map((r) => JSON.parse(String(r.json)) as { hashes?: Record<string, string>; gone?: string[]; rects?: Record<string, number[]> })
        const listed = rows.map((r) => Object.keys(r.hashes ?? {}))
        // Liveness: the first lists the whole board; then an unchanged one lists nothing.
        expect(listed.some((k) => k.length === 20)).toBe(true)
        expect(listed.some((k) => k.length === 0)).toBe(true)
        expect(listed.some((k) => k.length === 1 && k[0] === "n5")).toBe(true)
        expect(rows.some((r) => (r.gone ?? []).includes("n7"))).toBe(true)
        // Rects: the whole board's in the first, then only the node that moved.
        const rects = rows.map((r) => Object.keys(r.rects ?? {}))
        expect(rects.some((k) => k.length === 20)).toBe(true)
        expect(rects.some((k) => k.length === 1 && k[0] === "n3")).toBe(true)
        expect(rows.find((r) => r.rects?.n3 && Object.keys(r.rects).length === 1)!.rects!.n3.slice(0, 2)).toEqual([4321, 1234])
    })
})

describe("Record Mode: what recording costs the disk", () => {
    afterEach(() => {
        if (rec().isRecording()) stopped()
    })

    test("a terminal's many small outputs go in one transaction a writer pass, not one each", () => {
        freshDir()
        mountTestHarness(<View />)
        flushAll()
        start(boardFile())
        // 300 drains of a streaming terminal, as the output tap hands them in
        // one burst (well inside one 200 ms pass).
        const DRAINS = 300
        for (let i = 0; i < DRAINS; i++) rec().addPayload({ kind: "terminal", name: "t1", mime: "application/octet-stream", text: `line ${i}\r\n` })
        const take = stopped().path
        const cost = takeCost(take)
        // eslint-disable-next-line no-console
        console.log(`[record-cost] ${DRAINS} terminal drains: writer ${JSON.stringify(cost.writer)}`)
        // Liveness: every drain is in the take, its bytes whole.
        const payloads = rec().readTable(take, "take_payloads") ?? []
        expect(payloads.filter((p) => p.kind === "terminal").length).toBe(DRAINS)
        expect(cost.writer!.payloadBytes).toBe(Array.from({ length: DRAINS }, (_, i) => `line ${i}\r\n`.length).reduce((a, b) => a + b, 0))
        expect(cost.writer!.payloads).toBeLessThanOrEqual(3)
    })
})
