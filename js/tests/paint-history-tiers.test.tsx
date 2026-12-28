// Paint history off the GPU (#766, option B).
//
// Undo keeps every step of a session; one budget shared by every canvas
// bounds it, in tiers: the newest entries stay GPU textures, older ones are
// read back and encoded losslessly in memory, older still go to a
// per-session spill file, and past the disk budget the oldest steps drop
// (counted, so the History popover can say so). These tests pin:
//   - an entry that went to memory or disk restores the layer BYTE FOR BYTE
//     on undo, and redo brings the stroke back byte for byte;
//   - seek and the timelapse preview read through the tiers too;
//   - the disk budget drops the OLDEST steps and nothing else;
//   - the spill file is freed as entries go;
//   - the tiers are LRU across canvases, not per canvas.
// The budgets are shrunk per test (the runner's suite globals restore them) and the
// tiering is run inline with settleHistory() (a push queues copies off the
// GPU, paint-history-burst.test.tsx); the app runs one step a frame while no
// stroke is in flight, and the last describe drives that path.

import { describe, test, expect, beforeEach, afterEach } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SIZE = 512
const BIG = 2 ** 40

/** A texture as it is: size and its readback's digest, hashed natively (a
 *  byte compare of 16 MB layers in QuickJS was this file's cost). */
function digestOf(textureId: string): string {
    const d = magerie._textureDigestForTests(textureId)!
    return `${d.width}x${d.height}:${d.digest}`
}

function readLayer(handle: Handle, layer: string): string {
    return digestOf(handle.layerTextureId(layer))
}

const line = (x0: number, y0: number, x1: number, y1: number, n = 30): [number, number][] =>
    Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n])

/** Stroke i: a different colour, opacity and path each time, some
 *  semi-transparent (premultiplied bytes must survive the codec), some wet
 *  edged (a different crop pad), some long diagonals (tiled entries). */
function paint(handle: Handle, layer: string, i: number) {
    const opts: CanvasStrokeOpts = {
        size: 30, opacity: i % 3 === 0 ? 0.35 : 1, flow: 0.8, spacing: 0.1, blendMode: "normal",
        color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
        ...(i % 4 === 1 ? { wetEdges: 0.6 } : {}),
    } as CanvasStrokeOpts
    expect(handle.beginStroke(layer, opts)).toBe(true)
    const pts = i % 2 === 0
        ? line(20 + i * 7 % 200, 30 + i * 13 % 300, 480 - i * 5 % 150, 470 - i * 11 % 200)
        : line(60 + i * 17 % 300, 40, 90 + i * 17 % 300, 480)
    for (const [x, y] of pts) handle.dab(x, y, 18 + i % 4 * 6, 1, 0, true)
    handle.commitStroke()
}

/** A canvas with `n` strokes, the layer read back before the first and
 *  after every stroke (states[k] = after k strokes). */
// Every canvas a test makes, released after it even when it fails: a
// leaked canvas keeps its history in the shared tiers and skews the next
// test's byte counts. (release() is idempotent.)
const made: Handle[] = []
const releaseMade = () => { while (made.length) made.pop()!.release() }

function paintedCanvas(n: number, size = SIZE): { handle: Handle; layer: string; states: string[] } {
    const handle = magerie.canvas!.create(size, size)!
    made.push(handle)
    const layer = handle.addLayer()
    handle.clearHistory()
    const states = [readLayer(handle, layer)]
    for (let i = 0; i < n; i++) { paint(handle, layer, i); states.push(readLayer(handle, layer)) }
    return { handle, layer, states }
}

function tiers() {
    const t = magerie.canvas!.historyTiers()
    expect(t).not.toBe(null)
    return t!
}

