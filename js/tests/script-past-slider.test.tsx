// The same script draws the same picture on Mac and Windows past the slider
// (#1199). Since #1191 a script's number passes as given, and Metal clamped
// Color Adjust, Levels, Threshold and Transform scale before the kernel where
// D2D did not. Each case here is the kernel's own maths, so a platform that
// clamps a drawable value fails: one expectation, both platforms.

import { describe, describeIf, test, expect, readTexture, diffTextures } from "./framework"
import { buildScriptAPI, ScriptResourceArena, type ScriptImage } from "../src/nodes/scriptapi"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

type Op = (...args: unknown[]) => ScriptImage
interface API { generators: Record<string, Op>; ops: Record<string, Op> }

const SIZE = 16
// Per channel, 0..255. The clean measurement is 1: at 0, 4 of the 14 cases
// are one level off the double-precision maths on D3D11 (10 Nov 2026), and
// none is 2 off. "every case tells" holds the old clamp and a 5% drift of each
// value at least MARGIN further out, so the bound sits between clean and bug.
const TOL = 1

function rgb2hsl(r: number, g: number, b: number): [number, number, number] {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
    if (max === min) return [0, 0, l]
    const d = max - min
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    return [h / 6, s, l]
}

function hue2rgb(p: number, q: number, t: number): number {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
}

function hsl2rgb(h: number, s: number, l: number): [number, number, number] {
    if (s === 0) return [l, l, l]
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)]
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const fract = (v: number) => v - Math.floor(v)
const smoothstep = (e0: number, e1: number, x: number) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t) }
const luma = (c: number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]

/** The Color Adjust kernel (MSL colorAdjust / HLSL csApplyColorAdjust). */
function colorAdjust(c: number[], o: { brightness?: number; contrast?: number; saturation?: number; hue?: number }, wrap: (h: number) => number = fract): number[] {
    const v = c.map(x => (x + (o.brightness ?? 0) - 0.5) * (o.contrast ?? 1) + 0.5).map(clamp01)
    const [h, s, l] = rgb2hsl(v[0], v[1], v[2])
    return hsl2rgb(wrap(h + (o.hue ?? 0) / 360), clamp01(s * (o.saturation ?? 1)), l).map(clamp01)
}

/** The Levels kernel. */
function levels(c: number[], o: { inputBlack?: number; inputWhite?: number; gamma?: number; outputBlack?: number; outputWhite?: number }): number[] {
    const ib = o.inputBlack ?? 0, iw = o.inputWhite ?? 1, ob = o.outputBlack ?? 0, ow = o.outputWhite ?? 1
    const range = Math.max(iw - ib, 0.001)
    return c.map(x => clamp01(Math.pow(clamp01((x - ib) / range), 1 / (o.gamma ?? 1)) * (ow - ob) + ob))
}

/** Old Metal took one -1 step where the kernel now takes fract (D2D did too, unclamped). */
const oneStep = (h: number) => { if (h < 0) h += 1; if (h > 1) h -= 1; return h }

/** The Threshold kernel, smooth: the edge runs threshold - smoothness to threshold + smoothness. */
function thresholdSmooth(c: number[], threshold: number, smoothness: number): number[] {
    const v = smoothstep(threshold - smoothness, threshold + smoothness, luma(c))
    return [v, v, v]
}

const clampTo = (lo: number, hi: number) => (v: number) => Math.min(hi, Math.max(lo, v))

// One value past the slider per case. `maths` is the kernel at any value, so
// the same function gives what the old clamp drew (`clamped`, Metal before
// #1199) and what a 5% drift of the value draws: "every case tells" below
// holds both further than TOL from the picture, or the case proves nothing.
interface Case {
    name: string
    color: string
    past: number
    script: (api: API, img: ScriptImage, v: number) => ScriptImage
    maths: (c: number[], v: number) => number[]
    /** The clamp Metal applied before #1199. */
    clamped: (v: number) => number
    /** Another picture the old code drew (the one-step hue wrap, unclamped). */
    before?: (c: number[], v: number) => number[]
}

