// Tests for the Canvas2D ctx wrapper — verifies state stack, transforms,
// path collapsing, and that drawing calls produce the right GPU primitive
// invocations through a mock GPU.

import { describe, test, expect } from "./framework"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { _resetCanvasWarningsForTests } from "../src/canvas2d/testing"
import { createMockGPU } from "./test-helpers"

function makeCtx(width = 100, height = 100) {
    // Warnings are deduped at module scope (so a 60fps render loop doesn't
    // spam the same message). Reset between test cases so each one starts
    // with a clean dedupe set and can observe its own "first warning".
    _resetCanvasWarningsForTests()
    const { gpu, calls, releasedTextures } = createMockGPU({
        readbackTexture: (_id: string) => ({
            width,
            height,
            data: new Uint8Array(width * height * 4),
        }),
    })
    const warnings: string[] = []
    const ctx = new CanvasRenderingContext2D(gpu, {
        outputTextureId: "output-tex",
        width,
        height,
        warn: (m) => warnings.push(m),
    })
    return { ctx, gpu, calls, warnings, releasedTextures }
}

// State stack

describe("CanvasRenderingContext2D — state stack", () => {
    test("save / restore round-trips fillStyle", () => {
        const { ctx } = makeCtx()
        ctx.fillStyle = "red"
        ctx.save()
        ctx.fillStyle = "blue"
        expect(ctx.fillStyle).toBe("blue")
        ctx.restore()
        expect(ctx.fillStyle).toBe("red")
    })

    test("save / restore round-trips globalAlpha", () => {
        const { ctx } = makeCtx()
        ctx.globalAlpha = 0.3
        ctx.save()
        ctx.globalAlpha = 0.9
        ctx.restore()
        expect(ctx.globalAlpha).toBeCloseTo(0.3, 5)
    })

    test("save / restore round-trips transform matrix", () => {
        const { ctx } = makeCtx()
        ctx.translate(50, 50)
        ctx.save()
        ctx.translate(20, 20)
        const before = ctx.getTransform()
        expect(before.e).toBe(70)
        ctx.restore()
        const after = ctx.getTransform()
        expect(after.e).toBe(50)
        expect(after.f).toBe(50)
    })

    test("restore on empty stack is a no-op", () => {
        const { ctx } = makeCtx()
        ctx.fillStyle = "red"
        ctx.restore()
        expect(ctx.fillStyle).toBe("red")
    })

    test("nested save/restore with valid CSS unwinds LIFO", () => {
        const { ctx } = makeCtx()
        ctx.fillStyle = "#100000"; ctx.save()
        ctx.fillStyle = "#200000"; ctx.save()
        ctx.fillStyle = "#300000"
        ctx.restore()
        expect(ctx.fillStyle).toBe("#200000")
        ctx.restore()
        expect(ctx.fillStyle).toBe("#100000")
    })
})

// Property setters — invalid values silently drop

describe("CanvasRenderingContext2D — property setters", () => {
    test("invalid fillStyle string keeps previous value", () => {
        const { ctx } = makeCtx()
        ctx.fillStyle = "#123456"
        ctx.fillStyle = "garbage" as string
        expect(ctx.fillStyle).toBe("#123456")
    })

    test("globalAlpha clamps via reject (out-of-range silently dropped)", () => {
        const { ctx } = makeCtx()
        ctx.globalAlpha = 0.5
        ctx.globalAlpha = 1.5  // rejected
        expect(ctx.globalAlpha).toBeCloseTo(0.5, 5)
        ctx.globalAlpha = -0.1  // rejected
        expect(ctx.globalAlpha).toBeCloseTo(0.5, 5)
    })

    test("lineWidth rejects zero/negative/NaN", () => {
        const { ctx } = makeCtx()
        ctx.lineWidth = 5
        ctx.lineWidth = 0
        ctx.lineWidth = -1
        ctx.lineWidth = NaN
        expect(ctx.lineWidth).toBe(5)
    })

    test("setLineDash with odd-length array doubles the segments", () => {
        const { ctx } = makeCtx()
        ctx.setLineDash([2, 4, 6])
        expect(ctx.getLineDash()).toEqual([2, 4, 6, 2, 4, 6])
    })

    test("setLineDash rejects negative values", () => {
        const { ctx } = makeCtx()
        ctx.setLineDash([2, 4])
        ctx.setLineDash([2, -1])
        expect(ctx.getLineDash()).toEqual([2, 4])
    })
})

