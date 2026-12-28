/**
 * Store-rounding probe (#767). The fused dab stamp rounds a pixel between two
 * dabs in registers exactly as the target's float store would, and which
 * rounding that is gets measured per device at init. These tests hold the
 * probe to the store it describes, against references computed here in JS
 * (quantum arithmetic, independent of the shader's bit masks):
 *
 *   - each shader emulation equals the JS reference for its mode, so a wrong
 *     emulation fails here before it reaches a stroke;
 *   - the class the probe reports is the one its own readback supports, and
 *     every value the 16F store returned equals that mode's JS reference;
 *   - the probe values separate the modes (ties, either side of a tie,
 *     negatives, subnormals, the largest finite half, inf and NaN).
 *
 * kernel-parity stays the judge of the stamp itself: batched against single
 * dabs, on both the register path and the fence.
 */
import { describeIf, test, expect, skip, missing } from "./framework"
import { isGPUAvailable } from "../src/pipeline"

const f32 = new Float32Array(1)
const u32 = new Uint32Array(f32.buffer)

function floatExponent(x: number): number {
    f32[0] = x
    return ((u32[0] >>> 23) & 0xff) - 127
}

/** float -> half -> float, by quantum: `round` picks the integer multiple. */
function toHalf(x: number, round: (r: number) => number, overflowToInf: boolean): number {
    if (Number.isNaN(x) || !Number.isFinite(x)) return x
    const sign = x < 0 || Object.is(x, -0) ? -1 : 1
    const ax = Math.abs(x)
    if (ax === 0) return sign * 0
    const q = Math.pow(2, Math.max(floatExponent(ax), -14) - 10)
    let m = round(ax / q) * q
    if (m > 65504) m = overflowToInf ? Infinity : 65504
    return sign * m
}
const towardZero = (x: number) => toHalf(x, r => Math.floor(r), false)
const nearestEven = (x: number) => toHalf(x, r => {
    const fl = Math.floor(r)
    const d = r - fl
    if (d > 0.5) return fl + 1
    if (d < 0.5) return fl
    return fl % 2 === 0 ? fl : fl + 1
}, true)

/** Same stored value for the stamp: NaN matches NaN, the zeros match. */
function same(a: number, b: number): boolean {
    if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b)
    return a === b
}

describeIf(isGPUAvailable(), "store-rounding probe (#767)", () => {
    function probe() {
        const p = magerie.gpu!.storeRoundingProbe()
        if (!p || p.half === "unprobed") return skip(missing("store-rounding-probe"))
        expect(p.values.length).toBeGreaterThan(0)
        return p
    }

    test("the JS references separate the modes on the probe's own values", () => {
        // A probe set that cannot tell the modes apart would make any class a
        // guess. Pin that the inputs do: ties and their neighbours disagree.
        const p = probe()
        const differ = p.values.filter(v => !same(towardZero(v.input), nearestEven(v.input)))
        expect(differ.length).toBeGreaterThan(5)
        expect(p.values.some(v => v.input < 0 && !same(towardZero(v.input), nearestEven(v.input)))).toBe(true)
        expect(p.values.some(v => Math.abs(v.input) < Math.pow(2, -14) && v.input !== 0
            && !same(towardZero(v.input), nearestEven(v.input)))).toBe(true)
        expect(p.values.some(v => v.input === 65504)).toBe(true)
        expect(p.values.some(v => Number.isNaN(v.input))).toBe(true)
        expect(p.values.some(v => v.input === Infinity)).toBe(true)
    })

    test("each shader emulation equals its JS reference", () => {
        const p = probe()
        for (const v of p.values) {
            if (!same(v.towardZero, towardZero(v.input))) {
                throw new Error(`toward-zero emulation of ${v.input}: shader ${v.towardZero}, reference ${towardZero(v.input)}`)
            }
            if (!same(v.nearestEven, nearestEven(v.input))) {
                throw new Error(`nearest-even emulation of ${v.input}: shader ${v.nearestEven}, reference ${nearestEven(v.input)}`)
            }
        }
    })

    test("the reported class is the one the store's readback supports", () => {
        const p = probe()
        if (p.half === "failed") return skip(missing("store-rounding-probe"))
        const allTz = p.values.every(v => same(v.stored16, towardZero(v.input)))
        const allNe = p.values.every(v => same(v.stored16, nearestEven(v.input)))
        const expected = allTz && !allNe ? "toward-zero" : allNe && !allTz ? "nearest-even" : "other"
        if (p.half !== expected) {
            const odd = p.values.find(v => !same(v.stored16, towardZero(v.input)) && !same(v.stored16, nearestEven(v.input)))
            throw new Error(`${p.device}: probe says ${p.half}, readback supports ${expected}` +
                (odd ? ` (input ${odd.input} stored ${odd.stored16})` : ""))
        }
        const exact32 = p.values.every(v => same(v.stored32, v.input))
        expect(p.float32Exact).toBe(exact32)
    })
})
