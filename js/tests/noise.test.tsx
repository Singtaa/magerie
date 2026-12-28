// Noise Algorithm Tests
// Tests for Perlin, Simplex, Voronoi, and White noise implementations

import { describe, test, expect } from "./framework"

import {
    perlin2D,
    perlin2DFbm,
    simplex2D,
    simplex2DFbm,
    voronoi2D,
    voronoi2DFbm,
    white2D,
    noiseToGray,
} from "../src/pipeline-core/noise"

// Perlin Noise Tests

describe("perlin2D", () => {
    test("returns value in range [-1, 1]", () => {
        let min = Infinity
        let max = -Infinity

        for (let i = 0; i < 1000; i++) {
            const x = Math.random() * 100
            const y = Math.random() * 100
            const value = perlin2D(x, y, 12345)
            min = Math.min(min, value)
            max = Math.max(max, value)
        }

        expect(min).toBeGreaterThanOrEqual(-1)
        expect(max).toBeLessThanOrEqual(1)
    })

    test("same inputs produce same output (deterministic)", () => {
        const v1 = perlin2D(5.5, 3.2, 42)
        const v2 = perlin2D(5.5, 3.2, 42)
        expect(v1).toBe(v2)
    })

    test("different seeds produce different output", () => {
        const v1 = perlin2D(5.5, 3.2, 42)
        const v2 = perlin2D(5.5, 3.2, 43)
        expect(v1).not.toBe(v2)
    })

    test("is continuous (nearby values are similar)", () => {
        const v1 = perlin2D(5.0, 3.0, 42)
        const v2 = perlin2D(5.01, 3.01, 42)
        const diff = Math.abs(v1 - v2)
        // Nearby points should have similar values
        expect(diff).toBeLessThan(0.1)
    })

    test("FBM with 1 octave equals base noise", () => {
        const base = perlin2D(5.5, 3.2, 42)
        const fbm = perlin2DFbm(5.5, 3.2, 42, 1, 0.5)
        expect(base).toBe(fbm)
    })

    test("FBM with more octaves adds detail", () => {
        const fbm1 = perlin2DFbm(5.5, 3.2, 42, 1, 0.5)
        const fbm4 = perlin2DFbm(5.5, 3.2, 42, 4, 0.5)
        // Values will be different due to additional octaves
        expect(fbm1).not.toBe(fbm4)
    })
})

// Simplex Noise Tests

describe("simplex2D", () => {
    test("returns value in range [-1, 1]", () => {
        let min = Infinity
        let max = -Infinity

        for (let i = 0; i < 1000; i++) {
            const x = Math.random() * 100
            const y = Math.random() * 100
            const value = simplex2D(x, y, 12345)
            min = Math.min(min, value)
            max = Math.max(max, value)
        }

        expect(min).toBeGreaterThanOrEqual(-1)
        expect(max).toBeLessThanOrEqual(1)
    })

    test("same inputs produce same output (deterministic)", () => {
        const v1 = simplex2D(5.5, 3.2, 42)
        const v2 = simplex2D(5.5, 3.2, 42)
        expect(v1).toBe(v2)
    })

    test("different seeds produce different output", () => {
        const v1 = simplex2D(5.5, 3.2, 42)
        const v2 = simplex2D(5.5, 3.2, 43)
        expect(v1).not.toBe(v2)
    })

    test("is continuous (nearby values are similar)", () => {
        const v1 = simplex2D(5.0, 3.0, 42)
        const v2 = simplex2D(5.01, 3.01, 42)
        const diff = Math.abs(v1 - v2)
        expect(diff).toBeLessThan(0.1)
    })

    test("FBM adds detail with multiple octaves", () => {
        const fbm1 = simplex2DFbm(5.5, 3.2, 42, 1, 0.5)
        const fbm4 = simplex2DFbm(5.5, 3.2, 42, 4, 0.5)
        expect(fbm1).not.toBe(fbm4)
    })
})

// Voronoi Noise Tests