// Drawing — fillRect through GPU mock

// blitTextureAffine(destId, srcId, dstX, dstY, dstW, dstH, scaleX, scaleY, rotation, blendMode, opacity)
// arg index:        0       1      2     3     4     5     6       7       8         9          10
describe("CanvasRenderingContext2D — fillRect", () => {
    test("fillRect creates a 1x1 colored stamp + blits affine", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "rgb(255, 0, 0)"
        ctx.fillRect(10, 20, 30, 40)

        const blank = calls.find(c => c.method === "createBlankTexture")
        expect(blank).not.toBeUndefined()
        expect(blank!.args[0]).toBe(1)  // 1×1 stamp — perf-critical
        expect(blank!.args[1]).toBe(1)
        expect(blank!.args[2]).toBeCloseTo(1, 5)  // r
        expect(blank!.args[5]).toBeCloseTo(1, 5)  // a

        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine).not.toBeUndefined()
        // Effective scaleX/Y match the rect's dst dimensions.
        expect(affine!.args[6]).toBeCloseTo(30, 5)
        expect(affine!.args[7]).toBeCloseTo(40, 5)
        expect(affine!.args[8]).toBeCloseTo(0, 5)  // rotation = 0
    })

    test("fillRect with translate offsets the destination centre", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.translate(50, 50)
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(10, 10, 20, 20)
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine).not.toBeUndefined()
        const dstX = affine!.args[2] as number
        const dstY = affine!.args[3] as number
        const dstW = affine!.args[4] as number
        const dstH = affine!.args[5] as number
        // Centre ends up at translate(50,50) + rect-centre(10+20/2, 10+20/2) = (70, 70).
        expect(Math.abs(dstX + dstW / 2 - 70)).toBeLessThanOrEqual(1)
        expect(Math.abs(dstY + dstH / 2 - 70)).toBeLessThanOrEqual(1)
    })

    test("fillRect with scale multiplies effective dimensions", () => {
        const { ctx, calls } = makeCtx(200, 200)
        ctx.scale(2, 2)
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(10, 10, 20, 20)
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine!.args[6]).toBeCloseTo(40, 5)  // 20 * 2
        expect(affine!.args[7]).toBeCloseTo(40, 5)
    })

    test("fillRect with rotation passes rotation to the affine kernel", () => {
        const { ctx, calls } = makeCtx(200, 200)
        ctx.translate(100, 100)
        ctx.rotate(Math.PI / 4)
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(-10, -10, 20, 20)
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine!.args[8]).toBeCloseTo(Math.PI / 4, 5)
        const dstX = affine!.args[2] as number
        const dstY = affine!.args[3] as number
        const dstW = affine!.args[4] as number
        const dstH = affine!.args[5] as number
        expect(Math.abs(dstX + dstW / 2 - 100)).toBeLessThanOrEqual(1)
        expect(Math.abs(dstY + dstH / 2 - 100)).toBeLessThanOrEqual(1)
    })

    test("zero-size fillRect is a no-op", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(10, 10, 0, 50)
        expect(calls.length).toBe(0)
    })

    test("globalAlpha threads through to blit opacity", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.globalAlpha = 0.5
        ctx.fillRect(0, 0, 10, 10)
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine!.args[10]).toBeCloseTo(0.5, 5)  // opacity
    })

    test("globalCompositeOperation maps to blend mode constant", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.globalCompositeOperation = "multiply"
        ctx.fillRect(0, 0, 10, 10)
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine!.args[9]).toBe(1)  // multiply = 1
    })

    test("Porter-Duff modes warn once + fall back to source-over", () => {
        const { ctx, calls, warnings } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.globalCompositeOperation = "destination-out"
        ctx.fillRect(0, 0, 10, 10)
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine!.args[9]).toBe(0)  // fallback to source-over
        expect(warnings.some(m => m.includes("destination-out"))).toBe(true)
    })
})

