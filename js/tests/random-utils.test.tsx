// Seeded output is saved-document behaviour (fill colours, scatter layouts,
// brush dabs): the mulberry32 sequence must never move. Tables captured from
// the per-module copies utils/random.ts replaced (ea90c36ab); off-line, every
// old copy matched for 16 draws on 44,006 seeds (negative, >= 2^31,
// fractional).

import { describe, test, expect } from "./framework"
import { mulberry32 } from "../src/utils"
import { Rng } from "../src/brush"
import { instanceColor } from "../src/nodes/generators/scatter"

const MULBERRY32_FIRST_DRAWS: [number, number[]][] = [
    [0, [0.26642920868471265, 0.0003297457005828619, 0.2232720274478197, 0.1462021479383111, 0.46732782293111086, 0.5450490827206522]],
    [1, [0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741, 0.9683778982143849, 0.281103502959013]],
    [42, [0.6011037519201636, 0.44829055899754167, 0.8524657934904099, 0.6697340414393693, 0.17481389874592423, 0.5265925421845168]],
    [-7, [0.43306733411736786, 0.32539576734416187, 0.5442695003002882, 0.48018999374471605, 0.048719558166339993, 0.041189806535840034]],
    [2147483648, [0.8205775609239936, 0.4481089550536126, 0.7836112855002284, 0.5120457962621003, 0.8388098266441375, 0.4205148529727012]],
    [3735928559, [0.9413696140982211, 0.26719574979506433, 0.772033357527107, 0.35816076025366783, 0.47554167779162526, 0.8382313968613744]],
    [-102028004, [0.3805539943277836, 0.8749298548791558, 0.9384749992750585, 0.8468178133480251, 0.9211068868171424, 0.06982150091789663]],
]

describe("utils/random: mulberry32", () => {
    test("first draws for fixed seeds match the old copies bit for bit", () => {
        expect(MULBERRY32_FIRST_DRAWS.length).toBe(7)
        for (const [seed, draws] of MULBERRY32_FIRST_DRAWS) {
            const next = mulberry32(seed)
            expect(draws.map(() => next())).toEqual(draws)
        }
    })

    test("the brush Rng draws the same sequence (stroke replay)", () => {
        for (const [seed, draws] of MULBERRY32_FIRST_DRAWS) {
            const rng = new Rng(seed)
            expect(draws.map(() => rng.next())).toEqual(draws)
        }
    })

    test("the seed is taken as a 32-bit integer", () => {
        const a = mulberry32(1.75), b = mulberry32(1)
        const c = mulberry32(2 ** 32 + 42), d = mulberry32(42)
        for (let i = 0; i < 4; i++) {
            expect(a()).toBe(b())
            expect(c()).toBe(d())
        }
    })

    test("Scatter instance colours (the FloodFill ID contract) are unchanged", () => {
        // Captured from the old scatter/core.
        expect(instanceColor(42, 0)).toEqual([186, 11, 103])
        expect(instanceColor(7, 255)).toEqual([250, 174, 197])
    })
})
