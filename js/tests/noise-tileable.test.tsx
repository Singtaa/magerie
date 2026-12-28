// Tileable noise - the Noise node's `tile` param.
//
// The claim: with `tile` on, the output repeats EXACTLY under a whole-period
// shift, for every base, at a non-integer scale, a non-integer lacunarity,
// and with domain warp - because every octave's lattice wraps and its
// frequency snaps to whole cells (see `tilePeriod` / `wrapCell` in the
// kernel). The byte baselines in kernel-parity pin the exact pixels; this
// file measures the PROPERTY on the real GPU output and on the CPU twin, and
// separately proves the untiled path is untouched.
//
// Motivation: brush grains. The native grain sampler wraps with `fract`
// (MetalRenderer.mm generateStamp), so a noise grain that does not tile shows
// a seam every repeat across the canvas.

import { describe, test, expect, describeIf } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { shapedNoise2D, tilePeriod, wrapInt } from "../src/pipeline-core"
import { noiseNode } from "../src/nodes"

const PERLIN = 0
const SIMPLEX = 1
const VORONOI = 2
const WHITE = 3

interface Shaping { lacunarity?: number; warp?: number; fractal?: number; tile?: boolean }

/** Read one noise texture back as a luminance array (the kernel writes grey). */
function grey(
    w: number, h: number, noiseType: number, scale: number, seed: number,
    octaves: number, offsetX: number, offsetY: number, voronoiMode: number,
    shaping?: Shaping,
): number[] {
    const gpu = createGPUContext()!
    const tex = gpu.createNoiseTexture(
        w, h, noiseType, scale, seed, octaves, 0.5, offsetX, offsetY, scale, voronoiMode, shaping,
    )
    if (!tex) throw new Error("createNoiseTexture failed")
    const rb = magerie.gpu!.readbackTexture(tex)
    gpu.releaseTexture(tex)
    if (!rb) throw new Error("readback failed")
    const bytes = new Uint8Array(rb.data)
    const out: number[] = []
    for (let i = 0; i < bytes.length; i += 4) out.push(bytes[i])
    return out
}

function maxAbsDiff(a: number[], b: number[]): number {
    let worst = 0
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
    return worst
}

function countDiffering(a: number[], b: number[], atLeast: number): number {
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) >= atLeast) n++
    return n
}

/** Mean |difference| between two rows of a W-wide image. */
function rowDiff(v: number[], w: number, r0: number, r1: number): number {
    let total = 0
    for (let x = 0; x < w; x++) total += Math.abs(v[r0 * w + x] - v[r1 * w + x])
    return total / w
}

/** Mean |difference| between two columns of a W-wide image. */
function colDiff(v: number[], w: number, h: number, c0: number, c1: number): number {
    let total = 0
    for (let y = 0; y < h; y++) total += Math.abs(v[y * w + c0] - v[y * w + c1])
    return total / h
}

// The period maths, independent of any device.

describe("noise tileable - period snapping", () => {
    test("tilePeriod snaps each axis to whole cells and never drops below one", () => {
        expect(tilePeriod(6.3, 6.3, 1)).toEqual([6, 6])
        expect(tilePeriod(6.3, 6.3, 2)).toEqual([13, 13])
        expect(tilePeriod(6, 3, 2.3)).toEqual([14, 7])
        // Sub-cell scales still tile - one cell across the whole output.
        expect(tilePeriod(0.2, 0.2, 1)).toEqual([1, 1])
        expect(tilePeriod(0.2, 0.2, 0.5)).toEqual([1, 1])
    })

    test("wrapInt folds negative and out-of-range ids into [0, period)", () => {
        expect(wrapInt(7, 6)).toBe(1)
        expect(wrapInt(6, 6)).toBe(0)
        expect(wrapInt(-1, 6)).toBe(5)
        expect(wrapInt(-13, 6)).toBe(5)
        // Period 0 = untiled: the id passes through untouched.
        expect(wrapInt(-13, 0)).toBe(-13)
    })
})

