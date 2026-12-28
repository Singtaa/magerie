// Clone stamp (retouch milestone 1, #335). A clone-mode stroke samples the
// pre-stroke snapshot at a FIXED offset and stamps it over the destination,
// reading the frozen snapshot (not the live stroke layer) so it can't feed
// back. Here: paint a red source patch on a blue canvas, clone it to an empty
// area, and assert the destination took the source color while the source and
// the untouched canvas stay intact.

import { describe, test, expect } from "./framework"

const W = 16
const H = 16

function readPixel(textureId: string, x: number, y: number) {
    const tex = magerie.gpu!.readbackTexture(textureId)!
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

// Blit a solid color into a sub-region of a layer texture.
function fillRegion(tex: string, x: number, y: number, w: number, h: number,
                    r: number, g: number, b: number, a: number) {
    const patch = magerie.gpu!.createBlankTexture(w, h, r / 255, g / 255, b / 255, a / 255)
    magerie.gpu!.blitTexture(tex, patch, x, y, 0, 0, w, h, 0, 1.0)
    magerie.gpu!.releaseTexture(patch)
}

describe("magerie.canvas — clone stamp", () => {
    test("clone samples a fixed offset from the pre-stroke snapshot", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L = handle.addLayer()
        const tex = handle.layerTextureId(L)

        // Opaque blue everywhere, with a red source patch at (2,2)-(6,6).
        fillRegion(tex, 0, 0, W, H, 0, 0, 255, 255)
        fillRegion(tex, 2, 2, 4, 4, 255, 0, 0, 255)
        handle.markCompositeDirty()

        // Clone red from source center (4,4) to dest center (10,10). The kernel
        // samples srcPos = pos - cloneOffset, so offset = dest - source = (6,6).
        const begun = handle.beginStroke(L, {
            size: 6, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
            blendMode: "clone", cloneOffsetX: 6, cloneOffsetY: 6,
            color: { r: 0, g: 0, b: 0, a: 1 },
        })
        expect(begun).toBe(true)
        handle.dab(10, 10, 3, 1, 0)
        const result = handle.commitStroke()
        expect(result).not.toBe(null)

        // Destination picked up the cloned red (was blue).
        const dest = readPixel(tex, 10, 10)
        expect(dest.r).toBeGreaterThan(200)
        expect(dest.b).toBeLessThan(60)

        // Source patch is untouched (clone reads it but never writes it).
        const src = readPixel(tex, 4, 4)
        expect(src.r).toBeGreaterThan(200)

        // A pixel far from the dab keeps the blue base.
        const far = readPixel(tex, 0, 0)
        expect(far.b).toBeGreaterThan(200)
        expect(far.r).toBeLessThan(60)

        handle.release()
    })
})