// clearRect

describe("CanvasRenderingContext2D — clearRect", () => {
    test("full-canvas clearRect calls clearTexture once", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.clearRect(0, 0, 100, 100)
        expect(calls.filter(c => c.method === "clearTexture").length).toBe(1)
    })

    test("partial clearRect blits an opaque eraser stamp with blend mode 6 (erase)", () => {
        const { ctx, calls } = makeCtx()
        ctx.clearRect(10, 10, 20, 20)
        const blit = calls.find(c => c.method === "blitTexture")
        expect(blit).not.toBeUndefined()
        expect(blit!.args[2]).toBe(10)  // dstX
        expect(blit!.args[3]).toBe(10)  // dstY
        expect(blit!.args[6]).toBe(20)  // w
        expect(blit!.args[7]).toBe(20)  // h
        expect(blit!.args[8]).toBe(6)   // blend mode 6 = erase
        expect(blit!.args[9]).toBe(1)   // full opacity
    })
})

// strokeRect — emits four solid rect strips

describe("CanvasRenderingContext2D — strokeRect", () => {
    test("strokeRect emits four affine blits (one per edge)", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.strokeStyle = "#ffffff"
        ctx.lineWidth = 2
        ctx.strokeRect(10, 10, 50, 30)
        const affines = calls.filter(c => c.method === "blitTextureAffine")
        expect(affines.length).toBe(4)
    })

    test("stroke() on an arbitrary polyline rasterises the outline polygon", () => {
        const { ctx, calls } = makeCtx(200, 200)
        ctx.strokeStyle = "#00ff00"
        ctx.lineWidth = 4
        ctx.beginPath()
        ctx.moveTo(10, 10)
        ctx.lineTo(100, 10)
        ctx.lineTo(100, 100)
        ctx.stroke()
        // Stroke pipeline reuses fill: createMaskTexture (uploads the
        // outline-polygon rasteriser bytes) + blendTexturesMasked (composite
        // the stroke colour). No blitTextureAffine fast path because this
        // isn't a rect-collapse.
        expect(calls.some(c => c.method === "createMaskTexture")).toBe(true)
        expect(calls.some(c => c.method === "blendTexturesMasked")).toBe(true)
    })

    test("stroke() warns once for non-default lineCap / lineJoin", () => {
        const { ctx, warnings } = makeCtx(200, 200)
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(50, 0)
        ctx.lineTo(50, 50)
        ctx.stroke()
        expect(warnings.some(m => m.includes("lineCap"))).toBe(true)
        expect(warnings.some(m => m.includes("lineJoin"))).toBe(true)
    })
})

// Path → fill / stroke

