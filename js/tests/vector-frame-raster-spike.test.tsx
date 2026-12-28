// Vector Frame Raster Spike (Phase 5)
// Resolves the flagged risk: the synthesis flagged canvas2d fill()/stroke() on
// arbitrary (non-rect) bezier paths as "blocked on #118" on macOS. That header
// comment in canvas2d/context.ts is STALE - fill()/stroke() are implemented via
// the GPU mask pipeline (flattenPath -> rasterizePathToMask / strokePath ->
// rasterizeOpsToMask -> compositeMaskedFill), the same path renderer2d ships on
// macOS. This spike proves it end-to-end on a real GPU: a non-rect filled path
// and a stroked bezier both rasterize to a texture with the expected pixels.
//
// Conclusion (see the Vector Frame README / the issue tracker note): the raster ROUTE is
// viable today. The remaining work for the frame's image output is the DATA
// PATH - getting member geometry into execute() - not the rasteriser.

import { describeIf, test, beforeEach, expect, assertGPUPixel } from "./framework"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { CanvasRenderingContext2D } from "../src/canvas2d"

describeIf(isGPUAvailable(), "Vector Frame raster spike — bezier fill/stroke on macOS", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("non-rect filled path rasterizes (mask pipeline, not the rect fast-path)", () => {
        const W = 64, H = 64
        const target = gpu.createBlankTexture(W, H, 0, 0, 0, 0) // transparent
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: target, width: W, height: H })

        // A triangle - exercises maskedFillSubpaths (non-rect), NOT the
        // single-rect fast path.
        ctx.fillStyle = "#ff8800"
        ctx.beginPath()
        ctx.moveTo(8, 8)
        ctx.lineTo(56, 8)
        ctx.lineTo(32, 56)
        ctx.closePath()
        ctx.fill()

        // The wrapper mutates outputTextureId per fill - read the FINAL id.
        const finalTex = ctx.getTextureId()
        assertGPUPixel(finalTex, 32, 20, { r: 255, g: 136, b: 0, a: 255 }, 16) // inside
        assertGPUPixel(finalTex, 4, 60, { r: 0, g: 0, b: 0, a: 0 }, 16)        // outside -> transparent
        gpu.releaseTexture(finalTex)
    })

    test("stroked bezier curve rasterizes (outline mask pipeline)", () => {
        const W = 80, H = 80
        const target = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: target, width: W, height: H })

        ctx.strokeStyle = "#33ccff"
        ctx.lineWidth = 6
        ctx.beginPath()
        ctx.moveTo(10, 40)
        // Cubic bezier whose midpoint B(0.5) lands exactly at (40,40).
        ctx.bezierCurveTo(30, 0, 50, 80, 70, 40)
        ctx.stroke()

        const finalTex = ctx.getTextureId()
        assertGPUPixel(finalTex, 40, 40, { r: 51, g: 204, b: 255, a: 255 }, 40) // on the curve
        assertGPUPixel(finalTex, 2, 78, { r: 0, g: 0, b: 0, a: 0 }, 16)         // far corner -> transparent
        gpu.releaseTexture(finalTex)
    })
})
