// Canvas2D text + roundRect (#422 P2, closes #120's fill/measure legs).
//
// Pure-JS: parseFont shorthand subset, roundRect radii normalization + path
// decomposition. Real-GPU: fillText pixel coverage on the per-primitive
// lowering (position, align, baseline, gradient fill, clip, globalAlpha,
// rotation), measureText exactness, roundRect corner geometry, and the
// module-level text-raster cache reuse.

import { describe, describeIf, test, expect, beforeEach } from "./framework"
import {
    CanvasRenderingContext2D,
    CanvasRenderingContext2DRecorder,
    decodeCommandList,
    Op,
    parseFont,
    normalizeRoundRectRadii,
    emitRoundRectPath,
    clearTextRasterCache,
} from "../src/canvas2d"
import { _resetCanvasWarningsForTests, _textRasterCacheSizeForTests } from "../src/canvas2d/testing"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"

// parseFont (pure JS)

describe("canvas2d parseFont (#422 P2)", () => {
    test("size + family", () => {
        const f = parseFont("24px Menlo")!
        expect(f.sizePx).toBe(24)
        expect(f.family).toBe("Menlo")
        expect(f.weight).toBe(400)
        expect(f.italic).toBe(false)
    })

    test("bold italic with quoted multi-word family + fallback list", () => {
        const f = parseFont("italic bold 32px \"Helvetica Neue\", sans-serif")!
        expect(f.sizePx).toBe(32)
        expect(f.family).toBe("Helvetica Neue")
        expect(f.weight).toBe(700)
        expect(f.italic).toBe(true)
    })

    test("numeric weight and pt/em units", () => {
        expect(parseFont("600 12pt serif")!.weight).toBe(600)
        expect(parseFont("600 12pt serif")!.sizePx).toBeCloseTo(16, 5)
        expect(parseFont("1.5em sans-serif")!.sizePx).toBe(24)
    })

    test("line-height suffix is ignored; invalid strings return null", () => {
        expect(parseFont("16px/1.5 sans-serif")!.sizePx).toBe(16)
        expect(parseFont("bold sans-serif")).toBe(null)
        expect(parseFont("")).toBe(null)
    })

    test("recorder emits a NORMALIZED SET_FONT the native parsers can read (#422 P2)", () => {
        // The native FILL_TEXT parsers (D2D ParseCanvas2DFont / Metal twin) only
        // handle `<n>px` + bold/italic + first family — numeric weights and
        // pt/em sizes silently fall back to 10px there. The recorder resolves
        // the full JS subset up front and emits the narrow grammar.
        const rec = new CanvasRenderingContext2DRecorder({ width: 100, height: 100 })
        rec.font = "600 12pt \"Segoe UI\", sans-serif"
        rec.fillText("x", 0, 0)
        const fonts: string[] = []
        decodeCommandList(rec.finish(), (op, args) => {
            if (op === Op.SET_FONT) {
                const len = args[0]
                fonts.push(String.fromCharCode(...args.slice(1, 1 + len)))
            }
        })
        expect(fonts.length).toBe(1)
        expect(fonts[0]).toBe("bold 16px Segoe UI")
    })
})

// roundRect geometry (pure JS)

describe("canvas2d roundRect radii + path (#422 P2)", () => {
    test("radii forms: scalar, [a,b], [a,b,c], [a,b,c,d]", () => {
        expect(normalizeRoundRectRadii(100, 100, 8)).toEqual([8, 8, 8, 8])
        expect(normalizeRoundRectRadii(100, 100, [4, 9])).toEqual([4, 9, 4, 9])
        expect(normalizeRoundRectRadii(100, 100, [1, 2, 3])).toEqual([1, 2, 3, 2])
        expect(normalizeRoundRectRadii(100, 100, [1, 2, 3, 4])).toEqual([1, 2, 3, 4])
    })

    test("overflowing radii scale down per spec; negatives clamp to 0", () => {
        const [tl, tr] = normalizeRoundRectRadii(100, 100, 80)
        expect(tl).toBeCloseTo(50, 5)   // 80+80 > 100 -> scaled by 100/160
        expect(tr).toBeCloseTo(50, 5)
        expect(normalizeRoundRectRadii(100, 100, -5)).toEqual([0, 0, 0, 0])
    })

    test("emitRoundRectPath produces a closed path with 4 arcTo corners", () => {
        const ops: string[] = []
        const sink = {
            moveTo: () => ops.push("moveTo"),
            lineTo: () => ops.push("lineTo"),
            arcTo: () => ops.push("arcTo"),
            closePath: () => ops.push("closePath"),
        }
        emitRoundRectPath(sink, 0, 0, 100, 80, 10)
        expect(ops.filter(o => o === "arcTo").length).toBe(4)
        expect(ops[0]).toBe("moveTo")
        expect(ops[ops.length - 1]).toBe("closePath")
    })

    test("zero radii degrade to a plain 4-line rect", () => {
        const ops: string[] = []
        const sink = {
            moveTo: () => ops.push("moveTo"),
            lineTo: () => ops.push("lineTo"),
            arcTo: () => ops.push("arcTo"),
            closePath: () => ops.push("closePath"),
        }
        emitRoundRectPath(sink, 0, 0, 100, 80, 0)
        expect(ops.filter(o => o === "arcTo").length).toBe(0)
        expect(ops.filter(o => o === "lineTo").length).toBe(4)
    })
})

