// Direct binding-level tests for the new GPU primitives that back Phase 5
// (lasso V-key pixel translation): createMaskTexture, blitTexture,
// blitTextureMasked, blitTextureAffine.
//
// These exercise the native bindings end-to-end (build a texture, run the
// op, read back the result) so we catch native binding bugs without
// depending on the higher-level floatingBuffer module that hasn't shipped
// yet.

import { describeIf, test, expect } from "./framework"

// Skip if GPU isn't available in the test runner. Most tests run inside
// the full app harness and have the GPU bound, but be defensive.
const gpu = magerie.gpu
describeIf(gpu !== undefined, "Phase 5b GPU bindings - createMaskTexture", () => {
    test("uploads single-channel alpha as a GPU texture", () => {
        const w = 4, h = 4
        const alpha = new Uint8Array(w * h)
        for (let i = 0; i < alpha.length; i++) alpha[i] = (i * 17) & 0xff
        const id = gpu!.createMaskTexture(alpha, w, h)
        expect(id).not.toBe("")

        const size = gpu!.getTextureSize(id)
        expect(size).toBeDefined()
        expect(size!.width).toBe(w)
        expect(size!.height).toBe(h)

        // Read back and verify the encoding: premultiplied gray —
        // RGBA = (alpha, alpha, alpha, alpha). Compatible with both
        // alpha-sampling and luminance-sampling shaders.
        const back = gpu!.readbackTexture(id)
        expect(back).toBeDefined()
        for (let i = 0; i < alpha.length; i++) {
            expect(back!.data[i * 4 + 0]).toBe(alpha[i])
            expect(back!.data[i * 4 + 1]).toBe(alpha[i])
            expect(back!.data[i * 4 + 2]).toBe(alpha[i])
            expect(back!.data[i * 4 + 3]).toBe(alpha[i])
        }
        gpu!.releaseTexture(id)
    })

    test("rejects mismatched buffer length", () => {
        const id = gpu!.createMaskTexture(new Uint8Array(10), 100, 100)
        expect(id).toBe("")
    })

    test("rejects zero / negative dimensions", () => {
        expect(gpu!.createMaskTexture(new Uint8Array(1), 0, 1)).toBe("")
        expect(gpu!.createMaskTexture(new Uint8Array(1), 1, 0)).toBe("")
    })
})

describeIf(gpu !== undefined, "Phase 5b GPU bindings - blitTexture", () => {
    test("copies a rect from src into dst at the right offset", () => {
        // dst = 4×4 transparent. src = 2×2 red. Blit src[0,0..2,2] →
        // dst[1,1..3,3] with normal blend, opacity 1.
        const dst = gpu!.createBlankTexture(4, 4, 0, 0, 0, 0)
        const src = gpu!.createBlankTexture(2, 2, 1, 0, 0, 1)  // red, premultiplied

        gpu!.blitTexture(dst, src, 1, 1, 0, 0, 2, 2, 0, 1)

        const back = gpu!.readbackTexture(dst)!
        // Pixel (0, 0) should still be transparent
        expect(back.data[(0 * 4 + 0) * 4 + 3]).toBe(0)
        // Pixel (1, 1) should be red
        expect(back.data[(1 * 4 + 1) * 4 + 0]).toBe(255)
        expect(back.data[(1 * 4 + 1) * 4 + 3]).toBe(255)
        // Pixel (3, 3) inside the blit region should also be red
        expect(back.data[(2 * 4 + 2) * 4 + 0]).toBe(255)

        gpu!.releaseTexture(dst)
        gpu!.releaseTexture(src)
    })

    test("clamps off-canvas portions silently", () => {
        // dst = 2×2, src = 4×4 white. Blit at (-1, -1, 4, 4) → only pixels
        // (0,0)..(2,2) of dst should be touched.
        const dst = gpu!.createBlankTexture(2, 2, 0, 0, 0, 0)
        const src = gpu!.createBlankTexture(4, 4, 1, 1, 1, 1)
        gpu!.blitTexture(dst, src, -1, -1, 0, 0, 4, 4, 0, 1)
        const back = gpu!.readbackTexture(dst)!
        // All 4 dst pixels should be white now
        for (let p = 0; p < 4; p++) {
            expect(back.data[p * 4 + 0]).toBe(255)
            expect(back.data[p * 4 + 3]).toBe(255)
        }
        gpu!.releaseTexture(dst)
        gpu!.releaseTexture(src)
    })
})

