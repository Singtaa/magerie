// A clip mask costs less to rasterise and upload, byte-identical (#1077).
//
// A Canvas 2D clip() rasterises a canvas-sized mask (8.3 M pixels at a
// 1080p backing), and the rasteriser walked every pixel through its crossing
// lists: a clip cost about 20 ms a frame. A run of pixels whose right sample
// point passes no pending crossing keeps one value, so it is now one memset.
//
// The claim is exact: with the run fill on, every mask is the bytes of the
// per-pixel walk (magerie.lasso._setRunFillForTests(false)), the reference.
// Both run in the same build, so the crossing arithmetic is the same on each
// platform whatever the compiler does with it. The cases aim at the run
// bound: crossings exactly on a sample point, edges cut by the mask and the
// window, concave and self-intersecting outlines, every op, clip polygons, a
// scaled and offset mapping.
//
// The upload (gpu.createMaskTexture) stored each byte as (a, a, a, a) through
// a zero-filled 33 MB buffer at that size; it now writes each pixel once.

import { describe, describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

type Pt = { x: number; y: number }
type OpType = "replace" | "union" | "subtract" | "intersect" | "xor"
type Op = { type: OpType; polygon: Pt[] }
type Case = {
    name: string
    ops: Op[]
    w: number
    h: number
    originX?: number
    originY?: number
    pxPerUnit?: number
    clip?: Pt[][]
    win?: { x: number; y: number }
}

/** Deterministic, so a failure names a case that reproduces. */
function lcg(seed: number): () => number {
    let s = seed >>> 0
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        return s / 4294967296
    }
}

function star(cx: number, cy: number, r0: number, r1: number, n: number, turn = 0): Pt[] {
    const pts: Pt[] = []
    for (let i = 0; i < n * 2; i++) {
        const a = turn + (i * Math.PI) / n
        const r = i % 2 ? r1 : r0
        pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r })
    }
    return pts
}

function rect(x: number, y: number, w: number, h: number): Pt[] {
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
}

function randomPolygon(rand: () => number, w: number, h: number): Pt[] {
    const n = 3 + Math.floor(rand() * 9)
    const pts: Pt[] = []
    for (let i = 0; i < n; i++) {
        // Some vertices on quarter-pixel points, where crossings meet the
        // sample points exactly; some outside the mask.
        const snap = rand() < 0.3
        let x = rand() * (w + 40) - 20, y = rand() * (h + 40) - 20
        if (snap) { x = Math.round(x * 4) / 4; y = Math.round(y * 4) / 4 }
        pts.push({ x, y })
    }
    return pts
}

function cases(): Case[] {
    const out: Case[] = [
        { name: "a rect on quarter-pixel edges", w: 64, h: 48, ops: [{ type: "replace", polygon: rect(10.75, 5.25, 30.5, 20.75) }] },
        { name: "a rect on whole-pixel edges", w: 64, h: 48, ops: [{ type: "replace", polygon: rect(10, 5, 31, 21) }] },
        { name: "a rect on sample points minus a hair", w: 64, h: 48, ops: [{ type: "replace", polygon: rect(10.749999, 5.25, 30.500002, 20.75) }] },
        { name: "a rect wider than the mask", w: 64, h: 48, ops: [{ type: "replace", polygon: rect(-30.3, -7.6, 140.1, 70.2) }] },
        { name: "a star, an evenodd ring", w: 96, h: 80, ops: [
            { type: "replace", polygon: star(40.37, 38.61, 33.7, 14.3, 5, -Math.PI / 2) },
            { type: "xor", polygon: star(60.5, 40.5, 24, 24, 24) },
            { type: "xor", polygon: star(60.5, 40.5, 12, 12, 24) },
        ] },
        { name: "a self-intersecting bow tie, unioned and subtracted", w: 80, h: 60, ops: [
            { type: "replace", polygon: [{ x: 5.5, y: 5.25 }, { x: 70.75, y: 50.5 }, { x: 70.75, y: 5.25 }, { x: 5.5, y: 50.5 }] },
            { type: "union", polygon: star(20, 40, 18, 7, 7, 0.3) },
            { type: "subtract", polygon: rect(30.25, 20.75, 12, 9.5) },
            { type: "intersect", polygon: rect(2.1, 3.3, 74.6, 52.2) },
        ] },
        { name: "a scaled, offset mapping", w: 72, h: 56, originX: -13.5, originY: 7.25, pxPerUnit: 2.5, ops: [
            { type: "replace", polygon: star(0, 20, 14, 6, 6, 0.1) },
        ] },
        { name: "clip polygons", w: 64, h: 64, clip: [rect(8.25, 8.75, 30, 40), star(44, 30, 16, 16, 12)], ops: [
            { type: "replace", polygon: star(32, 32, 30, 12, 8) },
        ] },
        { name: "a window cutting the edges", w: 37, h: 23, win: { x: 19, y: 11 }, ops: [
            { type: "replace", polygon: star(40.37, 30.61, 30.7, 11.3, 6, 0.2) },
            { type: "xor", polygon: rect(30.75, 18.25, 20.5, 9) },
        ] },
        { name: "a canvas-sized clip rect", w: 3840, h: 2160, ops: [{ type: "replace", polygon: rect(96, 96, 3648, 1968) }] },
    ]
    const rand = lcg(1077)
    for (let i = 0; i < 60; i++) {
        const w = 24 + Math.floor(rand() * 90), h = 16 + Math.floor(rand() * 70)
        const types: OpType[] = ["union", "subtract", "intersect", "xor"]
        const ops: Op[] = [{ type: "replace", polygon: randomPolygon(rand, w, h) }]
        const extra = Math.floor(rand() * 3)
        for (let k = 0; k < extra; k++) ops.push({ type: types[Math.floor(rand() * types.length)], polygon: randomPolygon(rand, w, h) })
        const c: Case = { name: `random ${i}`, w, h, ops }
        if (rand() < 0.25) c.clip = [randomPolygon(rand, w, h)]
        if (rand() < 0.3) {
            c.win = { x: Math.floor(rand() * w / 2), y: Math.floor(rand() * h / 2) }
            c.w = Math.max(1, w - c.win.x)
            c.h = Math.max(1, h - c.win.y)
        }
        out.push(c)
    }
    return out
}