/** Undo to the bottom, then redo to the top, checking every state. */
function walkExact(handle: Handle, layer: string, states: string[], from = 0) {
    const top = states.length - 1
    for (let k = top - 1; k >= from; k--) {
        expect(handle.undo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(states[k])
    }
    expect(handle.undo()).toBe(false)
    for (let k = from + 1; k <= top; k++) {
        expect(handle.redo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(states[k])
    }
}

describe("Paint history tiers: memory (#766)", () => {
    afterEach(releaseMade)
    beforeEach(() => magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG }))

    test("entries leave the GPU for encoded memory, smaller than they were", () => {
        // Painted under the shipped budgets, so everything is on the GPU.
        magerie.canvas!.setHistoryBudgets(null)
        const { handle } = paintedCanvas(12)
        const before = tiers()
        expect(before.gpuBytes).toBeGreaterThan(0)
        expect(before.memoryBytes).toBe(0)
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG })
        magerie.canvas!.settleHistory()
        const after = tiers()
        expect(after.gpuBytes).toBe(0)
        expect(after.memoryBytes).toBeGreaterThan(0)
        expect(after.memoryBytes).toBeLessThan(before.gpuBytes / 2)
        expect(after.diskBytes).toBe(0)
        handle.release()
    })

    test("undo and redo through memory are byte for byte", () => {
        const { handle, layer, states } = paintedCanvas(12)
        magerie.canvas!.settleHistory()
        expect(tiers().gpuBytes).toBe(0)
        walkExact(handle, layer, states)
        handle.release()
    })

    test("an undone entry demoted again is still exact on redo", () => {
        const { handle, layer, states } = paintedCanvas(8)
        magerie.canvas!.settleHistory()
        for (let k = 0; k < 5; k++) expect(handle.undo()).toBe(true)
        // The redo entries just made are GPU textures; push them off too.
        expect(tiers().gpuBytes).toBeGreaterThan(0)
        magerie.canvas!.settleHistory()
        expect(tiers().gpuBytes).toBe(0)
        for (let k = 4; k <= 8; k++) {
            expect(handle.redo()).toBe(true)
            expect(readLayer(handle, layer)).toBe(states[k])
        }
        handle.release()
    })
})

describe("Paint history tiers: disk (#766)", () => {
    afterEach(releaseMade)
    beforeEach(() => magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: BIG }))

    test("entries spill to the session file and come back byte for byte", () => {
        const { handle, layer, states } = paintedCanvas(12)
        magerie.canvas!.settleHistory()
        const t = tiers()
        expect(t.gpuBytes).toBe(0)
        expect(t.memoryBytes).toBe(0)
        expect(t.diskBytes).toBeGreaterThan(0)
        expect(t.spillFolder.length).toBeGreaterThan(0)
        const listed = magerie.fs.readDir(t.spillFolder)
        expect(listed.ok).toBe(true)
        walkExact(handle, layer, states)
        handle.release()
    })

    test("seek across spilled entries lands on the same pixels", () => {
        const { handle, layer, states } = paintedCanvas(10)
        magerie.canvas!.settleHistory()
        expect(handle.seekHistory(2)).toBe(true)
        expect(readLayer(handle, layer)).toBe(states[2])
        magerie.canvas!.settleHistory()
        expect(handle.seekHistory(9)).toBe(true)
        expect(readLayer(handle, layer)).toBe(states[9])
        expect(handle.seekHistory(0)).toBe(true)
        expect(readLayer(handle, layer)).toBe(states[0])
        handle.release()
    })

    test("the timelapse preview reads spilled entries without moving them", () => {
        const { handle } = paintedCanvas(8)
        // Reference frames (a canvas-owned scratch texture: never released) while everything is on the GPU.
        magerie.canvas!.setHistoryBudgets(null)
        const want: string[] = []
        for (const k of [0, 3, 6]) {
            const tex = handle.renderHistoryFrame(k)
            expect(tex).toBeTruthy()
            want.push(digestOf(tex))
        }
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: BIG })
        magerie.canvas!.settleHistory()
        const spilled = tiers().diskBytes
        expect(spilled).toBeGreaterThan(0)
        ;[0, 3, 6].forEach((k, i) => {
            const tex = handle.renderHistoryFrame(k)
            expect(tex).toBeTruthy()
            expect(digestOf(tex)).toBe(want[i])
        })
        expect(tiers().diskBytes).toBe(spilled)
        expect(tiers().gpuBytes).toBe(0)
        handle.release()
    })

    test("the spill file is freed when the history goes", () => {
        const before = tiers()
        const { handle } = paintedCanvas(10)
        magerie.canvas!.settleHistory()
        expect(tiers().diskBytes).toBeGreaterThan(before.diskBytes)
        expect(tiers().spillLiveBytes).toBe(before.spillLiveBytes + tiers().diskBytes - before.diskBytes)
        handle.clearHistory()
        expect(tiers().diskBytes).toBe(before.diskBytes)
        expect(tiers().spillLiveBytes).toBe(before.spillLiveBytes)
        handle.release()
    })
})