describe("CanvasRenderingContext2D — path fill / stroke", () => {
    test("beginPath + rect + fill rasterises the rect", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.beginPath()
        ctx.rect(20, 20, 30, 30)
        ctx.fill()
        expect(calls.some(c => c.method === "blitTextureAffine")).toBe(true)
    })

    test("fill on a manual moveTo+4 lineTos rect rasterises", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.beginPath()
        ctx.moveTo(10, 10)
        ctx.lineTo(40, 10)
        ctx.lineTo(40, 30)
        ctx.lineTo(10, 30)
        ctx.lineTo(10, 10)
        ctx.fill()
        const affine = calls.find(c => c.method === "blitTextureAffine")
        expect(affine).not.toBeUndefined()
        // Effective scale matches the rect's natural dimensions.
        expect(affine!.args[6]).toBeCloseTo(30, 5)  // scaleX = w
        expect(affine!.args[7]).toBeCloseTo(20, 5)  // scaleY = h
    })

    test("fill on a circle path rasterises via the mask pipeline", () => {
        const { ctx, calls } = makeCtx(100, 100)
        ctx.fillStyle = "#ffffff"
        ctx.beginPath()
        ctx.arc(50, 50, 20, 0, Math.PI * 2)
        ctx.fill()
        // Path fill: createMaskTexture (uploads polygon-rasteriser bytes),
        // createBlankTexture for the solid fill, blendTexturesMasked to
        // composite. None of the rect-fast-path primitives fire.
        expect(calls.some(c => c.method === "createMaskTexture")).toBe(true)
        expect(calls.some(c => c.method === "blendTexturesMasked")).toBe(true)
        expect(calls.some(c => c.method === "blitTextureAffine")).toBe(false)
    })

    test("clip pushes a mask onto the clip stack; restore pops it", () => {
        const { ctx, calls } = makeCtx()
        ctx.save()
        ctx.beginPath()
        ctx.rect(10, 10, 30, 30)
        ctx.clip()
        // Fill afterwards: drawAxisAlignedRect should pick up the active clip
        // and route through the masked path (createBlankTexture+applyMask
        // staging) instead of the direct blitTextureAffine fast path.
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(0, 0, 100, 100)
        expect(calls.some(c => c.method === "applyMask")).toBe(true)
        // After restore() the clip is popped — subsequent fills go direct.
        ctx.restore()
        const callsBefore = calls.length
        ctx.fillRect(0, 0, 50, 50)
        const newCalls = calls.slice(callsBefore)
        expect(newCalls.some(c => c.method === "applyMask")).toBe(false)
    })
})

// drawImage

describe("CanvasRenderingContext2D — drawImage", () => {
    test("3-arg drawImage composites at (dx, dy) with image's natural size", () => {
        const { ctx, calls } = makeCtx(200, 200)
        ctx.drawImage({ textureId: "img-1", width: 50, height: 50 }, 10, 20)
        const blit = calls.find(c => c.method === "blitTexture")
        expect(blit!.args[2]).toBe(10)  // dstX
        expect(blit!.args[3]).toBe(20)  // dstY
        expect(blit!.args[6]).toBe(50)  // w
        expect(blit!.args[7]).toBe(50)  // h
    })

    test("5-arg drawImage uses dest size", () => {
        const { ctx, calls } = makeCtx(200, 200)
        ctx.drawImage({ textureId: "img-1", width: 100, height: 100 }, 0, 0, 50, 50)
        const blit = calls.find(c => c.method === "blitTexture")
        expect(blit!.args[6]).toBe(50)  // w
        expect(blit!.args[7]).toBe(50)  // h
    })

    test("9-arg drawImage triggers source-rect crop", () => {
        const { ctx, calls } = makeCtx(200, 200)
        ctx.drawImage(
            { textureId: "img-1", width: 100, height: 100 },
            10, 20, 30, 40,  // source
            0, 0, 30, 40,   // dest
        )
        expect(calls.some(c => c.method === "applyCrop")).toBe(true)
    })

    test("drawImage with no source skips", () => {
        const { ctx, calls } = makeCtx()
        ctx.drawImage({ textureId: "", width: 0, height: 0 }, 0, 0)
        expect(calls.some(c => c.method === "blitTexture")).toBe(false)
    })

    test("ctx transform scale carries into the resize + blit extent", () => {
        // Regression: the source was pre-scaled from USER-space dw/dh, so a
        // pixelRatio-scaled ctx (Renderer2D scales by 2) blitted the source
        // into one quadrant of the backing texture.
        const { ctx, calls } = makeCtx(200, 200)
        ctx.scale(2, 2)
        ctx.drawImage({ textureId: "img-1", width: 50, height: 50 }, 0, 0)
        const resize = calls.find(c => c.method === "resizeTexture")
        expect(resize?.args).toEqual(["img-1", 100, 100])
        const blit = calls.find(c => c.method === "blitTexture")
        expect(blit!.args[6]).toBe(100)
        expect(blit!.args[7]).toBe(100)
    })

    test("non-uniform dest scale resizes exactly per axis, no warning", () => {
        const { ctx, calls, warnings } = makeCtx(200, 200)
        ctx.drawImage({ textureId: "img-1", width: 100, height: 100 }, 0, 0, 50, 25)
        const resize = calls.find(c => c.method === "resizeTexture")
        expect(resize?.args).toEqual(["img-1", 50, 25])
        expect(warnings).toHaveLength(0)
    })
})