function rasterize(c: Case): Uint8Array {
    return c.win
        ? magerie.lasso.rasterizeOpsToMask(c.ops, c.originX ?? 0, c.originY ?? 0, c.pxPerUnit ?? 1, c.w, c.h, c.clip, c.win.x, c.win.y)
        : magerie.lasso.rasterizeOpsToMask(c.ops, c.originX ?? 0, c.originY ?? 0, c.pxPerUnit ?? 1, c.w, c.h, c.clip)
}

/** "same", or where the first byte differs and how many do. */
function diff(a: Uint8Array, b: Uint8Array, w: number): string {
    if (a.length !== b.length) return `length ${a.length} vs ${b.length}`
    let first = -1, n = 0
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) { if (first < 0) first = i; n++ }
    }
    return first < 0 ? "same" : `${n} differ, first at (${first % w}, ${Math.floor(first / w)}): ${a[first]} vs ${b[first]}`
}

describe("Mask rasteriser: interior runs, byte-identical (#1077)", () => {
    test("every case: run fill = the per-pixel walk", () => {
        const off: string[] = []
        let covered = 0
        try {
            for (const c of cases()) {
                magerie.lasso._setRunFillForTests(true)
                const runs = rasterize(c)
                magerie.lasso._setRunFillForTests(false)
                const walk = rasterize(c)
                const d = diff(runs, walk, c.w)
                if (d !== "same") off.push(`${c.name}: ${d}`)
                if (walk.some(v => v > 0 && v < 255)) covered++
            }
        } finally {
            magerie.lasso._setRunFillForTests(true)
        }
        // Liveness: the cases draw anti-aliased edges, not empty masks.
        expect(`cases with AA edges: ${covered >= 50 ? "50+" : covered}`).toBe("cases with AA edges: 50+")
        expect(`cases that differ: ${off.length ? off.join("; ") : "none"}`).toBe("cases that differ: none")
    })

    test("a canvas-sized clip rect rasterises in under a third of the per-pixel walk's time", () => {
        // A ratio, not milliseconds: it holds on any machine, and it fails if
        // the runs stop running. Enough repeats that Windows' ~15.6 ms
        // Date.now() steps stay small against the walk.
        const ops: Op[] = [{ type: "replace", polygon: rect(96, 96, 3648, 1968) }]
        const time = (runFill: boolean): number => {
            magerie.lasso._setRunFillForTests(runFill)
            const t0 = Date.now()
            for (let i = 0; i < 8; i++) magerie.lasso.rasterizeOpsToMask(ops, 0, 0, 1, 3840, 2160)
            return Date.now() - t0
        }
        let runs = 0, walk = 0
        try {
            time(true)   // warm
            walk = time(false)
            runs = time(true)
        } finally {
            magerie.lasso._setRunFillForTests(true)
        }
        expect(`runs ${runs * 3 < walk ? "under a third" : `${runs} ms`} of the walk (${walk} ms)`).toBe(`runs under a third of the walk (${walk} ms)`)
    })
})

