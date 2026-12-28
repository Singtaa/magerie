// Paint history in a burst (#920).
//
// A run of strokes faster than the per-frame drain used to leave the GPU
// tier past twice its budget, and the push that crossed that line settled it
// inside the stroke commit: synchronous readbacks of every entry it moved,
// and, once 64 MB waited for the shared worker queue, encodes on the main
// thread (1.25 s in one commit at 4096^2 on the Mac, 2.4 s on Windows).
// These pin that a burst does neither: entries leave the GPU by a queued
// copy, and their encodes run on history's own lane. They count the work on
// the main thread rather than time it. 2048^2 where an entry has to be big
// next to the 64 MB the copies stop at (16 MB each), 1024^2 elsewhere.

import { describe, test, expect, afterEach, skip, missing } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>
type Painted = { handle: Handle; layer: string; size: number; states: string[] }

const MB = 1048576
const BIG = 2 ** 40
const BIG_SIZE = 2048
const BIG_ENTRY = BIG_SIZE * BIG_SIZE * 4   // a whole-canvas stroke's entry: 16 MB
const SIZE = 1024
const ENTRY = SIZE * SIZE * 4               // 4 MB

/** The layer as it is: size and its readback's digest, hashed natively
 *  (QuickJS walks 16 MB slowly, and kept states would hold it all). */
function readLayer(handle: Handle, layer: string): string {
    const d = magerie._textureDigestForTests(handle.layerTextureId(layer))!
    return `${d.width}x${d.height}:${d.digest}`
}

function tiers() {
    const t = magerie.canvas!.historyTiers()
    expect(t).not.toBe(null)
    return t!
}

const made: Handle[] = []
const releaseMade = () => { while (made.length) made.pop()!.release() }

/** A canvas with one layer and no history; states[0] is the empty layer. */
function canvas(size: number): Painted {
    const handle = magerie.canvas!.create(size, size)!
    made.push(handle)
    const layer = handle.addLayer()
    handle.clearHistory()
    return { handle, layer, size, states: [readLayer(handle, layer)] }
}

/** One dab over the whole layer: a whole-canvas entry, a different
 *  translucent colour each time (premultiplied bytes must survive), and
 *  the layer after it in `states`. */
function wholeStroke(p: Painted, i: number) {
    expect(p.handle.beginStroke(p.layer, {
        size: 30, opacity: 0.3 + (i % 3) * 0.2, flow: 1, spacing: 0.1, blendMode: "normal",
        color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
    } as CanvasStrokeOpts)).toBe(true)
    p.handle.dab(p.size / 2, p.size / 2, p.size, 1, 0)
    p.handle.commitStroke()
    p.states.push(readLayer(p.handle, p.layer))
}

/** Undo the `kept` newest steps, then redo them, checking every state. */
function walkExact(p: Painted, kept = p.states.length - 1) {
    const top = p.states.length - 1
    for (let k = top - 1; k >= top - kept; k--) {
        expect(p.handle.undo()).toBe(true)
        expect(readLayer(p.handle, p.layer)).toBe(p.states[k])
    }
    expect(p.handle.undo()).toBe(false)
    for (let k = top - kept + 1; k <= top; k++) {
        expect(p.handle.redo()).toBe(true)
        expect(readLayer(p.handle, p.layer)).toBe(p.states[k])
    }
}

async function framesUntil(done: () => boolean, ms = 15000) {
    const deadline = Date.now() + ms
    while (Date.now() < deadline && !done()) await new Promise(r => setTimeout(r, 16))
}

/** Nothing on its way: every copy landed and every encode with it. */
const quiet = () => tiers().copyingBytes === 0 && tiers().pendingEncodeBytes === 0

/** A small solid PNG, for an image load on the shared task queue. */
function pngBytes(): ArrayBuffer | null {
    const rgba = new Uint8Array(64 * 64 * 4).fill(200)
    const tex = magerie.gpu!.createTextureFromRGBA(rgba, 64, 64)
    const png = magerie.gpu!.encodeTextureToBytes(tex, "png")
    magerie.gpu!.releaseTexture(tex)
    return png ? png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer : null
}