describe("Paint history tiers: the disk budget (#766)", () => {
    afterEach(releaseMade)
    test("past the disk budget the OLDEST steps drop, and are counted", () => {
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: BIG })
        const { handle, layer, states } = paintedCanvas(12)
        magerie.canvas!.settleHistory()
        const full = tiers().diskBytes
        expect(full).toBeGreaterThan(0)
        expect(handle.historyDroppedForMemory()).toBe(0)
        // Half the spill: the oldest steps go until the rest fits.
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: Math.floor(full / 2) })
        magerie.canvas!.settleHistory()
        expect(tiers().diskBytes).toBeLessThanOrEqual(Math.floor(full / 2))
        const dropped = handle.historyDroppedForMemory()
        expect(dropped).toBeGreaterThan(0)
        expect(handle.historyCursor()).toBe(12 - dropped)
        // What is left is the NEWEST steps, each still exact.
        walkExact(handle, layer, states, dropped)
        handle.release()
    })

    test("one undo step survives a budget of zero", () => {
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: 0 })
        const { handle, layer, states } = paintedCanvas(5)
        magerie.canvas!.settleHistory()
        expect(handle.historyCursor()).toBe(1)
        expect(handle.undo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(states[4])
        handle.release()
    })
})

describe("Paint history tiers: an entry leaves the GPU by a queued copy (#920)", () => {
    afterEach(releaseMade)

    /** A 2048^2 layer with some paint, then one stroke that covers it all:
     *  a 16 MB whole-canvas entry. */
    function wholeCanvasEntry() {
        // Painted under the shipped budgets: the entry stays on the GPU.
        magerie.canvas!.setHistoryBudgets(null)
        const { handle, layer } = paintedCanvas(4, 2048)
        handle.clearHistory()
        const before = readLayer(handle, layer)
        expect(handle.beginStroke(layer, {
            size: 30, opacity: 0.5, flow: 1, spacing: 0.1, blendMode: "normal",
            color: { r: 0.2, g: 0.4, b: 0.9, a: 1 },
        } as CanvasStrokeOpts)).toBe(true)
        handle.dab(1024, 1024, 2048, 1, 0)
        handle.commitStroke()
        const after = readLayer(handle, layer)
        expect(handle.historyByteSize()).toBe(2048 * 2048 * 4)
        return { handle, layer, before, after }
    }

    test("the drain queues its copy, lands it on a later step, and undo is exact", () => {
        const { handle, layer, before, after } = wholeCanvasEntry()
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG })
        magerie.canvas!.historyStatsForTests(true)
        expect(magerie.canvas!.stepHistory()).toBe(true)
        // Queued: still on the GPU until the copy lands.
        expect(tiers().copyingBytes).toBe(2048 * 2048 * 4)
        expect(tiers().gpuBytes).toBe(2048 * 2048 * 4)
        // The copy lands once the GPU is done with it: no frame needed.
        const deadline = Date.now() + 5000
        while (tiers().gpuBytes > 0 && Date.now() < deadline) magerie.canvas!.stepHistory()
        expect(tiers().gpuBytes).toBe(0)
        expect(magerie.canvas!.historyStatsForTests().copies).toBe(1)
        expect(handle.undo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(before)
        expect(handle.redo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(after)
    })

    test("an undo while its copy is on the GPU is exact, and the copy lands for nobody", () => {
        const { handle, layer, before, after } = wholeCanvasEntry()
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG })
        expect(magerie.canvas!.stepHistory()).toBe(true)
        expect(tiers().copyingBytes).toBe(2048 * 2048 * 4)
        expect(handle.undo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(before)
        // The redo entry is a new texture: it takes a copy of its own.
        const deadline = Date.now() + 5000
        while (tiers().gpuBytes > 0 && Date.now() < deadline) magerie.canvas!.stepHistory()
        expect(tiers().gpuBytes).toBe(0)
        expect(handle.redo()).toBe(true)
        expect(readLayer(handle, layer)).toBe(after)
    })

    test("copies wait once 64 MB is on its way to an encode", async () => {
        magerie.canvas!.setHistoryBudgets(null)
        const { handle, layer } = paintedCanvas(1, 2048)
        handle.clearHistory()
        // Six 16 MB whole-canvas entries.
        for (let i = 0; i < 6; i++) {
            expect(handle.beginStroke(layer, {
                size: 30, opacity: 0.3, flow: 1, spacing: 0.1, blendMode: "normal",
                color: { r: i / 6, g: 0.4, b: 0.9, a: 1 },
            } as CanvasStrokeOpts)).toBe(true)
            handle.dab(1024, 1024, 2048, 1, 0)
            handle.commitStroke()
        }
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG })
        // No frames run between steps, so no encode lands: copies start until
        // more than 64 MB is copying or waiting for its encode, then stop.
        let steps = 0
        while (magerie.canvas!.stepHistory() && steps < 200) steps++
        const t = tiers()
        expect(t.gpuBytes - t.copyingBytes).toBeGreaterThan(0)
        expect(t.copyingBytes + t.pendingEncodeBytes).toBeGreaterThan(64 * 1048576)
        expect(t.copyingBytes + t.pendingEncodeBytes).toBeLessThanOrEqual(80 * 1048576)
        // Frames let the lane finish; the drain then moves the rest.
        const deadline = Date.now() + 15000
        while (Date.now() < deadline && tiers().gpuBytes > 0) await new Promise(r => setTimeout(r, 16))
        expect(tiers().gpuBytes).toBe(0)
    })
})

