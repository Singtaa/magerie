// The one-pass history walk (#766 P2-3).
//
// The timelapse bake from undo history rendered every state with
// renderHistoryFrame(k), which replays every entry from the cursor down to
// k: ~depth^2 / 2 restores per bake, and an entry the tiers moved off the
// GPU was decoded and uploaded again on every replay (2048^2: depth 100 baked
// in 1.1 s, depth 300 in 59.9 s). The walk replays the undo stack ONCE, keeps
// a patch per step, and climbs back up. These tests pin:
//   - every walk frame equals renderHistoryFrame of the same state, byte for
//     byte, over a history with tiled, cropped, whole-layer, off-GPU (memory
//     and disk), resize and redo entries and a layer added mid-history;
//   - the walk is read-only: both stacks (every entry's pixels and tier), the
//     cursor and the composite are byte-identical after it;
//   - the contract edges: an earlier target, a history change and End;
//   - the cost is linear in depth (a ratio, not a time).
// The bake itself through the walk is pinned in timelapse-bake-e2e.test.tsx.

import { describe, test, expect, afterEach } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SIZE = 512
const BIG = 2 ** 40

interface Frame { w: number; h: number; data: Uint8Array }

function readTex(tex: string): Frame {
    const rb = magerie.gpu!.readbackTexture(tex)!
    return { w: rb.width, h: rb.height, data: rb.data.slice() }
}

/** Bytes that differ, or -1 when the dims do. */
function frameDiff(a: Frame, b: Frame): number {
    if (a.w !== b.w || a.h !== b.h || a.data.length !== b.data.length) return -1
    let n = 0
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) n++
    return n
}

const line = (x0: number, y0: number, x1: number, y1: number, n = 30): [number, number][] =>
    Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n])

/** Stroke i (the tiers suite's mix): a different colour, opacity and path
 *  each time, some semi-transparent, some wet edged, the long diagonals
 *  tiled entries. */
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

/** One dab over the whole layer: a whole-layer (uncropped) entry. */
function wash(handle: Handle, layer: string) {
    expect(handle.beginStroke(layer, {
        size: 30, opacity: 0.4, flow: 1, spacing: 0.1, blendMode: "normal",
        color: { r: 0.2, g: 0.4, b: 0.9, a: 1 },
    } as CanvasStrokeOpts)).toBe(true)
    handle.dab(SIZE / 2, SIZE / 2, SIZE, 1, 0)
    handle.commitStroke()
}

/** Resize every layer to w x h: one undoable resize entry. */
function resizeAll(handle: Handle, layers: string[], w: number, h: number) {
    const pairs: string[] = []
    const temps: string[] = []
    for (const l of layers) {
        const t = magerie.gpu!.resizeTexture(handle.layerTextureId(l), w, h)
        pairs.push(l, t)
        temps.push(t)
    }
    expect(handle.resizeCanvas(w, h, pairs)).toBe(true)
    for (const t of temps) magerie.gpu!.releaseTexture(t)
}

function tiers() {
    const t = magerie.canvas!.historyTiers()
    expect(t).not.toBe(null)
    return t!
}

const made: Handle[] = []
const cleanup = () => {
    while (made.length) made.pop()!.release()
    magerie.canvas!.setHistoryBudgets(null)
}

/** Twelve states: on layer A a tiled stroke, a wet-edged one, a whole-layer
 *  wash and another stroke, all moved to the disk tier; layer B added, two
 *  strokes on it; a resize of both; five more strokes across both. Then four
 *  undos, everything off the GPU into memory, two redos (back on the GPU)
 *  and one undo: the undo stack holds disk, memory, resize and GPU entries,
 *  the redo stack a GPU entry and two in memory. Cursor 9 of 12. */