describeIf(gpu !== undefined, "Phase 5b GPU bindings - blitTextureMasked", () => {
    test("masks src by the alpha texture sampled at src coords", () => {
        // dst = 2×2 transparent. src = 2×2 red.
        // mask = [255, 0, 0, 255] (TL + BR full alpha; TR + BL zero).
        // Expected dst after blit: TL red, TR transparent, BL transparent, BR red.
        const dst = gpu!.createBlankTexture(2, 2, 0, 0, 0, 0)
        const src = gpu!.createBlankTexture(2, 2, 1, 0, 0, 1)
        const mask = gpu!.createMaskTexture(new Uint8Array([255, 0, 0, 255]), 2, 2)

        gpu!.blitTextureMasked(dst, src, mask, 0, 0, 0, 0, 2, 2, 0, 1)

        const back = gpu!.readbackTexture(dst)!
        expect(back.data[0 * 4 + 0]).toBe(255)  // TL: red
        expect(back.data[0 * 4 + 3]).toBe(255)
        expect(back.data[1 * 4 + 3]).toBe(0)    // TR: alpha 0
        expect(back.data[2 * 4 + 3]).toBe(0)    // BL: alpha 0
        expect(back.data[3 * 4 + 0]).toBe(255)  // BR: red
        expect(back.data[3 * 4 + 3]).toBe(255)

        gpu!.releaseTexture(dst)
        gpu!.releaseTexture(src)
        gpu!.releaseTexture(mask)
    })
})

