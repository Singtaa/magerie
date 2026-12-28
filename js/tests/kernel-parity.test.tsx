// Cross-platform pixel-diff regression suite for IRenderer kernels (#226).
// Each test runs a kernel against a fixed input fixture and byte-diffs the
// output against a committed baseline. Drift on either platform fails CI
// at the byte/pixel level. See js/tests/fixtures/kernel-parity/README.md
// for the record/verify workflow.

import { describe, describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { assertKernelOutput, assertKernelOutputFloat } from "./framework/kernel-parity"
import { DITHER_PRELUDE_MSL, DITHER_PRELUDE_HLSL, runNoiseGPU, renderPaletteImage, type PaletteImageStyle, EXPORT_ALPHA_PACK_KERNEL, getNodeRegistry } from "../src/nodes"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import { patternShaderForPlatform, patternColorUniforms } from "../src/nodes/generators/pattern/definition"
import { isWindowsPlatform } from "../src/utils"
import { bakeEmissive } from "../src/nodes/material"
import { renderLitPreview, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION } from "../src/nodes/material/litPreview"
import { buildPatchTwins, writeTimelapseManifest, createMockContext } from "./test-helpers"

// Fixture builders

function uniformBytes(r: number, g: number, b: number, a: number, w: number, h: number): Uint8Array {
    const bytes = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        bytes[i*4]   = r
        bytes[i*4+1] = g
        bytes[i*4+2] = b
        bytes[i*4+3] = a
    }
    return bytes
}

/** Horizontal alternating stripes (column-aligned) of width `stripeW`. */
function stripeBytes(w: number, h: number, stripeW: number, c0: [number, number, number, number], c1: [number, number, number, number]): Uint8Array {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const odd = (Math.floor(x / stripeW) & 1) === 1
            const c = odd ? c1 : c0
            const i = (y * w + x) * 4
            bytes[i]   = c[0]
            bytes[i+1] = c[1]
            bytes[i+2] = c[2]
            bytes[i+3] = c[3]
        }
    }
    return bytes
}

/**
 * Premultiplied "straight red @ varying alpha" -- alpha ramps 0→255 across
 * x; stored premul R = straight 1.0 × alpha = alpha (G=B=0).
 * Catches premul-vs-straight math drift.
 */
function semiTransparentAlphaRamp(w: number, h: number): Uint8Array {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const a = w === 1 ? 128 : Math.round((x / (w - 1)) * 255)
            const i = (y * w + x) * 4
            bytes[i]   = a     // premul R = 1.0 * (a/255) -> a
            bytes[i+1] = 0
            bytes[i+2] = 0
            bytes[i+3] = a
        }
    }
    return bytes
}

// Tests

