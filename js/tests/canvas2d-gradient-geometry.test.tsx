// A Canvas 2D gradient in the lowering keeps its geometry (#125): a linear
// gradient spans its two points, a radial gradient its two circles, a conic
// gradient turns about its centre from its start angle, all in user space
// under the transform at fill time. Renderer2D runs the lowering on the Mac
// at pixel ratio 2, so the scaled cases are the production path there.

import { describeIf, test, expect, beforeEach } from "./framework"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { _resetCanvasWarningsForTests } from "../src/canvas2d/testing"
import type { CanvasGradient } from "../src/canvas2d"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"

type Ctx = CanvasRenderingContext2D
type Pixel = [number, number, number, number]

const WHITE = "rgb(255, 255, 255)"
const BLACK = "rgb(0, 0, 0)"
/** One dither step and the 8-bit rounding either side of it. */
const TOL = 3

/** The canvas spec's two-circle gradient: the largest omega whose circle
 *  passes through (px, py) with a radius >= 0, or null where it paints nothing. */
function twoCircleOmega(px: number, py: number, x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): number | null {
    const cdx = x1 - x0, cdy = y1 - y0, dr = r1 - r0
    const pdx = px - x0, pdy = py - y0
    const a = cdx * cdx + cdy * cdy - dr * dr
    const b = pdx * cdx + pdy * cdy + r0 * dr
    const c = pdx * pdx + pdy * pdy - r0 * r0
    const candidates: number[] = []
    if (Math.abs(a) < 1e-6) {
        if (Math.abs(b) > 1e-6) candidates.push(c / (2 * b))
    } else {
        const disc = b * b - a * c
        if (disc < 0) return null
        const s = Math.sqrt(disc)
        candidates.push((b + s) / a, (b - s) / a)
    }
    candidates.sort((m, n) => n - m)
    for (const w of candidates) if (r0 + w * dr >= 0) return w
    return null
}

/** White -> black, opaque: the grey a ramp position should land on. */
function grey(t: number): number {
    return Math.round(255 * (1 - Math.min(1, Math.max(0, t))))
}