describeIf(gpu !== undefined, "Phase 5b GPU bindings - blitTextureAffine", () => {
    test("axis-aligned, scale=1, rotation=0 → fits src exactly into dst rect", () => {
        // dst = 4×4 transparent. src = 2×2 red. Blit affine into the
        // (1, 1, 2, 2) region of dst with scale=1, rotation=0.
        // The shader maps the dst-rect centre to the src centre and
        // scales 1:1, so the 2×2 region of dst should end up red.
        const dst = gpu!.createBlankTexture(4, 4, 0, 0, 0, 0)
        const src = gpu!.createBlankTexture(2, 2, 1, 0, 0, 1)
        gpu!.blitTextureAffine(dst, src, 1, 1, 2, 2, 1, 1, 0, 0, 1)
        const back = gpu!.readbackTexture(dst)!
        // (1,1) and (2,2) should be red after the blit
        expect(back.data[(1 * 4 + 1) * 4 + 0]).toBe(255)
        expect(back.data[(2 * 4 + 2) * 4 + 0]).toBe(255)
        // Corners of dst untouched (still transparent)
        expect(back.data[(0 * 4 + 0) * 4 + 3]).toBe(0)
        expect(back.data[(3 * 4 + 3) * 4 + 3]).toBe(0)
        gpu!.releaseTexture(dst)
        gpu!.releaseTexture(src)
    })

    test("rect overflowing dest bounds → centre stays at unclamped logical centre", () => {
        // Regression: when the dst rect extends past dest bounds, the host
        // clamps the dispatched region but the shader must still pivot the
        // affine sampling around the LOGICAL (unclamped) centre. Otherwise
        // sampling drifts and committed pixels land at the wrong offset
        // (the bug that broke V-tool commits across nodes with different
        // display sizes).
        //
        // src = 4×4 with quadrant colours: TL=red, TR=green, BL=blue, BR=white.
        // dst = 4×4 transparent.
        const dst = gpu!.createBlankTexture(4, 4, 0, 0, 0, 0)
        const src = gpu!.createBlankTexture(4, 4, 0, 0, 0, 0)
        const tl = gpu!.createBlankTexture(2, 2, 1, 0, 0, 1)
        const tr = gpu!.createBlankTexture(2, 2, 0, 1, 0, 1)
        const bl = gpu!.createBlankTexture(2, 2, 0, 0, 1, 1)
        const br = gpu!.createBlankTexture(2, 2, 1, 1, 1, 1)
        gpu!.blitTexture(src, tl, 0, 0, 0, 0, 2, 2, 0, 1)
        gpu!.blitTexture(src, tr, 2, 0, 0, 0, 2, 2, 0, 1)
        gpu!.blitTexture(src, bl, 0, 2, 0, 0, 2, 2, 0, 1)
        gpu!.blitTexture(src, br, 2, 2, 0, 0, 2, 2, 0, 1)

        // Logical dst rect at (-2, -2) size 4×4 → centre at (0, 0). Only the
        // bottom-right 2×2 of the logical rect lands inside dest.
        //
        // With the FIX: dest(0,0) sits at the logical centre. The shader's
        // 4× SSAA samples land near src pixel centre (2, 2), inside the
        // bottom-right (white) quadrant — bilinear filtering at the inner
        // boundary mixes in some neighbouring quadrants, but green and blue
        // channels stay high (mostly white).
        //
        // With the BUG (centre shifted to clamped rect = dest (1, 1)): the
        // samples would land near src (1, 1), inside the top-left (RED)
        // quadrant. Green and blue would drop close to zero.
        gpu!.blitTextureAffine(dst, src, -2, -2, 4, 4, 1, 1, 0, 0, 1)
        const back = gpu!.readbackTexture(dst)!

        // Dest pixel (0, 0): in the FIX case, white-quadrant sampling with
        // SSAA boundary blur keeps g & b high (~200+). In the BUG case the
        // red quadrant dominates and g & b are near zero. Assert the
        // discriminator without locking in exact post-AA RGB values.
        const g00 = back.data[1]
        const b00 = back.data[2]
        expect(g00).toBeGreaterThan(150)
        expect(b00).toBeGreaterThan(150)

        gpu!.releaseTexture(dst)
        gpu!.releaseTexture(src)
        gpu!.releaseTexture(tl)
        gpu!.releaseTexture(tr)
        gpu!.releaseTexture(bl)
        gpu!.releaseTexture(br)
    })

    test("per-axis scale: scaleX=2, scaleY=1 stretches src to fill dst rect", () => {
        // src 2×2 fully red. dst 4×2 transparent. Blit with scaleX=2 (the
        // src's 2-wide stretches to 4) and scaleY=1 (height unchanged).
        // The dst rect (0,0,4,2) should end up fully red.
        const src = gpu!.createBlankTexture(2, 2, 1, 0, 0, 1)
        const dst = gpu!.createBlankTexture(4, 2, 0, 0, 0, 0)
        gpu!.blitTextureAffine(dst, src, 0, 0, 4, 2, 2, 1, 0, 0, 1)
        const back = gpu!.readbackTexture(dst)!
        // 4×2 = 8 pixels, all should be red with full alpha.
        for (let y = 0; y < 2; y++) {
            for (let x = 0; x < 4; x++) {
                const i = (y * 4 + x) * 4
                expect(back.data[i + 0]).toBeGreaterThan(200) // red
                expect(back.data[i + 3]).toBeGreaterThan(200) // alpha
            }
        }
        gpu!.releaseTexture(src)
        gpu!.releaseTexture(dst)
    })

    test("per-axis scale: scaleX=1, scaleY=2 stretches src vertically", () => {
        // Mirror of the above — vertical stretch only. dst 2×4.
        const src = gpu!.createBlankTexture(2, 2, 0, 1, 0, 1)
        const dst = gpu!.createBlankTexture(2, 4, 0, 0, 0, 0)
        gpu!.blitTextureAffine(dst, src, 0, 0, 2, 4, 1, 2, 0, 0, 1)
        const back = gpu!.readbackTexture(dst)!
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 2; x++) {
                const i = (y * 2 + x) * 4
                expect(back.data[i + 1]).toBeGreaterThan(200) // green
                expect(back.data[i + 3]).toBeGreaterThan(200) // alpha
            }
        }
        gpu!.releaseTexture(src)
        gpu!.releaseTexture(dst)
    })

    test("per-axis scale preserves quadrants under non-uniform stretch", () => {
        // Distinguish the four quadrants of a 2×2 src and verify they map
        // to the right halves of a non-uniformly-scaled dst rect. Tests
        // that the inverse-sample math correctly handles scaleX != scaleY.
        const src = gpu!.createBlankTexture(2, 2, 0, 0, 0, 0)
        const tl = gpu!.createBlankTexture(1, 1, 1, 0, 0, 1)  // red
        const tr = gpu!.createBlankTexture(1, 1, 0, 1, 0, 1)  // green
        const bl = gpu!.createBlankTexture(1, 1, 0, 0, 1, 1)  // blue
        const br = gpu!.createBlankTexture(1, 1, 1, 1, 1, 1)  // white
        gpu!.blitTexture(src, tl, 0, 0, 0, 0, 1, 1, 0, 1)
        gpu!.blitTexture(src, tr, 1, 0, 0, 0, 1, 1, 0, 1)
        gpu!.blitTexture(src, bl, 0, 1, 0, 0, 1, 1, 0, 1)
        gpu!.blitTexture(src, br, 1, 1, 0, 0, 1, 1, 0, 1)

        // dst 4×2: scaleX=2 doubles width, scaleY=1 keeps height.
        // Expected layout (linear-filter softens edges, but the
        // representative pixels at the centre of each quadrant should
        // dominate the right channel):
        //   [0,0]  [1,0]  [2,0]  [3,0]   ← red red green green
        //   [0,1]  [1,1]  [2,1]  [3,1]   ← blue blue white white
        const dst = gpu!.createBlankTexture(4, 2, 0, 0, 0, 0)
        gpu!.blitTextureAffine(dst, src, 0, 0, 4, 2, 2, 1, 0, 0, 1)
        const back = gpu!.readbackTexture(dst)!
        const get = (x: number, y: number, c: number) => back.data[(y * 4 + x) * 4 + c]

        // Top row LEFT half: red dominant
        expect(get(0, 0, 0)).toBeGreaterThan(get(0, 0, 1))  // r > g
        expect(get(0, 0, 0)).toBeGreaterThan(get(0, 0, 2))  // r > b
        // Top row RIGHT half: green dominant
        expect(get(3, 0, 1)).toBeGreaterThan(get(3, 0, 0))  // g > r
        // Bottom row LEFT half: blue dominant
        expect(get(0, 1, 2)).toBeGreaterThan(get(0, 1, 0))  // b > r
        // Bottom row RIGHT half: white-ish (high in r, g, b)
        expect(get(3, 1, 0)).toBeGreaterThan(150)
        expect(get(3, 1, 1)).toBeGreaterThan(150)
        expect(get(3, 1, 2)).toBeGreaterThan(150)

        gpu!.releaseTexture(src)
        gpu!.releaseTexture(dst)
        gpu!.releaseTexture(tl)
        gpu!.releaseTexture(tr)
        gpu!.releaseTexture(bl)
        gpu!.releaseTexture(br)
    })
})
