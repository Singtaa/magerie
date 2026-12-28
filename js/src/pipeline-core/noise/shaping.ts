// Fractal shaping, lacunarity and domain warp (#588).
//
// CPU twin of the `noiseOctave` / `shapeOctave` / `warpPosition` / `fbm` block
// in the `generateNoise` kernel (MetalRenderer.mm + D2DRenderer.cpp). The GPU
// path is production; this keeps the SAME KIND of image when `context.gpu` is
// absent (unit tests, a failed dispatch) instead of plain fBm.
//
// Byte parity with the GPU is not a goal (different hashes, float order); the
// contract is.

import { perlin2D } from "./perlin"
import { simplex2D } from "./simplex"
import { voronoi2D, voronoi2DF2, voronoi2DEdges, voronoi2DCell } from "./voronoi"
import type { FractalMode, NoiseShapingOpts, VoronoiMode, NoiseType } from "./types"

/** Tileable lattice period for one octave: base scale x frequency, snapped
 *  to whole cells (min 1). Twin of the kernel's `tilePeriod`. */
export function tilePeriod(scaleX: number, scaleY: number, frequency: number): [number, number] {
    return [Math.max(1, Math.round(scaleX * frequency)), Math.max(1, Math.round(scaleY * frequency))]
}

/**
 * One octave of the chosen base, normalised to [0, 1] so the fractal shaping
 * has a consistent domain whatever the base is. Perlin and Simplex are signed,
 * the others already unsigned.
 */
function noiseOctave(
    type: NoiseType, x: number, y: number, seed: number, voronoiMode: VoronoiMode,
    px = 0, py = 0,
): number {
    switch (type) {
        case "perlin": return perlin2D(x, y, seed, px, py) * 0.5 + 0.5
        case "simplex":
            // No rectangular period on the skewed lattice: a tiled Simplex
            // evaluates the Perlin lattice, matching the kernel.
            if (px > 0) return perlin2D(x, y, seed, px, py) * 0.5 + 0.5
            return simplex2D(x, y, seed) * 0.5 + 0.5
        case "voronoi":
            if (voronoiMode === "f2") return voronoi2DF2(x, y, seed, px, py)
            if (voronoiMode === "f2-f1") return voronoi2DEdges(x, y, seed, px, py)
            if (voronoiMode === "cell") return voronoi2DCell(x, y, seed, px, py)
            return voronoi2D(x, y, seed, px, py)
        default: {
            // White noise, inlined: white2D takes no tile period.
            let h = seed
            h ^= wrapInt(Math.floor(x), px) * 374761393
            h ^= wrapInt(Math.floor(y), py) * 668265263
            h = (h * 1103515245 + 12345) >>> 0
            return (h >>> 0) / 4294967296
        }
    }
}

/** Wrap a lattice id into [0, period); period 0 = no wrap. */
export function wrapInt(c: number, period: number): number {
    if (period <= 0) return c
    const m = c % period
    return m < 0 ? m + period : m
}

/**
 * Fractal shaping, applied PER OCTAVE.
 *
 * Per-octave is what makes ridged and billow read as their own families rather
 * than as a post-hoc curve on the summed result: the sharp creases come from
 * folding every octave, not from folding the total once. A downstream Levels or
 * Curves node cannot reproduce this, which is why it belongs in the generator.
 */
export function shapeOctave(n: number, fractal: FractalMode): number {
    if (fractal === "ridged") {
        const r = 1 - Math.abs(2 * n - 1)
        return r * r
    }
    if (fractal === "billow") return Math.abs(2 * n - 1)
    return n
}

/**
 * Offset a sample position by a second noise field before evaluating - the
 * single biggest quality lever for grunge, turning round fBm blobs into torn,
 * capillary shapes.
 *
 * The warp field is sampled at half the base frequency: a warp finer than what
 * it displaces just adds noise instead of shaping it.
 */
export function warpPosition(
    x: number, y: number, seed: number, strength: number,
    tile?: { scaleX: number; scaleY: number },
): [number, number] {
    if (strength <= 0) return [x, y]
    if (tile) {
        // A tiled result needs a tiled displacement field: periodic Perlin
        // at the snapped half-frequency, twin of the kernel.
        const [px, py] = tilePeriod(tile.scaleX, tile.scaleY, 0.5)
        const qx = x * (px / tile.scaleX)
        const qy = y * (py / tile.scaleY)
        const wx = perlin2D(qx + 11.3, qy + 5.1, seed + 31337, px, py)
        const wy = perlin2D(qx - 7.7, qy + 19.4, seed + 92717, px, py)
        return [x + wx * strength, y + wy * strength]
    }
    const qx = x * 0.5
    const qy = y * 0.5
    const wx = simplex2D(qx + 11.3, qy + 5.1, seed + 31337)
    const wy = simplex2D(qx - 7.7, qy + 19.4, seed + 92717)
    return [x + wx * strength, y + wy * strength]
}

/**
 * The Noise node's CPU sampler. Always returns [0, 1].
 *
 * Single-octave white noise stays a straight hash: fBm over it would only
 * average toward grey.
 */
export function shapedNoise2D(
    type: NoiseType,
    x: number,
    y: number,
    seed: number,
    opts: NoiseShapingOpts = {},
): number {
    const octaves = opts.octaves ?? 1
    const persistence = opts.persistence ?? 0.5
    // A lacunarity <= 1 makes higher octaves coarser than the base and the sum
    // stops converging, so out-of-range values fall back to the classic 2.
    // Resolve the default BEFORE the guard, or an unset lacunarity reaches
    // `frequency *=` as undefined and every later octave is NaN.
    const requested = opts.lacunarity ?? 2
    const lacunarity = requested > 1 ? requested : 2
    const fractal = opts.fractal ?? "standard"
    const voronoiMode = opts.voronoiMode ?? "f1"

    const tile = opts.tile
    const [wx, wy] = warpPosition(x, y, seed, opts.warp ?? 0, tile)

    if (octaves <= 1 || type === "white") {
        if (tile) {
            const [px, py] = tilePeriod(tile.scaleX, tile.scaleY, 1)
            const n = noiseOctave(type, wx * (px / tile.scaleX), wy * (py / tile.scaleY), seed, voronoiMode, px, py)
            return clamp01(shapeOctave(n, fractal))
        }
        return clamp01(shapeOctave(noiseOctave(type, wx, wy, seed, voronoiMode), fractal))
    }

    let value = 0
    let amplitude = 1
    let frequency = 1
    let maxValue = 0

    for (let i = 0; i < octaves; i++) {
        let n: number
        if (tile) {
            // Snap the octave to whole cells and wrap its lattice there.
            const [px, py] = tilePeriod(tile.scaleX, tile.scaleY, frequency)
            n = noiseOctave(type, wx * (px / tile.scaleX), wy * (py / tile.scaleY), seed + i * 1000, voronoiMode, px, py)
        } else {
            n = noiseOctave(type, wx * frequency, wy * frequency, seed + i * 1000, voronoiMode)
        }
        value += shapeOctave(n, fractal) * amplitude
        maxValue += amplitude
        amplitude *= persistence
        frequency *= lacunarity
    }

    return clamp01(value / maxValue)
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v
}
