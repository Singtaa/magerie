// #588 - the noise library expansion: fractal shaping, lacunarity, domain
// warp, and the Voronoi Cell mode.
//
// The kernel-parity fixtures already pin the exact bytes. What they cannot say
// is whether those bytes are the RIGHT shape - a baseline is happy to enshrine
// a broken kernel. So this file measures the defining property of each mode
// numerically on the real GPU output, and separately checks the CPU twin
// satisfies the same contract.

import { describe, test, expect, describeIf } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { shapedNoise2D, shapeOctave, warpPosition, voronoi2DCell } from "../src/pipeline-core"
import { noiseNode, FRACTAL_MAP, VORONOI_MODE_MAP, DEFAULT_LACUNARITY, NOISE_TYPE_MAP, resolveNoisePreset } from "../src/nodes"

const SIMPLEX = 1
const VORONOI = 2

/** Read one noise texture back as a luminance array (the kernel writes grey). */
function grey(
    w: number, h: number, noiseType: number, scale: number, seed: number,
    octaves: number, voronoiMode = 0,
    shaping?: { lacunarity?: number; warp?: number; fractal?: number },
): number[] {
    const gpu = createGPUContext()!
    const tex = gpu.createNoiseTexture(
        w, h, noiseType, scale, seed, octaves, 0.5, 0, 0, scale, voronoiMode, shaping,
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

function mean(v: number[]): number {
    return v.reduce((a, b) => a + b, 0) / v.length
}

/** Mean absolute difference between horizontally adjacent samples. A proxy for
 *  how much high-frequency structure the image carries. */
function roughness(v: number[], w: number): number {
    let total = 0
    let n = 0
    for (let y = 0; y < v.length / w; y++) {
        for (let x = 1; x < w; x++) {
            total += Math.abs(v[y * w + x] - v[y * w + x - 1])
            n++
        }
    }
    return total / n
}

// The shaping maths, independent of any device.

describe("noise shaping - shapeOctave (#588)", () => {
    test("standard is the identity", () => {
        for (const n of [0, 0.25, 0.5, 0.75, 1]) {
            expect(shapeOctave(n, "standard")).toBe(n)
        }
    })

    test("ridged peaks at the midpoint and vanishes at both ends", () => {
        // This is the whole point of ridged: the CREASE sits where the base
        // noise crosses its own middle, which is why the result reads as
        // veins rather than as a contrast curve on blobs.
        expect(shapeOctave(0.5, "ridged")).toBe(1)
        expect(shapeOctave(0, "ridged")).toBe(0)
        expect(shapeOctave(1, "ridged")).toBe(0)
        // Squared, so the falloff away from the crease is quadratic - a plain
        // 1-|2n-1| triangle would give 0.5 here.
        expect(shapeOctave(0.25, "ridged")).toBe(0.25)
    })

    test("billow vanishes at the midpoint and peaks at both ends", () => {
        expect(shapeOctave(0.5, "billow")).toBe(0)
        expect(shapeOctave(0, "billow")).toBe(1)
        expect(shapeOctave(1, "billow")).toBe(1)
    })

    test("every mode stays inside 0..1 across the whole domain", () => {
        for (const mode of ["standard", "ridged", "billow"] as const) {
            for (let i = 0; i <= 100; i++) {
                const v = shapeOctave(i / 100, mode)
                expect(v).toBeGreaterThanOrEqual(0)
                expect(v).toBeLessThanOrEqual(1)
            }
        }
    })

    test("warp of zero strength is exactly a no-op", () => {
        // The shader early-returns on strength <= 0; if the CPU twin drifted
        // and always sampled the warp field, every existing graph would move.
        expect(warpPosition(3.5, -2.25, 7, 0)).toEqual([3.5, -2.25])
        expect(warpPosition(3.5, -2.25, 7, -1)).toEqual([3.5, -2.25])
        const [wx, wy] = warpPosition(3.5, -2.25, 7, 0.5)
        expect(wx === 3.5 && wy === -2.25).toBe(false)
    })
})

describe("noise shaping - CPU twin (#588)", () => {
    test("shapedNoise2D returns 0..1 for every base and every fractal mode", () => {
        for (const type of ["perlin", "simplex", "voronoi", "white"] as const) {
            for (const fractal of ["standard", "ridged", "billow"] as const) {
                for (let i = 0; i < 40; i++) {
                    const v = shapedNoise2D(type, i * 0.37, i * 0.61, 42, { octaves: 4, fractal })
                    expect(v).toBeGreaterThanOrEqual(0)
                    expect(v).toBeLessThanOrEqual(1)
                }
            }
        }
    })

    test("a lacunarity at or below 1 falls back to 2 rather than diverging", () => {
        const at2 = shapedNoise2D("simplex", 1.3, 2.7, 42, { octaves: 4, lacunarity: 2 })
        for (const bad of [1, 0, -3]) {
            expect(shapedNoise2D("simplex", 1.3, 2.7, 42, { octaves: 4, lacunarity: bad })).toBe(at2)
        }
        // ...and a legal value genuinely changes the result, so the guard is
        // not just swallowing everything.
        expect(shapedNoise2D("simplex", 1.3, 2.7, 42, { octaves: 4, lacunarity: 3 })).not.toBe(at2)
    })

    test("voronoi cell is piecewise constant - a whole cell shares one value", () => {
        // Sample a dense grid inside one unit cell. Every point whose nearest
        // cell is the same must return the identical value; a distance mode
        // would vary continuously across the same span.
        const seen = new Set<number>()
        for (let i = 0; i < 20; i++) {
            for (let j = 0; j < 20; j++) {
                seen.add(voronoi2DCell(5 + i / 20, 7 + j / 20, 42))
            }
        }
        // 400 samples spanning one cell touch only a handful of cells.
        expect(seen.size).toBeLessThan(8)
        expect(seen.size).toBeGreaterThan(0)
        for (const v of seen) {
            expect(v).toBeGreaterThanOrEqual(0)
            expect(v).toBeLessThanOrEqual(1)
        }
    })

    test("warp displaces the sample - same coord, different value", () => {
        const flat = shapedNoise2D("simplex", 2.5, 3.5, 42, { octaves: 4 })
        const warped = shapedNoise2D("simplex", 2.5, 3.5, 42, { octaves: 4, warp: 0.8 })
        expect(flat).not.toBe(warped)
    })
})

// The node surface.

describe("noise node - #588 parameters", () => {
    test("the new params default to the pre-#588 kernel constants", () => {
        const d = noiseNode.getDefaultParams()
        expect(d.lacunarity).toBe(DEFAULT_LACUNARITY)
        expect(d.warp).toBe(0)
        expect(d.fractal).toBe("standard")
        // The pre-existing defaults are untouched - a shift here silently
        // changes what every new Noise node renders.
        expect(d.type).toBe("simplex")
        expect(d.octaves).toBe(4)
        expect(d.voronoiMode).toBe("f1")
    })

    test("every UI option maps to a shader constant, and vice versa", () => {
        const opts = (key: string) => {
            const p = noiseNode.parameters![key] as { options: Array<{ value: string }> }
            return p.options.map(o => o.value)
        }
        expect(opts("fractal").sort()).toEqual(Object.keys(FRACTAL_MAP).sort())
        expect(opts("voronoiMode").sort()).toEqual(Object.keys(VORONOI_MODE_MAP).sort())
    })

    test("Fractal is hidden for White and for the two crease kinds", () => {
        const p = noiseNode.parameters!.fractal as { visibleWhen?: { param: string; values: string[] } }
        expect(p.visibleWhen?.param).toBe("type")
        // White has no octave structure to fold; Turbulence and Ridged ARE a
        // fold (resolveNoisePreset forces it), so the control would lie.
        expect(p.visibleWhen?.values).toEqual(["perlin", "simplex", "voronoi"])
    })

    test("turbulence / ridged resolve to simplex + the forced fold, Detail untouched", () => {
        expect(resolveNoisePreset({ type: "turbulence", fractal: "standard", octaves: 5, lacunarity: 3 }))
            .toEqual({ type: "simplex", fractal: "billow", octaves: 5, lacunarity: 3 })
        expect(resolveNoisePreset({ type: "ridged" } as { type: string; fractal?: string })).toEqual({ type: "simplex", fractal: "ridged" })
        const plain = { type: "voronoi", fractal: "billow" }
        expect(resolveNoisePreset(plain)).toBe(plain)
        // Every Type option is a kernel constant or a kind preset - nothing falls through.
        const types = (noiseNode.parameters!.type as { options: Array<{ value: string }> }).options.map(o => o.value)
        for (const t of types) expect(NOISE_TYPE_MAP[t]).toBeDefined()
    })

    test("lacunarity's slider floor stays above the divergence point", () => {
        const p = noiseNode.parameters!.lacunarity as { min: number; default: number }
        expect(p.min).toBeGreaterThan(1)
        expect(p.default).toBe(DEFAULT_LACUNARITY)
    })
})

// The real kernel. These are the assertions the byte baselines cannot make.

describeIf(isGPUAvailable(), "noise shaping - GPU kernel behaviour (#588)", () => {
    const W = 64
    const H = 64

    test("ridged carries more high-frequency structure than plain fBm", () => {
        // Folding every octave at its midpoint doubles the number of zero
        // crossings per octave, so the creases are strictly finer detail. If
        // the fold were applied ONCE to the summed result (the easy wrong
        // implementation) roughness would barely move.
        const plain = grey(W, H, SIMPLEX, 6, 42, 4)
        const ridged = grey(W, H, SIMPLEX, 6, 42, 4, 0, { fractal: 1 })
        expect(roughness(ridged, W)).toBeGreaterThan(roughness(plain, W) * 1.3)
    })

    test("at one octave each mode is exactly its formula applied to the SAME base", () => {
        // The strongest available check, and the one a byte baseline cannot
        // make: with a single octave the kernel evaluates the base once and
        // folds it, so the three outputs must satisfy the closed-form
        // relations pixel for pixel. If the fold were reading a differently
        // seeded or differently scaled sample, this breaks immediately.
        const std = grey(W, H, SIMPLEX, 6, 42, 1)
        const billow = grey(W, H, SIMPLEX, 6, 42, 1, 0, { fractal: 2 })
        const ridged = grey(W, H, SIMPLEX, 6, 42, 1, 0, { fractal: 1 })

        let worstBillow = 0
        let worstRidged = 0
        for (let i = 0; i < std.length; i++) {
            // billow = |2n-1|  ->  |2*std - 255| in byte space
            worstBillow = Math.max(worstBillow, Math.abs(billow[i] - Math.abs(2 * std[i] - 255)))
            // ridged = (1-|2n-1|)^2 = (1-billow)^2
            const expected = ((255 - billow[i]) / 255) ** 2 * 255
            worstRidged = Math.max(worstRidged, Math.abs(ridged[i] - expected))
        }
        // ±2 absorbs the float->uint8 rounding on each side of the identity.
        expect(worstBillow).toBeLessThanOrEqual(2)
        expect(worstRidged).toBeLessThanOrEqual(2)
        // Liveness: the three images are genuinely different, so the identity
        // is not being satisfied by all three being the same buffer.
        expect(std).not.toEqual(billow)
        expect(std).not.toEqual(ridged)
        expect(billow).not.toEqual(ridged)
    })

    test("over an fBm both folds darken, in opposite places", () => {
        // An fBm's octave values cluster near the middle, and BOTH folds send
        // the middle toward zero - so both are darker than plain fBm. (The
        // "billow is the bright one" intuition comes from single-value
        // reasoning and does not survive the sum; measured here rather than
        // assumed.) What separates them is WHERE: ridged is bright exactly
        // where billow is dark.
        const plain = grey(W, H, SIMPLEX, 6, 42, 4)
        const ridged = grey(W, H, SIMPLEX, 6, 42, 4, 0, { fractal: 1 })
        const billow = grey(W, H, SIMPLEX, 6, 42, 4, 0, { fractal: 2 })
        expect(mean(ridged)).toBeLessThan(mean(plain))
        expect(mean(billow)).toBeLessThan(mean(plain))

        // Anti-correlation: over the pixels where one mode is in its top
        // quartile, the other must sit well below its own average.
        const quartile = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length * 0.75)]
        const hiRidged = quartile(ridged)
        const picked: number[] = []
        for (let i = 0; i < ridged.length; i++) if (ridged[i] >= hiRidged) picked.push(billow[i])
        expect(picked.length).toBeGreaterThan(100)
        expect(mean(picked)).toBeLessThan(mean(billow))
    })

    test("higher lacunarity adds detail; the default reproduces the old kernel", () => {
        const at2 = grey(W, H, SIMPLEX, 6, 42, 4, 0, { lacunarity: 2 })
        const at35 = grey(W, H, SIMPLEX, 6, 42, 4, 0, { lacunarity: 3.5 })
        expect(roughness(at35, W)).toBeGreaterThan(roughness(at2, W))
        // Omitting the shaping object entirely must equal an explicit 2 - this
        // is what keeps every saved graph rendering unchanged.
        const omitted = grey(W, H, SIMPLEX, 6, 42, 4)
        expect(omitted).toEqual(at2)
    })

    test("an out-of-range lacunarity is clamped natively, not honoured", () => {
        const at2 = grey(W, H, SIMPLEX, 6, 42, 4, 0, { lacunarity: 2 })
        expect(grey(W, H, SIMPLEX, 6, 42, 4, 0, { lacunarity: 0.5 })).toEqual(at2)
    })

    test("warp moves pixels around without collapsing the image", () => {
        const flat = grey(W, H, SIMPLEX, 6, 42, 4)
        const warped = grey(W, H, SIMPLEX, 6, 42, 4, 0, { warp: 0.8 })
        let differing = 0
        for (let i = 0; i < flat.length; i++) if (flat[i] !== warped[i]) differing++
        // A displacement field, so nearly every pixel moves...
        expect(differing).toBeGreaterThan(flat.length * 0.9)
        // ...but it is a re-sampling, not a blur or a wash: the overall
        // contrast survives. A warp that flattened the image would pass the
        // check above while being useless.
        expect(roughness(warped, W)).toBeGreaterThan(roughness(flat, W) * 0.5)
        // Zero warp is exactly the unwarped image (the shader's early-out).
        expect(grey(W, H, SIMPLEX, 6, 42, 4, 0, { warp: 0 })).toEqual(flat)
    })

    test("voronoi Cell renders flat facets, not a distance field", () => {
        // The defining difference. A distance mode varies continuously inside
        // every cell, so almost every 3x3 neighbourhood is non-constant. Cell
        // mode is constant everywhere except at the boundaries.
        const cellular = grey(W, H, VORONOI, 8, 42, 1, VORONOI_MODE_MAP.cell)
        const f1 = grey(W, H, VORONOI, 8, 42, 1, VORONOI_MODE_MAP.f1)

        const flatFraction = (v: number[]) => {
            let flat = 0
            let total = 0
            for (let y = 0; y < H; y++) {
                for (let x = 1; x < W; x++) {
                    if (v[y * W + x] === v[y * W + x - 1]) flat++
                    total++
                }
            }
            return flat / total
        }
        expect(flatFraction(cellular)).toBeGreaterThan(0.8)
        expect(flatFraction(f1)).toBeLessThan(0.3)

        // And the facets are DISTINCT: a cell mode that returned one constant
        // for every cell would also score 1.0 above.
        const distinct = new Set(cellular)
        expect(distinct.size).toBeGreaterThan(8)
    })

    test("shaping is orthogonal to the base - all 4 bases accept all 3 modes", () => {
        // The design claim of #588: shaping multiplies the library rather than
        // adding three entries to the Type list. If any base/mode pair
        // collapsed to the same image the claim would be false.
        const seen = new Map<string, string>()
        for (const base of [0, 1, 2, 3]) {
            for (const fractal of [0, 1, 2]) {
                const key = `${base}/${fractal}`
                seen.set(key, grey(16, 16, base, 6, 42, 4, 0, { fractal }).join(","))
            }
        }
        // White is a per-pixel hash with no octave structure, so its three
        // rows legitimately differ only by the fold - still distinct images.
        expect(new Set(seen.values()).size).toBe(seen.size)
    })
})
