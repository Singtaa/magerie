// Canvas2D recorder <-> lowering-context parity (#401).
//
// The drift pin below is the whole point of the shared Canvas2DContext interface:
// the typed `const a: Canvas2DContext = <instance>` assignments are a COMPILE-TIME
// gate - if either class stops implementing a member of the interface, tsc fails
// here (and in the whole suite's type-check gate). The runtime tests pin the three
// members the recorder gained in #401 (getTransform, isPointInPath, isPointInStroke)
// and assert the recorder agrees with the lowering context for the same inputs.

import { describe, test, expect } from "./framework"
import {
    CanvasRenderingContext2D,
    CanvasRenderingContext2DRecorder,
    type Canvas2DContext,
} from "../src/canvas2d"
import { _resetCanvasWarningsForTests } from "../src/canvas2d/testing"
import { createMockGPU } from "./test-helpers"

function makeCtx(width = 100, height = 100): CanvasRenderingContext2D {
    _resetCanvasWarningsForTests()
    const { gpu } = createMockGPU({
        readbackTexture: () => ({ width, height, data: new Uint8Array(width * height * 4) }),
    })
    return new CanvasRenderingContext2D(gpu, { outputTextureId: "out", width, height, warn: () => {} })
}
const makeRec = (width = 100, height = 100): CanvasRenderingContext2DRecorder =>
    new CanvasRenderingContext2DRecorder({ width, height, warn: () => {} })

describe("Canvas2DContext drift pin (#401)", () => {
    test("both the lowering context and the recorder implement Canvas2DContext", () => {
        // The typed assignments are the compile-time drift gate. If either class
        // drifts from the interface, the tsc gate fails on these lines.
        const a: Canvas2DContext = makeCtx(80, 40)
        const b: Canvas2DContext = makeRec(80, 40)
        expect(a.width).toBe(80)
        expect(b.width).toBe(80)
        expect(a.canvas.height).toBe(40)
        expect(b.canvas.height).toBe(40)
    })
})

describe("recorder getTransform mirror (#401)", () => {
    test("starts at identity", () => {
        expect(makeRec().getTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
    })

    test("mirrors the lowering context through translate/scale/rotate + save/restore", () => {
        const ctx = makeCtx()
        const rec = makeRec()
        // Same sequence applied via the shared interface type to both paths.
        const apply = (c: Canvas2DContext): void => {
            c.translate(10, 20)
            c.save()
            c.scale(2, 3)
            c.rotate(Math.PI / 6)
        }
        apply(ctx)
        apply(rec)
        // The recorder's JS-side mirror uses the same affine helpers, so it is
        // bit-identical to the context's transform.
        expect(rec.getTransform()).toEqual(ctx.getTransform())

        // restore() pops the scale/rotate on BOTH, back to the post-translate CTM.
        ctx.restore()
        rec.restore()
        expect(rec.getTransform()).toEqual(ctx.getTransform())
        expect(rec.getTransform().a).toBe(1)   // scale/rotate popped

        // setTransform / resetTransform also stay in sync.
        ctx.setTransform(2, 0, 0, 2, 5, 5)
        rec.setTransform(2, 0, 0, 2, 5, 5)
        expect(rec.getTransform()).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 5, f: 5 })
        ctx.resetTransform()
        rec.resetTransform()
        expect(rec.getTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
    })

    test("nested save/restore restores the correct level", () => {
        const rec = makeRec()
        rec.translate(1, 1)
        rec.save()
        rec.translate(2, 2)
        rec.save()
        rec.translate(3, 3)
        rec.restore()
        expect(rec.getTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 3, f: 3 })   // 1+2
        rec.restore()
        expect(rec.getTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 1, f: 1 })   // 1
    })
})

describe("recorder hit testing (#401)", () => {
    const each = (ctx: Canvas2DContext, rec: Canvas2DContext, fn: (c: Canvas2DContext) => void) => { fn(ctx); fn(rec) }

    test("isPointInPath / isPointInStroke on a single rect agree with the context", () => {
        const ctx = makeCtx()
        const rec = makeRec()
        each(ctx, rec, c => { c.beginPath(); c.rect(10, 10, 20, 20) })   // x[10,30] y[10,30]
        each(ctx, rec, c => {
            expect(c.isPointInPath(15, 15)).toBe(true)    // inside
            expect(c.isPointInPath(5, 5)).toBe(false)     // outside
            expect(c.isPointInPath(31, 31)).toBe(false)   // just past the far corner
        })
        ctx.lineWidth = 4
        rec.lineWidth = 4
        each(ctx, rec, c => {
            expect(c.isPointInStroke(10, 20)).toBe(true)   // on the left edge (half = 2)
            expect(c.isPointInStroke(20, 20)).toBe(false)  // interior, not on the stroke
        })
    })

    test("recognizes the moveTo + 4-lineTo manual-rect idiom (both paths)", () => {
        const ctx = makeCtx()
        const rec = makeRec()
        each(ctx, rec, c => {
            c.beginPath(); c.moveTo(0, 0); c.lineTo(10, 0); c.lineTo(10, 10); c.lineTo(0, 10); c.lineTo(0, 0)
        })
        each(ctx, rec, c => {
            expect(c.isPointInPath(5, 5)).toBe(true)
            expect(c.isPointInPath(15, 5)).toBe(false)
        })
    })

    test("a non-rect path collapses to false on both paths (documented approximation)", () => {
        const ctx = makeCtx()
        const rec = makeRec()
        each(ctx, rec, c => { c.beginPath(); c.arc(50, 50, 20, 0, Math.PI * 2) })
        each(ctx, rec, c => {
            expect(c.isPointInPath(50, 50)).toBe(false)     // inside the circle, but not a rect
            expect(c.isPointInStroke(50, 30)).toBe(false)
        })
    })
})

