// The paint model (#639 phase A1).
//
// `VectorPathStyle.fill` / `.stroke` hold a `VectorPaint`: a plain colour
// string, or a gradient object. A discriminated union rather than a widened
// string or a `fillGradient` side-car, because the union is the only shape
// where handing a gradient to a code path that does not handle one is a
// COMPILE error - and 13 files read a member's paint.
//
// Nothing RENDERS a gradient yet (#639 A2/A4): every consumer draws
// `paintToSolid`, so the data is preserved and the picture is unchanged.

import { describe, test, expect } from "./framework"
import { isGradientPaint, paintToSolid } from "../src/graph-model"
import type { VectorGradientPaint } from "../src/graph-model"
import { parseLottieSource, importLottie } from "../src/lottie"
import type { LottieAnimation } from "../src/lottie"

const GRAD: VectorGradientPaint = {
    kind: "linear",
    stops: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }],
}

describe("vector paint - the union", () => {
    test("a plain colour is still a paint, so every old document is unchanged", () => {
        expect(isGradientPaint("#ff0000")).toBe(false)
        expect(isGradientPaint("none")).toBe(false)
        expect(paintToSolid("#ff0000")).toBe("#ff0000")
        expect(paintToSolid("none")).toBe("none")
        expect(paintToSolid(undefined)).toBe("none")
    })

    test("a gradient narrows, and flattens to its FIRST stop", () => {
        expect(isGradientPaint(GRAD)).toBe(true)
        // The first stop, not an average: it is what the eye reads as the
        // colour at the start of the ramp, and an average of two stops is a
        // colour that appears nowhere in the gradient.
        expect(paintToSolid(GRAD)).toBe("#ff0000")
        expect(paintToSolid({ kind: "radial", stops: [] })).toBe("none")
    })
})

// Lottie `gf` / `gs` import. The four demo files carry no gradients at all
// (docs/archive/design/frame-authoring-design.md 4b), so this is a synthetic file - which is
// also the only way to pin the alpha ramp, which real files rarely use.

function gradientFile(ty: "gf" | "gs", t: 1 | 2, k: number[], p: number): LottieAnimation {
    return {
        fr: 30, ip: 0, op: 30, w: 100, h: 100,
        layers: [{
            ty: 4, ind: 1, nm: "G", ip: 0, op: 30, ks: {},
            shapes: [
                { ty: "rc", p: { a: 0, k: [50, 50] }, s: { a: 0, k: [40, 40] }, r: 0 },
                { ty, o: { a: 0, k: 100 }, w: { a: 0, k: 4 },
                  s: { a: 0, k: [0, 0] }, e: { a: 0, k: [10, 0] },
                  t, g: { p, k: { a: 0, k } } } as never,
            ],
        }],
    }
}

describe("vector paint - Lottie gradients import as gradients", () => {
    let n = 0
    const opts = () => ({ newId: () => `g${++n}`, frameId: "vf1" })

    test("a linear gf becomes a linear paint with its stops and angle", () => {
        // Two stops: red at 0, blue at 1.
        const r = importLottie(gradientFile("gf", 1, [0, 1, 0, 0, 1, 0, 0, 1], 2), opts())
        const fill = r.paths[0].style.fill
        expect(isGradientPaint(fill)).toBe(true)
        if (!isGradientPaint(fill)) return
        expect(fill.kind).toBe("linear")
        expect(fill.stops.length).toBe(2)
        expect(fill.stops[0].color).toBe("#ff0000")
        expect(fill.stops[1].color).toBe("#0000ff")
        // s=(0,0) -> e=(10,0) is a left-to-right ramp: angle 0.
        expect(Math.abs(fill.angle ?? 0) < 1e-6).toBe(true)
    })

    test("t=2 is radial, and a gs gradient lands on the STROKE", () => {
        const r = importLottie(gradientFile("gs", 2, [0, 1, 1, 1, 1, 0, 0, 0], 2), opts())
        const stroke = r.paths[0].style.stroke
        expect(isGradientPaint(stroke)).toBe(true)
        if (!isGradientPaint(stroke)) return
        expect(stroke.kind).toBe("radial")
        // A radial has no axis, so no angle is stored.
        expect(stroke.angle).toBe(undefined)
    })

    test("the separate ALPHA ramp is sampled onto the colour stops", () => {
        // Two colour stops, then two alpha stops: opaque at 0, clear at 1.
        const k = [0, 1, 0, 0, 1, 0, 0, 1, /* alpha */ 0, 1, 1, 0]
        const r = importLottie(gradientFile("gf", 1, k, 2), opts())
        const fill = r.paths[0].style.fill
        expect(isGradientPaint(fill)).toBe(true)
        if (!isGradientPaint(fill)) return
        expect(fill.stops[0].alpha).toBe(1)
        expect(fill.stops[1].alpha).toBe(0)
    })

    test("it still counts as a loss while the ramp is not DRAWN", () => {
        const r = importLottie(gradientFile("gf", 1, [0, 1, 0, 0, 1, 0, 0, 1], 2), opts())
        // The data is preserved now; the count is about the render, and goes
        // away with #639 A2/A4.
        expect(r.stats.flattenedPaints).toBe(1)
        expect(r.lossy).toBe(true)
    })
})