function mixedHistory(): Handle {
    magerie.canvas!.setHistoryBudgets(null)
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    made.push(handle)
    const a = handle.addLayer()
    handle.clearHistory()
    paint(handle, a, 0)
    paint(handle, a, 1)
    wash(handle, a)
    paint(handle, a, 2)
    magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: BIG })
    magerie.canvas!.settleHistory()
    magerie.canvas!.setHistoryBudgets(null)
    const b = handle.addLayer({ opacity: 0.8, blendMode: "multiply" })
    paint(handle, b, 3)
    paint(handle, b, 4)
    resizeAll(handle, [a, b], 448, 384)
    paint(handle, a, 5)
    paint(handle, b, 6)
    paint(handle, a, 7)
    paint(handle, b, 8)
    paint(handle, a, 9)
    expect(handle.historySize()).toBe(12)
    for (let k = 0; k < 4; k++) expect(handle.undo()).toBe(true)
    magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG })
    magerie.canvas!.settleHistory()
    magerie.canvas!.setHistoryBudgets(null)
    expect(handle.redo()).toBe(true)
    expect(handle.redo()).toBe(true)
    expect(handle.undo()).toBe(true)
    expect(handle.historyCursor()).toBe(9)
    expect(handle.historySize()).toBe(12)
    // Liveness: every tier is in play.
    const t = tiers()
    expect(t.gpuBytes).toBeGreaterThan(0)
    expect(t.memoryBytes).toBeGreaterThan(0)
    expect(t.diskBytes).toBeGreaterThan(0)
    return handle
}

describe("History walk: the same frames as renderHistoryFrame (#766 P2-3)", () => {
    afterEach(cleanup)

    test("every state, byte for byte, across tiles, tiers, a resize, a new layer and redo", () => {
        const handle = mixedHistory()
        const n = handle.historySize()
        const want: Frame[] = []
        for (let t = 0; t <= n; t++) {
            const tex = handle.renderHistoryFrame(t)
            expect(tex).toBeTruthy()
            want.push(readTex(tex))
        }
        // Liveness: the resize sits between states 6 and 7.
        expect(want[6].w).toBe(SIZE)
        expect(want[7].w).toBe(448)
        expect(want[7].h).toBe(384)
        expect(want[n].w).toBe(448)

        expect(handle.beginHistoryWalk()).toBe(true)
        for (let t = 0; t <= n; t++) {
            const tex = handle.historyWalkFrame(t)
            expect(tex).toBeTruthy()
            expect(frameDiff(readTex(tex), want[t])).toBe(0)
        }
        handle.endHistoryWalk()
    })

    test("held and skipped states: the bake's sampling", () => {
        const handle = mixedHistory()
        const targets = [0, 0, 2, 5, 5, 6, 8, 9, 11, 12, 12]
        const want = targets.map(t => readTex(handle.renderHistoryFrame(t)))
        expect(handle.beginHistoryWalk()).toBe(true)
        targets.forEach((t, i) => {
            const tex = handle.historyWalkFrame(t)
            expect(tex).toBeTruthy()
            expect(frameDiff(readTex(tex), want[i])).toBe(0)
        })
        handle.endHistoryWalk()
    })

    test("past the walk's 64 MB GPU patch cap: the rest go encoded, same frames", () => {
        // Six whole-layer washes at 2048^2 are 96 MB of GPU-tier entries, so
        // the walk's backward pass (newest first) keeps the first 64 MB of
        // patches on the GPU and encodes the rest: the oldest steps, which
        // a climb spends first.
        const S = 2048
        magerie.canvas!.setHistoryBudgets(null)
        const handle = magerie.canvas!.create(S, S)!
        made.push(handle)
        const layer = handle.addLayer()
        handle.clearHistory()
        for (let i = 0; i < 6; i++) {
            expect(handle.beginStroke(layer, {
                size: 30, opacity: 0.3, flow: 1, spacing: 0.1, blendMode: "normal",
                color: { r: i / 6, g: 0.5, b: 1 - i / 6, a: 1 },
            } as CanvasStrokeOpts)).toBe(true)
            handle.dab(S / 2, S / 2, S, 1, 0)
            handle.commitStroke()
        }
        const n = handle.historySize()
        expect(n).toBe(6)
        // Liveness: the GPU tier holds more than the cap.
        expect(tiers().gpuBytes).toBeGreaterThan(64 * 1024 * 1024)
        const targets = [0, 1, 2, n]
        const want = targets.map(t => readTex(handle.renderHistoryFrame(t)))
        expect(handle.beginHistoryWalk()).toBe(true)
        targets.forEach((t, i) => {
            const got = readTex(handle.historyWalkFrame(t))
            expect(got.w).toBe(want[i].w)
            const g = new Uint32Array(got.data.buffer, got.data.byteOffset, got.data.length >> 2)
            const w = new Uint32Array(want[i].data.buffer, want[i].data.byteOffset, want[i].data.length >> 2)
            let diff = 0
            for (let j = 0; j < w.length; j++) if (g[j] !== w[j]) diff++
            expect(diff).toBe(0)
        })
        // Liveness: the states differ, so equal frames are not vacuous.
        const mid = ((S / 2) * S + S / 2) * 4 + 3
        expect(want[0].data[mid]).not.toBe(want[1].data[mid])
        handle.endHistoryWalk()
    })
})