describeIf(isGPUAvailable(), "Mask upload: each byte stored as (a, a, a, a) (#1077)", () => {
    test("createMaskTexture reads back as the bytes it was given, in every channel", () => {
        const gpu = createGPUContext()!
        const w = 37, h = 19
        const rand = lcg(816)
        const bytes = new Uint8Array(w * h)
        for (let i = 0; i < bytes.length; i++) bytes[i] = i < 256 ? i : Math.floor(rand() * 256)
        const id = gpu.createMaskTexture(bytes, w, h)
        expect(`mask texture made: ${!!id}`).toBe("mask texture made: true")
        const rb = gpu.readbackTexture(id)!
        gpu.releaseTexture(id)
        let off = 0, first = ""
        for (let i = 0; i < bytes.length; i++) {
            for (let ch = 0; ch < 4; ch++) {
                if (rb.data[i * 4 + ch] !== bytes[i]) {
                    if (!first) first = `(${i % w}, ${Math.floor(i / w)}) channel ${ch}: ${rb.data[i * 4 + ch]} vs ${bytes[i]}`
                    off++
                }
            }
        }
        expect(`${rb.width}x${rb.height}, bytes off: ${off ? `${off}, first at ${first}` : "none"}`).toBe(`${w}x${h}, bytes off: none`)
    })
})

describeIf(isGPUAvailable(), "Mask upload expands on the GPU (#1100)", () => {
    test("a canvas-sized mask costs its thread under three quarters of what ready RGBA does", () => {
        // A ratio on one machine, not milliseconds. The mask sends a byte a
        // pixel and the GPU writes (a, a, a, a); the RGBA upload sends four
        // and converts nothing. Expanding on the CPU and copying 33 MB made
        // the mask about 1.04x the RGBA upload (5.5-6.3 ms at this size).
        //
        // The clock is the calling thread's CPU time, not the wall (#1107).
        // Quiet, a mask upload is 1.2 ms of copying and 1.4 ms waiting for its
        // kernel, of which the GPU runs 0.2 ms and the rest is the queue
        // before it starts; the RGBA upload is 5.9 ms of copying and no wait.
        // A full suite's other shards share the GPU and the cores, which
        // stretches only the mask's wait, so on the wall the mask read 54-56
        // ms against 59-73 (2, 9 and 10 Nov) and the pin measured the machine.
        // Thread time counts the copying and leaves out the wait and
        // preemption. Beside the gate's full (10 Nov) the mask read 0.20-0.22x
        // ready RGBA on it while the wall read 0.48-0.67x; with the CPU expand
        // forced it read 1.09x, red. Windows has no thread clock
        // (os::ThreadCpuTimeNs answers -1), so there the wall stays the clock.
        const gpu = createGPUContext()!
        const w = 3840, h = 2160, N = 10, ROUNDS = 4
        const alpha = new Uint8Array(w * h)
        for (let i = 0; i < alpha.length; i += 7) alpha[i] = i & 255
        const rgba = new Uint8Array(w * h * 4)
        const threadNs = (): number => magerie._threadCpuTimeNsForTests?.() ?? -1
        const onThread = threadNs() >= 0
        const clock = (): number => onThread ? threadNs() / 1e6 : Date.now()   // Windows ticks 15.6 ms, so a batch is N uploads
        const time = (make: () => string): number => {
            const t0 = clock()
            for (let i = 0; i < N; i++) {
                const id = make()
                expect(`made: ${!!id}`).toBe("made: true")
                gpu.releaseTexture(id)
            }
            return clock() - t0
        }
        const makeMask = () => gpu.createMaskTexture(alpha, w, h)
        const makeReady = () => gpu.createTextureFromRGBA(rgba, w, h)
        time(makeMask)   // warm
        time(makeReady)
        // Alternating rounds, the fastest of each: on the wall (Windows) a
        // burst of load costs a round, not the verdict.
        let mask = Infinity, ready = Infinity
        for (let r = 0; r < ROUNDS; r++) {
            mask = Math.min(mask, time(makeMask))
            ready = Math.min(ready, time(makeReady))
        }
        const ms = (v: number) => `${Math.round(v * 10) / 10} ms`
        const by = onThread ? "thread CPU" : "wall"
        expect(`mask ${mask * 4 < ready * 3 ? "under 3/4" : ms(mask)} of ready RGBA (${ms(ready)} ${by}, fastest of ${ROUNDS} rounds)`)
            .toBe(`mask under 3/4 of ready RGBA (${ms(ready)} ${by}, fastest of ${ROUNDS} rounds)`)
    })
})
