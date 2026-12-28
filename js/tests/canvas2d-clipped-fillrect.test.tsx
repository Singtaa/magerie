// A clipped Canvas 2D fillRect is one call, rounded once (#1078).
//
// The affine blit reads the clip at each pixel and blends in float, so a
// frame of 190 clipped rects at 1920x1080 costs ~19 ms (renderer2d-frame-cost
// "framed"). The staged fallback stores the rect (8-bit), masks it by the
// clip with applyMask (8-bit again) and blends.
//
// Two claims, neither checked against the kernel's own output:
// - Source-over: each pixel is within half a level of the exact composite,
//   computed here in float64 from what both paths start from: the backdrop
//   bytes, the fill colour as its 1x1 texture stores it and the rect's
//   coverage (the 4-tap count; both read from the rect drawn unclipped over
//   transparent), and the clip byte (read with the staged path). The staged path misses this at
//   anti-aliased edges, since it rounds twice before the blend.
// - Every blend mode: within 1 level of the staged path on edges, and the
//   staged path's bytes exactly where the fill and the clip both cover the
//   whole pixel. That is the tolerance the evidence on #1078 measured.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { _resetCanvasWarningsForTests, _setClippedFillRectOneCallForTests } from "../src/canvas2d/testing"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"

const W = 160, H = 120

const MODES = [
    "source-over", "multiply", "screen", "overlay", "lighter",
    "color-dodge", "color-burn", "darken", "lighten", "difference", "exclusion",
    "hue", "saturation", "color", "luminosity", "soft-light", "hard-light",
]

type Rect = { x: number; y: number; w: number; h: number; r: number; g: number; b: number; a: number; at?: { x: number; y: number; rot: number } }

/** Fractional edges, a rotation, a rect the canvas edge cuts, opaque and
 *  translucent colours. */
const RECTS: Rect[] = [
    { x: 12.3, y: 8.6, w: 70.2, h: 50.9, r: 200, g: 30, b: 160, a: 0.8 },
    { x: -40, y: -20, w: 90, h: 45, r: 48, g: 224, b: 160, a: 1, at: { x: 100.5, y: 70.25, rot: 0.4 } },
    { x: W - 20.5, y: -10, w: 40, h: 60, r: 255, g: 255, b: 255, a: 0.5 },
    { x: 30.37, y: 22.61, w: 96.5, h: 70.25, r: 40, g: 200, b: 230, a: 0.2 },
]

function backdrop(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = "rgba(30, 90, 200, 0.85)"
    ctx.fillRect(0, 0, W / 2, H)
    ctx.fillStyle = "rgba(240, 180, 40, 0.5)"
    ctx.fillRect(W / 2, 0, W / 2, H)
    ctx.fillStyle = "rgb(250, 250, 250)"
    ctx.fillRect(20, 70, 120, 18)
}

/** canvas2d-rect-composite's two stacked clips: an anti-aliased circle the
 *  canvas edge cuts, and a rotated rect. */
function clipTwice(ctx: CanvasRenderingContext2D): void {
    ctx.beginPath()
    ctx.arc(95.25, 50.75, 70.4, 0, Math.PI * 2)
    ctx.clip()
    ctx.translate(78.5, 61.25)
    ctx.rotate(0.3)
    ctx.beginPath()
    ctx.rect(-66.4, -41.7, 128.9, 79.3)
    ctx.clip()
    ctx.resetTransform()
}

function fill(ctx: CanvasRenderingContext2D, r: Rect, style?: string): void {
    ctx.fillStyle = style ?? `rgba(${r.r}, ${r.g}, ${r.b}, ${r.a})`
    ctx.save()
    if (r.at) {
        ctx.translate(r.at.x, r.at.y)
        ctx.rotate(r.at.rot)
    }
    ctx.fillRect(r.x, r.y, r.w, r.h)
    ctx.restore()
}