describe("History walk: read-only (#766 P2-3)", () => {
    afterEach(cleanup)

    test("both stacks, every entry's pixels and tier, the cursor and the composite are unchanged", () => {
        const handle = mixedHistory()
        const before = {
            size: handle.historySize(),
            cursor: handle.historyCursor(),
            bytes: handle.historyByteSize(),
            fingerprint: handle.historyFingerprintForTests(),
            composite: readTex(handle.compositeTextureId()),
            tiers: tiers(),
        }
        expect(before.fingerprint.length).toBe(16)

        expect(handle.beginHistoryWalk()).toBe(true)
        let frames = 0
        for (let t = 0; t <= before.size; t++) if (handle.historyWalkFrame(t)) frames++
        expect(frames).toBe(before.size + 1)
        handle.endHistoryWalk()

        expect(handle.historySize()).toBe(before.size)
        expect(handle.historyCursor()).toBe(before.cursor)
        expect(handle.historyByteSize()).toBe(before.bytes)
        expect(handle.historyFingerprintForTests()).toBe(before.fingerprint)
        expect(frameDiff(readTex(handle.compositeTextureId()), before.composite)).toBe(0)
        const after = tiers()
        expect(after.gpuBytes).toBe(before.tiers.gpuBytes)
        expect(after.memoryBytes).toBe(before.tiers.memoryBytes)
        expect(after.diskBytes).toBe(before.tiers.diskBytes)
        // And the live history still works: undo / redo land where they did.
        expect(handle.undo()).toBe(true)
        expect(handle.redo()).toBe(true)
    })

    test("the fingerprint hashes content, not texture ids, and sees a change", () => {
        const handle = mixedHistory()
        const before = handle.historyFingerprintForTests()
        expect(handle.historyFingerprintForTests()).toBe(before)
        // Undo + redo of the top entry (on the GPU) rebuilds it as new
        // textures holding the same pixels: the same fingerprint.
        expect(handle.undo()).toBe(true)
        expect(handle.historyFingerprintForTests()).not.toBe(before)
        expect(handle.redo()).toBe(true)
        expect(handle.historyFingerprintForTests()).toBe(before)
        // A new stroke clears the redo stack: a different history.
        paint(handle, handle.listLayers()[0], 10)
        expect(handle.historyFingerprintForTests()).not.toBe(before)
    })
})