describe("Paint history tiers: one budget for every canvas (#766)", () => {
    afterEach(releaseMade)
    test("the least recently used entries leave the GPU first, whichever canvas holds them", () => {
        const a = paintedCanvas(6)
        const aBytes = tiers().gpuBytes
        const b = paintedCanvas(6)
        const bBytes = tiers().gpuBytes - aBytes
        expect(aBytes).toBeGreaterThan(0)
        expect(bBytes).toBeGreaterThan(0)
        // Room for exactly b's entries: every one of a's (painted first)
        // must leave, and none of b's.
        magerie.canvas!.setHistoryBudgets({ gpu: bBytes, memory: BIG, disk: BIG })
        magerie.canvas!.settleHistory()
        expect(tiers().gpuBytes).toBe(bBytes)
        expect(tiers().memoryBytes).toBeGreaterThan(0)
        a.handle.clearHistory()
        expect(tiers().memoryBytes).toBe(0)
        expect(tiers().gpuBytes).toBe(bBytes)
        a.handle.release()
        b.handle.release()
    })

    test("using an entry makes it the newest again", () => {
        const a = paintedCanvas(1)
        const b = paintedCanvas(1)
        // a's only entry is the oldest until undo + redo use it.
        expect(a.handle.undo()).toBe(true)
        expect(a.handle.redo()).toBe(true)
        const all = tiers().gpuBytes
        magerie.canvas!.setHistoryBudgets({ gpu: all - 1, memory: BIG, disk: BIG })
        magerie.canvas!.settleHistory()
        // One entry moved, and it is b's: clearing b's history empties memory.
        expect(tiers().memoryBytes).toBeGreaterThan(0)
        b.handle.clearHistory()
        expect(tiers().memoryBytes).toBe(0)
        expect(tiers().gpuBytes).toBeGreaterThan(0)
        a.handle.release()
        b.handle.release()
    })
})

describe("Paint history tiers: the app's frame loop (#766)", () => {
    afterEach(releaseMade)
    test("idle frames move entries off the GPU on a worker, and undo stays exact", async () => {
        // Painted under the shipped budgets (on the GPU), then squeezed: only
        // the frame loop's drain can move them now.
        const { handle, layer, states } = paintedCanvas(8)
        expect(tiers().gpuBytes).toBeGreaterThan(0)
        magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: BIG })
        const deadline = Date.now() + 10000
        while (Date.now() < deadline && (tiers().gpuBytes > 0 || tiers().memoryBytes > 0)) {
            await new Promise(r => setTimeout(r, 16))
        }
        expect(tiers().gpuBytes).toBe(0)
        expect(tiers().memoryBytes).toBe(0)
        expect(tiers().diskBytes).toBeGreaterThan(0)
        walkExact(handle, layer, states)
        handle.release()
    })
})