describe("noise tileable - CPU twin", () => {
    // Sample coordinates are in noise units (uv * scale), so one period is
    // exactly `scale` along each axis.
    const scaleX = 6.3
    const scaleY = 4.7
    const tile = { scaleX, scaleY }

    test("every base repeats exactly under a one-period shift", () => {
        for (const type of ["perlin", "simplex", "voronoi", "white"] as const) {
            for (const voronoiMode of ["f1", "f2", "f2-f1", "cell"] as const) {
                if (type !== "voronoi" && voronoiMode !== "f1") continue
                for (let i = 0; i < 30; i++) {
                    const x = (i * 0.37) % 1 * scaleX
                    const y = (i * 0.61) % 1 * scaleY
                    const opts = { octaves: 4, lacunarity: 2.3, warp: 0.5, voronoiMode, tile }
                    const here = shapedNoise2D(type, x, y, 42, opts)
                    const shiftedX = shapedNoise2D(type, x + scaleX, y, 42, opts)
                    const shiftedY = shapedNoise2D(type, x, y + scaleY, 42, opts)
                    const shiftedBack = shapedNoise2D(type, x - scaleX, y - 2 * scaleY, 42, opts)
                    expect(Math.abs(here - shiftedX)).toBeLessThan(1e-6)
                    expect(Math.abs(here - shiftedY)).toBeLessThan(1e-6)
                    expect(Math.abs(here - shiftedBack)).toBeLessThan(1e-6)
                }
            }
        }
    })

    test("untiled noise does NOT repeat under the same shift (the check has teeth)", () => {
        let moved = 0
        for (let i = 0; i < 30; i++) {
            const x = (i * 0.37) % 1 * scaleX
            const y = (i * 0.61) % 1 * scaleY
            const opts = { octaves: 4, lacunarity: 2.3 }
            const here = shapedNoise2D("perlin", x, y, 42, opts)
            const shifted = shapedNoise2D("perlin", x + scaleX, y, 42, opts)
            if (Math.abs(here - shifted) > 1e-3) moved++
        }
        expect(moved).toBeGreaterThan(20)
    })

    test("a single octave tiles too, and stays inside 0..1", () => {
        for (const type of ["perlin", "simplex", "voronoi", "white"] as const) {
            for (let i = 0; i < 20; i++) {
                const x = (i * 0.37) % 1 * scaleX
                const y = (i * 0.61) % 1 * scaleY
                const here = shapedNoise2D(type, x, y, 7, { octaves: 1, tile })
                const shifted = shapedNoise2D(type, x + scaleX, y + scaleY, 7, { octaves: 1, tile })
                expect(Math.abs(here - shifted)).toBeLessThan(1e-6)
                expect(here).toBeGreaterThanOrEqual(0)
                expect(here).toBeLessThanOrEqual(1)
            }
        }
    })

    test("with tile omitted the twin is untouched - same value as before the option existed", () => {
        // Pin the untiled path against itself with an explicit undefined so a
        // refactor cannot quietly route everything through the snap.
        for (let i = 0; i < 10; i++) {
            const x = i * 0.83
            const y = i * 1.21
            expect(shapedNoise2D("perlin", x, y, 3, { octaves: 3 }))
                .toBe(shapedNoise2D("perlin", x, y, 3, { octaves: 3, tile: undefined }))
        }
    })
})

// The node surface.

describe("noise node - tile parameter", () => {
    test("defaults off, so every new node renders the untiled kernel", () => {
        expect(noiseNode.getDefaultParams().tile).toBe(false)
    })

    test("is a checkbox visible for every base", () => {
        const p = noiseNode.parameters!.tile as { type: string; visibleWhen?: unknown; group?: string }
        expect(p.type).toBe("checkbox")
        expect(p.visibleWhen).toBe(undefined)
        // Ungrouped: tiling is a primary authoring decision (brush grains,
        // material swatches), not a detail to hunt for in a folded section.
        expect(p.group).toBe(undefined)
    })
})

// The real kernel.