// getImageData

describe("CanvasRenderingContext2D — getImageData", () => {
    test("returns a properly-sized ImageData", () => {
        const { ctx } = makeCtx(50, 50)
        const data = ctx.getImageData(0, 0, 10, 10)
        expect(data.width).toBe(10)
        expect(data.height).toBe(10)
        expect(data.data.length).toBe(10 * 10 * 4)
    })

    test("out-of-bounds region returns transparent zeros", () => {
        const { ctx } = makeCtx(20, 20)
        const data = ctx.getImageData(100, 100, 5, 5)
        expect(data.data.every(v => v === 0)).toBe(true)
    })
})

// Gradient factories

// Gradient fillStyle / strokeStyle routing
//
// `ctx.fillStyle = ctx.createLinearGradient(...)` materialises through
// `createGradientTexture` and the path-fill mask pipeline. The mock records
// each gradient texture creation so we can assert the right native primitive
// is hit.

/** A gradient fill first tries its own rect (#794): a rect-sized gradient
 *  whose geometry ends with the rect's canvas origin. The mock has no
 *  in-place region op, so the fill then takes the whole-canvas path, whose
 *  gradient carries no origin. */
function gradientCalls(calls: { method: string; args: unknown[] }[]) {
    const all = calls.filter(c => c.method === "createGradientTexture")
    const hasOrigin = (c: { args: unknown[] }) => (c.args[7] as number[] | undefined)?.length === 14
    return { rect: all.filter(hasOrigin), canvas: all.filter(c => !hasOrigin(c)) }
}