// textAlign / textBaseline record-time anchoring (#425)
//
// The FILL_TEXT wire opcode is left/alphabetic-anchored; the recorder resolves
// the anchor at record time with the SAME shared helpers (measureTextLine /
// getTextFontMetrics) the lowering context anchors its raster blit with. These
// pins decode the emitted FILL_TEXT coordinates and assert the offsets match
// those helpers, so a recipe's ctx.textAlign = "center" lands identically on
// both paths (the #425 Windows left-anchor divergence).

import { Op, OP_ARITY, parseFont, normalizeDrawnText, measureTextLine, getTextFontMetrics, DEFAULT_FONT_SPEC } from "../src/canvas2d"

/** Decode the LAST FILL_TEXT record: [op, len, chars..., x, y, maxWidth]. */
function lastFillText(rec: CanvasRenderingContext2DRecorder): { x: number; y: number; maxWidth: number } {
    const list = rec.finish()
    let found: { x: number; y: number; maxWidth: number } | null = null
    for (let i = 0; i < list.opCount;) {
        const op = list.ops[i]
        if (op === Op.FILL_TEXT || op === Op.STROKE_TEXT) {
            const len = list.ops[i + 1]
            found = { x: list.ops[i + 2 + len], y: list.ops[i + 3 + len], maxWidth: list.ops[i + 4 + len] }
            i += 5 + len
        } else if (op === Op.SET_FONT) {
            i += 2 + list.ops[i + 1]
        } else {
            // Fixed-arity ops in this test emit at most 6 args; skip via the
            // shared table to stay robust if the recipe grows.
            i += 1 + (OP_ARITY[op as keyof typeof OP_ARITY] ?? 0)
        }
    }
    expect(found).toBeTruthy()
    return found!
}

describe("recorder textAlign / textBaseline (#425)", () => {
    const FONT = "20px sans-serif"
    const TEXT = "Hello Canvas"
    const spec = () => parseFont(FONT) ?? DEFAULT_FONT_SPEC

    function record(setup: (r: CanvasRenderingContext2DRecorder) => void, maxWidth?: number) {
        const rec = makeRec()
        rec.font = FONT
        setup(rec)
        rec.fillText(TEXT, 100, 50, maxWidth)
        return lastFillText(rec)
    }

    test("default start/alphabetic leaves the anchor untouched", () => {
        const t = record(() => {})
        expect(t.x).toBe(100)
        expect(t.y).toBe(50)
    })

    test("center / right / end shift x by the measured width via the shared helper", () => {
        const w = measureTextLine(normalizeDrawnText(TEXT), spec(), spec().sizePx)
        expect(w).toBeGreaterThan(0)
        expect(record(r => { r.textAlign = "center" }).x).toBeCloseTo(100 - w / 2, 5)
        expect(record(r => { r.textAlign = "right" }).x).toBeCloseTo(100 - w, 5)
        expect(record(r => { r.textAlign = "end" }).x).toBeCloseTo(100 - w, 5)
        expect(record(r => { r.textAlign = "left" }).x).toBe(100)
    })

    test("maxWidth caps the alignment width (mirrors the lowering's squeeze)", () => {
        const w = measureTextLine(normalizeDrawnText(TEXT), spec(), spec().sizePx)
        const cap = Math.floor(w / 2)
        const t = record(r => { r.textAlign = "center" }, cap)
        expect(t.x).toBeCloseTo(100 - cap / 2, 5)
        expect(t.maxWidth).toBe(cap)
    })

    test("baselines shift y to the alphabetic anchor via the shared metrics", () => {
        const m = getTextFontMetrics(spec(), spec().sizePx)
        expect(m.ascent).toBeGreaterThan(0)
        expect(record(r => { r.textBaseline = "top" }).y).toBeCloseTo(50 + m.ascent, 5)
        expect(record(r => { r.textBaseline = "hanging" }).y).toBeCloseTo(50 + m.capHeight, 5)
        expect(record(r => { r.textBaseline = "middle" }).y).toBeCloseTo(50 + (m.ascent - m.descent) / 2, 5)
        expect(record(r => { r.textBaseline = "bottom" }).y).toBeCloseTo(50 - m.descent, 5)
        expect(record(r => { r.textBaseline = "ideographic" }).y).toBeCloseTo(50 - m.descent, 5)
        expect(record(r => { r.textBaseline = "alphabetic" }).y).toBe(50)
    })

    test("save/restore snapshots the text anchor state (record-time-only state)", () => {
        const rec = makeRec()
        rec.font = FONT
        rec.textAlign = "center"
        rec.save()
        rec.textAlign = "right"
        rec.textBaseline = "top"
        rec.restore()
        expect(rec.textAlign).toBe("center")
        expect(rec.textBaseline).toBe("alphabetic")
    })

    test("the lowering context and the recorder agree through the shared interface", () => {
        // Compile-time drift gate: assigning through Canvas2DContext requires
        // BOTH classes to carry textAlign/textBaseline with matching types.
        const a: Canvas2DContext = makeCtx()
        const b: Canvas2DContext = makeRec()
        a.textAlign = "center"; b.textAlign = "center"
        a.textBaseline = "middle"; b.textBaseline = "middle"
        expect(a.textAlign).toBe(b.textAlign)
        expect(a.textBaseline).toBe(b.textBaseline)
    })
})
