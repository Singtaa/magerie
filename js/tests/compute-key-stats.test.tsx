// gpu.computeKeyStats (#503) — exactness pin for the per-key GPU reduction.
//
// The floodFillTo* executors replaced their full-canvas readback + CPU scan
// with this op, so its stats must be EXACT (integer atomics, u64 sums) and
// identical across platforms. The fixture uses alpha in {0, 255} only: that
// is the ID-map contract (FloodFill writes opaque keys), and semi-alpha
// would round-trip differently through Windows' premultiplied storage.

import { describe, describeIf, test, expect } from "./framework"

const isGPUAvailable = () => !!magerie.gpu

function gpu(): NonNullable<typeof magerie.gpu> {
    if (!magerie.gpu) throw new Error("gpu unavailable")
    return magerie.gpu
}

describeIf(isGPUAvailable(), "gpu.computeKeyStats (#503)", () => {
    test("binding exists when the GPU does", () => {
        // A missing binding must fail loudly, not soft-skip — the executors'
        // fallback would silently hide a broken registration forever.
        expect(typeof gpu().computeKeyStats).toBe("function")
    })

    test("exact per-key stats on a synthetic ID map", () => {
        const W = 8, H = 4
        const rgba = new Uint8Array(W * H * 4) // all alpha-0 (ignored)
        const put = (x: number, y: number, r: number, g: number, b: number) => {
            const i = (y * W + x) * 4
            rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255
        }
        // Key A = 0xFF0000: scattered pixels (0,0), (3,1), (7,3).
        put(0, 0, 255, 0, 0)
        put(3, 1, 255, 0, 0)
        put(7, 3, 255, 0, 0)
        // Key B = 0x0080FF: 2x2 block at (4,2)-(5,3).
        put(4, 2, 0, 128, 255)
        put(5, 2, 0, 128, 255)
        put(4, 3, 0, 128, 255)
        put(5, 3, 0, 128, 255)

        const texId = gpu().createTextureFromRGBA(rgba, W, H)
        expect(texId.length > 0).toBe(true)

        const stats = gpu().computeKeyStats(texId)
        gpu().releaseTexture(texId)
        expect(stats !== null).toBe(true)
        if (!stats) return

        // Entry order is unspecified (atomic slot claims) — index by key.
        const byKey = new Map<number, { count: number; sumX: number; sumY: number; minX: number; minY: number; maxX: number; maxY: number }>()
        for (let i = 0; i < stats.keys.length; i++) {
            byKey.set(stats.keys[i], {
                count: stats.counts[i], sumX: stats.sumX[i], sumY: stats.sumY[i],
                minX: stats.minX[i], minY: stats.minY[i], maxX: stats.maxX[i], maxY: stats.maxY[i],
            })
        }
        expect(byKey.size).toBe(2)

        const a = byKey.get(0xFF0000)
        expect(a !== undefined).toBe(true)
        expect(a?.count).toBe(3)
        expect(a?.sumX).toBe(0 + 3 + 7)
        expect(a?.sumY).toBe(0 + 1 + 3)
        expect(a?.minX).toBe(0)
        expect(a?.minY).toBe(0)
        expect(a?.maxX).toBe(7)
        expect(a?.maxY).toBe(3)

        const b = byKey.get(0x0080FF)
        expect(b !== undefined).toBe(true)
        expect(b?.count).toBe(4)
        expect(b?.sumX).toBe(4 + 5 + 4 + 5)
        expect(b?.sumY).toBe(2 + 2 + 3 + 3)
        expect(b?.minX).toBe(4)
        expect(b?.minY).toBe(2)
        expect(b?.maxX).toBe(5)
        expect(b?.maxY).toBe(3)
    })

    test("single-key full coverage: count equals area, centroid is the center", () => {
        // 32x32 all one key — exercises the accumulate path under real
        // contention (1024 threads hammering one slot's atomics).
        const W = 32, H = 32
        const rgba = new Uint8Array(W * H * 4)
        for (let i = 0; i < W * H; i++) {
            rgba[i * 4] = 10; rgba[i * 4 + 1] = 20; rgba[i * 4 + 2] = 30; rgba[i * 4 + 3] = 255
        }
        const texId = gpu().createTextureFromRGBA(rgba, W, H)
        const stats = gpu().computeKeyStats(texId)
        gpu().releaseTexture(texId)
        expect(stats !== null).toBe(true)
        if (!stats) return
        expect(stats.keys.length).toBe(1)
        expect(stats.keys[0]).toBe((10 << 16) | (20 << 8) | 30)
        expect(stats.counts[0]).toBe(W * H)
        // sum of 0..31 per row/col = 496; x 32 rows = 15872.
        expect(stats.sumX[0]).toBe(15872)
        expect(stats.sumY[0]).toBe(15872)
        expect(stats.minX[0]).toBe(0)
        expect(stats.maxX[0]).toBe(31)
    })
})