describe("CanvasRenderingContext2D — gradient fillStyle on rects/paths", () => {
    test("fillRect with linear gradient routes to createGradientTexture (type=0) + mask pipeline", () => {
        const { ctx, calls } = makeCtx(200, 200)
        const grad = ctx.createLinearGradient(0, 0, 200, 0)
        grad.addColorStop(0, "red")
        grad.addColorStop(1, "blue")
        ctx.fillStyle = grad
        ctx.fillRect(20, 20, 160, 160)
        const { rect, canvas: grads } = gradientCalls(calls)
        expect(grads.length).toBe(1)
        expect(grads[0].args[2]).toBe(0)  // gradientType: linear
        expect(grads[0].args[0]).toBe(200)
        // The rect attempt: the fill's rect padded a pixel for its edge,
        // placed at that rect's canvas origin.
        expect(rect.length).toBe(1)
        const geometry = rect[0].args[7] as number[]
        expect(`${rect[0].args[0]}x${rect[0].args[1]} at ${geometry[12]}, ${geometry[13]}`).toBe("162x162 at 19, 19")
        expect(calls.some(c => c.method === "createMaskTexture")).toBe(true)
        expect(calls.some(c => c.method === "blendTexturesMasked")).toBe(true)
    })

    test("fill() on a circle with radial gradient → gradientType=1 + mask", () => {
        const { ctx, calls } = makeCtx(200, 200)
        const grad = ctx.createRadialGradient(100, 100, 0, 100, 100, 80)
        grad.addColorStop(0, "white")
        grad.addColorStop(1, "rgba(0, 0, 0, 0)")
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(100, 100, 80, 0, Math.PI * 2)
        ctx.fill()
        const grads = gradientCalls(calls).canvas
        expect(grads.length).toBe(1)
        expect(grads[0].args[2]).toBe(1)  // gradientType: radial
    })

    test("stroke() on a path with conic gradient → gradientType=2 via outline polygon", () => {
        const { ctx, calls } = makeCtx(200, 200)
        const grad = ctx.createConicGradient(0, 100, 100)
        grad.addColorStop(0, "red")
        grad.addColorStop(1, "blue")
        ctx.strokeStyle = grad
        ctx.lineWidth = 4
        ctx.beginPath()
        ctx.moveTo(20, 20)
        ctx.lineTo(180, 20)
        ctx.lineTo(180, 180)
        ctx.stroke()
        const grads = gradientCalls(calls).canvas
        expect(grads.length).toBe(1)
        expect(grads[0].args[2]).toBe(2)  // gradientType: conic
    })

    test("strokeRect with gradient strokeStyle routes through the outline polygon path", () => {
        // Ensures strokeRect doesn't emit four separate gradient strips
        // (which would each get their own gradient instead of one continuous
        // gradient across the full outline).
        const { ctx, calls } = makeCtx(200, 200)
        const grad = ctx.createLinearGradient(0, 0, 200, 0)
        grad.addColorStop(0, "red")
        grad.addColorStop(1, "blue")
        ctx.strokeStyle = grad
        ctx.lineWidth = 3
        ctx.strokeRect(20, 20, 160, 160)
        // One gradient texture, one mask, one composite per path, not four:
        // the rect attempt (#794), which the mock declines, then the canvas.
        const { rect, canvas } = gradientCalls(calls)
        expect(`${rect.length} rect, ${canvas.length} canvas`).toBe("1 rect, 1 canvas")
        expect(calls.filter(c => c.method === "createMaskTexture").length).toBe(2)
        expect(calls.filter(c => c.method === "blendTexturesMaskedRegion").length).toBe(1)
        expect(calls.filter(c => c.method === "blendTexturesMasked").length).toBe(1)
    })

    test("a three-stop gradient passes every stop at its offset, unwarned (#841)", () => {
        const { ctx, calls, warnings } = makeCtx(100, 100)
        const grad = ctx.createLinearGradient(0, 0, 100, 0)
        grad.addColorStop(0, "red")
        grad.addColorStop(0.5, "yellow")
        grad.addColorStop(1, "blue")
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, 100, 100)
        const grads = gradientCalls(calls).canvas
        expect(grads.length).toBe(1)
        expect(grads[0].args[6]).toEqual([0, 1, 0, 0, 1, 0.5, 1, 1, 0, 1, 1, 0, 0, 1, 1])
        expect(warnings).toHaveLength(0)
    })

    test("a gradient past 16 stops warns once and still ends on its last stop", () => {
        const { ctx, calls, warnings } = makeCtx(100, 100)
        const grad = ctx.createLinearGradient(0, 0, 100, 0)
        for (let i = 0; i < 20; i++) grad.addColorStop(i / 19, i === 19 ? "blue" : "red")
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, 100, 100)
        const ramp = calls.filter(c => c.method === "createGradientTexture")[0].args[6] as number[]
        expect(ramp.length).toBe(16 * 5)
        expect(ramp.slice(-5)).toEqual([1, 0, 0, 1, 1])
        expect(warnings.filter(m => m.includes("color stops"))).toHaveLength(1)
    })

    test("gradient with no color stops produces no draw + warns", () => {
        const { ctx, calls, warnings } = makeCtx(100, 100)
        const grad = ctx.createLinearGradient(0, 0, 100, 0)
        // No addColorStop calls → empty stops array.
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, 100, 100)
        // No gradient texture should be created when stops is empty.
        expect(calls.some(c => c.method === "createGradientTexture")).toBe(false)
        expect(warnings.some(m => m.includes("no color stops"))).toBe(true)
    })

    test("createPattern returns a handle but fillStyle = pattern still warns + skips", () => {
        const { ctx, calls, warnings } = makeCtx(100, 100)
        const pattern = ctx.createPattern({ textureId: "img-1", width: 32, height: 32 }, "repeat")
        expect(pattern).not.toBeNull()
        ctx.fillStyle = pattern!
        ctx.fillRect(0, 0, 100, 100)
        expect(calls.some(c => c.method === "createGradientTexture")).toBe(false)
        // Two warnings expected: one from createPattern (records source but
        // pattern fill not yet supported), one from materializeFillStyle
        // when the fill actually runs.
        expect(warnings.some(m => m.includes("pattern"))).toBe(true)
    })
})