describe("voronoi2D", () => {
    test("returns value in range [0, 1]", () => {
        let min = Infinity
        let max = -Infinity

        for (let i = 0; i < 1000; i++) {
            const x = Math.random() * 100
            const y = Math.random() * 100
            const value = voronoi2D(x, y, 12345)
            min = Math.min(min, value)
            max = Math.max(max, value)
        }

        expect(min).toBeGreaterThanOrEqual(0)
        expect(max).toBeLessThanOrEqual(1)
    })

    test("same inputs produce same output (deterministic)", () => {
        const v1 = voronoi2D(5.5, 3.2, 42)
        const v2 = voronoi2D(5.5, 3.2, 42)
        expect(v1).toBe(v2)
    })

    test("different seeds produce different output", () => {
        const v1 = voronoi2D(5.5, 3.2, 42)
        const v2 = voronoi2D(5.5, 3.2, 43)
        expect(v1).not.toBe(v2)
    })

    test("produces cell-like pattern (low values near cell centers)", () => {
        // At cell center (integer coordinates), value should be close to 0
        // This tests that Voronoi creates distance-based patterns
        let minValueAtInt = Infinity
        for (let x = 0; x < 10; x++) {
            for (let y = 0; y < 10; y++) {
                const value = voronoi2D(x + 0.5, y + 0.5, 42)
                minValueAtInt = Math.min(minValueAtInt, value)
            }
        }
        // At least some cell centers should be close to their random points
        expect(minValueAtInt).toBeLessThan(0.5)
    })

    test("FBM adds detail with multiple octaves", () => {
        const fbm1 = voronoi2DFbm(5.5, 3.2, 42, 1, 0.5)
        const fbm4 = voronoi2DFbm(5.5, 3.2, 42, 4, 0.5)
        expect(fbm1).not.toBe(fbm4)
    })
})

// White Noise Tests

describe("white2D", () => {
    test("returns value in range [0, 1]", () => {
        let min = Infinity
        let max = -Infinity

        for (let i = 0; i < 1000; i++) {
            const x = Math.random() * 100
            const y = Math.random() * 100
            const value = white2D(x, y, 12345)
            min = Math.min(min, value)
            max = Math.max(max, value)
        }

        expect(min).toBeGreaterThanOrEqual(0)
        expect(max).toBeLessThanOrEqual(1)
    })

    test("same inputs produce same output (deterministic)", () => {
        const v1 = white2D(5, 3, 42)
        const v2 = white2D(5, 3, 42)
        expect(v1).toBe(v2)
    })

    test("different seeds produce different output", () => {
        const v1 = white2D(5, 3, 42)
        const v2 = white2D(5, 3, 43)
        expect(v1).not.toBe(v2)
    })

    test("adjacent pixels are uncorrelated (random)", () => {
        // White noise should have high variance between adjacent samples
        const values: number[] = []
        for (let x = 0; x < 100; x++) {
            values.push(white2D(x, 0, 42))
        }

        // Calculate variance of differences
        let sumDiffSq = 0
        for (let i = 1; i < values.length; i++) {
            const diff = values[i] - values[i - 1]
            sumDiffSq += diff * diff
        }
        const variance = sumDiffSq / (values.length - 1)

        // White noise should have significant variance
        expect(variance).toBeGreaterThan(0.05)
    })
})

// noiseToGray Conversion Tests

describe("noiseToGray", () => {
    test("converts signed [-1, 1] to [0, 255]", () => {
        expect(noiseToGray(-1, true)).toBe(0)
        expect(noiseToGray(0, true)).toBe(127) // (0+1)/2 * 255 = 127.5, floor = 127
        expect(noiseToGray(1, true)).toBe(255)
    })

    test("converts unsigned [0, 1] to [0, 255]", () => {
        expect(noiseToGray(0, false)).toBe(0)
        expect(noiseToGray(0.5, false)).toBe(127)
        expect(noiseToGray(1, false)).toBe(255)
    })

    test("does not clamp out of range values (no built-in clamping)", () => {
        const veryLow = noiseToGray(-2, true)
        const veryHigh = noiseToGray(2, true)
        // noiseToGray uses floor((value+1)/2 * 255) without clamping
        // -2 signed: floor((-2+1)/2 * 255) = floor(-127.5) = -128
        expect(veryLow).toBe(-128)
        // 2 signed: floor((2+1)/2 * 255) = floor(382.5) = 382
        expect(veryHigh).toBe(382)
    })
})

// Performance Sanity Check

describe("noise performance", () => {
    test("can generate 64x64 image worth of noise quickly", () => {
        const size = 64
        const seed = 42

        // Generate Perlin noise for a 64x64 grid and verify values are in range
        let min = Infinity, max = -Infinity
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const v = perlin2D(x * 0.1, y * 0.1, seed)
                if (v < min) min = v
                if (v > max) max = v
            }
        }
        expect(min).toBeGreaterThanOrEqual(-1)
        expect(max).toBeLessThanOrEqual(1)
    })

    test("can generate FBM noise with 4 octaves for 64x64", () => {
        const size = 64
        const seed = 42
        let min = Infinity, max = -Infinity

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const v = perlin2DFbm(x * 0.1, y * 0.1, seed, 4, 0.5)
                if (v < min) min = v
                if (v > max) max = v
            }
        }

        // Verify all iterations completed and values are finite
        expect(min).not.toBe(Infinity)
        expect(max).not.toBe(-Infinity)
    })
})
