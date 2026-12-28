// The in-flight stroke buffer holds sub-LSB dab increments (#574 Phase B).
//
// Dabs accumulate into the stroke buffer across a whole stroke and composite
// onto the 8-bit layer ONCE at CommitStroke. While that buffer was 8-bit, an
// increment smaller than 1/255 rounded to zero every time, so a low-flow
// stroke deposited NOTHING no matter how long you scrubbed. Measured before
// the fix, centre alpha after N dabs inside one stroke with buildup + grain:
//
//     flow 0.01  -> 1, 3, 3, 3, 3      (converges, fine)
//     flow 0.004 -> 0, 0, 0, 0, 0      (deposits nothing)
//     flow 0.002 -> 0, 0, 0, 0, 0      (deposits nothing)
//
// That range is reachable: the shipped Ink brush's macros bottom out at an
// effective dab alpha of 0.0065 (opacityMin 0.01 x flow 0.65), measured
// through the real pointer path.
//
// Storage is deliberately NOT widened - the layer stays 8-bit - so the fix is
// that the STROKE now accumulates and lands, not that the layer holds more
// precision. #328 covers storage and is parked.

import { describe, test, expect, describeIf } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"

/** Centre alpha after `n` dabs inside ONE stroke at `flow`. */
function scrub(n: number, flow: number): number {
    const gray = magerie.gpu!.createBlankTexture(8, 8, 0.4, 0.4, 0.4, 1)
    const opts = brushSettingsToCanvasStrokeOpts({
        size: 12,
        color: { r: 0, g: 0, b: 0 },
        opacity: 1,
        spacing: 0.1,
        blendMode: "normal",
        buildup: 1,
        grainTextureId: gray,
        grainMode: "texturized",
        grainDepth: 1.0,
        grainScale: 1.0,
        grade: 0,
    })
    const h = magerie.canvas!.create(16, 16)!
    const layer = h.addLayer()
    const tex = h.layerTextureId(layer)
    h.beginStroke(layer, opts)
    for (let i = 0; i < n; i++) h.dab(8, 8, 6, flow, 0)
    h.commitStroke()
    const rb = magerie.gpu!.readbackTexture(tex)!
    const a = rb.data[(8 * rb.width + 8) * 4 + 3]
    h.release()
    magerie.gpu!.releaseTexture(gray)
    return a
}

describeIf(isGPUAvailable(), "in-flight stroke buffer precision (#574 Phase B)", () => {
    test("a sub-LSB-per-dab stroke still deposits ink", () => {
        // Each dab contributes well under one 8-bit level. Thirty of them used
        // to land on exactly 0. The assertion is deliberately just "> 0": the
        // fix is that the stroke EXISTS, not that it hits a particular value.
        expect(scrub(30, 0.004)).toBeGreaterThan(0)
        expect(scrub(30, 0.002)).toBeGreaterThan(0)
    })

    test("flow is still a control down where it used to be dead", () => {
        // Liveness for the assertion above, and the property that was ACTUALLY
        // broken. "> 0" alone would be satisfied by a change that slammed every
        // low-flow stroke to some constant - which is what the old behaviour
        // effectively did, just at zero: 0.004 and 0.002 both deposited 0 and
        // were indistinguishable, so halving the flow changed nothing.
        //
        // Measured after the fix (30 dabs): 0.002 -> 1, 0.006 -> 2, 0.01 -> 3,
        // 0.02 -> 5. Ordered and distinguishable, so the control is alive.
        const a = scrub(30, 0.002)
        const b = scrub(30, 0.006)
        const c = scrub(30, 0.01)
        const d = scrub(30, 0.02)
        expect(b).toBeGreaterThan(a)
        expect(c).toBeGreaterThan(b)
        expect(d).toBeGreaterThan(c)
    })

    test("scrubbing accumulates toward the envelope", () => {
        // The other half: within one stroke, more dabs deposit more, up to the
        // dab envelope. At flow 0.002 two dabs land on 0 and ten reach 1 - the
        // partial sums now survive between dabs instead of rounding away.
        expect(scrub(10, 0.002)).toBeGreaterThan(scrub(2, 0.002))
    })

    test("flows that already worked are unchanged", () => {
        // The guard against over-reach. Flow 0.01 converged correctly to the
        // dab envelope before this change; it must still land there, or the
        // stroke buffer's semantics moved rather than just its precision.
        expect(scrub(30, 0.01)).toBe(3)
    })
})
