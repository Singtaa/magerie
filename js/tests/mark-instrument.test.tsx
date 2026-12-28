// The brush mark instrument (#962, test-helpers/markInstrument.ts).
//
// Calibration: synthetic marks with a known gap share, speckle size, edge
// fade, edge zigzag and hand wobble, each read back as built.

import { describe, test, expect } from "./framework"
import { readMark, readCross, readTips, matchDarkness, markGap, markImageFromRGBA, GAP } from "./test-helpers"
import type { MarkImage, MarkReading, MarkRegion } from "./test-helpers"

// Synthetic marks
const SW = 400
const SH = 160
const LINE = 80
const REGION: MarkRegion = { x0: 40, x1: 360, cy: LINE, band: 60 }

interface Synth {
    /** px between the edges' midpoints */
    width?: number
    /** px of linear fade at each edge (0 = hard) */
    fade?: number
    /** the core's darkness */
    level?: number
    /** speckle cell, px (0 = flat) */
    cell?: number
    /** share of cells that are bare paper */
    gaps?: number
    /** each edge offset by a triangle wave */
    zigzag?: { amplitude: number; period: number }
    /** the whole mark's line moved by a slow sine */
    wobble?: { amplitude: number; period: number }
}

/** A deterministic 0-1 hash of a cell. */
function cellHash(i: number, j: number): number {
    let h = (i * 374761393 + j * 668265263) >>> 0
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const triangle = (x: number, period: number) => {
    const u = ((x % period) + period) % period / period
    return u < 0.5 ? 4 * u - 1 : 3 - 4 * u
}

function synth(s: Synth): MarkImage {
    const width = s.width ?? 40
    const fade = s.fade ?? 0
    const level = s.level ?? 1
    return {
        width: SW,
        height: SH,
        darkness: (x, y) => {
            const c = LINE + (s.wobble ? s.wobble.amplitude * Math.sin((2 * Math.PI * x) / s.wobble.period) : 0)
            const half = width / 2 + (s.zigzag ? s.zigzag.amplitude * triangle(x, s.zigzag.period) : 0)
            const dist = Math.abs(y + 0.5 - c)
            const edge = fade > 0 ? Math.min(1, Math.max(0, (half + fade / 2 - dist) / fade)) : dist <= half ? 1 : 0
            const cell = s.cell ?? 0
            const paper = cell > 0 && cellHash(Math.floor(x / cell), Math.floor((y - Math.round(c - LINE)) / cell)) < (s.gaps ?? 0)
            return paper ? 0 : level * edge
        },
    }
}

/** An X of two flat bands 24 px wide and `level` dark, 25 degrees either
 *  side of horizontal through (200, 200), 130 px each way; `over` lays one
 *  band over the other, else the darker wins. 400 x 400. */
function synthCross(level: number, over: boolean): MarkImage {
    const arms = [25, -25].map(d => (d * Math.PI) / 180)
    return {
        width: 400,
        height: 400,
        darkness: (x, y) => {
            const dx = x + 0.5 - 200
            const dy = y + 0.5 - 200
            const n = arms.filter(a => Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)) <= 12 && Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) <= 130).length
            return n === 0 ? 0 : over ? 1 - (1 - level) ** n : level
        },
    }
}

/** A solid band 24 px wide along y = LINE from x 100 to 300, its ends
 *  square, round (caps of radius 12) or tapered (the width falling to 0 over
 *  the first and last 60 px). */
function synthTips(end: "square" | "round" | "taper"): MarkImage {
    return {
        width: SW,
        height: SH,
        darkness: (x, y) => {
            const px = x + 0.5
            const dy = Math.abs(y + 0.5 - LINE)
            if (end === "square") return px >= 100 && px <= 300 && dy <= 12 ? 1 : 0
            if (end === "round") return (px - Math.min(288, Math.max(112, px))) ** 2 + dy ** 2 <= 144 ? 1 : 0
            return dy <= 12 * Math.min(1, Math.max(0, Math.min(px - 100, 300 - px) / 60)) ? 1 : 0
        },
    }
}