describe("CanvasRenderingContext2D — gradient factories", () => {
    test("createLinearGradient returns a CanvasGradient with addColorStop", () => {
        const { ctx } = makeCtx()
        const g = ctx.createLinearGradient(0, 0, 100, 100)
        g.addColorStop(0, "red")
        g.addColorStop(1, "blue")
        expect(g._kind).toBe("linear")
        expect(g._stops.length).toBe(2)
    })

    test("createConicGradient stores angle + center", () => {
        const { ctx } = makeCtx()
        const g = ctx.createConicGradient(Math.PI / 2, 50, 50)
        expect(g._kind).toBe("conic")
        expect(g._params.angle).toBeCloseTo(Math.PI / 2, 5)
    })

    test("addColorStop with invalid color silently drops", () => {
        const { ctx } = makeCtx()
        const g = ctx.createLinearGradient(0, 0, 100, 100)
        g.addColorStop(0, "garbage")
        expect(g._stops.length).toBe(0)
    })
})

// Stubbed ops warn once

describe("CanvasRenderingContext2D — stubbed ops warn once", () => {
    test("strokeText warns once across many calls (fillText is real now, #422 P2)", () => {
        const { ctx, warnings } = makeCtx()
        ctx.strokeText("a", 0, 0)
        ctx.strokeText("b", 0, 0)
        ctx.strokeText("c", 0, 0)
        expect(warnings.filter(m => m.includes("strokeText")).length).toBe(1)
    })

    test("fillText without a native text raster is a silent graceful no-op", () => {
        // The mock GPU has no renderTextToTexture -> raster null -> no draw,
        // no warning, no crash (headless-unit-test safety).
        const { ctx, warnings } = makeCtx()
        ctx.fillText("hello", 10, 10)
        expect(warnings.filter(m => m.includes("fillText")).length).toBe(0)
    })

    test("putImageData warns once", () => {
        const { ctx, warnings } = makeCtx()
        const img = ctx.createImageData(2, 2)
        ctx.putImageData(img, 0, 0)
        ctx.putImageData(img, 5, 5)
        expect(warnings.filter(m => m.includes("putImageData")).length).toBe(1)
    })
})

// isPointInPath / isPointInStroke

describe("CanvasRenderingContext2D — point-in-path", () => {
    test("isPointInPath true inside rect path", () => {
        const { ctx } = makeCtx()
        ctx.beginPath()
        ctx.rect(10, 10, 30, 30)
        expect(ctx.isPointInPath(20, 20)).toBe(true)
        expect(ctx.isPointInPath(50, 50)).toBe(false)
    })

    test("isPointInStroke true on the rect edge band", () => {
        const { ctx } = makeCtx()
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.rect(10, 10, 30, 30)
        expect(ctx.isPointInStroke(10, 20)).toBe(true)  // on left edge
        expect(ctx.isPointInStroke(20, 20)).toBe(false) // inside
    })
})