const CASES: Case[] = [
    { name: "colorAdjust contrast 3 (slider 0..2)", color: "#6699cc", past: 3, clamped: clampTo(0, 2),
      script: (api, i, v) => api.ops.colorAdjust(i, { contrast: v }), maths: (c, v) => colorAdjust(c, { contrast: v }) },
    { name: "colorAdjust saturation 3 (slider 0..2)", color: "#8899aa", past: 3, clamped: clampTo(0, 2),
      script: (api, i, v) => api.ops.colorAdjust(i, { saturation: v }), maths: (c, v) => colorAdjust(c, { saturation: v }) },
    { name: "colorAdjust brightness -1.3 (slider -1..1)", color: "#ccddee", past: -1.3, clamped: clampTo(-1, 1),
      script: (api, i, v) => api.ops.colorAdjust(i, { brightness: v, contrast: 0.2 }), maths: (c, v) => colorAdjust(c, { brightness: v, contrast: 0.2 }) },
    // 2.25 turns from a hue near 0.72: past 2, where one -1 step leaves a hue
    // the conversion cannot fold back. (540 could not tell: the old clamp gave
    // 180, the same picture, and one step left 1.22, which the conversion folds.)
    { name: "colorAdjust hue 810 is hue 90 (slider -180..180)", color: "#6633cc", past: 810, clamped: clampTo(-180, 180),
      script: (api, i, v) => api.ops.colorAdjust(i, { hue: v }), maths: (c, v) => colorAdjust(c, { hue: v }),
      before: (c, v) => colorAdjust(c, { hue: v }, oneStep) },
    { name: "colorAdjust hue -810 is hue -90", color: "#cc6633", past: -810, clamped: clampTo(-180, 180),
      script: (api, i, v) => api.ops.colorAdjust(i, { hue: v }), maths: (c, v) => colorAdjust(c, { hue: v }),
      before: (c, v) => colorAdjust(c, { hue: v }, oneStep) },
    { name: "levels inputWhite 2 (slider 0..1)", color: "#6699cc", past: 2, clamped: clamp01,
      script: (api, i, v) => api.ops.levels(i, { inputWhite: v }), maths: (c, v) => levels(c, { inputWhite: v }) },
    { name: "levels inputBlack -0.5 (slider 0..1)", color: "#000000", past: -0.5, clamped: clamp01,
      script: (api, i, v) => api.ops.levels(i, { inputBlack: v }), maths: (c, v) => levels(c, { inputBlack: v }) },
    { name: "levels gamma 20 (slider 0.1..10)", color: "#010101", past: 20, clamped: clampTo(0.1, 10),
      script: (api, i, v) => api.ops.levels(i, v), maths: (c, v) => levels(c, { gamma: v }) },
    { name: "levels gamma 0.05 (slider 0.1..10)", color: "#f2f2f2", past: 0.05, clamped: clampTo(0.1, 10),
      script: (api, i, v) => api.ops.levels(i, v), maths: (c, v) => levels(c, { gamma: v }) },
    { name: "levels outputWhite 2 (slider 0..1)", color: "#336699", past: 2, clamped: clamp01,
      script: (api, i, v) => api.ops.levels(i, { outputWhite: v }), maths: (c, v) => levels(c, { outputWhite: v }) },
    { name: "levels outputBlack -0.5 (slider 0..1)", color: "#6699cc", past: -0.5, clamped: clamp01,
      script: (api, i, v) => api.ops.levels(i, { outputBlack: v }), maths: (c, v) => levels(c, { outputBlack: v }) },
    // A hard threshold past 0..1 draws what the clamp drew (all black or all
    // white), so the threshold cases are smooth ones, inside the edge.
    { name: "threshold 1.2 (slider 0..1)", color: "#f2f2f2", past: 1.2, clamped: clamp01,
      script: (api, i, v) => api.ops.threshold(i, v, { smooth: true, smoothness: 0.4 }), maths: (c, v) => thresholdSmooth(c, v, 0.4) },
    { name: "threshold -0.2 (slider 0..1)", color: "#0d0d0d", past: -0.2, clamped: clamp01,
      script: (api, i, v) => api.ops.threshold(i, v, { smooth: true, smoothness: 0.4 }), maths: (c, v) => thresholdSmooth(c, v, 0.4) },
    { name: "threshold smoothness 0.8 (slider 0..0.2)", color: "#e6e6e6", past: 0.8, clamped: clampTo(0, 0.5),
      script: (api, i, v) => api.ops.threshold(i, 0.5, { smooth: true, smoothness: v }), maths: (c, v) => thresholdSmooth(c, 0.5, v) },
]