describe("History walk: the contract's edges (#766 P2-3)", () => {
    afterEach(cleanup)

    test("an earlier target, a history change and End all return empty", () => {
        const handle = mixedHistory()
        // No walk open yet.
        expect(handle.historyWalkFrame(0)).toBe("")
        expect(handle.beginHistoryWalk()).toBe(true)
        expect(handle.historyWalkFrame(4)).toBeTruthy()
        // States only climb.
        expect(handle.historyWalkFrame(3)).toBe("")
        // ...and the walk survives the refusal.
        expect(handle.historyWalkFrame(5)).toBeTruthy()
        // Out of range.
        expect(handle.historyWalkFrame(13)).toBe("")
        handle.endHistoryWalk()
        expect(handle.historyWalkFrame(6)).toBe("")

        // A history mutation ends the walk: undo, then even a later target is empty.
        expect(handle.beginHistoryWalk()).toBe(true)
        expect(handle.historyWalkFrame(2)).toBeTruthy()
        expect(handle.undo()).toBe(true)
        expect(handle.historyWalkFrame(3)).toBe("")
        expect(handle.redo()).toBe(true)
        expect(handle.historyWalkFrame(3)).toBe("")

        // A stroke in flight: Begin refuses, a frame is empty.
        const layer = handle.listLayers()[0]
        expect(handle.beginHistoryWalk()).toBe(true)
        expect(handle.historyWalkFrame(1)).toBeTruthy()
        expect(handle.beginStroke(layer, { size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
                                           color: { r: 1, g: 0, b: 0, a: 1 } } as CanvasStrokeOpts)).toBe(true)
        handle.dab(40, 40, 8, 1, 0)
        expect(handle.historyWalkFrame(2)).toBe("")
        expect(handle.beginHistoryWalk()).toBe(false)
        handle.cancelStroke()
        // renderHistoryFrame still serves every state (the bake's fallback).
        expect(handle.renderHistoryFrame(2)).toBeTruthy()
    })

    test("an empty history walks its one state, the live canvas", () => {
        const handle = magerie.canvas!.create(64, 64)!
        made.push(handle)
        handle.addLayer()
        handle.clearHistory()
        expect(handle.beginHistoryWalk()).toBe(true)
        const tex = handle.historyWalkFrame(0)
        expect(tex).toBeTruthy()
        expect(frameDiff(readTex(tex), readTex(handle.renderHistoryFrame(0)))).toBe(0)
        expect(handle.historyWalkFrame(1)).toBe("")
        handle.endHistoryWalk()
    })
})

describe("History walk: linear in depth (#766 P2-3)", () => {
    afterEach(cleanup)

    /** A short stroke somewhere new: a small cropped entry. */
    function dot(handle: Handle, layer: string, i: number) {
        expect(handle.beginStroke(layer, {
            size: 20, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
            color: { r: (i * 37 % 255) / 255, g: (i * 91 % 255) / 255, b: (i * 53 % 255) / 255, a: 1 },
        } as CanvasStrokeOpts)).toBe(true)
        const x = 16 + (i * 37) % 224, y = 16 + (i * 53) % 224
        handle.dab(x, y, 10, 1, 0)
        handle.dab(x + 8, y + 4, 10, 1, 0)
        handle.commitStroke()
    }

    /** Every state of the history, in order; the best of two runs (ms).
     *  RED check: render each state with renderHistoryFrame instead (no
     *  begin / end): that path is quadratic and the ratio below fails. */
    function walkAll(handle: Handle): number {
        const n = handle.historySize()
        let best = Infinity
        for (let rep = 0; rep < 2; rep++) {
            const t0 = Date.now()
            expect(handle.beginHistoryWalk()).toBe(true)
            let frames = 0
            for (let t = 0; t <= n; t++) if (handle.historyWalkFrame(t)) frames++
            handle.endHistoryWalk()
            best = Math.min(best, Date.now() - t0)
            // Liveness: the walk served every state.
            expect(frames).toBe(n + 1)
        }
        return best
    }

    test("depth 300 costs about 3x depth 100, not 9x (entries off the GPU)", () => {
        // Painted under the shipped budgets, then moved to memory: every
        // entry decodes on use, the case that made the per-state bake
        // quadratic in decodes.
        magerie.canvas!.setHistoryBudgets(null)
        const handle = magerie.canvas!.create(256, 256)!
        made.push(handle)
        const layer = handle.addLayer()
        handle.clearHistory()
        const settle = () => {
            magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: BIG, disk: BIG })
            magerie.canvas!.settleHistory()
            magerie.canvas!.setHistoryBudgets(null)
        }
        for (let i = 0; i < 100; i++) dot(handle, layer, i)
        settle()
        expect(tiers().memoryBytes).toBeGreaterThan(0)
        const t100 = walkAll(handle)
        for (let i = 100; i < 300; i++) dot(handle, layer, i)
        settle()
        expect(handle.historySize()).toBe(300)
        const t300 = walkAll(handle)
        // Linear is 3x. The per-state path replays (n - k) entries for
        // state k, ~9x by count (54x measured at 2048^2, where the decodes
        // dominate). A 1 ms floor keeps a too-fast t100 from dividing by 0.
        expect(t300 / Math.max(1, t100)).toBeLessThan(6)
    })
})