describeIf(isGPUAvailable(), "noise tileable - GPU kernel behaviour", () => {
    const W = 64
    const H = 48
    // Deliberately awkward inputs: a non-integer scale, a non-integer
    // lacunarity, and a warp. Each one breaks a naive "wrap the hash" tiler.
    const SCALE = 6.3
    const shaped: Shaping = { lacunarity: 2.3, warp: 0.5, tile: true }

    test("a one-period offset reproduces the image for every base", () => {
        // offsetX / offsetY are in uv units, so 1.0 is exactly one texture.
        // The tiled kernel is periodic in uv with period 1 on both axes.
        const failures: string[] = []
        for (const [base, mode] of [[PERLIN, 0], [SIMPLEX, 0], [VORONOI, 0], [VORONOI, 2], [VORONOI, 3], [WHITE, 0]]) {
            const octaves = base === WHITE ? 1 : 4
            const here = grey(W, H, base, SCALE, 42, octaves, 0, 0, mode, shaped)
            const shiftedX = grey(W, H, base, SCALE, 42, octaves, 1, 0, mode, shaped)
            const shiftedXY = grey(W, H, base, SCALE, 42, octaves, 2, -1, mode, shaped)
            // ±1 absorbs float drift in `(uv + 1) * period` vs `uv * period`.
            // Voronoi Cell is piecewise-CONSTANT, so the same drift can flip
            // which cell point is nearest for a pixel sitting exactly on a
            // facet boundary - a full facet-value jump at a few isolated
            // pixels, not a seam. Measured: 2-5 px of 3072. Allow well under
            // 1%, and only for that mode; the continuous bases stay exact.
            const facetFlips = base === VORONOI && mode === 3
            const dx = maxAbsDiff(here, shiftedX)
            const dxy = maxAbsDiff(here, shiftedXY)
            const nx = countDiffering(here, shiftedX, 2)
            const nxy = countDiffering(here, shiftedXY, 2)
            const bad = facetFlips
                ? (nx > here.length * 0.005 || nxy > here.length * 0.005)
                : (dx > 1 || dxy > 1)
            if (bad) {
                failures.push(`base ${base} mode ${mode}: shiftX max ${dx} (${nx} px), shiftXY max ${dxy} (${nxy} px)`)
            }
            // Liveness: the image has content to repeat.
            expect(new Set(here).size).toBeGreaterThan(16)
        }
        expect(failures.join("; ")).toBe("")
    })

    test("untiled noise moves under the same offset (the check has teeth)", () => {
        const untiled: Shaping = { lacunarity: 2.3, warp: 0.5 }
        const here = grey(W, H, PERLIN, SCALE, 42, 4, 0, 0, 0, untiled)
        const shifted = grey(W, H, PERLIN, SCALE, 42, 4, 1, 0, 0, untiled)
        expect(countDiffering(here, shifted, 8)).toBeGreaterThan(here.length * 0.5)
    })

    // Seam metric at a higher resolution: interior neighbours then differ by
    // a fraction of a level while a seam stays at tens of levels, so the
    // ratio separates the two cases by an order of magnitude.
    const SW = 128
    const SH = 128

    test("smooth bases have no seam: the wrap-around neighbour is as close as an interior one", () => {
        for (const base of [PERLIN, SIMPLEX]) {
            const v = grey(SW, SH, base, SCALE, 42, 4, 0, 0, 0, shaped)
            const interiorRow = rowDiff(v, SW, 10, 11)
            const seamRow = rowDiff(v, SW, SH - 1, 0)
            const interiorCol = colDiff(v, SW, SH, 10, 11)
            const seamCol = colDiff(v, SW, SH, SW - 1, 0)
            expect(seamRow).toBeLessThanOrEqual(interiorRow * 2 + 1.5)
            expect(seamCol).toBeLessThanOrEqual(interiorCol * 2 + 1.5)
        }
    })

    test("the same smooth base DOES seam when untiled (the seam metric has teeth)", () => {
        const untiled: Shaping = { lacunarity: 2.3, warp: 0.5 }
        const v = grey(SW, SH, PERLIN, SCALE, 42, 4, 0, 0, 0, untiled)
        const seamRow = rowDiff(v, SW, SH - 1, 0)
        const seamCol = colDiff(v, SW, SH, SW - 1, 0)
        const interiorRow = rowDiff(v, SW, 10, 11)
        const interiorCol = colDiff(v, SW, SH, 10, 11)
        expect(Math.max(seamRow / (interiorRow + 0.01), seamCol / (interiorCol + 0.01))).toBeGreaterThan(4)
    })

    test("tile off is byte-identical to omitting the option - saved graphs are untouched", () => {
        for (const base of [PERLIN, SIMPLEX, VORONOI, WHITE]) {
            const omitted = grey(W, H, base, SCALE, 42, 4, 0.2, 0.1, 0, { lacunarity: 2.3, warp: 0.5 })
            const explicitOff = grey(W, H, base, SCALE, 42, 4, 0.2, 0.1, 0, { lacunarity: 2.3, warp: 0.5, tile: false })
            expect(explicitOff).toEqual(omitted)
        }
    })

    test("a tiled Simplex rides the Perlin lattice, as documented", () => {
        const simplex = grey(W, H, SIMPLEX, SCALE, 42, 4, 0, 0, 0, shaped)
        const perlin = grey(W, H, PERLIN, SCALE, 42, 4, 0, 0, 0, shaped)
        expect(simplex).toEqual(perlin)
        // ...and the two are distinct when untiled, so the equality above is
        // the tile path and not a coincidence of the bases.
        const simplexU = grey(W, H, SIMPLEX, SCALE, 42, 4, 0, 0, 0, { lacunarity: 2.3 })
        const perlinU = grey(W, H, PERLIN, SCALE, 42, 4, 0, 0, 0, { lacunarity: 2.3 })
        expect(simplexU).not.toEqual(perlinU)
    })

    test("tiling changes the image without flattening it", () => {
        // Snapping 6.3 -> 6 cells and wrapping the lattice is a visible
        // change, but the result must still be a full-contrast noise field.
        const tiled = grey(W, H, PERLIN, SCALE, 42, 4, 0, 0, 0, shaped)
        const untiled = grey(W, H, PERLIN, SCALE, 42, 4, 0, 0, 0, { lacunarity: 2.3, warp: 0.5 })
        expect(tiled).not.toEqual(untiled)
        const spread = (v: number[]) => Math.max(...v) - Math.min(...v)
        expect(spread(tiled)).toBeGreaterThan(spread(untiled) * 0.6)
    })
})