describeIf(isGPUAvailable(), "Canvas 2D: gradient geometry in the lowering (#125)", () => {
    let gpu: GPUContext

    beforeEach(() => {
        _resetCanvasWarningsForTests()
        gpu = createGPUContext()!
    })

    /** Fills the whole canvas with the gradient `make` builds after `setup`
     *  set the transform; returns the RGBA at a device pixel. */
    function fill(w: number, h: number, setup: (ctx: Ctx) => void, make: (ctx: Ctx) => CanvasGradient): (x: number, y: number) => Pixel {
        const out = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: out, width: w, height: h })
        setup(ctx)
        const grad = make(ctx)
        ctx.fillStyle = grad
        // The transform at fill time places the gradient (the spec), so fill
        // under it, with a rect that covers the whole device canvas.
        ctx.fillRect(-1000, -1000, 2000, 2000)
        const id = ctx.getTextureId()
        const rb = gpu.readbackTexture(id)!
        gpu.releaseTexture(id)
        return (x, y) => {
            const i = (y * rb.width + x) * 4
            return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
        }
    }

    function expectGrey(p: Pixel, value: number, label: string): void {
        expect(p[3]).toBe(255)
        if (Math.abs(p[0] - value) > TOL) throw new Error(`${label}: red ${p[0]}, expected ${value} +/- ${TOL}`)
    }

    test("a linear gradient spans its two points, solid either side", () => {
        const at = fill(100, 20, () => {}, ctx => {
            const g = ctx.createLinearGradient(20, 0, 60, 0)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        expectGrey(at(10, 10), 255, "before the start point")
        expectGrey(at(40, 10), grey((40.5 - 20) / 40), "halfway")
        expectGrey(at(80, 10), 0, "past the end point")
    })

    test("a linear gradient follows the transform", () => {
        const at = fill(100, 100, ctx => {
            ctx.translate(50, 50)
            ctx.rotate(Math.PI / 2)
        }, ctx => {
            // User +x is device +y after the quarter turn.
            const g = ctx.createLinearGradient(0, 0, 40, 0)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        expectGrey(at(20, 40), 255, "above the start")
        expectGrey(at(20, 70), grey((70.5 - 50) / 40), "along the turned axis")
        // Liveness for the axis: x moves nothing.
        expectGrey(at(80, 70), grey((70.5 - 50) / 40), "same row, other side")
        expectGrey(at(20, 95), 0, "past the end")
    })

    test("a linear gradient whose points coincide paints nothing", () => {
        const at = fill(40, 10, () => {}, ctx => {
            const g = ctx.createLinearGradient(20, 5, 20, 5)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        expect(at(5, 5)[3]).toBe(0)
        expect(at(30, 5)[3]).toBe(0)
    })

    test("a radial gradient reaches its end colour at the outer radius", () => {
        const at = fill(100, 100, () => {}, ctx => {
            const g = ctx.createRadialGradient(50, 50, 0, 50, 50, 20)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        expectGrey(at(50, 50), grey(Math.hypot(0.5, 0.5) / 20), "centre")
        expectGrey(at(60, 50), grey(Math.hypot(10.5, 0.5) / 20), "half the radius")
        expectGrey(at(75, 50), 0, "outside the outer circle")
        // A circle, not an ellipse: the same distance down as across.
        expectGrey(at(50, 60), grey(Math.hypot(0.5, 10.5) / 20), "half the radius, down")
    })

    test("a radial gradient starts at its inner radius", () => {
        const at = fill(100, 100, () => {}, ctx => {
            const g = ctx.createRadialGradient(50, 50, 10, 50, 50, 30)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        expectGrey(at(55, 50), 255, "inside the inner circle")
        expectGrey(at(70, 50), grey((Math.hypot(20.5, 0.5) - 10) / 20), "between the circles")
        expectGrey(at(85, 50), 0, "outside the outer circle")
    })

    test("under ctx.scale(2, 2), as Renderer2D runs it on the Mac, the circle scales with the canvas", () => {
        const at = fill(200, 200, ctx => ctx.scale(2, 2), ctx => {
            const g = ctx.createRadialGradient(50, 50, 0, 50, 50, 25)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        // Device centre (100, 100), device radius 50.
        expectGrey(at(100, 100), grey(Math.hypot(0.5, 0.5) / 50), "centre")
        expectGrey(at(125, 100), grey(Math.hypot(25.5, 0.5) / 50), "half the radius")
        expectGrey(at(160, 100), 0, "outside")
    })

    test("a radial gradient under a non-uniform scale is an ellipse", () => {
        const at = fill(200, 100, ctx => ctx.scale(2, 1), ctx => {
            const g = ctx.createRadialGradient(50, 50, 0, 50, 50, 20)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        // Device radius 40 across, 20 down.
        expectGrey(at(120, 50), grey(Math.hypot(20.5 / 2, 0.5) / 20), "half across")
        expectGrey(at(100, 60), grey(Math.hypot(0.25, 10.5) / 20), "half down")
        expectGrey(at(100, 75), 0, "past the short radius")
    })

    test("a focus inside the end circle (an offset highlight) follows the spec's omega", () => {
        const geo = [40, 50, 0, 50, 50, 30] as const
        const at = fill(100, 100, () => {}, ctx => {
            const g = ctx.createRadialGradient(...geo)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        for (const [x, y] of [[40, 50], [50, 50], [60, 50], [30, 50], [45, 35], [70, 70]] as const) {
            const w = twoCircleOmega(x + 0.5, y + 0.5, ...geo)
            if (w === null) throw new Error(`fixture point (${x}, ${y}) has no circle`)
            expectGrey(at(x, y), grey(w), `offset focus (${x}, ${y})`)
        }
        expectGrey(at(85, 50), 0, "outside the end circle")
    })

    test("a focus outside the end circle draws the spec's cone, and nothing outside it", () => {
        const geo = [30, 50, 0, 60, 50, 20] as const
        const at = fill(100, 100, () => {}, ctx => {
            const g = ctx.createRadialGradient(...geo)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        // Inside the cone the ramp is the spec's omega (past 1 near the end
        // circle, where a larger circle of the cone covers the point).
        for (const [x, y] of [[31, 50], [33, 50], [35, 51], [34, 48], [75, 50]] as const) {
            const w = twoCircleOmega(x + 0.5, y + 0.5, ...geo)
            if (w === null) throw new Error(`fixture point (${x}, ${y}) is outside the cone`)
            expectGrey(at(x, y), grey(w), `cone (${x}, ${y})`)
        }
        // Behind the focus and beside the cone: no circle passes through.
        expect(twoCircleOmega(10.5, 50.5, ...geo)).toBe(null)
        expect(at(10, 50)[3]).toBe(0)
        expect(twoCircleOmega(45.5, 20.5, ...geo)).toBe(null)
        expect(at(45, 20)[3]).toBe(0)
    })

    test("two equal circles paint nothing", () => {
        const at = fill(40, 40, () => {}, ctx => {
            const g = ctx.createRadialGradient(20, 20, 10, 20, 20, 10)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        expect(at(20, 20)[3]).toBe(0)
        expect(at(2, 2)[3]).toBe(0)
    })

    test("a conic gradient turns clockwise from its start angle about its centre", () => {
        const start = Math.PI / 4
        const at = fill(200, 200, ctx => ctx.scale(2, 2), ctx => {
            const g = ctx.createConicGradient(start, 50, 50)
            g.addColorStop(0, WHITE)
            g.addColorStop(1, BLACK)
            return g
        })
        // Device centre (100, 100).
        const conicT = (x: number, y: number) => {
            const a = Math.atan2(y + 0.5 - 100, x + 0.5 - 100) - start
            const t = a / (2 * Math.PI)
            return t - Math.floor(t)
        }
        for (const [x, y] of [[130, 100], [100, 140], [60, 100], [100, 60], [80, 130]] as const) {
            expectGrey(at(x, y), grey(conicT(x, y)), `conic (${x}, ${y})`)
        }
    })
})