describeIf(isGPUAvailable(), "Canvas 2D: a clipped fillRect is one call, rounded once (#1078)", () => {
    let gpu: GPUContext
    let oneCall: { ran: number }

    beforeEach(() => {
        _resetCanvasWarningsForTests()
        const real = createGPUContext()!
        oneCall = { ran: 0 }
        gpu = {
            ...real,
            blitTextureAffineClipped: (...a: Parameters<GPUContext["blitTextureAffineClipped"]>) => {
                const ran = real.blitTextureAffineClipped(...a)
                if (ran) oneCall.ran++
                return ran
            },
        }
    })
    afterEach(() => _setClippedFillRectOneCallForTests(true))

    /** The canvas's bytes after the backdrop, the clip (when `clipped`) and
     *  `draw`, on the one-call path or the staged one. */
    function render(draw: (ctx: CanvasRenderingContext2D) => void, opts: { clipped: boolean; oneCallOn: boolean; mode?: string; alpha?: number }): Uint8Array {
        _setClippedFillRectOneCallForTests(opts.oneCallOn)
        const out = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: out, width: W, height: H })
        backdrop(ctx)
        if (opts.clipped) clipTwice(ctx)
        ctx.globalCompositeOperation = opts.mode ?? "source-over"
        ctx.globalAlpha = opts.alpha ?? 1
        draw(ctx)
        const id = ctx.getTextureId()
        const bytes = gpu.readbackTexture(id)!.data.slice()
        gpu.releaseTexture(id)
        _setClippedFillRectOneCallForTests(true)
        return bytes
    }

    /** `r` drawn unclipped over transparent, in `style`. */
    function alone(r: Rect, style?: string): Uint8Array {
        const out = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: out, width: W, height: H })
        fill(ctx, r, style)
        const id = ctx.getTextureId()
        const d = gpu.readbackTexture(id)!.data.slice()
        gpu.releaseTexture(id)
        return d
    }

    /** Alpha of `r` in opaque white: 255 x the 4-tap count / 4, per pixel. */
    function coverage(r: Rect): Uint8Array {
        const d = alone(r, "#ffffff")
        const cov = new Uint8Array(W * H)
        for (let p = 0; p < W * H; p++) cov[p] = d[p * 4 + 3]
        return cov
    }

    /** The fill's stored colour, premultiplied, 0..1: `r` alone at a pixel
     *  it covers whole, where the blend over transparent returns it as is. */
    function storedColour(r: Rect, cov: Uint8Array): number[] {
        const d = alone(r)
        const p = cov.indexOf(255)
        return [0, 1, 2, 3].map(ch => d[p * 4 + ch] / 255)
    }

    /** The clip's byte per pixel: opaque white over transparent, through the
     *  staged path (an exact copy of the mask since #1076), never the one
     *  under test. */
    function clipBytes(): Uint8Array {
        _setClippedFillRectOneCallForTests(false)
        const out = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: out, width: W, height: H })
        clipTwice(ctx)
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(0, 0, W, H)
        const id = ctx.getTextureId()
        const d = gpu.readbackTexture(id)!.data
        gpu.releaseTexture(id)
        _setClippedFillRectOneCallForTests(true)
        const clip = new Uint8Array(W * H)
        for (let p = 0; p < W * H; p++) clip[p] = d[p * 4 + 3]
        return clip
    }

    test("source-over: every pixel within half a level of the exact composite", () => {
        const base = render(() => {}, { clipped: false, oneCallOn: true })
        const clip = clipBytes()
        const ALPHA = 0.75
        const off: string[] = []
        let ranBefore = 0
        for (const r of RECTS) {
            ranBefore = oneCall.ran
            const got = render(ctx => fill(ctx, r), { clipped: true, oneCallOn: true, alpha: ALPHA })
            // Liveness: this rect took the one call.
            expect(`one call ran ${oneCall.ran - ranBefore}`).toBe("one call ran 1")
            const cov = coverage(r)
            const top = storedColour(r, cov)
            let worst = 0, at = "", touched = 0
            for (let p = 0; p < W * H; p++) {
                const k = (Math.round(cov[p] / 63.75) / 4) * (clip[p] / 255) * ALPHA
                if (k > 0 && k < 1) touched++
                for (let ch = 0; ch < 4; ch++) {
                    const exact = 255 * (top[ch] * k + (base[p * 4 + ch] / 255) * (1 - top[3] * k))
                    const err = Math.abs(got[p * 4 + ch] - exact)
                    if (err > worst) { worst = err; at = `(${p % W}, ${Math.floor(p / W)}) ch ${ch}: ${got[p * 4 + ch]} vs ${exact.toFixed(3)}` }
                }
            }
            // Liveness: the rect has partial-coverage pixels, where the
            // two paths differ.
            expect(`partial pixels ${touched > 50 ? "50+" : touched}`).toBe("partial pixels 50+")
            if (worst > 0.501) off.push(`rect ${RECTS.indexOf(r)}: ${worst.toFixed(3)} at ${at}`)
        }
        expect(`off by more than half a level: ${off.length ? off.join("; ") : "none"}`).toBe("off by more than half a level: none")
    })

    test("every blend mode: the staged path's bytes where fill and clip cover the pixel, within 1 elsewhere", () => {
        const clip = clipBytes()
        const covs = RECTS.map(coverage)
        const off: string[] = []
        let edgeDiffs = 0
        const ranBefore = oneCall.ran
        for (const mode of MODES) {
            const draw = (ctx: CanvasRenderingContext2D) => { for (const r of RECTS) fill(ctx, r) }
            const one = render(draw, { clipped: true, oneCallOn: true, mode, alpha: 0.75 })
            const staged = render(draw, { clipped: true, oneCallOn: false, mode, alpha: 0.75 })
            let inner = 0, over = 0, first = ""
            for (let p = 0; p < W * H; p++) {
                const whole = clip[p] === 255 && covs.every(c => c[p] === 0 || c[p] === 255)
                for (let ch = 0; ch < 4; ch++) {
                    const d = Math.abs(one[p * 4 + ch] - staged[p * 4 + ch])
                    if (d === 0) continue
                    if (whole) inner++
                    else if (d > 1) over++
                    else edgeDiffs++
                    if (!first && (whole || d > 1)) first = `(${p % W}, ${Math.floor(p / W)}) ch ${ch}: ${one[p * 4 + ch]} vs ${staged[p * 4 + ch]}`
                }
            }
            if (inner || over) off.push(`${mode}: ${inner} covered bytes differ, ${over} edge bytes by 2+, first ${first}`)
        }
        // Liveness: every rect in every mode took the one call, and the
        // staged run did not.
        expect(`one call ran ${oneCall.ran - ranBefore}`).toBe(`one call ran ${MODES.length * RECTS.length}`)
        // ...and the two paths do differ somewhere, so this compares two paths.
        expect(`edge bytes that differ by 1: ${edgeDiffs > 0}`).toBe("edge bytes that differ by 1: true")
        expect(`modes off: ${off.length ? off.join("; ") : "none"}`).toBe("modes off: none")
    })
})