// Real-GPU pixel tests

describeIf(isGPUAvailable(), "canvas2d fillText / measureText / roundRect — GPU pixels (#422 P2)", () => {
    let gpu: GPUContext

    beforeEach(() => {
        _resetCanvasWarningsForTests()
        gpu = createGPUContext()!
    })

    const W = 200, H = 120

    function makeCtx() {
        const out = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        return new CanvasRenderingContext2D(gpu, { outputTextureId: out, width: W, height: H })
    }

    function readPx(texId: string, x: number, y: number): [number, number, number, number] {
        const rb = gpu.readbackTexture(texId)!
        const i = (Math.round(y) * rb.width + Math.round(x)) * 4
        return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
    }

    /** Bounding box of pixels with alpha > threshold. Null when empty. */
    function inkBBox(texId: string, thr = 32): { x0: number; y0: number; x1: number; y1: number } | null {
        const rb = gpu.readbackTexture(texId)!
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (let y = 0; y < rb.height; y++) {
            for (let x = 0; x < rb.width; x++) {
                if (rb.data[(y * rb.width + x) * 4 + 3] > thr) {
                    if (x < x0) x0 = x
                    if (y < y0) y0 = y
                    if (x > x1) x1 = x
                    if (y > y1) y1 = y
                }
            }
        }
        return x1 >= x0 ? { x0, y0, x1, y1 } : null
    }

    function done(ctx: CanvasRenderingContext2D): string {
        return ctx.getTextureId()
    }

    test("fillText paints red glyph pixels at the anchored position; bg stays transparent", () => {
        const ctx = makeCtx()
        ctx.fillStyle = "#ff0000"
        ctx.font = "48px sans-serif"
        ctx.fillText("█", 20, 80)   // U+2588 FULL BLOCK: solid ink
        const tex = done(ctx)
        const m = ctx.measureText("█")
        const [r, g, , a] = readPx(tex, 20 + m.width / 2, 60)
        expect(a > 180).toBe(true)
        expect(r > 180).toBe(true)
        expect(g < 80).toBe(true)
        expect(readPx(tex, 190, 10)[3]).toBe(0)   // far corner untouched
        gpu.releaseTexture(tex)
    })

    test("textAlign left vs center: center-aligned ink starts left of the anchor", () => {
        const mkTex = (align: "left" | "center") => {
            const ctx = makeCtx()
            ctx.fillStyle = "#ffffff"
            ctx.font = "40px sans-serif"
            ctx.textAlign = align
            ctx.fillText("██", 100, 80)
            return done(ctx)
        }
        const left = mkTex("left"), center = mkTex("center")
        const bLeft = inkBBox(left)!, bCenter = inkBBox(center)!
        // Left-aligned: ink begins at the anchor. Center: shifted half a width left.
        expect(bLeft.x0 >= 98).toBe(true)
        expect(bCenter.x0 < 98).toBe(true)
        const w = bLeft.x1 - bLeft.x0
        expect(Math.abs((bCenter.x0 + w / 2) - 100) < 6).toBe(true)
        gpu.releaseTexture(left); gpu.releaseTexture(center)
    })

    test("textBaseline: alphabetic ink sits above the anchor; top ink sits below", () => {
        const mkTex = (baseline: "alphabetic" | "top") => {
            const ctx = makeCtx()
            ctx.fillStyle = "#ffffff"
            ctx.font = "40px sans-serif"
            ctx.textBaseline = baseline
            ctx.fillText("█", 40, 60)
            return done(ctx)
        }
        const alpha = mkTex("alphabetic"), top = mkTex("top")
        const bA = inkBBox(alpha)!, bT = inkBBox(top)!
        expect(bA.y0 < 60 && bA.y0 < bT.y0).toBe(true)   // alphabetic: glyph mass above y
        expect(bT.y0 >= 55).toBe(true)                    // top: glyph starts at/under y
        gpu.releaseTexture(alpha); gpu.releaseTexture(top)
    })

    test("gradient fillStyle applies to text (left of glyph differs from right)", () => {
        const ctx = makeCtx()
        const grad = ctx.createLinearGradient(0, 0, W, 0)
        grad.addColorStop(0, "rgb(255, 0, 0)")
        grad.addColorStop(1, "rgb(0, 0, 255)")
        ctx.fillStyle = grad
        ctx.font = "48px sans-serif"
        ctx.fillText("████", 10, 80)
        const tex = done(ctx)
        const b = inkBBox(tex)!
        const leftPx = readPx(tex, b.x0 + 3, (b.y0 + b.y1) / 2)
        const rightPx = readPx(tex, b.x1 - 3, (b.y0 + b.y1) / 2)
        expect(leftPx[3] > 150 && rightPx[3] > 150).toBe(true)
        // Red dominates on the left, blue on the right.
        expect(leftPx[0] > leftPx[2]).toBe(true)
        expect(rightPx[2] > rightPx[0]).toBe(true)
        gpu.releaseTexture(tex)
    })

    test("clip() masks text; globalAlpha attenuates glyph alpha", () => {
        const ctx = makeCtx()
        ctx.beginPath()
        ctx.rect(0, 0, 100, H)   // clip to the LEFT half
        ctx.clip()
        ctx.fillStyle = "#ffffff"
        ctx.globalAlpha = 0.5
        ctx.font = "48px sans-serif"
        ctx.fillText("████████", 10, 80)   // spans both halves unclipped
        const tex = done(ctx)
        const clipped = readPx(tex, 150, 60)
        expect(clipped[3] < 16).toBe(true)              // right half clipped away
        const inked = readPx(tex, 40, 60)
        expect(inked[3] > 80 && inked[3] < 200).toBe(true)   // ~0.5 alpha ink
        gpu.releaseTexture(tex)
    })

    test("rotation: 90deg-rotated text's ink bbox is taller than wide", () => {
        const ctx = makeCtx()
        ctx.fillStyle = "#ffffff"
        ctx.font = "36px sans-serif"
        ctx.translate(100, 60)
        ctx.rotate(Math.PI / 2)
        ctx.fillText("████", 0, 0)
        const tex = done(ctx)
        const b = inkBBox(tex)!
        expect((b.y1 - b.y0) > (b.x1 - b.x0)).toBe(true)
        gpu.releaseTexture(tex)
    })

    test("measureText: exact engine width, additive across repetition, CTM-independent", () => {
        const ctx = makeCtx()
        ctx.font = "40px sans-serif"
        const one = ctx.measureText("█").width
        const two = ctx.measureText("██").width
        expect(one > 10).toBe(true)
        expect(Math.abs(two - 2 * one) < 2).toBe(true)
        ctx.scale(3, 3)
        expect(Math.abs(ctx.measureText("█").width - one) < 0.01).toBe(true)   // spec: no CTM effect
        expect(ctx.measureText("").width).toBe(0)
        const m = ctx.measureText("█")
        expect(m.actualBoundingBoxAscent > 0 && m.actualBoundingBoxDescent >= 0).toBe(true)
        const tex = done(ctx)
        gpu.releaseTexture(tex)
    })

    test("maxWidth squeezes wide text into the given width", () => {
        const ctx = makeCtx()
        ctx.fillStyle = "#ffffff"
        ctx.font = "40px sans-serif"
        const natural = ctx.measureText("████████").width
        expect(natural > 100).toBe(true)
        ctx.fillText("████████", 10, 80, 60)
        const tex = done(ctx)
        const b = inkBBox(tex)!
        expect((b.x1 - b.x0) <= 64).toBe(true)   // squeezed to ~60px (+AA slack)
        gpu.releaseTexture(tex)
    })

    test("text raster cache: repeated fillText of one string mints one raster", () => {
        clearTextRasterCache()
        const ctx = makeCtx()
        ctx.fillStyle = "#ffffff"
        ctx.font = "32px sans-serif"
        ctx.fillText("cache-me", 10, 40)
        const after1 = _textRasterCacheSizeForTests()
        ctx.fillText("cache-me", 10, 80)
        ctx.fillText("cache-me", 10, 100)
        expect(_textRasterCacheSizeForTests()).toBe(after1)
        const tex = done(ctx)
        gpu.releaseTexture(tex)
        clearTextRasterCache()
    })

    test("roundRect: interior + edge midpoints filled, sharp-corner region empty", () => {
        const ctx = makeCtx()
        ctx.fillStyle = "#00ff00"
        ctx.beginPath()
        ctx.roundRect(20, 10, 160, 100, 30)
        ctx.fill()
        const tex = done(ctx)
        expect(readPx(tex, 100, 60)[3] > 200).toBe(true)    // centre
        expect(readPx(tex, 100, 12)[3] > 200).toBe(true)    // top edge midpoint
        expect(readPx(tex, 22, 60)[3] > 200).toBe(true)     // left edge midpoint
        expect(readPx(tex, 23, 13)[3] < 32).toBe(true)      // inside the sharp corner, outside the r=30 arc
        gpu.releaseTexture(tex)
    })
})
