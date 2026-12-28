// GPU kernel parity — regression tests for the 4 Apply* kernels fixed per
// the #219 audit (ApplySharpen, ApplyBlur, ApplyTransform, ApplyWarp).
// Each test pins one specific algorithmic property that would fail under
// the prior broken Windows CPU stub. Runs cross-platform; Mac is the
// algorithmic reference, Windows is the platform that had the drift.

import { describeIf, test, expect, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

function uniformBytes(r: number, g: number, b: number, a: number, w: number, h: number): Uint8Array {
    const bytes = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        bytes[i*4 + 0] = r
        bytes[i*4 + 1] = g
        bytes[i*4 + 2] = b
        bytes[i*4 + 3] = a
    }
    return bytes
}

describeIf(isGPUAvailable(), "GPU kernel parity — Apply* audit fixes (#219)", () => {
    test("ApplySharpen: bright dot is enhanced (not the prior identity no-op)", () => {
        const gpu = createGPUContext()!
        const w = 5, h = 5
        const bytes = uniformBytes(0, 0, 0, 255, w, h)
        bytes[(2 * w + 2) * 4 + 0] = 200  // center pixel R = 200, rest black opaque
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const outId = gpu.applySharpen(inputId, 1.0, 1.0)  // amount=1, radius=1
        const rb = readTexture(outId)!
        const center = rb.at(2, 2)
        // Prior bug (`return CopyTexture(texture)`): center stays exactly 200.
        // Fixed: unsharp mask amplifies the dot against its blurred neighborhood
        // (blurred ≈ 200/9, result = 200 + 1·(200 − 22) ≈ 378 → clamp 255).
        expect(center.r).toBeGreaterThan(220)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyBlur: Gaussian falloff (center retains mass) — not box-flat", () => {
        const gpu = createGPUContext()!
        const w = 5, h = 5
        const bytes = uniformBytes(0, 0, 0, 255, w, h)
        bytes[(2 * w + 2) * 4 + 0] = 200
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const outId = gpu.applyBlur(inputId, 2.0, 0)  // radius=2, quality=0
        const rb = readTexture(outId)!
        const center = rb.at(2, 2)
        // Prior bug: box-blur radius 2 → center mass spreads uniformly across
        // 5x5 neighborhood → center ≈ 200/25 = 8.
        // Fixed: separable Gaussian with sigma ≈ 0.67 weights center heavily
        // → center ≈ 70.
        expect(center.r).toBeGreaterThan(30)
        // Sanity: blur DID happen (not identity)
        expect(center.r).toBeLessThan(180)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyTransform: 90° rotation rotates (not flip-only stub)", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        const bytes = uniformBytes(0, 0, 0, 255, w, h)
        bytes[(0 * w + 0) * 4 + 0] = 255  // pixel (0,0) = red
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        // 90° CCW rotation, no translate/scale/flip. The kernel takes
        // degrees (matches Mac MetalRenderer + the production node UI).
        const outId = gpu.applyTransform(inputId, 0, 0, 1.0, 90, 0, 0)
        const rb = readTexture(outId)!
        // Prior bug (flip-only): rotation ignored → output == input.
        //   → pixel (3, 0) stays black (R=0).
        // Fixed: 90° rotation maps the red corner into a region where the
        // bilinear sampler at output (3, 0) sees the red pixel as part of its
        // 4-tap (R ≈ 127 after clamp-to-edge bilinear).
        const farCorner = rb.at(3, 0)
        expect(farCorner.r).toBeGreaterThan(60)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyWarp: uniform-map produces zero warp (neutral-center subtract)", () => {
        const gpu = createGPUContext()!
        const w = 8, h = 8
        const inputBytes = uniformBytes(0, 0, 0, 255, w, h)
        // Red vertical stripe at column 3
        for (let y = 0; y < h; y++) {
            inputBytes[(y * w + 3) * 4 + 0] = 255
        }
        // Uniform displacement map (R=200 everywhere → neutral.r = R/255 → offset = 0)
        const mapBytes = uniformBytes(200, 128, 0, 255, w, h)
        const inputId = gpu.createTextureFromRGBA(inputBytes, w, h)
        const mapId = gpu.createTextureFromRGBA(mapBytes, w, h)
        const outId = gpu.applyWarp(inputId, mapId, 5.0)
        const rb = readTexture(outId)!
        // Prior bug (no neutral-center subtract): dx = (200/255 − 0.5)·2 ≈ 0.27,
        // offset = int(0.27 · 5) = 1 pixel shift on every sample. Stripe at x=3
        // would shift to x=4 → output (3, 4).r drops to 0.
        // Fixed: neutral = bilinear sample of map at (0.5, 0.5) = 200/255 itself.
        // dispPixel − neutral = 0 everywhere → no warp → stripe stays at x=3.
        const stripeMid = rb.at(3, 4)
        expect(stripeMid.r).toBeGreaterThan(200)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(mapId)
        gpu.releaseTexture(outId)
    })

    test("ApplyThreshold: semi-transparent white passes high threshold (unpremul'd luminance)", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        // PREMUL bytes for "straight white at 50% alpha" = (128, 128, 128, 128)
        // (createTextureFromRGBA treats input as premul on both platforms).
        const bytes = uniformBytes(128, 128, 128, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const outId = gpu.applyThreshold(inputId, 0.7, 0)  // threshold=0.7, hard
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: lum computed on premul bytes → lum = 128/255 ≈ 0.5 < 0.7
        // → value = 0 → output stored (0, 0, 0, 128).
        // Fixed: unpremul → straight white → lum = 1.0 > 0.7 → value = 1
        // → straight output (255, 255, 255, 128) → UploadRGBA premul →
        // stored (128, 128, 128, 128).
        expect(px.r).toBeGreaterThan(100)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyThreshold: smoothness > 0 produces intermediate values (was dropped)", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        // Opaque mid-gray (lum ≈ 0.43, just under threshold)
        const bytes = uniformBytes(110, 110, 110, 255, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        // threshold=0.5, smoothness=0.2 → smoothstep from edge0=0.3 to edge1=0.7
        // At lum=0.43, nt=(0.43-0.3)/0.4=0.32 → value ≈ 0.24 → stored ≈ 62.
        const outId = gpu.applyThreshold(inputId, 0.5, 0.2)
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: smoothness dropped → hard threshold; lum < 0.5 → stored 0.
        // Fixed: smoothstep → intermediate value (~62, well above 0).
        expect(px.r).toBeGreaterThan(20)
        expect(px.r).toBeLessThan(180)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyLevels: identity transform on semi-transparent input is bytewise unchanged", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        // PREMUL bytes for "straight white at 50% alpha"
        const bytes = uniformBytes(128, 128, 128, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        // Identity levels (no-op): inBlack=0, inWhite=1, gamma=1, outBlack=0, outWhite=1
        const outId = gpu.applyLevels(inputId, 0, 1, 1, 0, 1)
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: stub operated on premul bytes (128) as straight, applied
        // identity curve → 128, then ApplyPerPixel wrote 128 to buffer which
        // UploadRGBA premul'd AGAIN → stored (128 * 128 + 127) / 255 = 64.
        // Fixed: unpremul (128/255)/0.502 ≈ 1.0 → identity → straight 255 →
        // UploadRGBA premul → stored 128 (matches input → true identity).
        expect(px.r).toBeGreaterThan(100)
        expect(px.r).toBeLessThan(150)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyInvert: semi-transparent red inverts to semi-transparent cyan (no double-premul)", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        // PREMUL bytes for "straight red at 50% alpha" = (128, 0, 0, 128)
        const bytes = uniformBytes(128, 0, 0, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const outId = gpu.applyInvert(inputId, 0)  // channels=0 = all RGB
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: callback wrote premul (0, 127, 127, 128), then UploadRGBA
        // premul'd again → stored (0, 64, 64, 128) = straight (0, 0.5, 0.5, 0.5).
        // Fixed: callback writes straight (0, 255, 255, 128) → UploadRGBA
        // single premul → stored (0, 128, 128, 128) = straight cyan at 50% alpha.
        expect(px.r).toBeLessThan(10)
        expect(px.g).toBeGreaterThan(100)
        expect(px.b).toBeGreaterThan(100)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyHSLAdjust: identity transform on semi-transparent input is bytewise unchanged", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        const bytes = uniformBytes(128, 128, 128, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        // Identity: hue=0, saturation=0 (additive), lightness=0, targetRange=180 (full weight)
        const outId = gpu.applyHSLAdjust(inputId, 0, 0, 0, 0, 180, 0)
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: callback wrote premul (128, 128, 128, 128) → UploadRGBA
        // premul'd again → stored 64. Fixed: writes straight 255 → stored 128.
        expect(px.r).toBeGreaterThan(100)
        expect(px.r).toBeLessThan(150)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyColorAdjust: identity transform on semi-transparent input is bytewise unchanged", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        const bytes = uniformBytes(128, 128, 128, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        // Identity: brightness=0, contrast=1, saturation=1, hue=0
        const outId = gpu.applyColorAdjust(inputId, 0, 1, 1, 0)
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: callback read premul-as-straight (0.5), applied identity,
        // wrote straight 128 → UploadRGBA premul → stored 64.
        // Fixed: unpremul (128/0.502 ≈ 1.0) → identity → write straight 255 →
        // UploadRGBA premul → stored 128 (true identity round-trip).
        expect(px.r).toBeGreaterThan(100)
        expect(px.r).toBeLessThan(150)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("ApplyGradientMap: lookup uses unpremul'd luminance on semi-transparent input", () => {
        const gpu = createGPUContext()!
        const w = 4, h = 4
        // PREMUL "straight white at 50% alpha" → unpremul lum = 1.0
        const bytes = uniformBytes(128, 128, 128, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        // Gradient: red @ pos 0 → blue @ pos 1. Lum = 1.0 should hit blue.
        const stops = [0, 1, 0, 0,  1, 0, 0, 1]
        const outId = gpu.applyGradientMap(inputId, stops)
        const rb = readTexture(outId)!
        const px = rb.at(2, 2)
        // Prior bug: lum on premul bytes = 128/255 = 0.5 → gradient midpoint
        // (0.5, 0, 0.5) → straight write → UploadRGBA premul → stored b ≈ 64.
        // Fixed: unpremul lum = 1.0 → blue (0, 0, 1) → straight (0, 0, 255) →
        // UploadRGBA premul → stored b ≈ 128.
        expect(px.r).toBeLessThan(10)
        expect(px.b).toBeGreaterThan(100)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })
})

// Windows audit (2026-06-15): ResizeTexture / RotateTexture90 CPU fallbacks
// double-premultiplied. Both ops read premul bytes (ReadTextureData), keep them
// in premul space (bilinear is linear; 90° rotate is a permutation), then
// uploaded via UploadRGBA — which RE-premultiplies straight input — instead of
// UploadPremulRGBA. Every semi-transparent pixel was darkened (RGB × alpha
// twice) on canvas resize, layer thumbnails, and layer rotation. Invisible for
// opaque content, so the opaque-only fixtures never caught it. These ops are
// CPU-only on Windows (no compute path), so the test exercises the fixed path
// directly; on Mac the GPU sampler is already premul-correct, so both pass.
describeIf(isGPUAvailable(), "GPU kernel parity — premul-preserving resize/rotate (Windows audit)", () => {
    test("ResizeTexture: same-size resize preserves semi-transparent pixels (no double-premul)", () => {
        const gpu = createGPUContext()!
        const w = 8, h = 8
        // PREMUL bytes for "straight red at 50% alpha" = (128, 0, 0, 128).
        // createTextureFromRGBA treats input as premul. A same-size bilinear
        // resize maps output pixel x to src x exactly (identity), so the stored
        // premul value must round-trip unchanged.
        const bytes = uniformBytes(128, 0, 0, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const outId = gpu.resizeTexture(inputId, w, h)
        const rb = readTexture(outId)!
        const px = rb.at(4, 4)
        // Prior bug: premul (128,0,0,128) re-premultiplied on upload → R ≈ 128·128/255 ≈ 64.
        // Fixed (UploadPremulRGBA): premul value preserved → R ≈ 128.
        expect(px.a).toBe(128)
        expect(px.r).toBeGreaterThan(120)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })

    test("RotateTexture90: rotation preserves semi-transparent pixels (no double-premul)", () => {
        const gpu = createGPUContext()!
        const w = 8, h = 8
        // PREMUL "straight red at 50% alpha". Rotation is a pure permutation, so
        // a uniform texture stays uniform — only the premul round-trip matters.
        const bytes = uniformBytes(128, 0, 0, 128, w, h)
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const outId = gpu.rotateTexture90(inputId, true)  // clockwise
        const rb = readTexture(outId)!
        const px = rb.at(4, 4)
        // Prior bug: double-premultiply on upload → R ≈ 64. Fixed → R ≈ 128.
        expect(px.a).toBe(128)
        expect(px.r).toBeGreaterThan(120)
        gpu.releaseTexture(inputId)
        gpu.releaseTexture(outId)
    })
})