describe("Paint history in a burst (#920)", () => {
    afterEach(() => {
        magerie.canvas!.countHistoryWorkForTests(false)
        magerie.canvas!.setHistoryEncodeDelayForTests(0)
        releaseMade()
    })

    test("a burst past twice the GPU budget reads back and encodes nothing on the main thread", async () => {
        magerie.canvas!.setHistoryBudgets({ gpu: 2 * BIG_ENTRY, memory: BIG, disk: BIG })
        const p = canvas(BIG_SIZE)
        // Twelve strokes in one JS turn: no frame runs between them.
        magerie.canvas!.historyStatsForTests(true)
        magerie.canvas!.countHistoryWorkForTests(true)
        let peakGpu = 0
        for (let i = 0; i < 12; i++) {
            wholeStroke(p, i)
            peakGpu = Math.max(peakGpu, tiers().gpuBytes)
        }
        const work = magerie.canvas!.countedHistoryWorkForTests()
        magerie.canvas!.countHistoryWorkForTests(false)
        // The burst made 192 MB of history and the GPU tier never held more
        // than twice its budget plus the entry that crossed it: history did
        // leave the GPU during the burst, and none of it on this thread. (A
        // burst with no frames outruns the lane, so its pushes may wait.)
        expect(peakGpu).toBeLessThanOrEqual(5 * BIG_ENTRY)
        expect(magerie.canvas!.historyStatsForTests().copies).toBeGreaterThan(0)
        expect({ encodes: work.encodes, syncReadbacks: work.syncReadbacks }).toEqual({ encodes: 0, syncReadbacks: 0 })
        await framesUntil(() => tiers().gpuBytes <= 2 * BIG_ENTRY && quiet())
        expect(tiers().gpuBytes).toBeLessThanOrEqual(2 * BIG_ENTRY)
        walkExact(p)
    })

    test("a burst that outruns the lane waits at twice the GPU budget, and never past it", async () => {
        // Every encode takes 200 ms: copies stop at 64 MB on their way, the
        // GPU tier grows, and the push past twice its budget waits.
        magerie.canvas!.setHistoryEncodeDelayForTests(200)
        magerie.canvas!.setHistoryBudgets({ gpu: BIG_ENTRY, memory: BIG, disk: BIG })
        const p = canvas(BIG_SIZE)
        magerie.canvas!.historyStatsForTests(true)
        magerie.canvas!.countHistoryWorkForTests(true)
        for (let i = 0; i < 8; i++) wholeStroke(p, i)
        const work = magerie.canvas!.countedHistoryWorkForTests()
        magerie.canvas!.countHistoryWorkForTests(false)
        const stats = magerie.canvas!.historyStatsForTests()
        expect(work.waits).toBeGreaterThan(0)
        expect({ encodes: work.encodes, syncReadbacks: work.syncReadbacks }).toEqual({ encodes: 0, syncReadbacks: 0 })
        // Twice the budget plus the entry a push adds before it copies.
        expect(stats.peakGpuBytes).toBeLessThanOrEqual(3 * BIG_ENTRY)
        expect(stats.peakPendingEncodeBytes).toBeLessThanOrEqual(64 * MB + BIG_ENTRY)
        magerie.canvas!.setHistoryEncodeDelayForTests(0)
        await framesUntil(quiet)
        walkExact(p)
    })

    test("strokes with frames between them never wait, and the bound holds", async () => {
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: BIG, disk: BIG })
        const p = canvas(SIZE)
        magerie.canvas!.historyStatsForTests(true)
        magerie.canvas!.countHistoryWorkForTests(true)
        for (let i = 0; i < 6; i++) {
            wholeStroke(p, i)
            await new Promise(r => setTimeout(r, 150))
        }
        const work = magerie.canvas!.countedHistoryWorkForTests()
        magerie.canvas!.countHistoryWorkForTests(false)
        const stats = magerie.canvas!.historyStatsForTests()
        expect(stats.copies).toBeGreaterThan(0)
        expect(work).toEqual({ encodes: 0, syncReadbacks: 0, waits: 0 })
        expect(stats.peakGpuBytes).toBeLessThanOrEqual(3 * ENTRY)
        await framesUntil(quiet)
        walkExact(p)
    })

    test("undo before an entry's copy lands, and after, is exact both ways", async () => {
        // A budget of one entry: the second push copies the first one.
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: BIG, disk: BIG })
        const p = canvas(SIZE)
        for (let i = 0; i < 2; i++) wholeStroke(p, i)
        // Queued and not landed: no frame or push has polled it since.
        expect(tiers().copyingBytes).toBe(ENTRY)
        walkExact(p)
        // Its copy landed for nobody; the entries now on the stacks move as usual.
        await framesUntil(quiet)
        walkExact(p)
    })

    test("undo after the copy lands and before its encode does reads the copy, exactly", async () => {
        magerie.canvas!.setHistoryEncodeDelayForTests(3000)
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: BIG, disk: BIG })
        const p = canvas(SIZE)
        for (let i = 0; i < 2; i++) wholeStroke(p, i)
        await framesUntil(() => tiers().copyingBytes === 0)
        // Landed: the first entry's pixels are the copy, its encode held.
        expect(tiers().pendingEncodeBytes).toBe(ENTRY)
        expect(tiers().gpuBytes).toBe(ENTRY)
        walkExact(p)
        magerie.canvas!.setHistoryEncodeDelayForTests(0)
        await framesUntil(quiet)
        walkExact(p)
    })

    test("a copy a bigger pooled staging serves counts its own pixels, and reads back exactly", async () => {
        // A 2048^2 copy lands and encodes: its 16 MB staging goes idle, the
        // only item in the pool. A 1024^2 copy (4 MB) then takes it
        // (ReadbackStagingPool.h, up to 4x), and on D3D11 the view keeps the
        // wider item's pitch: the tiers count the entry's pixels, not that
        // pitch (Windows red on 0248ee8ab).
        magerie.canvas!.drainReadbackStaging()
        magerie.canvas!.setHistoryBudgets({ gpu: BIG_ENTRY, memory: BIG, disk: BIG })
        const big = canvas(BIG_SIZE)
        for (let i = 0; i < 2; i++) wholeStroke(big, i)
        await framesUntil(quiet)
        releaseMade()
        magerie.canvas!.resetTimelapseCaptureStats()
        magerie.canvas!.setHistoryEncodeDelayForTests(3000)
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: BIG, disk: BIG })
        const p = canvas(SIZE)
        for (let i = 0; i < 2; i++) wholeStroke(p, i)
        await framesUntil(() => tiers().copyingBytes === 0)
        // Liveness: the bigger item served the copy.
        expect(magerie.canvas!.timelapseCaptureStats().stagingReusedLarger).toBeGreaterThan(0)
        expect(tiers().pendingEncodeBytes).toBe(ENTRY)
        expect(tiers().memoryBytes).toBe(ENTRY)
        expect(tiers().gpuBytes).toBe(ENTRY)
        walkExact(p)
        magerie.canvas!.setHistoryEncodeDelayForTests(0)
        await framesUntil(quiet)
        walkExact(p)
    })

    test("entries that went on to the spill file come back exactly", async () => {
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: 0, disk: BIG })
        const p = canvas(SIZE)
        for (let i = 0; i < 4; i++) wholeStroke(p, i)
        await framesUntil(() => tiers().memoryBytes === 0 && quiet())
        expect(tiers().diskBytes).toBeGreaterThan(0)
        expect(tiers().memoryBytes).toBe(0)
        walkExact(p)
    })

    test("past the disk budget with copies and encodes in flight, the oldest drop and the rest are exact", async () => {
        magerie.canvas!.setHistoryEncodeDelayForTests(100)
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: 0, disk: 0 })
        const p = canvas(SIZE)
        for (let i = 0; i < 6; i++) wholeStroke(p, i)
        // In flight now: copies queued and encodes held; the drain spills
        // and drops behind them.
        expect(tiers().copyingBytes + tiers().pendingEncodeBytes).toBeGreaterThan(0)
        await framesUntil(() => p.handle.historyDroppedForMemory() > 0 && tiers().memoryBytes === 0 && quiet())
        const kept = p.handle.historyCursor()
        expect(p.handle.historyDroppedForMemory()).toBeGreaterThan(0)
        expect(kept).toBeGreaterThanOrEqual(1)
        expect(kept).toBeLessThan(6)
        walkExact(p, kept)
    })

    test("an image load queued during a burst does not wait for history's encodes", async () => {
        const png = pngBytes()
        if (!png) return skip(missing("png-encoder"))
        // Every history encode takes 500 ms, and the burst queues eight.
        magerie.canvas!.setHistoryEncodeDelayForTests(500)
        magerie.canvas!.setHistoryBudgets({ gpu: ENTRY, memory: BIG, disk: BIG })
        const p = canvas(SIZE)
        for (let i = 0; i < 9; i++) wholeStroke(p, i)
        await framesUntil(() => tiers().copyingBytes === 0)
        expect(tiers().pendingEncodeBytes).toBeGreaterThanOrEqual(4 * ENTRY)
        let loaded: { textureId: string } | null | undefined
        let pendingAtLoad = -1
        magerie.gpu!.loadImageFromBytesAsync(png, "", (r) => {
            loaded = r
            pendingAtLoad = tiers().pendingEncodeBytes
        })
        await framesUntil(() => loaded !== undefined)
        expect(loaded ? "loaded" : "not loaded").toBe("loaded")
        magerie.gpu!.releaseTexture(loaded!.textureId)
        // History's encodes were still held when the load landed.
        expect(pendingAtLoad).toBeGreaterThan(0)
    })
})