/** The value a 5% error in passing it would draw: the planted bug TOL must catch. */
const DRIFT = 1.05
/** A plant must sit this far past TOL, so a platform's rounding cannot hide it. */
const MARGIN = 1

function hexRGB(hex: string): number[] {
    const n = parseInt(hex.slice(1), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => v / 255)
}

const bytes = (c: number[]) => c.map(v => Math.round(v * 255))
const gap = (a: number[], b: number[]) => Math.max(...a.map((v, k) => Math.abs(v - b[k])))

function setup() {
    const gpu = createGPUContext()!
    const arena = new ScriptResourceArena(gpu)
    const api = buildScriptAPI({ gpu, defaultSize: { width: SIZE, height: SIZE }, arena }) as unknown as API
    return { api, arena }
}

describe("past the slider: every case tells (#1199)", () => {
    // No GPU here: the expectation alone. A case whose old picture, or whose
    // picture with the value 5% off, sits within TOL of the maths would pass
    // on a platform that still clamps, or with the value passed wrong.
    for (const c of CASES) {
        test(c.name, () => {
            const rgb = hexRGB(c.color)
            const want = bytes(c.maths(rgb, c.past))
            const shown = (label: string, other: number[]) =>
                gap(want, other) > TOL + MARGIN ? "tells" : `${label} draws ${other}, within ${TOL + MARGIN} of ${want}`
            expect(shown("the old clamp", bytes(c.maths(rgb, c.clamped(c.past))))).toBe("tells")
            expect(shown("a 5% drift", bytes(c.maths(rgb, c.past * DRIFT)))).toBe("tells")
            if (c.before) expect(shown("the old wrap", bytes(c.before(rgb, c.past)))).toBe("tells")
        })
    }
})

describeIf(isGPUAvailable(), "past the slider, the kernel's maths on both platforms (#1199)", () => {
    for (const c of CASES) {
        test(c.name, () => {
            const { api, arena } = setup()
            try {
                const out = c.script(api, api.generators.solidColor(c.color), c.past)
                const px = readTexture(out.textureId).at(SIZE / 2, SIZE / 2)
                const got = [px.r, px.g, px.b]
                const want = bytes(c.maths(hexRGB(c.color), c.past))
                const off = got.map((v, k) => Math.abs(v - want[k]))
                // Within TOL of the maths reads as the maths, so a miss prints both.
                expect(got.map((v, k) => off[k] <= TOL ? want[k] : v)).toEqual(want)
            } finally {
                arena.releaseAll()
            }
        })
    }

    test("transform scale -1 is the picture turned 180 degrees (slider 0.1..4)", () => {
        const { api, arena } = setup()
        try {
            const ramp = api.generators.gradient({ width: 64, height: 64, angle: 30 })
            const mirrored = api.ops.transform(ramp, { scale: -1 })
            const turned = api.ops.transform(ramp, { rotation: 180 })
            // Liveness: the ramp is not symmetric, so a no-op would differ.
            expect(diffTextures(ramp.textureId, turned.textureId, TOL).count > 0).toBe(true)
            expect(diffTextures(mirrored.textureId, turned.textureId, TOL).count).toBe(0)
            // And TOL tells a scale 5% off from the turn.
            const drifted = api.ops.transform(ramp, { scale: -1 * DRIFT })
            expect(diffTextures(drifted.textureId, turned.textureId, TOL).count > 0).toBe(true)
        } finally {
            arena.releaseAll()
        }
    })

    test("transform scale 0 is refused, with why", () => {
        const { api, arena } = setup()
        try {
            const ramp = api.generators.gradient({ width: 64, height: 64 })
            expect(() => api.ops.transform(ramp, { scale: 0 })).toThrow("must not be 0 (it divides")
        } finally {
            arena.releaseAll()
        }
    })
})
