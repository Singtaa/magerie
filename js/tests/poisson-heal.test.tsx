// Poisson seamless healing Tier B (#340). A heal stroke with healSeamless:true
// runs a gradient-domain (Poisson) blend at commit: the source's STRUCTURE
// (gradients) is transferred while the region boundary matches the destination.
// Here the source is a dark/bright STEP and the destination is flat; after a
// seamless heal the healed region keeps the step's left-dark/right-bright
// orientation (gradients transferred), blended into the flat destination.

import { describe, test, expect } from "./framework"

const W = 48
const H = 48

function readPixel(textureId: string, x: number, y: number) {
    const tex = magerie.gpu!.readbackTexture(textureId)!
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

function fillRegion(tex: string, x: number, y: number, w: number, h: number, v: number) {
    const patch = magerie.gpu!.createBlankTexture(w, h, v / 255, v / 255, v / 255, 1)
    magerie.gpu!.blitTexture(tex, patch, x, y, 0, 0, w, h, 0, 1.0)
    magerie.gpu!.releaseTexture(patch)
}

describe("magerie.canvas — Poisson seamless healing (Tier B)", () => {
    test("seamless heal transfers source structure into a flat destination", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L = handle.addLayer()
        const tex = handle.layerTextureId(L)

        // Flat mid-gray everywhere (the destination).
        fillRegion(tex, 0, 0, W, H, 128)
        // A STEP feature in the source area: left half dark, right half bright,
        // covering (4,4)-(20,20). The heal samples here via the clone offset.
        fillRegion(tex, 4, 4, 8, 16, 60)    // x in [4,12): dark
        fillRegion(tex, 12, 4, 8, 16, 200)  // x in [12,20): bright
        handle.markCompositeDirty()

        // Heal at dest center (32,32) sampling the step area. offset = dest - src
        // = (32,32) - (12,12) = (20,20), so the step edge lands at dest x=32.
        const begun = handle.beginStroke(L, {
            size: 16, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
            blendMode: "heal", cloneOffsetX: 20, cloneOffsetY: 20, healSeamless: true,
            color: { r: 0, g: 0, b: 0, a: 1 },
        })
        expect(begun).toBe(true)
        handle.dab(32, 32, 8, 1, 0)
        const result = handle.commitStroke()
        expect(result).not.toBe(null)

        // Structure transferred: the left-interior of the healed region is darker
        // than the right-interior (the source step's gradient direction).
        const left = readPixel(tex, 28, 32).r
        const right = readPixel(tex, 36, 32).r
        expect(left).toBeLessThan(right)
        expect(right - left).toBeGreaterThan(3)

        // Untouched area far from the stroke keeps the flat destination tone.
        const far = readPixel(tex, 2, 44).r
        expect(far).toBeGreaterThan(110)
        expect(far).toBeLessThan(146)

        handle.release()
    })
})