describe("mark instrument: calibration (#962)", () => {
    test("a solid core reads darkness 1, fill 1 and no grain", () => {
        const r = readMark(synth({}), REGION)
        expect(r.darkness).toBeWithin(1, 1e-9)
        expect(r.fill).toBeWithin(1, 1e-9)
        expect(r.grainContrast).toBeWithin(0, 1e-9)
        expect(r.grainSize).toBe(0)
        expect(r.width).toBeWithin(40, 1)
    })

    test("fill is the share of the core where ink covers the paper", () => {
        const r = readMark(synth({ cell: 4, gaps: 0.3 }), REGION)
        expect(r.fill).toBeWithin(0.7, 0.04)
        // Ink or paper in each cell: the contrast of a coin with p = 0.7.
        expect(r.grainContrast).toBeWithin(Math.sqrt(0.7 * 0.3), 0.03)
        // A flat light mark is all ink or all paper, by the GAP line.
        expect(readMark(synth({ level: GAP + 0.05 }), REGION).fill).toBeWithin(1, 1e-9)
        expect(readMark(synth({ level: GAP - 0.05 }), REGION).fill).toBeWithin(0, 1e-9)
    })

    test("grain size reads the speckle size", () => {
        // Random speckle reads its size to within about 20%.
        for (const cell of [3, 6, 12]) {
            const r = readMark(synth({ cell, gaps: 0.5, width: 60 }), REGION)
            expect(`${cell} px: ${Math.abs(r.grainSize - cell) <= 0.2 * cell} (${r.grainSize.toFixed(2)})`).toBe(`${cell} px: true (${r.grainSize.toFixed(2)})`)
        }
    })

    test("edge softness reads the fade, 80% to 20% of it", () => {
        // A one-pixel step, sampled between rows, reads 1.2 px: the floor.
        expect(readMark(synth({}), REGION).edgeSoftness).toBeLessThan(1.5)
        expect(readMark(synth({ fade: 10 }), REGION).edgeSoftness).toBeWithin(6, 0.5)
        expect(readMark(synth({ fade: 20 }), REGION).edgeSoftness).toBeWithin(12, 0.5)
    })

    test("edge roughness reads a zigzag, and not a straight edge", () => {
        expect(readMark(synth({}), REGION).edgeRoughness).toBeLessThan(0.2)
        // A triangle wave of amplitude A has an RMS of A / sqrt(3).
        expect(readMark(synth({ zigzag: { amplitude: 4, period: 16 } }), REGION).edgeRoughness).toBeWithin(4 / Math.sqrt(3), 0.35)
    })

    test("a column whose ink reaches the band's rim has no edge to read, and does not blow the roughness up", () => {
        // Hard edges wander 16-28 px out; the band reaches 26, so in some
        // columns the flat core runs past the rim.
        const mark = synth({ width: 44, zigzag: { amplitude: 6, period: 30 } })
        const reading = readMark(mark, { ...REGION, band: 26 })
        // Liveness: the band is narrow enough that ink reaches its rim.
        let atRim = 0
        for (let x = REGION.x0; x < REGION.x1; x++) if (mark.darkness(x, LINE - 26) >= 0.5) atRim++
        expect(atRim).toBeGreaterThan(10)
        expect(reading.edgeRoughness).toBeLessThan(10)
    })

    test("a hand's wobble changes no measure", () => {
        const plain = readMark(synth({ cell: 5, gaps: 0.3, fade: 6 }), REGION)
        const wobbly = readMark(synth({ cell: 5, gaps: 0.3, fade: 6, wobble: { amplitude: 20, period: 180 } }), REGION)
        expect(wobbly.darkness).toBeWithin(plain.darkness, 0.03)
        expect(wobbly.fill).toBeWithin(plain.fill, 0.03)
        expect(wobbly.grainSize).toBeWithin(plain.grainSize, 0.15 * plain.grainSize)
        expect(wobbly.edgeSoftness).toBeWithin(plain.edgeSoftness, 0.6)
        expect(wobbly.edgeRoughness).toBeWithin(plain.edgeRoughness, 0.6)
        expect(wobbly.width).toBeWithin(plain.width, 1)
    })

    test("matching interpolates every measure in darkness, and says when it runs out", () => {
        const at = (darkness: number, fill: number): MarkReading => ({ darkness, fill, grainContrast: 0.1, grainSize: 10 * darkness, edgeSoftness: 1, edgeRoughness: 1, width: 20 })
        const ladder = [{ label: "p0.6", reading: at(0.6, 0.9) }, { label: "p0.2", reading: at(0.2, 0.5) }, { label: "p0.4", reading: at(0.4, 0.7) }]
        const m = matchDarkness(0.5, ladder)
        expect(m.between).toEqual(["p0.4", "p0.6"])
        expect(m.t).toBeWithin(0.5, 1e-9)
        expect(m.matched.fill).toBeWithin(0.8, 1e-9)
        expect(m.matched.grainSize).toBeWithin(5, 1e-9)
        expect(m.outOfRange).toBe(false)
        expect(matchDarkness(0.9, ladder).outOfRange).toBe(true)
        expect(matchDarkness(0.9, ladder).between).toEqual(["p0.6", "p0.6"])
    })

    test("the gap flags what differs and nothing else", () => {
        const solid = readMark(synth({}), REGION)
        expect(markGap(solid, readMark(synth({}), REGION)).flags).toEqual([])
        expect(markGap(solid, readMark(synth({ cell: 4, gaps: 0.4 }), REGION)).flags).toContain("fill")
        expect(markGap(solid, readMark(synth({ zigzag: { amplitude: 4, period: 16 } }), REGION)).flags).toEqual(["edgeRoughness"])
        expect(markGap(solid, readMark(synth({ fade: 12 }), REGION)).flags).toEqual(["edgeSoftness"])
        expect(markGap(readMark(synth({ cell: 3, gaps: 0.5, width: 60 }), REGION), readMark(synth({ cell: 12, gaps: 0.5, width: 60 }), REGION)).flags).toContain("grainSize")
    })

    test("an X reads its crossing against its arms, and against two layers of them", () => {
        const region = { cx: 200, cy: 200, angle: 25, half: 130, band: 30 }
        const over = readCross(synthCross(0.4, true), region)
        expect(over.arm).toBeWithin(0.4, 0.005)
        expect(over.width).toBeWithin(24, 1.5)
        expect(over.crossing).toBeWithin(0.64, 0.005)
        expect(over.layered).toBeWithin(0.64, 0.005)
        // The darker of the two wins: the crossing is no darker than an arm.
        expect(readCross(synthCross(0.4, false), region).crossing).toBeWithin(0.4, 0.005)
        // Read on one side only, the same arms.
        const left = readCross(synthCross(0.4, true), { ...region, leftOnly: true })
        expect(left.arm).toBeWithin(0.4, 0.005)
        expect(left.crossing).toBeWithin(0.64, 0.005)
    })

    test("a stroke's ends read short when square or round, and as long as a taper", () => {
        const region: MarkRegion = { x0: 100, x1: 300, cy: LINE, band: 30 }
        const square = readTips(synthTips("square"), region)
        const round = readTips(synthTips("round"), region)
        const taper = readTips(synthTips("taper"), region)
        expect(square.width).toBeWithin(24, 1)
        for (const r of [square, round, taper]) expect(r.end).toBe(r.start)
        expect(square.start / square.width).toBeWithin(0.06, 0.03)
        expect(round.start / round.width).toBeWithin(0.1, 0.03)
        expect(taper.start).toBeWithin(0.41 * 60, 2)
    })

    test("a stroke's ends hold still under grain", () => {
        // One taper under four draws of coarse speckle: its column ink wanders
        // about any one level, so the first column past it would wander far.
        const region: MarkRegion = { x0: 100, x1: 300, cy: LINE, band: 30 }
        const speckled = (seed: number): MarkImage => {
            const taper = synthTips("taper")
            return { ...taper, darkness: (x, y) => taper.darkness(x, y) * (0.7 + 0.6 * cellHash(Math.floor((x + 37 * seed) / 6), Math.floor(y / 3))) }
        }
        const reads = [0, 1, 2, 3].map(seed => readTips(speckled(seed), region).start)
        const spread = Math.max(...reads) - Math.min(...reads)
        expect(`${spread < 3} (${reads.map(r => r.toFixed(1)).join(", ")})`).toBe(`true (${reads.map(r => r.toFixed(1)).join(", ")})`)
        expect(reads.reduce((s, r) => s + r, 0) / reads.length).toBeWithin(0.41 * 60, 3)
    })
})
