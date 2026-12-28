// P1a: crop undo snapshots to the stroke bbox (brush-engine audit
// 2026-06-29, `undo-full-canvas-snapshot`, the only CRITICAL finding).
//
// BeginStroke takes a full-layer CopyTexture; CommitStroke pushed that
// WHOLE-canvas snapshot into the undo stack, so each entry costs W*H*4
// regardless of how small the stroke was. On a 4096^2 canvas the 512MB
// byte cap of the time collapsed undo depth to ~8 levels.
//
// The fix crops a plain stroke's snapshot to its painted bbox (the bounds
// are already computed + stored, just unused for the snapshot). These
// tests pin BOTH halves of the contract:
//   1. Correctness: undo/redo/seekHistory restore byte-identical pixels,
//      including OUTSIDE the bbox (untouched) and in OVERLAP regions
//      (exact replace, not source-over).
//   2. The win: small strokes on a large canvas cost what they touched,
//      so a deep undo stack is cheap.
// Since #766 every stroke crops, wet / edge / retouch modes included
// (paint-history-crop.test.tsx), and the history budget is shared and
// tiered (paint-history-tiers.test.tsx).

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts, CanvasBlendMode } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

function opts(over: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts {
    return {
        size: 16, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
        blendMode: "normal" as CanvasBlendMode,
        color: { r: 1, g: 0, b: 0, a: 1 },
        ...over,
    }
}

// Full-layer RGBA8 snapshot, copied out of the readback buffer so later
// reads can't alias it.
function readAll(handle: Handle, layer: string): Uint8Array {
    const t = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
    return Uint8Array.from(t.data)
}

// Returns the first differing byte index, or -1 if identical. Reported so
// a failure points at the exact pixel (idx/4) and channel (idx%4).
function firstDiff(a: Uint8Array, b: Uint8Array): number {
    if (a.length !== b.length) return 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i
    return -1
}

function expectIdentical(actual: Uint8Array, expected: Uint8Array, msg: string): void {
    const d = firstDiff(actual, expected)
    if (d !== -1) {
        const px = Math.floor(d / 4), ch = d % 4
        throw new Error(`${msg}: pixels differ at byte ${d} (pixel ${px}, channel ${ch}): ` +
            `got ${actual[d]} want ${expected[d]}`)
    }
    expect(d).toBe(-1)
}

function paintDab(handle: Handle, layer: string, x: number, y: number, r: number,
                  over: Partial<CanvasStrokeOpts> = {}): void {
    handle.beginStroke(layer, opts(over))
    handle.dab(x, y, r, 1, 0)
    handle.commitStroke()
}

describe("Canvas undo bounds-crop (P1a, brush audit)", () => {
    test("disjoint strokes: undo/redo restore byte-identical pixels (incl. untouched regions)", () => {
        if (!magerie.canvas || !magerie.gpu) throw new Error("canvas/gpu not bound")
        const c = magerie.canvas.create(64, 64)!
        try {
            const layer = c.addLayer()
            const s0 = readAll(c, layer)               // transparent
            paintDab(c, layer, 14, 14, 8)
            const s1 = readAll(c, layer)               // dab in top-left bbox
            paintDab(c, layer, 50, 50, 8, { color: { r: 0, g: 1, b: 0, a: 1 } })
            const s2 = readAll(c, layer)               // + dab in bottom-right bbox

            // Undo B: the bottom-right bbox reverts AND the top-left dab is
            // left exactly as stroke A committed it. A full-array compare
            // catches any pixel touched outside B's bbox.
            expect(c.undo()).toBe(true)
            expectIdentical(readAll(c, layer), s1, "after undo B")
            expect(c.undo()).toBe(true)
            expectIdentical(readAll(c, layer), s0, "after undo A")

            // Redo replays each stroke's bbox exactly.
            expect(c.redo()).toBe(true)
            expectIdentical(readAll(c, layer), s1, "after redo A")
            expect(c.redo()).toBe(true)
            expectIdentical(readAll(c, layer), s2, "after redo B")
        } finally { c.release() }
    })

    test("overlapping strokes: undo uses exact replace, not source-over", () => {
        if (!magerie.canvas || !magerie.gpu) throw new Error("canvas/gpu not bound")
        const c = magerie.canvas.create(64, 64)!
        try {
            const layer = c.addLayer()
            // Semi-transparent strokes whose bboxes overlap. If the restore
            // composited the snapshot OVER the post-stroke pixels (instead of
            // replacing the region), the overlap would not be byte-identical.
            paintDab(c, layer, 30, 30, 12, { color: { r: 1, g: 0, b: 0, a: 0.6 }, opacity: 0.7 })
            const sA = readAll(c, layer)
            paintDab(c, layer, 36, 36, 12, { color: { r: 0, g: 0, b: 1, a: 0.6 }, opacity: 0.7 })
            const sB = readAll(c, layer)

            expect(c.undo()).toBe(true)
            expectIdentical(readAll(c, layer), sA, "overlap undo")
            expect(c.redo()).toBe(true)
            expectIdentical(readAll(c, layer), sB, "overlap redo")
        } finally { c.release() }
    })

    test("seekHistory scrub across cropped entries is byte-identical at every stop", () => {
        if (!magerie.canvas || !magerie.gpu) throw new Error("canvas/gpu not bound")
        const c = magerie.canvas.create(96, 96)!
        try {
            const layer = c.addLayer()
            const states: Uint8Array[] = [readAll(c, layer)]
            const spots = [[16, 16], [48, 16], [80, 80], [16, 80]]
            for (let i = 0; i < spots.length; i++) {
                paintDab(c, layer, spots[i][0], spots[i][1], 7,
                    { color: { r: (i & 1), g: ((i >> 1) & 1), b: 1, a: 1 } })
                states.push(readAll(c, layer))
            }
            // states[k] = canvas after k strokes (cursor k). Jump around and
            // verify each landing is byte-identical to the serial-Undo result.
            for (const target of [0, 4, 1, 3, 2, 0, 4]) {
                expect(c.seekHistory(target)).toBe(true)
                expect(c.historyCursor()).toBe(target)
                expectIdentical(readAll(c, layer), states[target], `seek to ${target}`)
            }
        } finally { c.release() }
    })

    test("spreading stroke (wetBlur) falls back to full snapshot and still undoes byte-identical", () => {
        if (!magerie.canvas || !magerie.gpu) throw new Error("canvas/gpu not bound")
        const c = magerie.canvas.create(64, 64)!
        try {
            const layer = c.addLayer()
            // Lay down an opaque base so wetBlur has something to smear.
            paintDab(c, layer, 32, 32, 28, { color: { r: 1, g: 1, b: 0, a: 1 } })
            const base = readAll(c, layer)
            // wetBlur blurs the WHOLE layer beneath the stroke at commit, so it
            // touches pixels well outside the dab bbox -> must NOT crop.
            paintDab(c, layer, 30, 30, 10, { color: { r: 0, g: 0, b: 1, a: 1 }, wetBlur: 0.5 })
            expect(c.undo()).toBe(true)
            expectIdentical(readAll(c, layer), base, "wetBlur undo")
        } finally { c.release() }
    })

    test("large canvas + small strokes: cropping keeps a deep undo stack", () => {
        if (!magerie.canvas || !magerie.gpu) throw new Error("canvas/gpu not bound")
        // 2048^2: a full-canvas snapshot is 16MB, so the 512MB byte cap used
        // to trim to ~32 entries even for tiny dabs. Cropped to a ~20px bbox
        // each entry is a few KB, so all 60 strokes stay in history.
        const c = magerie.canvas.create(2048, 2048)!
        try {
            const layer = c.addLayer()
            for (let i = 0; i < 60; i++) {
                paintDab(c, layer, 10 + (i % 40) * 3, 10 + (i % 40) * 3, 6)
            }
            // Pre-fix this was ~32 (byte cap). Cropped: count cap (100) is the
            // only limit, so all 60 survive.
            expect(c.historySize()).toBe(60)
        } finally { c.release() }
    })

    test("a full-canvas-spanning stroke costs the whole canvas (the cost is area-driven)", () => {
        if (!magerie.canvas || !magerie.gpu) throw new Error("canvas/gpu not bound")
        // One dab whose radius covers every tile keeps a ~16MB entry at
        // 2048^2 (two corner dabs no longer do: since #766 they keep just
        // their two tiles).
        const c = magerie.canvas.create(2048, 2048)!
        try {
            const layer = c.addLayer()
            c.clearHistory()
            c.beginStroke(layer, opts({ size: 200 }))
            c.dab(1024, 1024, 1500, 1, 0)   // covers every tile
            c.commitStroke()
            expect(c.historySize()).toBe(1)
            expect(c.historyByteSize()).toBeGreaterThan(0.9 * 2048 * 2048 * 4)
        } finally { c.release() }
    })
})