describeIf(isGPUAvailable(), "kernel parity — pixel-diff regression suite (#226)", () => {

    describe("ApplyBlur", () => {
        test("opaque uniform mid-gray (radius=2)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 128, 128, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyBlur(inputId, 2, 0)
            assertKernelOutput(outId, "blur/opaque-uniform-r2")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("opaque stripes (radius=2, quality=0)", () => {
            const gpu = createGPUContext()!
            const bytes = stripeBytes(16, 8, 2, [0, 0, 0, 255], [255, 255, 255, 255])
            const inputId = gpu.createTextureFromRGBA(bytes, 16, 8)
            const outId = gpu.applyBlur(inputId, 2, 0)
            assertKernelOutput(outId, "blur/opaque-stripes-r2")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent alpha ramp (radius=2)", () => {
            const gpu = createGPUContext()!
            const bytes = semiTransparentAlphaRamp(16, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 16, 8)
            const outId = gpu.applyBlur(inputId, 2, 0)
            assertKernelOutput(outId, "blur/semi-transparent-alpha-r2")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        // Past radius 36 the blur runs at a reduced size (core/renderer/
        // BlurPlan.h): box down, the small blur, a cubic B-spline back up.
        test("reduced size: opaque stripes (radius=60, factor 2)", () => {
            const gpu = createGPUContext()!
            const bytes = stripeBytes(64, 48, 5, [0, 0, 0, 255], [255, 255, 255, 255])
            const inputId = gpu.createTextureFromRGBA(bytes, 64, 48)
            const outId = gpu.applyBlur(inputId, 60, 2)
            assertKernelOutput(outId, "blur/opaque-stripes-r60")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("reduced size: semi-transparent alpha ramp (radius=120, factor 4)", () => {
            const gpu = createGPUContext()!
            const bytes = semiTransparentAlphaRamp(64, 48)
            const inputId = gpu.createTextureFromRGBA(bytes, 64, 48)
            const outId = gpu.applyBlur(inputId, 120, 2)
            assertKernelOutput(outId, "blur/semi-transparent-alpha-r120")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("reduced size: opaque stripes wrapped round the edge (radius=120)", () => {
            const gpu = createGPUContext()!
            const bytes = stripeBytes(64, 48, 5, [20, 60, 200, 255], [250, 200, 10, 255])
            const inputId = gpu.createTextureFromRGBA(bytes, 64, 48)
            const outId = gpu.applyBlur(inputId, 120, 2, true)
            assertKernelOutput(outId, "blur/opaque-stripes-r120-wrap")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    // The non-separable modes over the cases where the shared clipColor can
    // divide 0 by 0 (#802): a gray whose luminosity equals its channels after
    // setLum, so l == n (or x == l). The grays are the ones a float32 model of
    // the kernel flags, plus controls; on Windows the 0/0 stored black. Inputs
    // are built the way a canvas's are (createBlankTexture, then a normal blit
    // of the bytes), so the blend runs the compute kernel on D2D, not the CPU
    // fallback a createTextureFromRGBA input could send it to (#801).
    describe("BlendTextures non-separable: clipColor 0/0 (#802)", () => {
        const GRAYS = [
            13, 15, 25, 26, 30, 31, 37, 50, 52, 55, 57, 60, 61, 62, 74, 79,
            99, 100, 104, 105, 109, 110, 114, 115, 117, 119, 120, 122, 124, 125, 127, 148,
            151, 158, 161, 163, 193, 198, 200, 205, 208, 210, 218, 220, 225, 228, 230, 234,
            235, 238, 240, 244, 245, 248, 250, 253, 254, 0, 1, 2, 64, 128, 192, 255,
        ]
        /** One opaque gray per pixel, GRAYS in order, 8x8. */
        function grays(a = 255): Uint8Array {
            const bytes = new Uint8Array(8 * 8 * 4)
            GRAYS.forEach((g, i) => {
                const p = Math.round(g * a / 255)
                bytes.set([p, p, p, a], i * 4)
            })
            return bytes
        }
        function canvasTexture(gpu: NonNullable<ReturnType<typeof createGPUContext>>, bytes: Uint8Array): string {
            const src = gpu.createTextureFromRGBA(bytes, 8, 8)
            const id = gpu.createBlankTexture(8, 8, 0, 0, 0, 0)
            gpu.blitTexture(id, src, 0, 0, 0, 0, 8, 8, 0, 1)
            gpu.releaseTexture(src)
            return id
        }
        function blend(name: string, base: Uint8Array, top: Uint8Array, mode: number, opacity: number) {
            const gpu = createGPUContext()!
            const baseId = canvasTexture(gpu, base)
            const topId = canvasTexture(gpu, top)
            const outId = gpu.blendTextures(baseId, topId, mode, opacity)
            assertKernelOutput(outId, name)
            gpu.releaseTexture(baseId); gpu.releaseTexture(topId); gpu.releaseTexture(outId)
        }

        test("luminosity over opaque grays, a transparent top (an unpainted layer pixel)", () => {
            blend("blend-nonseparable/luminosity-clear-top", grays(), new Uint8Array(8 * 8 * 4), 18, 1)
        })

        test("luminosity over opaque grays, an opaque black top at half opacity", () => {
            blend("blend-nonseparable/luminosity-black-top-half", grays(), uniformBytes(0, 0, 0, 255, 8, 8), 18, 0.5)
        })

        // The base is half-alpha black, not opaque: over an opaque black the
        // right answer is black, which is also what D3D stores for a NaN, so
        // the case could never fail there. Here half the top comes through
        // un-blended (gray / 4 after the top's half opacity) and the NaN
        // takes it to 0.
        test("color over half-alpha black, opaque gray tops at half opacity", () => {
            blend("blend-nonseparable/color-gray-top-over-half-black-half", uniformBytes(0, 0, 0, 128, 8, 8), grays(), 17, 0.5)
        })

        test("a Luminosity layer with nothing painted, composited over a gray layer", () => {
            const gpu = createGPUContext()!
            const baseId = canvasTexture(gpu, grays())
            const topId = canvasTexture(gpu, new Uint8Array(8 * 8 * 4))
            const outId = gpu.compositeLayers([
                { textureId: baseId, opacity: 1, blendMode: 0, clippingMask: false, clipBaseIdx: -1 },
                { textureId: topId, opacity: 1, blendMode: 18, clippingMask: false, clipBaseIdx: -1 },
            ], 8, 8)
            assertKernelOutput(outId, "blend-nonseparable/composite-luminosity-layer-clear")
            gpu.releaseTexture(baseId); gpu.releaseTexture(topId); gpu.releaseTexture(outId)
        })
    })

    // In place over a rect of dest (#452): top and mask are rect-sized. The
    // bytes outside the rect are dest's own; inside, blendTexturesMasked's.
    describe("BlendTexturesMaskedRegion", () => {
        function run(name: string, base: Uint8Array, top: Uint8Array, mask: Uint8Array, mode: number, opacity: number) {
            const gpu = createGPUContext()!
            // The op writes the dest in place: an upload is writable on the
            // GPU on both platforms (#801).
            const destId = gpu.createTextureFromRGBA(base, 8, 8)
            const topId = gpu.createTextureFromRGBA(top, 4, 4)
            const maskId = gpu.createMaskTexture(mask, 4, 4)
            expect(gpu.blendTexturesMaskedRegion(destId, topId, maskId, mode, opacity, 0, 2, 3)).toBe(true)
            assertKernelOutput(destId, name)
            gpu.releaseTexture(destId); gpu.releaseTexture(topId); gpu.releaseTexture(maskId)
        }
        const ramp = new Uint8Array(16).map((_, i) => i * 17)

        test("opaque, normal, mask ramp", () => {
            run("blend-masked-region/opaque-normal",
                stripeBytes(8, 8, 2, [0, 0, 0, 255], [255, 255, 255, 255]),
                uniformBytes(200, 40, 90, 255, 4, 4), ramp, 0, 1)
        })

        test("semi-transparent, multiply at 0.6", () => {
            run("blend-masked-region/semi-transparent-multiply",
                semiTransparentAlphaRamp(8, 8),
                uniformBytes(40, 20, 10, 128, 4, 4), ramp, 1, 0.6)
        })
    })

    // A clipped Canvas 2D fillRect (#1078): the affine blit of a 1x1 colour,
    // each dst pixel scaled by a dest-sized clip, blended in place. The rect
    // is fractional and turned, so coverage, clip and blend all vary.
    describe("BlitTextureAffineClipped", () => {
        function run(name: string, base: Uint8Array, color: number[], mode: number, opacity: number, rotation: number) {
            const gpu = createGPUContext()!
            // A canvas-like dest (createBlankTexture, then a normal blit of the
            // bytes), as BlendTexturesMaskedRegion builds its own.
            const baseId = gpu.createTextureFromRGBA(base, 8, 8)
            const destId = gpu.createBlankTexture(8, 8, 0, 0, 0, 0)
            gpu.blitTexture(destId, baseId, 0, 0, 0, 0, 8, 8, 0, 1)
            gpu.releaseTexture(baseId)
            const srcId = gpu.createBlankTexture(1, 1, color[0] / 255, color[1] / 255, color[2] / 255, color[3] / 255)
            const clip = new Uint8Array(64).map((_, i) => (i * 37 + 11) % 256)
            const clipId = gpu.createMaskTexture(clip, 8, 8)
            expect(gpu.blitTextureAffineClipped(destId, srcId, clipId, 1, 0, 7, 8, 5.4, 6.3, rotation, mode, opacity)).toBe(true)
            assertKernelOutput(destId, name)
            gpu.releaseTexture(destId); gpu.releaseTexture(srcId); gpu.releaseTexture(clipId)
        }

        test("opaque, normal, axis-aligned", () => {
            run("blit-affine-clipped/opaque-normal",
                stripeBytes(8, 8, 2, [0, 0, 0, 255], [255, 255, 255, 255]), [200, 40, 90, 255], 0, 1, 0)
        })

        test("semi-transparent, multiply at 0.6, turned", () => {
            run("blit-affine-clipped/semi-transparent-multiply",
                semiTransparentAlphaRamp(8, 8), [40, 200, 120, 160], 1, 0.6, 0.35)
        })
    })

    describe("ApplyInvert", () => {
        test("opaque color (channels=all)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(200, 100, 50, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyInvert(inputId, 0)
            assertKernelOutput(outId, "invert/opaque-color-all")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent red @ 50% alpha → cyan", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 0, 0, 128, 8, 8)  // premul straight-red @ 50% alpha
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyInvert(inputId, 0)
            assertKernelOutput(outId, "invert/semi-transparent-red")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("fully transparent stays transparent (channels=all)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(0, 0, 0, 0, 4, 4)
            const inputId = gpu.createTextureFromRGBA(bytes, 4, 4)
            const outId = gpu.applyInvert(inputId, 0)
            assertKernelOutput(outId, "invert/fully-transparent")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyLevels", () => {
        test("opaque identity (0,1,1,0,1)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 128, 128, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyLevels(inputId, 0, 1, 1, 0, 1)
            assertKernelOutput(outId, "levels/opaque-identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("opaque contrast stretch (0.2,0.8,1,0,1)", () => {
            const gpu = createGPUContext()!
            const bytes = stripeBytes(16, 8, 2, [64, 64, 64, 255], [192, 192, 192, 255])
            const inputId = gpu.createTextureFromRGBA(bytes, 16, 8)
            const outId = gpu.applyLevels(inputId, 0.2, 0.8, 1, 0, 1)
            assertKernelOutput(outId, "levels/opaque-stretch")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent identity (round-trips bytewise)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 128, 128, 128, 8, 8)  // premul straight-white @ 50%
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyLevels(inputId, 0, 1, 1, 0, 1)
            assertKernelOutput(outId, "levels/semi-transparent-identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyTransform", () => {
        test("identity (no translate/scale/rotation/flip)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(0, 0, 0, 255, 4, 4)
            bytes[(0 * 4 + 0) * 4 + 0] = 255  // pixel (0, 0) = red
            const inputId = gpu.createTextureFromRGBA(bytes, 4, 4)
            const outId = gpu.applyTransform(inputId, 0, 0, 1, 0, 0, 0)
            assertKernelOutput(outId, "transform/identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("90-degree rotation", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(0, 0, 0, 255, 4, 4)
            bytes[(0 * 4 + 0) * 4 + 0] = 255
            const inputId = gpu.createTextureFromRGBA(bytes, 4, 4)
            const outId = gpu.applyTransform(inputId, 0, 0, 1, 90, 0, 0)
            assertKernelOutput(outId, "transform/rotation-90")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("scale=2 (50% center crop)", () => {
            const gpu = createGPUContext()!
            // Horizontal gradient: R varies 0..255 across the 8 columns.
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const i = (y * 8 + x) * 4
                    bytes[i] = (x * 255 / 7) | 0
                    bytes[i+1] = 0
                    bytes[i+2] = 0
                    bytes[i+3] = 255
                }
            }
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyTransform(inputId, 0, 0, 2, 0, 0, 0)
            assertKernelOutput(outId, "transform/scale-2")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyThreshold", () => {
        test("opaque mid-gray below threshold (hard)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(100, 100, 100, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyThreshold(inputId, 0.5, 0)
            assertKernelOutput(outId, "threshold/opaque-below")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent white above threshold (catches premul-as-straight lum)", () => {
            const gpu = createGPUContext()!
            // PREMUL straight-white @ 50% alpha — unpremul lum = 1.0, premul lum = 0.5
            const bytes = uniformBytes(128, 128, 128, 128, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyThreshold(inputId, 0.7, 0)
            assertKernelOutput(outId, "threshold/semi-transparent-above")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("smoothness > 0 produces intermediate (was dropped)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(110, 110, 110, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyThreshold(inputId, 0.5, 0.2)
            assertKernelOutput(outId, "threshold/smoothstep")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyColorAdjust", () => {
        test("opaque identity (b=0, c=1, s=1, h=0)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(200, 100, 50, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyColorAdjust(inputId, 0, 1, 1, 0)
            assertKernelOutput(outId, "color-adjust/opaque-identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent identity (round-trips bytewise)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 128, 128, 128, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyColorAdjust(inputId, 0, 1, 1, 0)
            assertKernelOutput(outId, "color-adjust/semi-transparent-identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("brightness +0.25 lifts opaque mid-gray", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(100, 100, 100, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyColorAdjust(inputId, 0.25, 1, 1, 0)
            assertKernelOutput(outId, "color-adjust/brightness-up")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplySharpen", () => {
        test("opaque bright dot is enhanced", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(0, 0, 0, 255, 5, 5)
            bytes[(2 * 5 + 2) * 4 + 0] = 200
            const inputId = gpu.createTextureFromRGBA(bytes, 5, 5)
            const outId = gpu.applySharpen(inputId, 1.0, 1.0)
            assertKernelOutput(outId, "sharpen/opaque-bright-dot")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent mid (alpha preserved)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(64, 64, 64, 128, 8, 8)
            bytes[(4 * 8 + 4) * 4 + 0] = 128
            bytes[(4 * 8 + 4) * 4 + 1] = 128
            bytes[(4 * 8 + 4) * 4 + 2] = 128
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applySharpen(inputId, 0.5, 1.0)
            assertKernelOutput(outId, "sharpen/semi-transparent")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyHSLAdjust", () => {
        test("opaque identity (full-range targetRange)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(180, 90, 60, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyHSLAdjust(inputId, 0, 0, 0, 0, 180, 0)
            assertKernelOutput(outId, "hsl-adjust/opaque-identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent identity (round-trips bytewise)", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 128, 128, 128, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyHSLAdjust(inputId, 0, 0, 0, 0, 180, 0)
            assertKernelOutput(outId, "hsl-adjust/semi-transparent-identity")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("hue rotation +120deg on opaque red", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(255, 0, 0, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const outId = gpu.applyHSLAdjust(inputId, 120, 0, 0, 0, 180, 0)
            assertKernelOutput(outId, "hsl-adjust/hue-120")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyGradientMap", () => {
        test("opaque mid-gray maps to gradient midpoint", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(128, 128, 128, 255, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            // Red @ 0 → Blue @ 1; mid-gray (lum 0.5) → midpoint (0.5, 0, 0.5)
            const stops = [0, 1, 0, 0,  1, 0, 0, 1]
            const outId = gpu.applyGradientMap(inputId, stops)
            assertKernelOutput(outId, "gradient-map/opaque-mid")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent white maps to gradient endpoint (catches premul-as-straight lum)", () => {
            const gpu = createGPUContext()!
            // PREMUL straight-white @ 50% alpha — unpremul lum = 1.0 → blue endpoint
            const bytes = uniformBytes(128, 128, 128, 128, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const stops = [0, 1, 0, 0,  1, 0, 0, 1]
            const outId = gpu.applyGradientMap(inputId, stops)
            assertKernelOutput(outId, "gradient-map/semi-transparent-endpoint")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("stop alpha (#1212): half-alpha red to clear blue, premultiplied, over a half-alpha input", () => {
            const gpu = createGPUContext()!
            // PREMUL mid-gray @ 50% alpha: unpremul lum ~0.5, between the stops.
            const bytes = uniformBytes(64, 64, 64, 128, 8, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const stops = [0, 1, 0, 0,  1, 0, 0, 1]
            const outId = gpu.applyGradientMap(inputId, stops, [0.5, 0])
            assertKernelOutput(outId, "gradient-map/stop-alpha")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    // #443: was a nullptr stub on Windows (the one IRenderer op the #162
    // campaigns missed). Integer hash + simple float math -> byte-exact
    // across MSL/HLSL is expected.
    describe("ApplyFloodFillRandomGrayscale", () => {
        test("opaque three-key regions (bias=0.5, range=1, seed=7)", () => {
            const gpu = createGPUContext()!
            const bytes = stripeBytes(9, 6, 3, [255, 0, 0, 255], [0, 255, 0, 255])
            // Overwrite the last stripe with blue for a third hash key.
            for (let y = 0; y < 6; y++) for (let x = 6; x < 9; x++) {
                const i = (y * 9 + x) * 4
                bytes[i] = 0; bytes[i+1] = 0; bytes[i+2] = 255; bytes[i+3] = 255
            }
            const inputId = gpu.createTextureFromRGBA(bytes, 9, 6)
            const outId = gpu.applyFloodFillRandomGrayscale(inputId, 0.5, 1, 7)
            assertKernelOutput(outId, "ff-random-grayscale/opaque-three-keys")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("semi-transparent alpha ramp (bias=0.4, range=0.6, seed=99)", () => {
            const gpu = createGPUContext()!
            // x=0 column is alpha 0 -> must stay transparent black; every other
            // column is a distinct premul-R key -> distinct opaque gray.
            const bytes = semiTransparentAlphaRamp(16, 8)
            const inputId = gpu.createTextureFromRGBA(bytes, 16, 8)
            const outId = gpu.applyFloodFillRandomGrayscale(inputId, 0.4, 0.6, 99)
            assertKernelOutput(outId, "ff-random-grayscale/semi-transparent-alpha")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    // #1305: Auto Levels' stats texture built on the GPU. Each fixture pins the
    // baseline and, on this platform, the exact bytes the readback path
    // (computeHistogram's bins) would upload: the op must change no pixel.
    describe("ComputeHistogramRange", () => {
        function rangeBytesFromBins(textureId: string, mode: number): Uint8Array {
            const gpu = createGPUContext()!
            const range = (channel: number): [number, number] => {
                const bins = gpu.computeHistogram(textureId, channel)
                if (!bins) throw new Error("computeHistogram failed")
                let lo = -1
                let hi = -1
                for (let i = 0; i < 256; i++) if (bins[i] > 0) { hi = i; if (lo < 0) lo = i }
                return lo < 0 ? [0, 0] : [lo, hi]
            }
            const [r, g, b] = mode === 0 ? [range(0), range(0), range(0)] : [range(1), range(2), range(3)]
            return new Uint8Array([r[0], g[0], b[0], 255, r[1], g[1], b[1], 255])
        }

        function check(bytes: Uint8Array, w: number, h: number, mode: number, name: string) {
            const gpu = createGPUContext()!
            const inputId = gpu.createTextureFromRGBA(bytes, w, h)
            const outId = gpu.computeHistogramRange!(inputId, mode)
            expect(outId !== "").toBe(true)
            const live = gpu.readbackTexture(outId)
            expect(live?.width).toBe(2)
            expect(live?.height).toBe(1)
            expect([...new Uint8Array(live!.data)]).toEqual([...rangeBytesFromBins(inputId, mode)])
            assertKernelOutput(outId, name, { tolerance: 0 })
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        }

        /** Opaque columns: 3 grays and 2 colours, so luma and each channel
         *  have distinct ends. */
        function opaqueColumns(): Uint8Array {
            const cols: [number, number, number][] = [[40, 40, 40], [200, 30, 90], [128, 128, 128], [10, 220, 60], [235, 235, 235]]
            const bytes = new Uint8Array(10 * 4 * 4)
            for (let y = 0; y < 4; y++) for (let x = 0; x < 10; x++) {
                const c = cols[Math.floor(x / 2)]
                const i = (y * 10 + x) * 4
                bytes[i] = c[0]; bytes[i + 1] = c[1]; bytes[i + 2] = c[2]; bytes[i + 3] = 255
            }
            return bytes
        }

        /** Premultiplied colours at alpha 0, 64, 128 and 255 across x: the
         *  transparent column is skipped, the rest unpremultiply. */
        function semiTransparentColours(): Uint8Array {
            const alphas = [0, 64, 128, 255]
            const bytes = new Uint8Array(16 * 4 * 4)
            for (let y = 0; y < 4; y++) for (let x = 0; x < 16; x++) {
                const a = alphas[x >> 2]
                const straight = [30 + x * 12, 250 - x * 10, (x * 37) % 256]
                const i = (y * 16 + x) * 4
                for (let c = 0; c < 3; c++) bytes[i + c] = Math.round(straight[c] * a / 255)
                bytes[i + 3] = a
            }
            return bytes
        }

        test("opaque columns, luma (mode 0)", () => {
            check(opaqueColumns(), 10, 4, 0, "histogram-range/opaque-luma")
        })
        test("opaque columns, per channel (mode 1)", () => {
            check(opaqueColumns(), 10, 4, 1, "histogram-range/opaque-per-channel")
        })
        test("semi-transparent colours, per channel (mode 1)", () => {
            check(semiTransparentColours(), 16, 4, 1, "histogram-range/semi-transparent-per-channel")
        })
        test("fully transparent: an empty histogram gives 0 and 0", () => {
            check(uniformBytes(0, 0, 0, 0, 4, 4), 4, 4, 0, "histogram-range/transparent")
        })
    })

    // #1306: Flood Fill to Position / BBox Size / Gradient on the GPU. Four
    // regions, one of them split in two, with background holes; the
    // semi-transparent fixture keys two regions by premultiplied bytes at
    // alpha 128, as a FloodFill output with soft edges stores them.
    describe("ApplyKeyRegions", () => {
        function keyedRegions(semi: boolean): Uint8Array {
            const keys: [number, number, number][] = [[200, 30, 40], [30, 160, 60], [40, 60, 200], [230, 210, 60]]
            const bytes = new Uint8Array(24 * 16 * 4)
            for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) {
                if ((x * 7 + y * 3) % 11 === 0) continue
                const r = (x + y < 18 ? 0 : 1) + (x > 13 ? 2 : 0)
                const key = keys[r === 3 && y < 4 ? 0 : r]
                const a = semi && r >= 2 ? 128 : 255
                const i = (y * 24 + x) * 4
                for (let c = 0; c < 3; c++) bytes[i + c] = Math.round(key[c] * a / 255)
                bytes[i + 3] = a
            }
            return bytes
        }
        const MODES = [["position", 0], ["bbox-size", 1], ["gradient", 2]] as const
        for (const semi of [false, true]) {
            for (const [name, mode] of MODES) {
                test(`${semi ? "semi-transparent" : "opaque"} regions, ${name}`, () => {
                    const gpu = createGPUContext()!
                    const inputId = gpu.createTextureFromRGBA(keyedRegions(semi), 24, 16)
                    // 2619498: Gradient's hash seed term for seed 42.
                    const result = gpu.applyKeyRegions!(inputId, mode, mode === 2 ? 2619498 : 0)
                    const outId = result && "textureId" in result ? result.textureId : ""
                    expect(outId !== "").toBe(true)
                    // Position and BBox Size are integer math: exact on both
                    // platforms. Gradient is float.
                    assertKernelOutput(outId, `key-regions/${semi ? "semi-transparent" : "opaque"}-${name}`, { tolerance: mode === 2 ? 1 : 0 })
                    gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
                })
            }
        }
    })

    describe("ApplyWarp", () => {
        test("uniform-map produces no warp (neutral-center subtract)", () => {
            const gpu = createGPUContext()!
            const inputBytes = uniformBytes(0, 0, 0, 255, 8, 8)
            // Red vertical stripe at column 3
            for (let y = 0; y < 8; y++) {
                inputBytes[(y * 8 + 3) * 4 + 0] = 255
            }
            const inputId = gpu.createTextureFromRGBA(inputBytes, 8, 8)
            const mapBytes = uniformBytes(200, 128, 0, 255, 8, 8)
            const mapId = gpu.createTextureFromRGBA(mapBytes, 8, 8)
            const outId = gpu.applyWarp(inputId, mapId, 5.0)
            assertKernelOutput(outId, "warp/uniform-map-no-warp")
            gpu.releaseTexture(inputId); gpu.releaseTexture(mapId); gpu.releaseTexture(outId)
        })

        test("gradient-map warps stripe predictably (bilinear source sample)", () => {
            const gpu = createGPUContext()!
            const inputBytes = uniformBytes(0, 0, 0, 255, 8, 8)
            for (let y = 0; y < 8; y++) {
                inputBytes[(y * 8 + 3) * 4 + 0] = 255
            }
            const inputId = gpu.createTextureFromRGBA(inputBytes, 8, 8)
            // Map R varies 0..255 left-to-right; offset depends on x position
            const mapBytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const i = (y * 8 + x) * 4
                    mapBytes[i] = (x * 255 / 7) | 0
                    mapBytes[i + 1] = 128
                    mapBytes[i + 2] = 0
                    mapBytes[i + 3] = 255
                }
            }
            const mapId = gpu.createTextureFromRGBA(mapBytes, 8, 8)
            const outId = gpu.applyWarp(inputId, mapId, 3.0)
            assertKernelOutput(outId, "warp/gradient-map-stripe")
            gpu.releaseTexture(inputId); gpu.releaseTexture(mapId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyMask (verified clean — pin against regression)", () => {
        test("opaque white through full-bright mask = passthrough", () => {
            const gpu = createGPUContext()!
            const srcBytes = uniformBytes(255, 128, 64, 255, 8, 8)
            const maskBytes = uniformBytes(255, 255, 255, 255, 8, 8)
            const srcId = gpu.createTextureFromRGBA(srcBytes, 8, 8)
            const maskId = gpu.createTextureFromRGBA(maskBytes, 8, 8)
            const outId = gpu.applyMask(srcId, maskId, false)
            assertKernelOutput(outId, "mask/full-bright-passthrough")
            gpu.releaseTexture(srcId); gpu.releaseTexture(maskId); gpu.releaseTexture(outId)
        })

        test("half-bright mask attenuates", () => {
            const gpu = createGPUContext()!
            const srcBytes = uniformBytes(255, 128, 64, 255, 8, 8)
            const maskBytes = uniformBytes(128, 128, 128, 255, 8, 8)
            const srcId = gpu.createTextureFromRGBA(srcBytes, 8, 8)
            const maskId = gpu.createTextureFromRGBA(maskBytes, 8, 8)
            const outId = gpu.applyMask(srcId, maskId, false)
            assertKernelOutput(outId, "mask/half-bright")
            gpu.releaseTexture(srcId); gpu.releaseTexture(maskId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyComposite (verified clean — pin against regression)", () => {
        test("opaque base + semi-transparent overlay", () => {
            const gpu = createGPUContext()!
            const baseBytes = uniformBytes(255, 0, 0, 255, 8, 8)        // opaque red
            const overlayBytes = uniformBytes(0, 0, 128, 128, 8, 8)      // premul straight-blue @ 50%
            const baseId = gpu.createTextureFromRGBA(baseBytes, 8, 8)
            const overlayId = gpu.createTextureFromRGBA(overlayBytes, 8, 8)
            const outId = gpu.applyComposite(baseId, overlayId)
            assertKernelOutput(outId, "composite/red-plus-blue-50")
            gpu.releaseTexture(baseId); gpu.releaseTexture(overlayId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyTile", () => {
        test("2x2 tiling with mirror=false", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(0, 0, 0, 255, 4, 4)
            bytes[0] = 255  // pixel (0,0) red
            const inputId = gpu.createTextureFromRGBA(bytes, 4, 4)
            const outId = gpu.applyTile(inputId, 2, 2, 0, 0, 0)
            assertKernelOutput(outId, "tile/2x2-no-mirror")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })

        test("2x2 tiling with mirror=true", () => {
            const gpu = createGPUContext()!
            const bytes = uniformBytes(0, 0, 0, 255, 4, 4)
            bytes[0] = 255
            const inputId = gpu.createTextureFromRGBA(bytes, 4, 4)
            const outId = gpu.applyTile(inputId, 2, 2, 0, 0, 1)
            assertKernelOutput(outId, "tile/2x2-mirror")
            gpu.releaseTexture(inputId); gpu.releaseTexture(outId)
        })
    })

    describe("ApplyCrop", () => {
        test("crop top-left quadrant of 8x8 → 4x4", () => {
            const gpu = createGPUContext()!
            // Distinctive pattern: R varies 0..255 horizontal, G varies 0..255 vertical
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const i = (y * 8 + x) * 4
                    bytes[i] = (x * 255 / 7) | 0
                    bytes[i + 1] = (y * 255 / 7) | 0
                    bytes[i + 2] = 0
                    bytes[i + 3] = 255
                }
            }
            const inputId = gpu.createTextureFromRGBA(bytes, 8, 8)
            const cropResult = gpu.applyCrop(inputId, 0, 0, 0.5, 0.5)
            if (!cropResult) throw new Error("applyCrop returned undefined")
            assertKernelOutput(cropResult.textureId, "crop/top-left-half")
            gpu.releaseTexture(inputId); gpu.releaseTexture(cropResult.textureId)
        })
    })

    // Channel ops (#162/#226 c3 baselines). ChannelSplit is MULTI-OUTPUT
    // (splitChannels -> {r,g,b,a}); each channel texture records its own baseline
    // (the nearest analogue to a single-output op, one assertKernelOutput per
    // returned id). ChannelMerge takes four source textures.
    describe("ApplyChannelMerge", () => {
        test("opaque: distinct per-channel sources", () => {
            const gpu = createGPUContext()!
            const rTex = gpu.createTextureFromRGBA(uniformBytes(200, 0, 0, 255, 8, 8), 8, 8)
            const gTex = gpu.createTextureFromRGBA(uniformBytes(0, 100, 0, 255, 8, 8), 8, 8)
            const bTex = gpu.createTextureFromRGBA(uniformBytes(0, 0, 50, 255, 8, 8), 8, 8)
            const aTex = gpu.createTextureFromRGBA(uniformBytes(255, 255, 255, 255, 8, 8), 8, 8)
            const outId = gpu.mergeChannels(rTex, gTex, bTex, aTex, 8, 8)
            assertKernelOutput(outId, "channel-merge/opaque-distinct")
            for (const t of [rTex, gTex, bTex, aTex, outId]) gpu.releaseTexture(t)
        })

        test("semi-transparent: alpha source is a ramp", () => {
            const gpu = createGPUContext()!
            const rTex = gpu.createTextureFromRGBA(uniformBytes(200, 0, 0, 255, 16, 8), 16, 8)
            const gTex = gpu.createTextureFromRGBA(uniformBytes(0, 100, 0, 255, 16, 8), 16, 8)
            const bTex = gpu.createTextureFromRGBA(uniformBytes(0, 0, 50, 255, 16, 8), 16, 8)
            const aTex = gpu.createTextureFromRGBA(semiTransparentAlphaRamp(16, 8), 16, 8)
            const outId = gpu.mergeChannels(rTex, gTex, bTex, aTex, 16, 8)
            assertKernelOutput(outId, "channel-merge/semi-transparent-alpha-ramp")
            for (const t of [rTex, gTex, bTex, aTex, outId]) gpu.releaseTexture(t)
        })
    })

    describe("ApplyChannelSplit", () => {
        test("opaque color -> four channel textures", () => {
            const gpu = createGPUContext()!
            const inId = gpu.createTextureFromRGBA(uniformBytes(200, 100, 50, 255, 8, 8), 8, 8)
            const ch = gpu.splitChannels(inId)
            if (!ch) throw new Error("splitChannels returned undefined")
            assertKernelOutput(ch.r, "channel-split/opaque-r")
            assertKernelOutput(ch.g, "channel-split/opaque-g")
            assertKernelOutput(ch.b, "channel-split/opaque-b")
            assertKernelOutput(ch.a, "channel-split/opaque-a")
            for (const t of [inId, ch.r, ch.g, ch.b, ch.a]) gpu.releaseTexture(t)
        })

        test("semi-transparent alpha ramp -> channel textures", () => {
            const gpu = createGPUContext()!
            const inId = gpu.createTextureFromRGBA(semiTransparentAlphaRamp(16, 8), 16, 8)
            const ch = gpu.splitChannels(inId)
            if (!ch) throw new Error("splitChannels returned undefined")
            assertKernelOutput(ch.r, "channel-split/semi-r")
            assertKernelOutput(ch.g, "channel-split/semi-g")
            assertKernelOutput(ch.b, "channel-split/semi-b")
            assertKernelOutput(ch.a, "channel-split/semi-a")
            for (const t of [inId, ch.r, ch.g, ch.b, ch.a]) gpu.releaseTexture(t)
        })
    })

    describe("GenerateGradientTexture", () => {
        // stops are flat [pos, r, g, b, a, ...] (#575 multi-stop).
        test("createGradientTexture: linear horizontal black→white", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createGradientTexture(16, 8, 0, 0, 0.5, 0.5,
                [0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
            assertKernelOutput(texId, "gradient/linear-horiz-bw")
            gpu.releaseTexture(texId)
        })

        test("createGradientTexture: radial white→transparent", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createGradientTexture(16, 16, 1, 0, 0.5, 0.5,
                [0, 1, 1, 1, 1, 1, 1, 1, 1, 0])
            assertKernelOutput(texId, "gradient/radial-white-transparent")
            gpu.releaseTexture(texId)
        })

        test("createGradientTexture: linear 3-stop with off-centre middle (#575)", () => {
            const gpu = createGPUContext()!
            // black @0, red @0.3 (an off-centre middle stop, the thing the old
            // start/end-only kernel could not express), white @1.
            const texId = gpu.createGradientTexture(24, 8, 0, 0, 0.5, 0.5,
                [0, 0, 0, 0, 1,  0.3, 1, 0, 0, 1,  1, 1, 1, 1, 1])
            assertKernelOutput(texId, "gradient/linear-3stop")
            gpu.releaseTexture(texId)
        })

        // User-space geometry (#125): a Canvas 2D gradient's own points and
        // circles under the canvas transform (a, b, c, d, e, f).
        test("createGradientTexture: user-space linear under a rotation (#125)", () => {
            const gpu = createGPUContext()!
            const c = Math.cos(0.5), s = Math.sin(0.5)
            const texId = gpu.createGradientTexture(24, 16, 0, 0, 0.5, 0.5,
                [0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
                [2, 0, 18, 4, 0, 0, c, s, -s, c, 4, 1])
            assertKernelOutput(texId, "gradient/user-linear-rotated")
            gpu.releaseTexture(texId)
        })

        test("createGradientTexture: user-space two-circle radial, translucent, nothing outside the cone (#125)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createGradientTexture(24, 24, 1, 0, 0.5, 0.5,
                [0, 1, 0.5, 0, 1, 1, 0, 0.25, 1, 0.4],
                [6, 12, 1, 15, 12, 8, 1, 0, 0, 1, 0, 0])
            assertKernelOutput(texId, "gradient/user-radial-cone")
            gpu.releaseTexture(texId)
        })

        test("createGradientTexture: user-space conic under a scale (#125)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createGradientTexture(16, 16, 2, 0, 0.5, 0.5,
                [0, 1, 0, 0, 1, 0.5, 0, 1, 0, 1, 1, 0, 0, 1, 1],
                [4, 4, 0.7, 0, 0, 0, 2, 0, 0, 2, 0, 0])
            assertKernelOutput(texId, "gradient/user-conic-scaled")
            gpu.releaseTexture(texId)
        })

        // An origin (#794): a rect-sized texture whose pixel (0, 0) is canvas
        // pixel (originX, originY) holds, byte for byte, the canvas-sized
        // texture's pixels there, dither included. That is what lets a
        // Canvas 2D gradient composite over its own rect.
        test("createGradientTexture: a window at an origin holds the full texture's pixels (#794)", () => {
            const gpu = createGPUContext()!
            const c = Math.cos(0.5), s = Math.sin(0.5)
            const cases: { name: string; type: number; stops: number[]; geometry: number[] }[] = [
                { name: "linear rotated", type: 0, stops: [0, 0, 0, 0, 1, 1, 1, 1, 1, 1], geometry: [2, 0, 18, 4, 0, 0, c, s, -s, c, 4, 1] },
                { name: "radial cone", type: 1, stops: [0, 1, 0.5, 0, 1, 1, 0, 0.25, 1, 0.4], geometry: [6, 12, 1, 15, 12, 8, 1, 0, 0, 1, 0, 0] },
                { name: "conic scaled", type: 2, stops: [0, 1, 0, 0, 1, 0.5, 0, 1, 0, 1, 1, 0, 0, 1, 1], geometry: [4, 4, 0.7, 0, 0, 0, 2, 0, 0, 2, 0, 0] },
            ]
            const W = 24, H = 24, ox = 7, oy = 9, w = 10, h = 8
            const off: string[] = []
            for (const k of cases) {
                const full = gpu.createGradientTexture(W, H, k.type, 0, 0.5, 0.5, k.stops, k.geometry)
                const win = gpu.createGradientTexture(w, h, k.type, 0, 0.5, 0.5, k.stops, [...k.geometry, ox, oy])
                const a = gpu.readbackTexture(full)!.data
                const b = gpu.readbackTexture(win)!.data
                let n = 0
                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        for (let ch = 0; ch < 4; ch++) {
                            if (a[((y + oy) * W + x + ox) * 4 + ch] !== b[(y * w + x) * 4 + ch]) n++
                        }
                    }
                }
                if (n) off.push(`${k.name}: ${n} bytes`)
                gpu.releaseTexture(full)
                gpu.releaseTexture(win)
            }
            expect(`window bytes that differ: ${off.length ? off.join("; ") : "none"}`).toBe("window bytes that differ: none")
        })

        test("createGradientTexture: user-space radial cone, a 10x8 window at (7, 9) (#794)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createGradientTexture(10, 8, 1, 0, 0.5, 0.5,
                [0, 1, 0.5, 0, 1, 1, 0, 0.25, 1, 0.4],
                [6, 12, 1, 15, 12, 8, 1, 0, 0, 1, 0, 0, 7, 9])
            assertKernelOutput(texId, "gradient/user-radial-cone-window")
            gpu.releaseTexture(texId)
        })

    })

    describe("GenerateCheckerboardTexture", () => {
        test("createCheckerboardTexture: white/black, cellSize 4 (#162/#226)", () => {
            const gpu = createGPUContext()!
            const white = { r: 1, g: 1, b: 1, a: 1 }
            const black = { r: 0, g: 0, b: 0, a: 1 }
            const texId = gpu.createCheckerboardTexture(16, 16, 4, white, black)
            assertKernelOutput(texId, "checkerboard/bw-cell4")
            gpu.releaseTexture(texId)
        })

        test("createCheckerboardTexture: colored light + semi-transparent dark, cellSize 8 (#162/#226)", () => {
            const gpu = createGPUContext()!
            const light = { r: 0.9, g: 0.3, b: 0.2, a: 1 }
            const darkSemi = { r: 0.1, g: 0.2, b: 0.8, a: 0.5 }   // alpha meaningful
            const texId = gpu.createCheckerboardTexture(16, 8, 8, light, darkSemi)
            assertKernelOutput(texId, "checkerboard/colored-semi-cell8")
            gpu.releaseTexture(texId)
        })

    })

    describe("GenerateNoiseTexture", () => {
        test("createNoiseTexture: perlin with fixed seed", () => {
            const gpu = createGPUContext()!
            // noiseType=0 perlin, scale=4, seed=42, octaves=1, persistence=0.5
            const texId = gpu.createNoiseTexture(16, 16, 0, 4, 42, 1, 0.5)
            assertKernelOutput(texId, "noise/perlin-seed42")
            gpu.releaseTexture(texId)
        })

        // #588 rewrote the kernel's octave loop: each octave is now normalised
        // to 0..1 by `noiseOctave` and summed, where before the raw signed sum
        // was remapped once at the end. Those are algebraically identical
        // (sum((n*0.5+0.5)*a)/sum(a) == 0.5*sum(n*a)/sum(a) + 0.5) but reorder
        // the float accumulation, so this multi-octave baseline is what proves
        // the rewrite did not shift any byte. The single-octave case above
        // never exercises the loop.
        test("createNoiseTexture: simplex fBm, 4 octaves, default shaping (#588)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 1, 4, 42, 4, 0.5)
            assertKernelOutput(texId, "noise/simplex-fbm4")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: ridged fractal (#588)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 1, 4, 42, 4, 0.5, 0, 0, 4, 0, { fractal: 1 })
            assertKernelOutput(texId, "noise/simplex-ridged-fbm4")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: billow fractal (#588)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 1, 4, 42, 4, 0.5, 0, 0, 4, 0, { fractal: 2 })
            assertKernelOutput(texId, "noise/simplex-billow-fbm4")
            gpu.releaseTexture(texId)
        })

        // The Turbulence / Ridged kinds at the OneJS defaults (3 octaves,
        // lacunarity 2, gain 0.5), through the node's own resolve so the
        // kind -> (simplex, fold) mapping is what the baseline pins, not
        // just the fold constant. Twin of Noise2D.cginc onejsTurbulence /
        // onejsRidged up to the simplex hash.
        test("createNoiseTexture: turbulence kind (|simplex| octaves, OneJS defaults)", () => {
            const gpu = createGPUContext()!
            const texId = runNoiseGPU(gpu, { type: "turbulence", scale: 4, seed: 42, octaves: 3, persistence: 0.5 }, 16, 16)
            assertKernelOutput(texId, "noise/turbulence-oj3")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: ridged kind ((1-|simplex|)^2 octaves, OneJS defaults)", () => {
            const gpu = createGPUContext()!
            const texId = runNoiseGPU(gpu, { type: "ridged", scale: 4, seed: 42, octaves: 3, persistence: 0.5 }, 16, 16)
            assertKernelOutput(texId, "noise/ridged-oj3")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: non-default lacunarity (#588)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 1, 4, 42, 4, 0.5, 0, 0, 4, 0, { lacunarity: 3 })
            assertKernelOutput(texId, "noise/simplex-lacunarity3")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: domain warp (#588)", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 1, 4, 42, 4, 0.5, 0, 0, 4, 0, { warp: 0.6 })
            assertKernelOutput(texId, "noise/simplex-warp")
            gpu.releaseTexture(texId)
        })

        // Tileable noise. Non-integer scale + lacunarity + warp so the
        // baseline covers the per-octave period snap, the lattice wrap AND
        // the periodic warp field - the three pieces the HLSL twin must
        // reproduce for a seamless grain to match across platforms.
        test("createNoiseTexture: tileable perlin fBm with warp", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 0, 6.3, 42, 4, 0.5, 0, 0, 6.3, 0, { lacunarity: 2.3, warp: 0.5, tile: true })
            assertKernelOutput(texId, "noise/perlin-tile-warp")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: tileable voronoi cracks", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 2, 6.3, 42, 2, 0.5, 0, 0, 6.3, 2, { tile: true })
            assertKernelOutput(texId, "noise/voronoi-tile-cracks")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: tileable white, single octave", () => {
            const gpu = createGPUContext()!
            const texId = gpu.createNoiseTexture(16, 16, 3, 6.3, 42, 1, 0.5, 0, 0, 6.3, 0, { tile: true })
            assertKernelOutput(texId, "noise/white-tile")
            gpu.releaseTexture(texId)
        })

        test("createNoiseTexture: voronoi cell mode, flat facets (#588)", () => {
            const gpu = createGPUContext()!
            // voronoiMode 3 = the nearest cell's own value, single octave so
            // the facets stay flat rather than being summed into gradients.
            const texId = gpu.createNoiseTexture(16, 16, 2, 4, 42, 1, 0.5, 0, 0, 4, 3)
            assertKernelOutput(texId, "noise/voronoi-cell")
            gpu.releaseTexture(texId)
        })
    })

    // ResizeTexture is in the gate's scope since the 2026-08-22 review: #570
    // rewrote minification on both platforms, the twins came out different
    // (Metal bilinear taps, HLSL truncating point Loads), and the gate reported
    // full coverage because ResizeTexture was not a watched prefix.
    //
    // Every ratio here is NON-INTEGER or mixed: at an integer ratio tap centres
    // land on texel centres and a point fetch equals a bilinear one (the 1024 ->
    // 512/256/64 tests in resize-box-filter.test.tsx agreed while the kernels
    // did not).
    describe("ResizeTexture", () => {
        test("minify at a non-integer ratio (9x9 -> 4x4, ratio 2.25)", () => {
            const gpu = createGPUContext()!
            // Period-3 stripes, not a checkerboard: a checkerboard phase-aligns
            // with even tap spacing and hides exactly this class of bug.
            const inId = gpu.createTextureFromRGBA(
                stripeBytes(9, 9, 1, [255, 255, 255, 255], [0, 0, 0, 255]), 9, 9)
            const outId = gpu.resizeTexture(inId, 4, 4)
            assertKernelOutput(outId, "resize/stripes-9to4")
            gpu.releaseTexture(inId)
            gpu.releaseTexture(outId)
        })

        test("mixed minify/magnify (10x4 -> 3x8) keeps the magnified axis smooth", () => {
            const gpu = createGPUContext()!
            // ratioX 3.33 (minify), ratioY 0.5 (magnify). tapsY collapses to 1,
            // so the Y axis rides entirely on the tap's own filtering - a point
            // fetch turns it into nearest-neighbour blocks.
            const inId = gpu.createTextureFromRGBA(
                stripeBytes(10, 4, 1, [255, 255, 255, 255], [0, 0, 0, 255]), 10, 4)
            const outId = gpu.resizeTexture(inId, 3, 8)
            assertKernelOutput(outId, "resize/stripes-10x4to3x8")
            gpu.releaseTexture(inId)
            gpu.releaseTexture(outId)
        })

        test("minify past the 16-tap cap (64x64 -> 2x2, ratio 32) on premultiplied input", () => {
            const gpu = createGPUContext()!
            // Above the cap the taps spread across the footprint at 2.0 spacing,
            // landing exactly on texel boundaries - the case where a point fetch
            // covers half the texels the bilinear one does. Alpha ramp so the
            // premultiplied path is exercised too.
            const inId = gpu.createTextureFromRGBA(semiTransparentAlphaRamp(64, 64), 64, 64)
            const outId = gpu.resizeTexture(inId, 2, 2)
            assertKernelOutput(outId, "resize/alpha-ramp-64to2")
            gpu.releaseTexture(inId)
            gpu.releaseTexture(outId)
        })

        test("pure magnification stays bilinear (4x4 -> 9x9)", () => {
            const gpu = createGPUContext()!
            const inId = gpu.createTextureFromRGBA(
                stripeBytes(4, 4, 1, [255, 255, 255, 255], [0, 0, 0, 255]), 4, 4)
            const outId = gpu.resizeTexture(inId, 9, 9)
            assertKernelOutput(outId, "resize/stripes-4to9")
            gpu.releaseTexture(inId)
            gpu.releaseTexture(outId)
        })
    })

    // #162 script-generator kernels — HLSL ports landed 2026-06; these pin
    // Mac (MSL reference) against the Windows twins.
    describe("GenerateSDFShapeTexture", () => {
        test("circle: opaque fill on opaque bg (image + sdf outputs)", () => {
            const gpu = createGPUContext()!
            const res = gpu.createSDFShapeTexture!(
                32, 32,
                0,                       // shapeType 0 = circle
                0.7, 0, 0,               // size (packed into params by callers), edgeBand, rotation
                0, 0,                    // offsetX/Y
                0.7, 0, 0, 0,            // paramA = radius in [-1,1] space
                { r: 1, g: 1, b: 1, a: 1 },
                { r: 1, g: 0.42, b: 0.42, a: 1 },
                { r: 0, g: 0, b: 0, a: 1 },
            )
            if (!res) throw new Error("createSDFShapeTexture returned undefined")
            assertKernelOutput(res.imageTextureId, "sdf-shape/circle-opaque-image")
            assertKernelOutput(res.sdfTextureId, "sdf-shape/circle-opaque-sdf")
            gpu.releaseTexture(res.sdfTextureId); gpu.releaseTexture(res.imageTextureId)
        })

        test("rotated rounded box: semi-transparent fill + edge band over transparent bg", () => {
            // Catches premul drift (fill a=0.5 over bg a=0), rotation math,
            // and the edge-band smoothstep window.
            const gpu = createGPUContext()!
            const res = gpu.createSDFShapeTexture!(
                32, 32,
                2,                       // shapeType 2 = roundedBox
                0.8, 0.15, Math.PI / 6,  // edgeBand 0.15, rotation 30°
                0.1, -0.05,
                0.55, 0.35, 0.12, 0,     // halfW, halfH, cornerRadius
                { r: 0.2, g: 0.6, b: 1, a: 0.5 },
                { r: 1, g: 1, b: 0, a: 0.75 },
                { r: 0, g: 0, b: 0, a: 0 },
            )
            if (!res) throw new Error("createSDFShapeTexture returned undefined")
            assertKernelOutput(res.imageTextureId, "sdf-shape/rounded-box-semi-image")
            gpu.releaseTexture(res.sdfTextureId); gpu.releaseTexture(res.imageTextureId)
        })
    })

    describe("ApplyParticles", () => {
        // Particles (2026-09): analytic disc / ring / streak spray. Flat row:
        // [cx, cy, radius, softness, opacity, rotation, extra, idR, idG, idB, 0, 0].
        // Three fixtures cover the three shapes, all three blend modes, a
        // transparent AND an opaque background, and a mixed-softness pair -
        // the tile cull + order-preserving compaction are exercised by every
        // one (32x32 = four 16x16 groups, particles straddling tile edges).
        test("discs, mixed softness, over on transparent bg", () => {
            const gpu = createGPUContext()!
            const particles = [
                10, 10, 6, 0, 1, 0, 0, 1, 0, 0, 0, 0,          // hard disc on a tile corner
                20.5, 14.25, 7, 0.8, 0.9, 0, 0, 0, 1, 0, 0, 0, // soft disc straddling tiles
                16, 24, 4, 0.4, 0.5, 0, 0, 0, 0, 1, 0, 0,      // half opacity, overlaps both
            ]
            const res = gpu.applyParticles(32, 32, particles, 0, { r: 1, g: 1, b: 1 }, { r: 0, g: 0, b: 0, a: 0 }, 0)
            if (!res) throw new Error("applyParticles returned undefined")
            assertKernelOutput(res.imageId, "particles/discs-over-image")
            assertKernelOutput(res.idId, "particles/discs-over-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
        })

        test("rings, max blend on opaque bg", () => {
            const gpu = createGPUContext()!
            const particles = [
                12, 12, 8, 0.2, 1, 0, 0.3, 1, 0, 0, 0, 0,
                20, 18, 9, 0.6, 0.8, 0, 0.5, 0, 1, 0, 0, 0,
            ]
            const res = gpu.applyParticles(32, 32, particles, 1, { r: 0.9, g: 0.6, b: 0.2 }, { r: 0.1, g: 0.1, b: 0.15, a: 1 }, 1)
            if (!res) throw new Error("applyParticles returned undefined")
            assertKernelOutput(res.imageId, "particles/rings-max-image")
            assertKernelOutput(res.idId, "particles/rings-max-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
        })

        test("streaks, add blend, rotated", () => {
            const gpu = createGPUContext()!
            const particles = [
                16, 16, 3, 0.3, 1, 0.6, 4, 1, 0, 0, 0, 0,
                14, 20, 2.5, 0.9, 0.7, 2.2, 6, 0, 1, 0, 0, 0,
            ]
            const res = gpu.applyParticles(32, 32, particles, 2, { r: 1, g: 1, b: 1 }, { r: 0, g: 0, b: 0, a: 1 }, 2)
            if (!res) throw new Error("applyParticles returned undefined")
            assertKernelOutput(res.imageId, "particles/streaks-add-image")
            assertKernelOutput(res.idId, "particles/streaks-add-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
        })
    })

    describe("ApplyScatter", () => {
        /** 8×8 stamp: opaque core, semi-transparent rim, transparent corners.
         *  `premultiplied`: stored as a texture holds it (the over fixtures,
         *  #1162); without, the colour stays 220,60,40 under any alpha, which
         *  only the height modes (max, add) read as a value. */
        function makeStamp(gpu: NonNullable<ReturnType<typeof createGPUContext>>, premultiplied = false): string {
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const i = (y * 8 + x) * 4
                    const dx = x - 3.5
                    const dy = y - 3.5
                    const r = Math.sqrt(dx * dx + dy * dy)
                    const a = r < 2.5 ? 255 : r < 3.5 ? 128 : 0
                    const k = premultiplied ? a / 255 : 1
                    bytes[i] = Math.round(220 * k); bytes[i + 1] = Math.round(60 * k); bytes[i + 2] = Math.round(40 * k); bytes[i + 3] = a
                }
            }
            return gpu.createTextureFromRGBA(bytes, 8, 8)
        }

        // Flat rows (#432 P1b, 12 floats/instance):
        // [cx, cy, scaleX, rotation, opacity, idR, idG, idB, scaleY, tintR, tintG, tintB]
        //
        // Instance centers are deliberately OFF-GRID (fractional, not aligned
        // to pixel-center-to-texel-boundary ratios): an axis-aligned instance
        // whose back-transform lands a sample coordinate EXACTLY on a texel
        // boundary (e.g. center 22, scale 1.5 puts row py=17.5 at sy=1.0)
        // flips a whole nearest-neighbour texel on sub-ULP float differences
        // (Metal fast-math contracts mul+add to fma; FXC rounds the multiply
        // first). Byte-exact parity requires the fixture to stay off that
        // knife edge; the kernel math itself is what these baselines pin.

        test("3 instances (scale / rotation / opacity) over semi-transparent bg", () => {
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu, true)
            const instances = [
                8.13, 8.07, 1, 0, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0,   // plain stamp, red ID
                20.31, 10.17, 2, Math.PI / 5, 1, 0, 1, 0, 2, 1, 1, 1, 0, 0, 0, 0,   // scaled + rotated, green ID
                16.22, 22.14, 1.5, 0, 0.5, 0, 0, 1, 1.5, 1, 1, 1, 0, 0, 0, 0,   // half opacity, blue ID
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0.1, 0.2, 0.3, 0.25)
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/three-instances-image")
            assertKernelOutput(res.idId, "scatter/three-instances-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId)
        })

        test("tinted + per-axis instances over opaque bg (#432 P1b)", () => {
            // Opaque case: pins the scaleY back-transform (squashed + rotated
            // ellipse footprint) and the per-instance tint multiply.
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu, true)
            const instances = [
                10, 12, 2, 0, 1, 1, 0, 0, 1, 1, 0.5, 0.25, 0, 0, 0, 0,   // squashed Y, warm tint
                22, 20, 1.2, Math.PI / 3, 1, 0, 1, 0, 2.4, 0.3, 0.9, 0.6, 0, 0, 0, 0,   // stretched Y + rotated, green tint
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0.15, 0.15, 0.2, 1)
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/tinted-per-axis-image")
            assertKernelOutput(res.idId, "scatter/tinted-per-axis-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId)
        })

        test("max blend: semi-transparent overlapping stamps union coverage (#432)", () => {
            // The 44e7083a pin: two stamps whose AA rims overlap under max
            // blend. RGB takes the max (tallest height) but alpha UNIONS
            // (cov + outA*(1-cov)) — an alpha-max variant under-counts the
            // overlap and darkens the bead seam.
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu)
            const instances = [
                13, 16, 2, 0, 1, 1, 0, 0, 2, 1, 1, 1, 0, 0, 0, 0,
                19, 16, 2, 0, 0.6, 0, 1, 0, 2, 1, 1, 1, 0, 0, 0, 0,   // dimmed: max keeps the brighter
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0, 0, 0, 0, 1 /* max */)
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/max-blend-overlap-image")
            assertKernelOutput(res.idId, "scatter/max-blend-overlap-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId)
        })

        test("per-instance softness: mip-sampled blur next to the exact read", () => {
            // Softness > 0 samples the stamp's mip chain at a fractional LOD
            // (the per-instance blur brush textures need); 0 keeps the exact
            // point read. One of each in the same dispatch pins both paths
            // AND the mip-chain build on each platform.
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu, true)
            const instances = [
                9, 9, 2, 0, 1, 1, 0, 0, 2, 1, 1, 1, 0, 0, 0, 0,        // crisp
                22, 21, 2, 0, 1, 0, 1, 0, 2, 1, 1, 1, 0.7, 0, 0, 0,    // soft
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0, 0, 0, 0)
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/softness-image", { tolerance: 2 })
            assertKernelOutput(res.idId, "scatter/softness-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId)
        })

        test("add blend: semi-transparent overlapping stamps accumulate (#432)", () => {
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu)
            const instances = [
                13, 16, 2, 0, 1, 1, 0, 0, 2, 1, 1, 1, 0, 0, 0, 0,
                19, 16, 2, 0, 0.6, 0, 1, 0, 2, 1, 1, 1, 0, 0, 0, 0,
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0, 0, 0, 0, 2 /* add */)
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/add-blend-overlap-image")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId)
        })

        /** A 32 x 32 grey map, v(x, y) in 0..1. */
        function makeMap(gpu: NonNullable<ReturnType<typeof createGPUContext>>, v: (x: number, y: number) => number): string {
            const bytes = new Uint8Array(32 * 32 * 4)
            for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
                const i = (y * 32 + x) * 4
                const g = Math.round(Math.max(0, Math.min(1, v(x, y))) * 255)
                bytes[i] = g; bytes[i + 1] = g; bytes[i + 2] = g; bytes[i + 3] = 255
            }
            return gpu.createTextureFromRGBA(bytes, 32, 32)
        }

        // The angle pass (#1396) before the composite. Value: luma x turn,
        // on a map dark left, grey middle, white right. Along: the
        // left-to-right ramp in the top half and the top-to-bottom one in
        // the bottom half give exact atan2 angles (0, pi/2) on both GPUs,
        // added to an off-grid base rotation.
        test("angle map, value: each copy turned by the map under it", () => {
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu, true)
            const mapId = makeMap(gpu, x => (x < 11 ? 0.1 : x < 21 ? 0.5 : 1))
            const instances = [
                6.13, 16.07, 1.5, 0, 1, 1, 0, 0, 1.5, 1, 1, 1, 0, 0, 0, 0,
                16.31, 9.17, 1.5, 0.2, 1, 0, 1, 0, 1.5, 1, 1, 1, 0, 0, 0, 0,
                26.22, 22.14, 1.5, 0, 1, 0, 0, 1, 1.5, 1, 1, 1, 0, 0, 0, 0,
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0, 0, 0, 0, 0, false, undefined,
                { angleId: mapId, angleMode: "value", angleTurn: 70 })
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/angle-value-image")
            assertKernelOutput(res.idId, "scatter/angle-value-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId); gpu.releaseTexture(mapId)
        })

        test("angle map, along: each copy turned to the map's lines", () => {
            const gpu = createGPUContext()!
            const stampId = makeStamp(gpu, true)
            const mapId = makeMap(gpu, (x, y) => (y < 16 ? x / 32 : y / 32))
            const instances = [
                8.13, 7.07, 1.5, Math.PI / 5, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0,
                23.31, 8.17, 1.2, 0, 1, 0, 1, 0, 1.2, 1, 1, 1, 0, 0, 0, 0,
                15.22, 24.14, 1.5, 0, 1, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 0,
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0, 0, 0, 0, 0, false, undefined,
                { angleId: mapId, angleMode: "along" })
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/angle-along-image")
            assertKernelOutput(res.idId, "scatter/angle-along-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            gpu.releaseTexture(stampId); gpu.releaseTexture(mapId)
        })

        // The stamp atlas (2 Dec 2026): a 16 x 8 sheet of two 8 px cells, a
        // warm disc and a cool ring, premultiplied. Float 14 picks the cell;
        // the cell's size is the stamp's for the cull and the softness.
        function makeAtlas(gpu: NonNullable<ReturnType<typeof createGPUContext>>): string {
            const bytes = new Uint8Array(16 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 16; x++) {
                    const i = (y * 16 + x) * 4
                    const lx = (x % 8) - 3.5, ly = y - 3.5
                    const r = Math.sqrt(lx * lx + ly * ly)
                    const ring = x >= 8
                    const a = ring ? (r > 1.5 && r < 3.5 ? 255 : 0) : (r < 2.5 ? 255 : r < 3.5 ? 128 : 0)
                    const c = ring ? [40, 90, 230] : [220, 60, 40]
                    const k = a / 255
                    bytes[i] = Math.round(c[0] * k); bytes[i + 1] = Math.round(c[1] * k); bytes[i + 2] = Math.round(c[2] * k); bytes[i + 3] = a
                }
            }
            return gpu.createTextureFromRGBA(bytes, 16, 8)
        }

        test("atlas: each copy draws its cell, crisp and soft", () => {
            const gpu = createGPUContext()!
            const stampId = makeAtlas(gpu)
            const instances = [
                7.13, 8.07, 1.5, 0, 1, 1, 0, 0, 1.5, 1, 1, 1, 0, 0, 0, 0,                // disc
                22.31, 9.17, 2, Math.PI / 5, 1, 0, 1, 0, 2, 1, 1, 1, 0, 0, 1, 0,         // ring, turned
                9.22, 23.14, 1.5, 0, 1, 0, 0, 1, 1.5, 1, 1, 1, 0, 0, 7, 0,               // cell 7 clamps to the ring
            ]
            const res = gpu.applyScatter(stampId, 32, 32, instances, 0, 0, 0, 0, 0, false, undefined, undefined, { cols: 2, rows: 1 })
            if (!res) throw new Error("applyScatter returned undefined")
            assertKernelOutput(res.imageId, "scatter/atlas-crisp-image")
            assertKernelOutput(res.idId, "scatter/atlas-crisp-id")
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            const soft = gpu.applyScatter(stampId, 32, 32, [
                9, 9, 2, 0, 1, 1, 0, 0, 2, 1, 1, 1, 0.7, 0, 0, 0,
                22, 21, 2, 0, 1, 0, 1, 0, 2, 1, 1, 1, 0.7, 0, 1, 0,
            ], 0, 0, 0, 0, 0, false, undefined, undefined, { cols: 2, rows: 1 })
            if (!soft) throw new Error("applyScatter returned undefined")
            // Windows reads the soft copy 3 off in alpha inside the ring:
            // mip rounding, as the crisp pair matches byte for byte.
            assertKernelOutput(soft.imageId, "scatter/atlas-soft-image", { tolerance: 3 })
            gpu.releaseTexture(soft.imageId); gpu.releaseTexture(soft.idId)
            gpu.releaseTexture(stampId)
        })
    })

    describe("Pattern shader (compileAndRunShader)", () => {
        // The pattern generator ships per-platform shader source (MSL vs
        // HLSL twin in pattern/definition.ts) — these baselines pin the two
        // emitters to the same pixels.
        test("checkerboard: opaque colors", () => {
            const gpu = createGPUContext()!
            const cA = { r: 255, g: 255, b: 255, a: 255 }
            const cB = { r: 0, g: 0, b: 0, a: 255 }
            const res = gpu.compileAndRunShader!(
                patternShaderForPlatform(), "", 32, 32,
                0, 4, 0, 0.5,            // type=checker, scale=4
                undefined, patternColorUniforms(cA, cB),
            )
            if (!res || !res.textureId) throw new Error(`pattern shader failed: ${res?.error}`)
            assertKernelOutput(res.textureId, "pattern/checkerboard-opaque")
            gpu.releaseTexture(res.textureId)
        })

        test("dots: semi-transparent color B", () => {
            const gpu = createGPUContext()!
            const cA = { r: 255, g: 200, b: 40, a: 255 }
            const cB = { r: 16, g: 32, b: 64, a: 128 }
            const res = gpu.compileAndRunShader!(
                patternShaderForPlatform(), "", 32, 32,
                2, 5, Math.PI / 7, 0.45, // type=dots, scale=5, angle, thickness
                undefined, patternColorUniforms(cA, cB),
            )
            if (!res || !res.textureId) throw new Error(`pattern shader failed: ${res?.error}`)
            assertKernelOutput(res.textureId, "pattern/dots-semi")
            gpu.releaseTexture(res.textureId)
        })
    })

    // Brush kernels (#503)
    //
    // The harness drives `gpu.*` Apply*/Generate* ops, so the brush family had
    // no byte-exact cross-platform pin (the naming-scoped blind spot that hid
    // BrushSmudge's full-canvas CPU readback).
    //
    // The drive path is PRODUCTION-SHAPED: a real canvas session (beginStroke ->
    // dab -> commitStroke), not a synthetic kernel call, so a fixture pins the
    // stamp kernel, the per-dab live-preview composite and the commit composite
    // together. The asserted texture is the committed LAYER, what the user sees.
    //
    // Determinism (fixtures must be byte-reproducible):
    //   - No grain: `BeginStroke` advances a per-canvas LCG for the stroke's
    //     grain offset (Canvas.cpp:832), so a grain fixture would depend on how
    //     many strokes the canvas has seen. Pinning grain needs a seed hook.
    //   - Fresh canvas per fixture, fixed size, fixed dab positions and radii.
    //   - `hardness: 1` on the retouch fixtures, as the clone/heal tests, keeps
    //     the falloff ramp out of the low bits.
    describe("Brush kernels — production-shaped canvas strokes", () => {
        const BW = 32
        const BH = 32

        /** Blit a solid colour into a sub-region of a layer texture. */
        function fillRegion(tex: string, x: number, y: number, w: number, h: number,
                            r: number, g: number, b: number, a: number) {
            const gpu = createGPUContext()!
            const patch = gpu.createBlankTexture(w, h, r / 255, g / 255, b / 255, a / 255)
            gpu.blitTexture(tex, patch, x, y, 0, 0, w, h, 0, 1.0)
            gpu.releaseTexture(patch)
        }

        /** A grayscale round-ish shape mask for the textured-stamp fixtures. */
        function shapeMaskTexture(size: number): string {
            const gpu = createGPUContext()!
            const bytes = new Uint8Array(size * size * 4)
            const c = (size - 1) / 2
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    const d = Math.sqrt((x - c) * (x - c) + (y - c) * (y - c)) / c
                    const v = Math.max(0, Math.min(255, Math.round((1 - d) * 255)))
                    const i = (y * size + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            return gpu.createTextureFromRGBA(bytes, size, size)
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        type StrokeOpts = any

        /**
         * Run one production-shaped stroke and byte-diff the resulting layer.
         * `prep` seeds the layer's pre-stroke pixels (retouch kernels read them).
         */
        /**
         * Run one stroke and return the committed layer's bytes.
         * `batched` routes through BrushStamp[Textured]Batch — the #39 path
         * the real stroke loop uses (usePainting's rAF tick wraps every
         * frame's dabs in begin/endDabBatch).
         */
        // A dab is [x, y, radius, opacity] plus an optional rotation (radians,
        // textured shapes; 0 when absent).
        function runStroke(label: string, opts: StrokeOpts,
                           dabs: Array<[number, number, number, number, number?, number?]>,
                           prep?: (tex: string) => void,
                           batched = false,
                           setup?: (handle: NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>) => void,
                           size: [number, number] = [BW, BH]): Uint8Array {
            const handle = magerie.canvas!.create(size[0], size[1])!
            const layer = handle.addLayer()
            const tex = handle.layerTextureId(layer)
            if (prep) { prep(tex); handle.markCompositeDirty() }
            setup?.(handle)

            if (!handle.beginStroke(layer, opts)) {
                handle.release()
                throw new Error(`kernel-parity ${label}: beginStroke failed`)
            }
            if (batched) handle.beginDabBatch()
            for (const [x, y, r, o, rot, round] of dabs) {
                if (round === undefined) handle.dab(x, y, r, o, rot ?? 0)
                else handle.dab(x, y, r, o, rot ?? 0, true, undefined, undefined, undefined, round)
            }
            if (batched) handle.endDabBatch()
            if (handle.commitStroke() === null) {
                handle.release()
                throw new Error(`kernel-parity ${label}: commitStroke returned null`)
            }
            const rb = magerie.gpu!.readbackTexture(tex)
            if (!rb) { handle.release(); throw new Error(`kernel-parity ${label}: readback failed`) }
            const bytes = new Uint8Array(rb.data)
            handle.release()
            return bytes
        }

        function strokeFixture(name: string, opts: StrokeOpts,
                               dabs: Array<[number, number, number, number, number?, number?]>,
                               prep?: (tex: string) => void,
                               tolerance?: number) {
            const handle = magerie.canvas!.create(BW, BH)!
            const layer = handle.addLayer()
            const tex = handle.layerTextureId(layer)
            if (prep) { prep(tex); handle.markCompositeDirty() }

            if (!handle.beginStroke(layer, opts)) {
                handle.release()
                throw new Error(`kernel-parity ${name}: beginStroke failed`)
            }
            for (const [x, y, r, o, rot, round] of dabs) {
                if (round === undefined) handle.dab(x, y, r, o, rot ?? 0)
                else handle.dab(x, y, r, o, rot ?? 0, true, undefined, undefined, undefined, round)
            }
            if (handle.commitStroke() === null) {
                handle.release()
                throw new Error(`kernel-parity ${name}: commitStroke returned null`)
            }

            assertKernelOutput(tex, name, tolerance !== undefined ? { tolerance } : undefined)
            handle.release()
        }

        /**
         * Like `strokeFixture`, but drives `renderDabs` instead of
         * beginStroke/dab/commitStroke. The difference is the stroke buffer's
         * FORMAT: beginStroke allocates 16F since #574 Phase B, renderDabs is
         * still 8-bit, and that is what decides whether the stamp kernel's
         * `Quantize8` round runs at all. Any fixture pinning 8-bit store
         * behaviour in the stamp has to come through here.
         */
        function renderDabsFixture(name: string, opts: StrokeOpts,
                                   dabs: Array<[number, number, number, number]>) {
            const handle = magerie.canvas!.create(BW, BH)!
            const layer = handle.addLayer()
            const tex = handle.layerTextureId(layer)

            const packed = new Float32Array(dabs.length * 5)
            dabs.forEach(([x, y, r, o], i) => {
                packed[i * 5] = x; packed[i * 5 + 1] = y; packed[i * 5 + 2] = r
                packed[i * 5 + 3] = o; packed[i * 5 + 4] = 0
            })
            if (handle.renderDabs(layer, packed, opts) === false) {
                handle.release()
                throw new Error(`kernel-parity ${name}: renderDabs failed`)
            }

            // tolerance 0. The harness default of +-1 exists to absorb
            // Mac/Windows float-rounding noise in the low bit - which is
            // EXACTLY the signal a rounding-mode pin is made of. Every
            // regression this fixture exists to catch moves a byte by one, so
            // under the default it could never fail, whatever else was fixed.
            assertKernelOutput(tex, name, { tolerance: 0 })
            handle.release()
        }

        /**
         * The batch entry points share their kernel with the single-dab ones,
         * so the invariant worth pinning is EQUALITY, not a second baseline:
         * a batched stroke must land byte-identical to the same dabs stamped
         * one at a time. That transitively inherits the single-dab fixture's
         * cross-platform pin, needs no extra recorded baselines, and fails
         * loudly on the drift that actually threatens this path — a change to
         * BrushStampBatch's per-dab loop (sub-pixel filter, dispatch origin
         * math, constant-buffer reuse between dabs).
         */
        function assertBatchMatchesSingle(label: string, opts: StrokeOpts,
                                          dabs: Array<[number, number, number, number, number?, number?]>,
                                          prep?: (tex: string) => void,
                                          setup?: Parameters<typeof runStroke>[5],
                                          size: [number, number] = [BW, BH]) {
            const single = runStroke(`${label} (single)`, opts, dabs, prep, false, setup, size)
            const batched = runStroke(`${label} (batched)`, opts, dabs, prep, true, setup, size)
            // The fused batch rounds between dabs in registers where this
            // device's store probe allows it, and through the texture
            // everywhere else (#767). Judge both paths on every machine.
            magerie.gpu!._forceFusedRoundFenceForTests(true)
            let fenced: typeof batched
            try {
                fenced = runStroke(`${label} (batched, fence)`, opts, dabs, prep, true, setup, size)
            } finally {
                magerie.gpu!._forceFusedRoundFenceForTests(false)
            }
            for (const [path, out] of [["batched", batched], ["batched through the fence", fenced]] as const) {
                if (single.length !== out.length) {
                    throw new Error(`${label}: size mismatch single=${single.length} ${path}=${out.length}`)
                }
                for (let i = 0; i < single.length; ++i) {
                    if (single[i] !== out[i]) {
                        const px = i >>> 2
                        throw new Error(
                            `${label}: ${path} output diverged from single-dab at pixel ` +
                            `(${px % size[0]}, ${(px / size[0]) | 0}) channel ${"RGBA"[i & 3]}: ` +
                            `single=${single[i]} batched=${out[i]}`
                        )
                    }
                }
            }
        }

        const base = (extra: StrokeOpts = {}): StrokeOpts => ({
            size: 12, opacity: 1, flow: 1, spacing: 0.1, hardness: 0.5,
            blendMode: "normal",
            color: { r: 0.9, g: 0.2, b: 0.1, a: 1 },
            ...extra,
        })

        describe("BrushStamp", () => {
            test("opaque round dabs on an empty layer", () => {
                strokeFixture("brush/stamp-opaque", base(),
                    [[10, 16, 5, 1], [16, 16, 5, 1], [22, 16, 5, 1]])
            })

            // ROUNDING-MODE pin (#574). The Windows stamp kernels round with
            // roundHalfUpUNORM before the store, to match Metal's hardware
            // store rounding at .5 ties (Metal has no such line); #574 Phase B
            // made it CONDITIONAL on an 8-bit destination, so it stays pinned
            // both ways.
            //
            // renderDabs, NOT strokeFixture: beginStroke allocates a 16F stroke
            // buffer (Canvas.cpp:833), so Quantize8 is 0 and the round never
            // runs there (measured on Windows: quantize8=0, dstFmt=10
            // R16G16B16A16_FLOAT); a pin through it cannot fail. renderDabs
            // allocates an 8-bit buffer (Canvas.cpp:1943), the one stamp path
            // where the round runs, and a real user path (every brush
            // auto-preview and library thumbnail).
            //
            // TOLERANCE 0 and ONE tie channel, because one tie value agrees
            // across platforms. Windows (RTX 3080) through this path against
            // the measured Metal store column (#574):
            //
            //     input     126.5  127.5  128.5   0.5  254.5
            //     Windows     127    128    128     1    254
            //     Metal       127    128    129     1    255
            //
            // The high ties (128.5, 254.5) arrive a hair BELOW the tie
            // (`saturate(v)*255`), so half-up rounds them down while Metal's
            // store rounds them up: an arrival-precision difference, not a mode
            // one, and not something to bake into a cross-platform baseline. So
            // B (0.5) carries the tie, and R and G are exact 1/255 multiples
            // that must not move (B alone caught the half-up switch: 80 bytes,
            // one channel).
            //
            // Coverage, each regression applied to the kernel and measured:
            //
            //   rounding mode changed  -> THIS fixture goes red (160 bytes)
            //   conditional inverted   -> stroke-buffer-precision goes red (2/4)
            //   round removed entirely -> NOTHING catches it
            //
            // The last is structural: Metal has no explicit round, so Mac's bytes
            // ARE the no-round bytes, and pinning the round's presence against a
            // Mac baseline contradicts itself (the D3D11 float->UNORM store
            // rounds to-nearest-even on its own anyway). Do not add a fixture
            // that "fixes" this without re-reading this argument. The mode was
            // once wrong: half-to-even, which matches Metal only at 127.5 (the
            // tie #206 cited) and hid behind the default +-1; fixed in 8efe5e23.
            test("half-up rounding at .5 ties, hard edge, 8-bit stamp destination", () => {
                renderDabsFixture("brush/stamp-tie-rounding",
                    base({
                        hardness: 1,
                        color: { r: 100 / 255, g: 60 / 255, b: 0.5 / 255, a: 1 },
                    }),
                    [[16, 16, 6, 1]])
            })

            test("semi-transparent dabs over a semi-transparent base", () => {
                strokeFixture("brush/stamp-semi",
                    base({ color: { r: 0.1, g: 0.4, b: 0.9, a: 0.6 } }),
                    [[12, 16, 6, 0.5], [20, 16, 6, 0.5]],
                    tex => fillRegion(tex, 0, 0, BW, BH, 40, 200, 90, 128))
            })
        })

        // The Pixel brush's aliased round stamp (pixelShape): binary coverage
        // at the pixel centre, no hardness, no rim. The stepper in
        // Canvas::Dab rides along (snap, Bresenham, the corner drop), so these
        // pin both halves on both platforms. Several strokes on one layer, so
        // separate dabs are not joined into a line.
        describe("BrushStamp aliased (Pixel)", () => {
            const pixel = (extra: StrokeOpts = {}) => base({ hardness: 1, pixelShape: "round", ...extra })

            function pixelStrokesFixture(name: string, opts: StrokeOpts,
                                         strokes: Array<Array<[number, number, number, number]>>,
                                         prep?: (tex: string) => void) {
                const handle = magerie.canvas!.create(BW, BH)!
                const layer = handle.addLayer()
                const tex = handle.layerTextureId(layer)
                if (prep) { prep(tex); handle.markCompositeDirty() }
                for (const dabs of strokes) {
                    if (!handle.beginStroke(layer, opts)) {
                        handle.release()
                        throw new Error(`kernel-parity ${name}: beginStroke failed`)
                    }
                    for (const [x, y, r, o] of dabs) handle.dab(x, y, r, o, 0)
                    if (handle.commitStroke() === null) {
                        handle.release()
                        throw new Error(`kernel-parity ${name}: commitStroke returned null`)
                    }
                }
                assertKernelOutput(tex, name, { tolerance: 0 })
                handle.release()
            }

            test("diameters 1 to 6, round", () => {
                pixelStrokesFixture("brush/pixel-disc-sizes", pixel(),
                    [[[4.3, 5.7, 0.5, 1]], [[10.6, 5.2, 1, 1]], [[18.4, 6.9, 1.5, 1]], [[26.1, 6.1, 2, 1]],
                     [[7.8, 20.3, 2.5, 1]], [[21.2, 21.6, 3, 1]]])
            })

            test("diameters 1 to 4, square, semi-transparent over a semi base", () => {
                pixelStrokesFixture("brush/pixel-square",
                    pixel({ pixelShape: "square", color: { r: 0.1, g: 0.4, b: 0.9, a: 0.6 } }),
                    [[[5.5, 6.5, 0.5, 1]], [[12.2, 6.8, 1, 0.5]], [[20.6, 7.1, 1.5, 1]], [[14.0, 21.0, 2, 0.5]]],
                    tex => fillRegion(tex, 0, 0, BW, BH, 40, 200, 90, 128))
            })

            test("a slow line and a fast one, half flow", () => {
                const dabs: Array<[number, number, number, number]> = []
                for (let i = 0; i <= 120; i++) dabs.push([2.3 + i * 0.22, 3.6 + i * 0.09, 0.5, 0.5])
                for (let i = 0; i <= 5; i++) dabs.push([28.7 - i * 4.4, 15.2 + i * 3.1, 1, 0.5])
                pixelStrokesFixture("brush/pixel-line", pixel(), [dabs])
            })

            test("batched pixel dabs land byte-identical to single dabs", () => {
                const dabs: Array<[number, number, number, number]> = []
                for (let i = 0; i <= 60; i++) dabs.push([3.1 + i * 0.4, 16 + 7 * Math.sin(i / 7), 0.5 + (i % 5) / 4, 0.7])
                assertBatchMatchesSingle("pixel stroke", pixel(), dabs)
                assertBatchMatchesSingle("pixel stroke, square", pixel({ pixelShape: "square" }), dabs)
            })
        })

        // Ungated as of the #309 Windows fix: the shape fetch now uses the
        // same filtered 2x2-stratified sample at footprint LOD-1 as
        // MetalRenderer.mm, so these enforce on both platforms again.
        describe("BrushStampTextured", () => {
            test("opaque textured dabs with rotation", () => {
                const shape = shapeMaskTexture(16)
                strokeFixture("brush/stamp-textured-opaque",
                    base({ brushShapeTextureId: shape }),
                    [[12, 16, 6, 1], [20, 16, 6, 1]])
                createGPUContext()!.releaseTexture(shape)
            })

            test("semi-transparent textured dabs with roundness + flip", () => {
                const shape = shapeMaskTexture(16)
                strokeFixture("brush/stamp-textured-semi",
                    base({
                        brushShapeTextureId: shape,
                        color: { r: 0.2, g: 0.8, b: 0.3, a: 0.5 },
                        roundness: 0.6, flipX: true,
                    }),
                    [[14, 16, 7, 0.6], [20, 16, 7, 0.6]],
                    tex => fillRegion(tex, 0, 0, BW, BH, 200, 40, 40, 160))
                createGPUContext()!.releaseTexture(shape)
            })
        })

        // BrushStampBatch is what the live stroke loop actually calls (#39),
        // so it must not drift from the single-dab entry these fixtures pin.
        // Buildup (#552 scrub-to-solid): the deposit path must stay byte-
        // identical across platforms. A deterministic dotted grain gives the
        // deposit real holes to fill; the repeated same-spot dabs are the
        // scrub. Baselines record on Mac like every other fixture.
        function dottedGrainTexture(size: number): string {
            const gpu = createGPUContext()!
            const bytes = new Uint8Array(size * size * 4)
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    const v = ((x + y) % 3 === 0) ? 40 : 200
                    const i = (y * size + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            return gpu.createTextureFromRGBA(bytes, size, size)
        }

        describe("BrushStamp buildup + height grain (#552)", () => {
            test("scrubbed grainy dabs deposit toward the envelope", () => {
                const grain = dottedGrainTexture(8)
                strokeFixture("brush/stamp-buildup-grain",
                    base({
                        buildup: 0.6, grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 0.9, grainScale: 1, grade: 0,
                        color: { r: 0.2, g: 0.3, b: 0.8, a: 1 },
                    }),
                    [[16, 16, 6, 0.7], [16, 16, 6, 0.7], [16, 16, 6, 0.7], [22, 16, 6, 0.7]])
                createGPUContext()!.releaseTexture(grain)
            })

            test("height-mode grain stencils opaque paint (dry media)", () => {
                const grain = dottedGrainTexture(8)
                strokeFixture("brush/stamp-grain-height",
                    base({
                        grainApply: "height", grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 1, grainScale: 0.25, grade: 0,
                        color: { r: 0.1, g: 0.1, b: 0.15, a: 1 },
                    }),
                    [[12, 16, 6, 0.4], [20, 16, 6, 0.8]])
                createGPUContext()!.releaseTexture(grain)
            })

            test("height-mode textured: tip joins the height field", () => {
                const shape = shapeMaskTexture(16)
                const grain = dottedGrainTexture(8)
                strokeFixture("brush/stamp-textured-grain-height",
                    base({
                        grainApply: "height", brushShapeTextureId: shape,
                        grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 1, grainScale: 0.25, grade: 0,
                        color: { r: 0.1, g: 0.1, b: 0.15, a: 1 },
                    }),
                    [[12, 16, 6, 0.5], [20, 16, 6, 0.9]])
                createGPUContext()!.releaseTexture(shape)
                createGPUContext()!.releaseTexture(grain)
            })

            test("textured scrub deposits through tip + grain", () => {
                const shape = shapeMaskTexture(16)
                const grain = dottedGrainTexture(8)
                strokeFixture("brush/stamp-textured-buildup",
                    base({
                        buildup: 0.6, brushShapeTextureId: shape,
                        grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 0.9, grainScale: 1, grade: 0,
                        color: { r: 0.8, g: 0.3, b: 0.2, a: 1 },
                    }),
                    [[16, 16, 6, 0.7], [16, 16, 6, 0.7], [16, 16, 6, 0.7]])
                createGPUContext()!.releaseTexture(shape)
                createGPUContext()!.releaseTexture(grain)
            })
        })

        describe("BrushStampBatch", () => {
            test("opaque: batched stroke is byte-identical to single-dab", () => {
                assertBatchMatchesSingle("BrushStampBatch opaque", base(),
                    [[10, 16, 5, 1], [16, 16, 5, 1], [22, 16, 5, 1]])
            })

            test("height-mode grain: batched stroke is byte-identical to single-dab", () => {
                const grain = dottedGrainTexture(8)
                assertBatchMatchesSingle("BrushStampBatch grain-height",
                    base({
                        grainApply: "height", grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 1, grainScale: 0.25, grade: 0,
                    }),
                    [[10, 16, 5, 0.6], [16, 16, 5, 0.6], [22, 16, 5, 0.9]])
                createGPUContext()!.releaseTexture(grain)
            })

            test("buildup: batched scrub is byte-identical to single-dab", () => {
                // Pins the per-dab buildups[] wiring in the batch loop —
                // equality-based, so it enforces with no recorded baseline.
                const grain = dottedGrainTexture(8)
                assertBatchMatchesSingle("BrushStampBatch buildup",
                    base({
                        buildup: 0.6, grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 0.9, grainScale: 1, grade: 0,
                    }),
                    [[16, 16, 6, 0.7], [16, 16, 6, 0.7], [22, 16, 6, 0.7]])
                createGPUContext()!.releaseTexture(grain)
            })

            test("semi-transparent over a semi-transparent base", () => {
                assertBatchMatchesSingle("BrushStampBatch semi",
                    base({ color: { r: 0.1, g: 0.4, b: 0.9, a: 0.6 } }),
                    [[12, 16, 6, 0.5], [20, 16, 6, 0.5]],
                    tex => fillRegion(tex, 0, 0, BW, BH, 40, 200, 90, 128))
            })

            // The fused batch kernel (#767 finding 11, docs/brush-stamp-batch.md)
            // applies a pixel's dabs in one thread, so what it must prove is
            // ORDER and the store round between dabs: many dabs stacked on the
            // same pixels, low opacity so every dab moves the value, mixed
            // sizes, dabs past the canvas edges, across tile boundaries.
            const manyDabs: Array<[number, number, number, number]> = []
            for (let i = 0; i < 48; i++) {
                const t = i / 47
                manyDabs.push([
                    -3 + t * 38,                          // runs off both edges
                    16 + Math.sin(i * 0.9) * 12,          // zig-zags over the rows
                    [0.75, 1.5, 3, 5, 9][i % 5],          // tiny to large
                    0.25 + 0.5 * ((i * 7) % 11) / 10,     // varied, mostly translucent
                ])
            }

            for (const mode of ["lightGlaze", "uniformGlaze", "intenseGlaze", "heavyGlaze",
                "uniformBlending", "intenseBlending"]) {
                test(`many stacked dabs, ${mode}: byte-identical to single-dab`, () => {
                    assertBatchMatchesSingle(`BrushStampBatch many ${mode}`,
                        base({ renderingMode: mode, hardness: 0.3,
                            color: { r: 0.7, g: 0.3, b: 0.15, a: 0.8 } }),
                        manyDabs,
                        tex => fillRegion(tex, 0, 0, BW, BH, 30, 90, 200, 110))
                })
            }

            // Big dabs pick big bins (DabTileBins.h FusedBinTile, #767): a
            // batch whose largest dab is ~80 px across bins at 32 px, ~300 px
            // across at 128 px. The bytes must not depend on the bin.
            const BIG: [number, number] = [384, 288]
            const bigDabs = (maxRadius: number): Array<[number, number, number, number]> => {
                const out: Array<[number, number, number, number]> = []
                for (let i = 0; i < 36; i++) {
                    const t = i / 35
                    out.push([
                        -20 + t * 424,                        // runs off both edges
                        144 + Math.sin(i * 0.7) * 90,         // sweeps the rows
                        maxRadius * [0.08, 0.2, 0.45, 1][i % 4],
                        0.2 + 0.5 * ((i * 7) % 11) / 10,      // mostly translucent
                    ])
                }
                return out
            }
            for (const maxRadius of [40, 150]) {
                for (const mode of ["uniformGlaze", "intenseBlending"]) {
                    test(`big stacked dabs (radius ${maxRadius}), ${mode}: byte-identical to single-dab`, () => {
                        assertBatchMatchesSingle(`BrushStampBatch big ${maxRadius} ${mode}`,
                            base({ renderingMode: mode, hardness: 0.4,
                                color: { r: 0.2, g: 0.5, b: 0.8, a: 0.8 } }),
                            bigDabs(maxRadius),
                            tex => fillRegion(tex, 0, 0, BIG[0], BIG[1], 200, 120, 40, 140),
                            undefined, BIG)
                    })
                }
            }

            test("many stacked dabs, erase: byte-identical to single-dab", () => {
                assertBatchMatchesSingle("BrushStampBatch many erase",
                    base({ blendMode: "erase", hardness: 0.6 }),
                    manyDabs,
                    tex => fillRegion(tex, 0, 0, BW, BH, 220, 180, 40, 255))
            })

            test("many stacked dabs, multiply grain + buildup: byte-identical to single-dab", () => {
                const grain = dottedGrainTexture(8)
                assertBatchMatchesSingle("BrushStampBatch many grain buildup",
                    base({
                        buildup: 0.4, grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 0.8, grainScale: 0.5, grade: 0.3,
                    }),
                    manyDabs)
                createGPUContext()!.releaseTexture(grain)
            })

            test("many stacked dabs, height grain + buildup: byte-identical to single-dab", () => {
                const grain = dottedGrainTexture(8)
                assertBatchMatchesSingle("BrushStampBatch many height",
                    base({
                        buildup: 0.5, grainApply: "height", grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 1, grainScale: 0.25, grade: 0,
                    }),
                    manyDabs)
                createGPUContext()!.releaseTexture(grain)
            })

            test("many stacked dabs under a selection mask: byte-identical to single-dab", () => {
                // A soft radial mask: every dab is partly clipped.
                const bytes = new Uint8Array(BW * BH * 4)
                for (let y = 0; y < BH; y++) {
                    for (let x = 0; x < BW; x++) {
                        const v = Math.max(0, Math.min(255, Math.round(255 - Math.hypot(x - 14, y - 18) * 14)))
                        const i = (y * BW + x) * 4
                        bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                    }
                }
                const mask = magerie.gpu!.createTextureFromRGBA(bytes, BW, BH)
                assertBatchMatchesSingle("BrushStampBatch many masked",
                    base({ hardness: 0.5 }),
                    manyDabs, undefined,
                    handle => handle.setSelectionMask(mask))
                createGPUContext()!.releaseTexture(mask)
            })
        })

        describe("BrushStampTexturedBatch", () => {
            test("opaque: batched textured stroke is byte-identical to single-dab", () => {
                const shape = shapeMaskTexture(16)
                assertBatchMatchesSingle("BrushStampTexturedBatch opaque",
                    base({ brushShapeTextureId: shape }),
                    [[12, 16, 6, 1], [20, 16, 6, 1]])
                createGPUContext()!.releaseTexture(shape)
            })

            test("semi-transparent with roundness + flip", () => {
                const shape = shapeMaskTexture(16)
                assertBatchMatchesSingle("BrushStampTexturedBatch semi",
                    base({
                        brushShapeTextureId: shape,
                        color: { r: 0.2, g: 0.8, b: 0.3, a: 0.5 },
                        roundness: 0.6, flipX: true,
                    }),
                    [[14, 16, 7, 0.6], [20, 16, 7, 0.6]],
                    tex => fillRegion(tex, 0, 0, BW, BH, 200, 40, 40, 160))
                createGPUContext()!.releaseTexture(shape)
            })

            // The tilt oval: each dab's roundness times the stroke's.
            test("per-dab roundness (tilt oval): batched matches single-dab", () => {
                const shape = lopsidedShapeTexture(32)
                const dabs: Array<[number, number, number, number, number, number]> = []
                for (let i = 0; i < 24; i++) {
                    const t = i / 23
                    dabs.push([2 + t * 28, 16 + Math.sin(i * 0.7) * 6, 7, 0.5, i * 0.4, 1 - 0.7 * t])
                }
                assertBatchMatchesSingle("BrushStampTexturedBatch per-dab roundness",
                    base({ brushShapeTextureId: shape, roundness: 0.8 }), dabs)
                createGPUContext()!.releaseTexture(shape)
            })

            test("a dab's roundness squashes it across its rotation", () => {
                const shape = shapeMaskTexture(16)
                const extent = (round: number | undefined) => {
                    const px = runStroke("oval extent", base({ brushShapeTextureId: shape }),
                        [[16, 16, 10, 1, 0, round]], undefined, false)
                    let w = 0, h = 0
                    for (let i = 0; i < BW; i++) if (px[(16 * BW + i) * 4 + 3] > 20) w++
                    for (let i = 0; i < BH; i++) if (px[(i * BW + 16) * 4 + 3] > 20) h++
                    return { w, h }
                }
                const round = extent(undefined)
                const oval = extent(0.4)
                expect(round.w > 10).toBe(true)                        // liveness: a dab landed
                expect(Math.abs(round.w - round.h) <= 1).toBe(true)
                expect(oval.w).toBe(round.w)                           // long axis along rotation 0
                expect(oval.h <= Math.ceil(round.h * 0.5)).toBe(true)  // short axis squashed
                createGPUContext()!.releaseTexture(shape)
            })

            // Big rotated dabs pick a big bin (#767, DabTileBins.h
            // FusedBinTile): the textured kernel's bin lookup at 128 px.
            test("big stacked rotated dabs (radius 150): byte-identical to single-dab", () => {
                const shape = lopsidedShapeTexture(64)
                const W = 384, H = 288
                const dabs: Array<[number, number, number, number, number]> = []
                for (let i = 0; i < 24; i++) {
                    const t = i / 23
                    dabs.push([-20 + t * 424, 144 + Math.cos(i * 0.6) * 80,
                        150 * [0.15, 0.4, 1][i % 3], 0.2 + 0.5 * ((i * 5) % 9) / 8, i * 0.9])
                }
                assertBatchMatchesSingle("BrushStampTexturedBatch big rotated",
                    base({ brushShapeTextureId: shape, renderingMode: "uniformBlending",
                        color: { r: 0.8, g: 0.3, b: 0.5, a: 0.8 } }),
                    dabs,
                    tex => fillRegion(tex, 0, 0, W, H, 40, 160, 200, 150),
                    undefined, [W, H])
                createGPUContext()!.releaseTexture(shape)
            })

            // The fused textured kernel's twin of the round "many stacked dabs"
            // cases (#767). Two glaze dabs cannot tell a store round between
            // dabs from a register-kept value, nor a per-dab rotation from a
            // shared one; these can. The shape is lopsided (bright on one
            // side), so each dab's own rotation shows in its footprint.
            function lopsidedShapeTexture(size: number): string {
                const bytes = new Uint8Array(size * size * 4)
                const c = (size - 1) / 2
                for (let y = 0; y < size; y++) {
                    for (let x = 0; x < size; x++) {
                        const d = Math.sqrt((x - c) * (x - c) + (y - c) * (y - c)) / c
                        const ramp = 0.25 + 0.75 * x / (size - 1)
                        const v = Math.max(0, Math.min(255, Math.round((1 - d) * ramp * 255)))
                        const i = (y * size + x) * 4
                        bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                    }
                }
                return createGPUContext()!.createTextureFromRGBA(bytes, size, size)
            }
            const manyTexturedDabs: Array<[number, number, number, number, number]> = []
            for (let i = 0; i < 40; i++) {
                const t = i / 39
                manyTexturedDabs.push([
                    -3 + t * 38,                          // runs off both edges
                    16 + Math.cos(i * 0.8) * 11,          // zig-zags over the rows
                    [1.5, 3, 5, 8][i % 4],                // small to large
                    0.25 + 0.5 * ((i * 5) % 9) / 8,       // varied, mostly translucent
                    i * 0.7,                              // every dab its own rotation
                ])
            }

            for (const mode of ["lightGlaze", "uniformBlending", "intenseBlending"]) {
                test(`many stacked rotated dabs, ${mode}: byte-identical to single-dab`, () => {
                    const shape = lopsidedShapeTexture(16)
                    assertBatchMatchesSingle(`BrushStampTexturedBatch many ${mode}`,
                        base({
                            brushShapeTextureId: shape, renderingMode: mode,
                            roundness: 0.7, flipX: true,
                            color: { r: 0.3, g: 0.6, b: 0.85, a: 0.8 },
                        }),
                        manyTexturedDabs,
                        tex => fillRegion(tex, 0, 0, BW, BH, 30, 90, 200, 110))
                    createGPUContext()!.releaseTexture(shape)
                })
            }

            test("many stacked rotated dabs, multiply grain + buildup: byte-identical to single-dab", () => {
                const shape = lopsidedShapeTexture(16)
                const grain = dottedGrainTexture(8)
                assertBatchMatchesSingle("BrushStampTexturedBatch many grain buildup",
                    base({
                        brushShapeTextureId: shape,
                        buildup: 0.4, grainTextureId: grain,
                        grainMode: "texturized", grainDepth: 0.8, grainScale: 0.5, grade: 0.3,
                    }),
                    manyTexturedDabs)
                createGPUContext()!.releaseTexture(shape)
                createGPUContext()!.releaseTexture(grain)
            })

            // The single-dab textured math with real rotations and a lopsided
            // shape, so the rotation shows in the bytes. The symmetric
            // fixtures above cannot see it, and batch-equals-single cannot
            // either: both kernels take their per-dab constants from texDabK
            // (#767), so a wrong rotation there moves both alike. Recorded
            // from the kernel before texDabK existed (the hoisted kernel matched
            // it byte for byte on the M4 Pro); the cross-platform +-1 applies,
            // and a wrong rotation moves far more than one step.
            test("single-dab textured dabs with rotation, lopsided shape (recorded)", () => {
                const shape = lopsidedShapeTexture(16)
                strokeFixture("brush/stamp-textured-rotated",
                    base({
                        brushShapeTextureId: shape, renderingMode: "uniformBlending",
                        color: { r: 0.85, g: 0.35, b: 0.15, a: 0.9 },
                    }),
                    [[10, 12, 7, 0.8, 0.5], [19, 17, 8, 0.7, 2.1], [24, 22, 6, 0.9, 4.0]],
                    tex => fillRegion(tex, 0, 0, BW, BH, 30, 90, 200, 110))
                createGPUContext()!.releaseTexture(shape)
            })

            // The fused textured kernel stages a bin's dabs and their per-dab
            // constants (texDabK) in threadgroup memory 256 at a time (#767).
            // 300 dabs whose regions all touch the first bin cross that chunk
            // boundary. Each lands on a 12x12 grid (every spot about twice) at
            // a visible opacity, so dropping, repeating or reordering ANY dab
            // moves a byte (confirmed red with the first dab of a bin dropped,
            // and with the last dab of each 256 chunk dropped).
            test("300 rotated dabs over one bin (two staging chunks): byte-identical to single-dab", () => {
                const shape = lopsidedShapeTexture(16)
                const dabs: Array<[number, number, number, number, number]> = []
                for (let i = 0; i < 300; i++) {
                    dabs.push([
                        10 + (i % 12),                        // 144 spots, each hit
                        10 + (Math.floor(i / 12) % 12),       // about twice
                        [1, 1.25][i % 2],
                        0.4 + 0.3 * ((i * 3) % 7) / 6,
                        i * 0.37,
                    ])
                }
                assertBatchMatchesSingle("BrushStampTexturedBatch 300 in one bin",
                    base({
                        brushShapeTextureId: shape, renderingMode: "uniformBlending",
                        color: { r: 0.7, g: 0.4, b: 0.2, a: 0.9 },
                    }),
                    dabs,
                    tex => fillRegion(tex, 0, 0, BW, BH, 30, 90, 200, 110))
                createGPUContext()!.releaseTexture(shape)
            })
        })

        describe("BrushSmudge", () => {
            // Smudge drags pixels along the stroke, so it needs existing
            // content and a multi-dab path to build carried sample positions.
            test("opaque: drags a red block rightward", () => {
                strokeFixture("brush/smudge-opaque",
                    base({ blendMode: "smudge", opacity: 1.0 }),
                    [[8, 16, 5, 1], [12, 16, 5, 1], [16, 16, 5, 1], [20, 16, 5, 1]],
                    tex => fillRegion(tex, 2, 10, 10, 12, 230, 30, 30, 255))
            })

            test("semi-transparent: drags a half-alpha block", () => {
                strokeFixture("brush/smudge-semi",
                    base({ blendMode: "smudge", opacity: 0.7 }),
                    [[8, 16, 6, 0.8], [14, 16, 6, 0.8], [20, 16, 6, 0.8]],
                    tex => fillRegion(tex, 2, 10, 10, 12, 60, 120, 240, 128))
            })
        })

        // Wet path (BrushStampWet, docs/archive/design/wet-mix-design.md): the stroke paints in
        // place on a copy of the layer; each dab softens, drags from a travelling
        // pickup buffer, then deposits under the coverage cap. Byte-exact pins
        // for the round + textured footprints, grain, blur, and a Blending mode.
        describe("BrushStampWet", () => {
            test("round: pull drags a red block and deposits blue", () => {
                strokeFixture("brush/wet-pull-round",
                    base({ hardness: 1, pull: 0.7, color: { r: 0.1, g: 0.2, b: 0.9, a: 1 } }),
                    [[8, 16, 5, 1], [12, 16, 5, 1], [16, 16, 5, 1], [20, 16, 5, 1], [24, 16, 5, 1]],
                    tex => fillRegion(tex, 2, 10, 10, 12, 230, 30, 30, 255))
            })

            test("textured + grain + blur, semi-transparent", () => {
                const shape = shapeMaskTexture(16)
                const grain = dottedGrainTexture(8)
                // Byte-exact (harness default +-1). This fixture stacks a
                // textured shape, a grain lookup, and a wet blur across four
                // dabs - the case that exposed the kernel's intra-dispatch
                // read-write race: the blur box / pickup-average taps read
                // neighbour texels other threads were writing in the same
                // dispatch, so the result depended on thread-group scheduling
                // (stable on Apple lockstep, +-2/3 on D3D11). Fixed by reading
                // those taps from pre-dab snapshots (see BrushStampWet), which
                // left Mac's output unchanged and makes the two platforms agree.
                strokeFixture("brush/wet-textured-blur",
                    base({
                        brushShapeTextureId: shape,
                        grainTextureId: grain, grainDepth: 0.6, grainScale: 1, grainMode: "texturized",
                        pull: 0.5, wetMixBlur: 0.8,
                        color: { r: 0.2, g: 0.8, b: 0.3, a: 0.7 },
                    }),
                    [[8, 16, 6, 0.8], [13, 16, 6, 0.8], [18, 16, 6, 0.8], [23, 16, 6, 0.8]],
                    tex => fillRegion(tex, 2, 8, 12, 16, 60, 120, 240, 200))
                createGPUContext()!.releaseTexture(shape)
                createGPUContext()!.releaseTexture(grain)
            })

            test("blending mode + buildup on a transparent layer", () => {
                strokeFixture("brush/wet-blending",
                    base({ hardness: 0.5, pull: 0.4, renderingMode: "uniformBlending", buildup: 0.5 }),
                    [[10, 16, 6, 0.9], [12, 16, 6, 0.9], [14, 16, 6, 0.9], [16, 16, 6, 0.9]])
            })

            // Stability pin for the intra-dispatch race the snapshots fixed
            // (d8862758). A racy tap reads whatever a neighbouring thread has
            // or has not written yet, so the SAME stroke lands differently
            // depending on what the GPU was doing before it: on this box the
            // textured+blur fixture was one byte apart between a focused run
            // and a full-suite run, identically each time. A baseline diff
            // only catches that by luck of scheduling, so pin the property
            // itself: the stroke rendered cold, again after a burst of
            // unrelated GPU work, and again after a different burst, must be
            // byte-identical - not within a tolerance, identical.
            test("stability: the textured + blur stroke is byte-identical under different preceding GPU work", () => {
                const opts = (shape: string, grain: string) => base({
                    brushShapeTextureId: shape,
                    grainTextureId: grain, grainDepth: 0.6, grainScale: 1, grainMode: "texturized",
                    pull: 0.5, wetMixBlur: 0.8,
                    color: { r: 0.2, g: 0.8, b: 0.3, a: 0.7 },
                })
                const dabs: Array<[number, number, number, number]> =
                    [[8, 16, 6, 0.8], [13, 16, 6, 0.8], [18, 16, 6, 0.8], [23, 16, 6, 0.8]]
                const render = (label: string): Uint8Array => {
                    const shape = shapeMaskTexture(16)
                    const grain = dottedGrainTexture(8)
                    const bytes = runStroke(label, opts(shape, grain), dabs,
                        tex => fillRegion(tex, 2, 8, 12, 16, 60, 120, 240, 200))
                    createGPUContext()!.releaseTexture(shape)
                    createGPUContext()!.releaseTexture(grain)
                    return bytes
                }
                // Two different bursts of unrelated GPU work between renders:
                // a long wet stroke on a large canvas (many overlapping wet
                // dispatches, warms every wet-path resource) and a stack of
                // full-canvas blurs (long compute dispatches on other textures).
                const perturbWet = () => {
                    const handle = magerie.canvas!.create(256, 256)!
                    const layer = handle.addLayer()
                    fillRegion(handle.layerTextureId(layer), 0, 0, 256, 256, 200, 40, 40, 255)
                    handle.markCompositeDirty()
                    if (!handle.beginStroke(layer, base({ pull: 0.6, wetMixBlur: 0.5, size: 24 }))) {
                        handle.release()
                        throw new Error("stability pin: perturbWet beginStroke failed")
                    }
                    for (let i = 0; i < 40; i++) handle.dab(20 + i * 5, 128 + Math.sin(i) * 30, 12, 0.9, 0)
                    handle.commitStroke()
                    handle.release()
                }
                const perturbBlur = () => {
                    const gpu = createGPUContext()!
                    let tex = gpu.createBlankTexture(512, 512, 0.3, 0.6, 0.9, 1)
                    for (let i = 0; i < 6; i++) {
                        const next = gpu.applyBlur(tex, 8 + i * 4, 1)
                        gpu.releaseTexture(tex)
                        tex = next
                    }
                    gpu.releaseTexture(tex)
                }

                const cold = render("brush/wet-stability-cold")
                perturbWet()
                const afterWet = render("brush/wet-stability-after-wet")
                perturbBlur()
                const afterBlur = render("brush/wet-stability-after-blur")

                // Liveness: the stroke actually painted (a degraded fallback or
                // a blank layer would make the equality below pass for free).
                let painted = 0
                for (let i = 3; i < cold.length; i += 4) if (cold[i] > 0) painted++
                expect(painted).toBeGreaterThan(100)

                const firstDiff = (a: Uint8Array, b: Uint8Array): string | null => {
                    if (a.length !== b.length) return `length ${a.length} vs ${b.length}`
                    for (let i = 0; i < a.length; i++) {
                        if (a[i] !== b[i]) {
                            const px = i >> 2
                            return `byte ${i} (pixel ${px % BW}, ${Math.floor(px / BW)} ch ${i & 3}): ${a[i]} vs ${b[i]}`
                        }
                    }
                    return null
                }
                expect(firstDiff(cold, afterWet)).toBe(null)
                expect(firstDiff(cold, afterBlur)).toBe(null)
            })
        })

        // Wet Edges is the dried-wash outline (distance to the wash boundary,
        // lattice-noise wobble), applied to the stroke buffer at commit.
        describe("ApplyWetEdges", () => {
            test("soft wash gets a dried outline", () => {
                strokeFixture("brush/wet-edges",
                    base({ hardness: 0.3, wetEdges: 0.8, color: { r: 0.2, g: 0.4, b: 0.8, a: 0.7 } }),
                    [[10, 16, 7, 0.9], [15, 15, 7, 0.9], [20, 17, 7, 0.9]])
            })
        })

        // Live form of the outline: read MID-stroke (before commit) so the
        // region dispatch is what is pinned. ApplyWetEdgesRegion.
        describe("ApplyWetEdgesRegion", () => {
            test("outline visible mid-stroke over the dab region", () => {
                const handle = magerie.canvas!.create(BW, BH)!
                const layer = handle.addLayer()
                const tex = handle.layerTextureId(layer)
                if (!handle.beginStroke(layer, base({ hardness: 0.3, wetEdges: 0.8, color: { r: 0.2, g: 0.4, b: 0.8, a: 0.7 } }))) {
                    handle.release()
                    throw new Error("kernel-parity brush/wet-edges-live: beginStroke failed")
                }
                for (const [x, y, r, o] of [[10, 16, 7, 0.9], [15, 15, 7, 0.9], [20, 17, 7, 0.9]] as Array<[number, number, number, number]>) {
                    handle.dab(x, y, r, o, 0)
                }
                assertKernelOutput(tex, "brush/wet-edges-live")
                handle.cancelStroke()
                handle.release()
            })
        })

        describe("ApplyBurntEdges", () => {
            test("overlapping dabs burn at the seams", () => {
                strokeFixture("brush/burnt-edges",
                    base({ hardness: 0.4, burntEdges: 0.7, burntEdgesBlendMode: "colorBurn",
                           color: { r: 0.8, g: 0.3, b: 0.2, a: 0.8 } }),
                    [[10, 16, 7, 0.9], [18, 16, 7, 0.9]])
            })
        })

        describe("BrushClone", () => {
            test("opaque: clones a red patch onto blue", () => {
                strokeFixture("brush/clone-opaque",
                    base({ hardness: 1, blendMode: "clone", cloneOffsetX: 12, cloneOffsetY: 12 }),
                    [[20, 20, 4, 1]],
                    tex => {
                        fillRegion(tex, 0, 0, BW, BH, 0, 0, 255, 255)
                        fillRegion(tex, 5, 5, 8, 8, 255, 0, 0, 255)
                    })
            })

            test("semi-transparent: clones a half-alpha patch", () => {
                strokeFixture("brush/clone-semi",
                    base({ hardness: 1, blendMode: "clone", cloneOffsetX: 12, cloneOffsetY: 12 }),
                    [[20, 20, 5, 0.7]],
                    tex => {
                        fillRegion(tex, 0, 0, BW, BH, 20, 180, 60, 100)
                        fillRegion(tex, 5, 5, 8, 8, 240, 40, 200, 200)
                    })
            })
        })

        describe("BrushHeal", () => {
            // Heal is tone-matched clone: it reads the pre-blurred snapshot
            // (wetBlurBase) to match the destination's low-frequency tone.
            test("opaque: heals a blemish from clean neighbourhood", () => {
                strokeFixture("brush/heal-opaque",
                    base({ hardness: 1, blendMode: "heal", cloneOffsetX: 12, cloneOffsetY: 12 }),
                    [[20, 20, 4, 1]],
                    tex => {
                        fillRegion(tex, 0, 0, BW, BH, 180, 170, 160, 255)
                        fillRegion(tex, 18, 18, 5, 5, 40, 30, 30, 255)
                    })
            })

            test("semi-transparent: heals over a half-alpha base", () => {
                strokeFixture("brush/heal-semi",
                    base({ hardness: 1, blendMode: "heal", cloneOffsetX: 12, cloneOffsetY: 12 }),
                    [[20, 20, 5, 0.8]],
                    tex => {
                        fillRegion(tex, 0, 0, BW, BH, 150, 150, 200, 140)
                        fillRegion(tex, 18, 18, 5, 5, 20, 20, 40, 220)
                    })
            })
        })
    })

    // A timelapse masked patch (RestoreMaskedIntoTexture): the cropped
    // restore's Erase and Normal blits with a mask-shaped eraser, through the
    // replay's own PNG decode, over opaque, partial-alpha and transparent
    // pixels changed to each of those and kept.
    describe("timelapse masked place", () => {
        test("mixed alpha changed and kept", () => {
            const px = [[200, 40, 10, 255], [60, 30, 90, 128], [0, 0, 0, 0], [20, 64, 33, 77]]
            const base = new Uint8Array(8 * 8 * 4)
            for (let i = 0; i < 64; i++) base.set(px[i % 4], i * 4)
            const after = new Uint8Array(6 * 6 * 4)
            for (let j = 0; j < 6; j++) {
                for (let i = 0; i < 6; i++) {
                    const kept = base.subarray(((1 + j) * 8 + 1 + i) * 4, ((1 + j) * 8 + 2 + i) * 4)
                    after.set((i + j) % 3 === 0 ? kept : px[(i * 3 + j) % 4], (j * 6 + i) * 4)
                }
            }
            const t = buildPatchTwins(base, 8, 8, [{ x: 1, y: 1, w: 6, h: 6, after }])
            expect(t.steps[0].changed).toBeGreaterThan(0)
            const handle = magerie.canvas!.create(8, 8)!
            try {
                expect(handle.loadTimelapse(writeTimelapseManifest(t.masked))).toBe(true)
                assertKernelOutput(handle.renderTimelapseFrame(1), "timelapse/masked-place-mixed-alpha")
            } finally {
                handle.release()
            }
        })
    })
})

// JS-supplied shader twins (#585)
//
// The blocks above cover IRenderer's Apply* / Brush* kernels (the two renderer
// files). A second, larger family lives in JS: 47 modules under src/nodes/ ship
// an MSL and an HLSL string of one algorithm for compileAndRunShader, held
// together by nothing but a comment, so a change to one twin shipped a
// platform difference with no gate firing.
//
// Coverage is declared with an `@js-twin <module>` marker that
// scripts/check-kernel-parity.mjs greps for, so a NEW twin cannot ship without
// a fixture or an explicit gap entry.

// @js-twin _dither
describeIf(isGPUAvailable(), "JS shader twins - ordered dither (#574)", () => {
    // The dither is position-only and deterministic BY DESIGN (Bayer 4x4, no
    // RNG), so the twins must agree byte-for-byte - that is the whole reason
    // ordered was chosen over a hash. A 16x16 tile covers the full 4x4 pattern
    // sixteen times and sweeps the ramp across several 8-bit levels, so a phase
    // error, a transposed matrix, or a wrong amplitude all show up here.
    test("bayer phase and amplitude match across MSL/HLSL", () => {
        const gpu = createGPUContext()!
        const W = 16, H = 16
        const src = `\
${isWindowsPlatform() ? `Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
${DITHER_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float v = 0.20 + (float(gid.x) / float(w - 1)) * 0.02;
    outTex[gid.xy] = float4(magerieDither8(float3(v, v, v), gid.xy), 1.0);
}` : `#include <metal_stdlib>
using namespace metal;
${DITHER_PRELUDE_MSL}
kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float v = 0.20 + (float(gid.x) / float(w - 1)) * 0.02;
    outTex.write(float4(magerieDither8(float3(v, v, v), gid), 1.0), gid);
}`}
`
        const dummy = gpu.createBlankTexture(W, H, 0, 0, 0, 1)
        const out = gpu.compileAndRunShader(src, dummy, W, H, 0, 0, 0, 0)!
        try {
            assertKernelOutput(out.textureId, "dither/bayer-shallow-ramp")
        } finally {
            gpu.releaseTexture(out.textureId)
            gpu.releaseTexture(dummy)
        }
    })
})

// @js-twin material/litPreview
describeIf(isGPUAvailable(), "JS shader twins - material lit preview", () => {
    /** Fixed material inputs. Deliberately spans the branches that differ most
     *  between the twins: a saturated colour (the sRGB decode), a tilted normal
     *  (the Y-flip and the Toksvig gather), mid roughness (the shininess curve),
     *  and a metal/dielectric pair (the diffuse and ambient-floor split). */
    function litFixture(metallic: number, name: string): void {
        const gpu = createGPUContext()!
        const W = 16, H = 16
        // Saturated albedo with a bright quadrant, so the decode and the
        // tonemap knee both get exercised in one frame.
        const albedo = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const hot = x >= W / 2 && y >= H / 2
                albedo[i] = hot ? 230 : 180
                albedo[i + 1] = hot ? 120 : 60
                albedo[i + 2] = hot ? 40 : 30
                albedo[i + 3] = 255
            }
        }
        // A normal that tilts across the frame - flat normals would skip the
        // Toksvig widening entirely, which is one of the trickier twin halves.
        const normal = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                normal[i] = Math.round((x / (W - 1)) * 255)
                normal[i + 1] = Math.round((y / (H - 1)) * 255)
                normal[i + 2] = 255
                normal[i + 3] = 255
            }
        }
        const albedoId = gpu.createTextureFromRGBA(albedo, W, H)
        const normalId = gpu.createTextureFromRGBA(normal, W, H)
        const roughId = gpu.createBlankTexture(1, 1, 0.35, 0.35, 0.35, 1)
        const metalId = gpu.createBlankTexture(1, 1, metallic, metallic, metallic, 1)
        const handle = (id: string, w = 1, h = 1) =>
            ({ id: `h-${id}`, width: w, height: h, refCount: 1, textureId: id, isGPU: true as const })
        try {
            const result = renderLitPreview(
                gpu, handle(albedoId, W, H), handle(normalId, W, H),
                DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION,
                handle(roughId), handle(metalId),
            )
            if (!("textureId" in result)) throw new Error("lit preview failed")
            assertKernelOutput(result.textureId, name)
            gpu.releaseTexture(result.textureId)
        } finally {
            gpu.releaseTexture(albedoId)
            gpu.releaseTexture(normalId)
            gpu.releaseTexture(roughId)
            gpu.releaseTexture(metalId)
        }
    }

    test("dielectric: decode, diffuse, tonemap", () => {
        litFixture(0, "lit-preview/dielectric")
    })

    test("metal: no diffuse, albedo-tinted specular, ambient floor", () => {
        litFixture(1, "lit-preview/metal")
    })
})

// Color Palette's Image output: four single-source kernels with no input
// texture, the palette passed as uniforms. A fixed palette (not k-means, whose
// native and JS paths differ) at a non-square size, so the aspect handling is
// in the baseline too. Windows matches within 1 on all four,
// so none gets a failing-byte allowance.
// The Material's Emissive colour over its map (#1483): both multiplied as
// light. The ramps cross the sRGB decode's toe and its power part.
// @js-twin material/emissive
describeIf(isGPUAvailable(), "JS shader twins - material emissive colour", () => {
    function tintFixture(alphaAt: (y: number) => number, name: string): void {
        const gpu = createGPUContext()!
        const W = 16, H = 16
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4, a = alphaAt(y)
                px[i] = Math.round((x * 17 * a) / 255)
                px[i + 1] = Math.round((y * 17 * a) / 255)
                px[i + 2] = Math.round(((255 - x * 17) * a) / 255)
                px[i + 3] = a
            }
        }
        const map = gpu.createTextureFromRGBA(px, W, H)
        if (!map) throw new Error("map creation failed")
        const out = bakeEmissive({ id: "map", isGPU: true, textureId: map, width: W, height: H, refCount: 1 }, "#ff8020", gpu)
        try {
            if (!out?.isGPU) throw new Error("no texture")
            assertKernelOutput(out.textureId, `material-emissive/${name}`, { tolerance: 1, maxFailingBytes: 0 })
        } finally {
            if (out?.isGPU) gpu.releaseTexture(out.textureId)
            gpu.releaseTexture(map)
        }
    }
    test("an opaque map", () => tintFixture(() => 255, "opaque"))
    test("a map that fades down to clear", () => tintFixture(y => 255 - y * 17, "fading"))
})

// @js-twin filters/colorPalette/paletteImage
describeIf(isGPUAvailable(), "JS shader twins - color palette image", () => {
    const PALETTE = [
        { r: 0.10, g: 0.16, b: 0.22, weight: 0.42 },
        { r: 0.84, g: 0.47, b: 0.25, weight: 0.27 },
        { r: 0.95, g: 0.87, b: 0.67, weight: 0.19 },
        { r: 0.51, g: 0.16, b: 0.24, weight: 0.12 },
    ]
    const cases: [PaletteImageStyle, number][] = [["gradient", 0], ["strokes", 0], ["shapes", 0], ["bands", 0]]
    for (const [style, maxFailingBytes] of cases) {
        test(`${style}: 96x64, fixed palette`, () => {
            const gpu = createGPUContext()!
            const tex = renderPaletteImage(gpu, PALETTE, style, 96, 64)
            if (!tex) throw new Error(`palette image ${style} failed`)
            try {
                assertKernelOutput(tex, `palette-image/${style}`, { tolerance: 2, maxFailingBytes })
            } finally {
                gpu.releaseTexture(tex)
            }
        })
    }
})

// The Image Exporter's Alpha pack: RGB divided by its own alpha in
// float, A from the Alpha input's luma, point-read at the same size and
// sampled at another. The Image's alpha sweeps 0..255 across x (premultiplied
// bytes, so the division is exercised, and alpha 0 writes black), the Alpha
// input ramps down y. Written RGBA8 here (production packs to RGBA16F) so the
// baseline is plain stored bytes on both platforms.
// @js-twin io/export/alphaPack
describeIf(isGPUAvailable(), "JS shader twins - export alpha pack", () => {
    function packFixture(alphaSize: number, name: string): void {
        const gpu = createGPUContext()!
        const W = 16, H = 16
        const image = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const a = x * 17
                image[i] = Math.round((200 * a) / 255)
                image[i + 1] = Math.round(((40 + y * 12) * a) / 255)
                image[i + 2] = Math.round((90 * a) / 255)
                image[i + 3] = a
            }
        }
        const S = alphaSize
        const alpha = new Uint8Array(S * S * 4)
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                const i = (y * S + x) * 4
                const v = Math.round(255 * (1 - y / (S - 1)))
                alpha[i] = v; alpha[i + 1] = v; alpha[i + 2] = v; alpha[i + 3] = 255
            }
        }
        const imageId = gpu.createTextureFromRGBA(image, W, H)
        const alphaId = gpu.createTextureFromRGBA(alpha, S, S)
        try {
            const out = gpu.compileAndRunShader(EXPORT_ALPHA_PACK_KERNEL.forPlatform(), imageId, W, H,
                0, 0, 0, 0, [alphaId], undefined, ShaderOutputFormat.RGBA8)
            if (!out?.textureId) throw new Error(`alpha pack failed: ${out?.error}`)
            assertKernelOutput(out.textureId, name)
            gpu.releaseTexture(out.textureId)
        } finally {
            gpu.releaseTexture(imageId)
            gpu.releaseTexture(alphaId)
        }
    }

    test("same size: the division, alpha 0 to black, A from luma", () => {
        packFixture(16, "export-alpha-pack/same-size")
    })

    test("another size: the Alpha input sampled to the Image's", () => {
        packFixture(8, "export-alpha-pack/resampled")
    })
})

// Bit Depth 32 (docs/design/height-precision.md): each generator's RGBA32F
// output, read back in float. The values must agree within a quarter of an
// 8-bit step (assertKernelOutputFloat's default), and must be float: a
// generator that silently fell back to RGBA8 would hold only k/255 values.
describeIf(isGPUAvailable(), "kernel parity - generators at 32-bit float", () => {
    function floatFixture(texId: string, name: string): void {
        const gpu = createGPUContext()!
        expect(gpu.getTextureFormat!(texId)).toBe(ShaderOutputFormat.RGBA32F)
        assertKernelOutputFloat(texId, name)
        gpu.releaseTexture(texId)
    }

    test("noise: perlin fBm, 4 octaves, tiling", () => {
        const gpu = createGPUContext()!
        floatFixture(gpu.createNoiseTexture(16, 16, 0, 4, 42, 4, 0.5, 0, 0, 4, 0, { tile: true, float32: true }), "noise-32f/perlin-fbm4-tile")
    })

    test("noise: voronoi", () => {
        const gpu = createGPUContext()!
        floatFixture(gpu.createNoiseTexture(16, 16, 2, 4, 7, 1, 0.5, 0, 0, 4, 0, { float32: true }), "noise-32f/voronoi")
    })

    test("gradient: linear black to white, undithered", () => {
        const gpu = createGPUContext()!
        floatFixture(gpu.createGradientTexture(64, 4, 0, 0, 0.5, 0.5, [0, 0, 0, 0, 1, 1, 1, 1, 1, 1], undefined, true), "gradient-32f/linear-bw")
    })

    test("shape: circle image", () => {
        const gpu = createGPUContext()!
        const res = gpu.createSDFShapeTexture!(
            32, 32, 0, 0.7, 0.05, 0, 0, 0, 0.7, 0, 0, 0,
            { r: 1, g: 1, b: 1, a: 1 }, { r: 1, g: 0.42, b: 0.42, a: 1 }, { r: 0, g: 0, b: 0, a: 1 }, true,
        )
        if (!res) throw new Error("createSDFShapeTexture returned undefined")
        gpu.releaseTexture(res.sdfTextureId)
        floatFixture(res.imageTextureId, "sdf-shape-32f/circle-image")
    })

    test("pattern: dots", () => {
        const gpu = createGPUContext()!
        const res = gpu.compileAndRunShader!(
            patternShaderForPlatform(), "", 32, 32, 1, 4, 0, 0.5,
            undefined, patternColorUniforms({ r: 255, g: 255, b: 255, a: 255 }, { r: 0, g: 0, b: 0, a: 255 }),
            ShaderOutputFormat.RGBA32F,
        )
        if (!res || !res.textureId) throw new Error(`pattern shader failed: ${res?.error}`)
        floatFixture(res.textureId, "pattern-32f/dots")
    })
})

// Make It Tile: the picture mixed with its half-shifted copies, the blend
// lines bent by an integer-hash noise (so both platforms draw the same lines).
// A 48x32 input (odd halves of neither axis) with a ramp, a hashed speckle
// and, in the second case, alpha falling across y, so the mix of premultiplied
// bytes is in the baseline too. Run through the node, as the board runs it.
// @js-twin filters/makeItTile
describeIf(isGPUAvailable(), "JS shader twins - make it tile", () => {
    async function tileFixture(alpha: boolean, params: Record<string, number>, name: string): Promise<void> {
        const gpu = createGPUContext()!
        const W = 48, H = 32
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const a = alpha ? 255 - y * 7 : 255
                const speck = ((x * 73856093) ^ (y * 19349663)) >>> 0
                px[i] = Math.round((255 * x / (W - 1)) * a / 255)
                px[i + 1] = Math.round((255 * y / (H - 1)) * a / 255)
                px[i + 2] = Math.round((96 + (speck % 64)) * a / 255)
                px[i + 3] = a
            }
        }
        const src = gpu.createTextureFromRGBA(px, W, H)
        const def = getNodeRegistry().get("makeItTile")!
        const input = { type: "image" as const, handle: { id: "src", isGPU: true as const, textureId: src, width: W, height: H, refCount: 1 } }
        const ctx = createMockContext({ nodeId: "mit", gpu, getInput: (id: string) => id === "in-image" ? input : null })
        let out: string | undefined
        try {
            const [r] = await def.execute({ ...def.getDefaultParams!(), ...params }, ctx)
            const handle = r.output.type === "image" ? r.output.handle : undefined
            out = handle?.isGPU ? handle.textureId : undefined
            if (!out) throw new Error(`make it tile failed: ${JSON.stringify(r.output)}`)
            assertKernelOutput(out, name)
        } finally {
            if (out) gpu.releaseTexture(out)
            gpu.releaseTexture(src)
        }
    }

    test("opaque, the defaults", async () => {
        await tileFixture(false, {}, "make-it-tile/opaque-defaults")
    })

    test("alpha falling across y, hard ragged lines", async () => {
        await tileFixture(true, { softnessX: 0, softnessY: 0.2, raggedness: 1, seed: 42, width: 0.7 }, "make-it-tile/alpha-ragged")
    })
})

// @js-twin filters/lightFromHeight
describeIf(isGPUAvailable(), "JS shader twins - light from height", () => {
    async function lightFixture(alpha: boolean, params: Record<string, unknown>, name: string): Promise<void> {
        const gpu = createGPUContext()!
        const W = 48, H = 32
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const a = alpha ? 255 - y * 7 : 255
                const v = Math.round((0.5 + 0.25 * Math.sin(2 * Math.PI * x / W * 2) * Math.cos(2 * Math.PI * y / H * 3)) * a)
                px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = a
            }
        }
        const src = gpu.createTextureFromRGBA(px, W, H)
        const def = getNodeRegistry().get("lightFromHeight")!
        const input = { type: "image" as const, handle: { id: "src", isGPU: true as const, textureId: src, width: W, height: H, refCount: 1 } }
        const ctx = createMockContext({ nodeId: "lfh", gpu, getInput: (id: string) => id === "in-image" ? input : null })
        let out: string | undefined
        try {
            const [r] = await def.execute({ ...def.getDefaultParams!(), ...params }, ctx)
            const handle = r.output.type === "image" ? r.output.handle : undefined
            out = handle?.isGPU ? handle.textureId : undefined
            if (!out) throw new Error(`light from height failed: ${JSON.stringify(r.output)}`)
            assertKernelOutput(out, name)
        } finally {
            if (out) gpu.releaseTexture(out)
            gpu.releaseTexture(src)
        }
    }

    test("opaque bumps, the defaults", async () => {
        await lightFixture(false, {}, "light-from-height/opaque-defaults")
    })

    test("alpha falling across y, a low raking light, wrapped", async () => {
        await lightFixture(true, { angle: 30, elevation: 15, strength: 60, ambient: 0, edges: "wrap" }, "light-from-height/alpha-raking-wrap")
    })
})

/** A painted-texture node's GPU output against its recorded fixture: soft
 *  bumps, opaque or with alpha falling across y. */
async function paintFixture(type: string, alpha: boolean, params: Record<string, unknown>, name: string): Promise<void> {
    const gpu = createGPUContext()!
    const W = 48, H = 32
    const px = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const a = alpha ? 255 - y * 7 : 255
            const v = 0.5 + 0.25 * Math.sin(2 * Math.PI * x / W * 2) * Math.cos(2 * Math.PI * y / H * 3)
            px[i] = Math.round(v * a); px[i + 1] = Math.round(v * 0.8 * a); px[i + 2] = Math.round(v * 0.6 * a); px[i + 3] = a
        }
    }
    const src = gpu.createTextureFromRGBA(px, W, H)
    const def = getNodeRegistry().get(type as "paintPlanes")!
    const input = { type: "image" as const, handle: { id: "src", isGPU: true as const, textureId: src, width: W, height: H, refCount: 1 } }
    const ctx = createMockContext({ nodeId: type, gpu, getInput: (id: string) => id === "in-image" ? input : null })
    let out: string | undefined
    try {
        const [r] = await def.execute({ ...def.getDefaultParams!(), ...params } as never, ctx)
        const handle = r.output.type === "image" ? r.output.handle : undefined
        out = handle?.isGPU ? handle.textureId : undefined
        if (!out) throw new Error(`${type} failed: ${JSON.stringify(r.output)}`)
        assertKernelOutput(out, name)
    } finally {
        if (out) gpu.releaseTexture(out)
        gpu.releaseTexture(src)
    }
}

// @js-twin filters/paintPlanes
describeIf(isGPUAvailable(), "JS shader twins - paint planes", () => {
    test("opaque bumps, the defaults", async () => {
        await paintFixture("paintPlanes", false, {}, "paint-planes/opaque-defaults")
    })

    test("alpha falling across y, three soft planes, wrapped", async () => {
        await paintFixture("paintPlanes", true, { levels: 3, smooth: 4, soften: 3, edges: "wrap" }, "paint-planes/alpha-soft-wrap")
    })
})

// @js-twin filters/paintMottle
describeIf(isGPUAvailable(), "JS shader twins - paint mottle", () => {
    test("opaque bumps, the defaults", async () => {
        await paintFixture("paintMottle", false, {}, "paint-mottle/opaque-defaults")
    })

    test("alpha falling across y, strong flat dabs, a long smear, wrapped", async () => {
        await paintFixture("paintMottle", true, { amount: 0.8, levels: 3, smear: 8, seed: 5, edges: "wrap" }, "paint-mottle/alpha-strong-wrap")
    })
})

// @js-twin filters/huePatches
describeIf(isGPUAvailable(), "JS shader twins - hue patches", () => {
    test("opaque bumps, the defaults", async () => {
        await paintFixture("huePatches", false, {}, "hue-patches/opaque-defaults")
    })

    test("alpha falling across y, full strength, busy", async () => {
        await paintFixture("huePatches", true, { amount: 1, scale: 9, seed: 3, tintA: "#c04040", tintB: "#40c0c0" }, "hue-patches/alpha-full")
    })
})

// Match Histogram: the native table (IRenderer::ComputeHistogramMatch, two
// histogram counts and a table pass) and the single-source kernel that reads
// it, run through the node as the board runs it. A 32x24 picture with its
// values bunched dark matched to a light cool one, in Luma and Each channel,
// and to the targets; the second picture's alpha falls across y, so straight
// colour (the bins) and the premultiplied write are in the baselines.
// @js-twin filters/matchHistogram
describeIf(isGPUAvailable(), "JS shader twins - match histogram", () => {
    function picture(W: number, H: number, light: boolean, alpha: boolean): Uint8Array {
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const a = alpha ? 255 - y * 9 : 255
                const t = ((x * 37 + y * 101) % 97) / 96
                const v = light ? 0.3 + 0.65 * t : 0.1 + 0.3 * t * t
                const rgb = light ? [v * 0.8, v * 0.95, Math.min(1, v * 1.15)] : [Math.min(1, v * 1.5), v, v * 0.6]
                for (let c = 0; c < 3; c++) px[i + c] = Math.round(255 * rgb[c] * a / 255)
                px[i + 3] = a
            }
        }
        return px
    }

    async function matchFixture(mode: "luma" | "rgb", withRef: boolean, name: string): Promise<void> {
        const gpu = createGPUContext()!
        const W = 32, H = 24
        const src = gpu.createTextureFromRGBA(picture(W, H, false, false), W, H)
        const ref = gpu.createTextureFromRGBA(picture(W, H, true, true), W, H)
        const image = (id: string) => ({ type: "image" as const, handle: { id, isGPU: true as const, textureId: id, width: W, height: H, refCount: 1 } })
        const inputs: Record<string, ReturnType<typeof image>> = { "in-image": image(src) }
        if (withRef) inputs["in-reference"] = image(ref)
        const def = getNodeRegistry().get("matchHistogram")!
        const ctx = createMockContext({ nodeId: "mh", gpu, getInput: (id: string) => inputs[id] ?? null })
        let out: string | undefined
        try {
            const [r] = await def.execute({ ...def.getDefaultParams!(), mode }, ctx)
            const handle = r.output.type === "image" ? r.output.handle : undefined
            out = handle?.isGPU ? handle.textureId : undefined
            if (!out) throw new Error(`match histogram failed: ${JSON.stringify(r.output)}`)
            assertKernelOutput(out, name)
        } finally {
            if (out) gpu.releaseTexture(out)
            gpu.releaseTexture(src)
            gpu.releaseTexture(ref)
        }
    }

    test("Luma, to a semi-transparent reference", async () => {
        await matchFixture("luma", true, "match-histogram/luma-reference")
    })

    test("Each channel, to a semi-transparent reference", async () => {
        await matchFixture("rgb", true, "match-histogram/rgb-reference")
    })

    test("Luma, to the targets", async () => {
        await matchFixture("luma", false, "match-histogram/luma-targets")
    })
})

// Frequency Split: the Blur node's blur, a 1x1 box mean of it and the
// single-source kernel, run through the node. A 32x24 lit picture with fine
// marks, its alpha falling across y in the second case, so straight colour
// and the premultiplied write are in the baselines. Both pictures (the
// recombined one and the Detail output) in each.
// @js-twin filters/frequencySplit
describeIf(isGPUAvailable(), "JS shader twins - frequency split", () => {
    async function splitFixture(channels: "luma" | "rgb", alpha: boolean, imageName: string, detailName: string): Promise<void> {
        const gpu = createGPUContext()!
        const W = 32, H = 24
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const a = alpha ? 255 - y * 9 : 255
                const v = 0.25 + 0.5 * (x / (W - 1)) + (((x >> 1) + (y >> 1)) % 2 === 0 ? 0.06 : -0.06)
                const rgb = [Math.min(1, v * 1.2), v, v * 0.7]
                for (let c = 0; c < 3; c++) px[i + c] = Math.round(255 * rgb[c] * a / 255)
                px[i + 3] = a
            }
        }
        const src = gpu.createTextureFromRGBA(px, W, H)
        const image = { type: "image" as const, handle: { id: src, isGPU: true as const, textureId: src, width: W, height: H, refCount: 1 } }
        const def = getNodeRegistry().get("frequencySplit")!
        const ctx = createMockContext({ nodeId: "fs", gpu, getInput: (id: string) => (id === "in-image" ? image : null) })
        const made: string[] = []
        try {
            const outs = await def.execute({ ...def.getDefaultParams!(), channels, base: 0.3, detail: 1.6, radius: 5 }, ctx)
            for (const o of outs) {
                const h = o.output.type === "image" ? o.output.handle : undefined
                if (h?.isGPU) made.push(h.textureId)
            }
            const id = (port: string) => {
                const o = outs.find(x => x.portId === port)?.output
                const h = o?.type === "image" ? o.handle : undefined
                if (!h?.isGPU) throw new Error(`frequency split ${port} failed: ${JSON.stringify(o)}`)
                return h.textureId
            }
            // The Blur node's blur holds to the +-1 contract D3D against Metal,
            // and Detail 160% (Base 30%: picture -1.3x blur) scales that step
            // to 1.6, which rounds to 2 on the Windows box.
            assertKernelOutput(id("out-image"), imageName, { tolerance: 2 })
            assertKernelOutput(id("out-detail"), detailName, { tolerance: 2 })
        } finally {
            for (const t of made) gpu.releaseTexture(t)
            gpu.releaseTexture(src)
        }
    }

    test("Luma, opaque", async () => {
        await splitFixture("luma", false, "frequency-split/luma-opaque-image", "frequency-split/luma-opaque-detail")
    })

    test("Each channel, semi-transparent", async () => {
        await splitFixture("rgb", true, "frequency-split/rgb-alpha-image", "frequency-split/rgb-alpha-detail")
    })
})

// Gradient Map, Luma "keep": the native ramp, then the single-source
// keep-luma kernel (setLuma, Alpha From Input in the same pass), run through
// the node. A 32x24 warm colour ramp; opaque with Alpha From Input on luma,
// then straight colour under an alpha falling across y.
// @js-twin filters/gradientMap
describeIf(isGPUAvailable(), "JS shader twins - gradient map keep luma", () => {
    async function keepFixture(alpha: boolean, alphaFromInput: "off" | "luma", name: string, tolerance = 1): Promise<void> {
        const gpu = createGPUContext()!
        const W = 32, H = 24
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = (y * W + x) * 4
                const a = alpha ? 255 - y * 9 : 255
                const v = x / (W - 1)
                const rgb = [Math.min(1, v * 1.15), v * (0.8 + 0.01 * y), v * 0.6]
                for (let c = 0; c < 3; c++) px[i + c] = Math.round(255 * rgb[c] * a / 255)
                px[i + 3] = a
            }
        }
        const src = gpu.createTextureFromRGBA(px, W, H)
        const image = { type: "image" as const, handle: { id: src, isGPU: true as const, textureId: src, width: W, height: H, refCount: 1 } }
        const def = getNodeRegistry().get("gradientMap")!
        const ctx = createMockContext({ nodeId: "gm", gpu, getInput: (id: string) => (id === "in-image" ? image : null) })
        const colors = [{ position: 0, color: "#2040c0" }, { position: 0.55, color: "#40a060" }, { position: 1, color: "#ff9020" }]
        const outs = await def.execute({ ...def.getDefaultParams!(), colors, luma: "keep", alphaFromInput }, ctx)
        const o = outs[0].output
        try {
            if (o.type !== "image" || !o.handle.isGPU) throw new Error(`gradient map failed: ${JSON.stringify(o)}`)
            assertKernelOutput(o.handle.textureId, name, { tolerance })
        } finally {
            if (o.type === "image" && o.handle.isGPU) gpu.releaseTexture(o.handle.textureId)
            gpu.releaseTexture(src)
        }
    }

    test("opaque, Alpha From Input on luma", async () => {
        await keepFixture(false, "luma", "gradient-map/keep-luma-opaque")
    })

    test("semi-transparent, Alpha From Input off", async () => {
        // Straight colour at the low rows (alpha down to 48) scales the
        // ramp's +-1 step D3D against Metal by up to 5 before setLuma; the
        // premultiplied write shrinks it back, to 2 at most on the Windows box.
        await keepFixture(true, "off", "gradient-map/keep-luma-alpha", 2)
    })
})

// @js-twin filters/stamp/kernel
describeIf(isGPUAvailable(), "JS shader twins - stamp", () => {
    /** The Stamp on a 32 x 32 bump height (or on nothing), with an optional
     *  16 x 16 ramp on Shape. */
    async function stampFixture(params: Record<string, unknown>, onHeight: boolean, withShape: boolean, name: string): Promise<void> {
        const gpu = createGPUContext()!
        const W = 32, H = 32
        const picture = (w: number, h: number, value: (x: number, y: number) => number): string => {
            const px = new Uint8Array(w * h * 4)
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const v = Math.round(255 * value(x, y)), i = (y * w + x) * 4
                    px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
                }
            }
            return gpu.createTextureFromRGBA(px, w, h)
        }
        const height = onHeight ? picture(W, H, (x, y) => 0.5 + 0.25 * Math.sin(2 * Math.PI * x / W * 2) * Math.cos(2 * Math.PI * y / H * 3)) : ""
        const shape = withShape ? picture(16, 16, (x, y) => (x + y) / 30) : ""
        const image = (id: string, w: number, h: number) => ({ type: "image" as const, handle: { id, isGPU: true as const, textureId: id, width: w, height: h, refCount: 1 } })
        const inputs: Record<string, ReturnType<typeof image>> = {}
        if (height) inputs["in-image"] = image(height, W, H)
        if (shape) inputs["in-shape"] = image(shape, 16, 16)
        const def = getNodeRegistry().get("stamp")!
        const ctx = createMockContext({ nodeId: "stamp", gpu, outputSize: { width: W, height: H }, getInput: (id: string) => inputs[id] ?? null })
        let out: string | undefined
        try {
            const [r] = await def.execute({ ...def.getDefaultParams(), ...params } as never, ctx)
            out = r.output.type === "image" && r.output.handle.isGPU ? r.output.handle.textureId : undefined
            if (!out) throw new Error(`stamp failed: ${JSON.stringify(r.output)}`)
            if (onHeight) assertKernelOutput(out, name)
            else assertKernelOutputFloat(out, name)
        } finally {
            if (out) gpu.releaseTexture(out)
            for (const id of [height, shape]) if (id) gpu.releaseTexture(id)
        }
    }

    test("on nothing, in float: a radial peak with a wandering rim", async () => {
        await stampFixture({ size: 0.7, edgeNoise: 0.3, edgeScale: 4, seed: 7 }, false, false, "stamp/radial-rim-float")
    })

    test("on an 8-bit height: a turned, stretched box cut by Min, a Shape ramp across it", async () => {
        await stampFixture({ shape: "box", combine: "min", size: 0.6, aspect: 1.6, rotation: 30, base: 0.1, span: 0.5, falloff: 0.3, ease: "linear", edgeNoise: 0.2 }, true, true, "stamp/box-min-shape")
    })
})

// @js-twin filters/path/kernel
describeIf(isGPUAvailable(), "JS shader twins - path", () => {
    // Both passes: the profile grades a bent line over an 8-bit ground (some
    // points carry their own width and height), the field writes the four
    // float channels from it.
    test("a bent line over a bumpy ground, Both grade, mixed widths and heights", async () => {
        const gpu = createGPUContext()!
        const W = 32, H = 24
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const v = Math.round(255 * (0.4 + 0.3 * Math.sin(x / 3) * Math.cos(y / 4))), i = (y * W + x) * 4
                px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
            }
        }
        const ground = gpu.createTextureFromRGBA(px, W, H)
        const inputs: Record<string, unknown> = {
            "in-path": { type: "path", points: [{ x: 0.1, y: 0.2 }, { x: 0.45, y: 0.7, width: 0.12 }, { x: 0.6, y: 0.3, height: 0.9 }, { x: 0.95, y: 0.8 }] },
            "in-image": { type: "image", handle: { id: ground, isGPU: true, textureId: ground, width: W, height: H, refCount: 1 } },
        }
        const def = getNodeRegistry().get("path")!
        const ctx = createMockContext({ nodeId: "path", gpu, outputSize: { width: W, height: H }, getInput: (id: string) => (inputs[id] ?? null) as never })
        let out: string | undefined
        try {
            const [r] = await def.execute({ ...def.getDefaultParams(), width: 0.05, maxSlope: 0.8, grade: "both" } as never, ctx)
            out = r.output.type === "image" && r.output.handle.isGPU ? r.output.handle.textureId : undefined
            if (!out) throw new Error(`path failed: ${JSON.stringify(r.output)}`)
            assertKernelOutputFloat(out, "path/bent-both-ground")
        } finally {
            if (out) gpu.releaseTexture(out)
            gpu.releaseTexture(ground)
        }
    })
})
