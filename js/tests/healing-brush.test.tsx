// Healing brush Tier A (#338). A heal stroke is a tone-matched clone: it keeps
// the source's high-frequency detail but takes the destination's low-frequency
// tone (healed = sharp(src) - blur(src) + blur(dest)). Here a flat BRIGHT source
// patch healed onto a DARK area comes out DARK (the destination tone), where a
// plain clone would have stamped it bright.

import { describe, test, expect } from "./framework"

const W = 40
const H = 40

function readPixel(textureId: string, x: number, y: number) {
    const tex = magerie.gpu!.readbackTexture(textureId)!
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

function fillRegion(tex: string, x: number, y: number, w: number, h: number,
                    r: number, g: number, b: number, a: number) {
    const patch = magerie.gpu!.createBlankTexture(w, h, r / 255, g / 255, b / 255, a / 255)
    magerie.gpu!.blitTexture(tex, patch, x, y, 0, 0, w, h, 0, 1.0)
    magerie.gpu!.releaseTexture(patch)
}

describe("magerie.canvas — healing brush (Tier A)", () => {
    test("heal takes the destination's low-frequency tone, not the source's", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L = handle.addLayer()
        const tex = handle.layerTextureId(L)

        // Dark everywhere, with a large BRIGHT flat source patch at (2,2)-(20,20).
        fillRegion(tex, 0, 0, W, H, 40, 40, 40, 255)
        fillRegion(tex, 2, 2, 18, 18, 210, 210, 210, 255)
        handle.markCompositeDirty()

        // Heal from the bright patch center (11,11) to a dark dest center (30,30).
        // The kernel samples srcPos = pos - cloneOffset, so offset = dest - src = (19,19).
        const begun = handle.beginStroke(L, {
            size: 10, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
            blendMode: "heal", cloneOffsetX: 19, cloneOffsetY: 19,
            color: { r: 0, g: 0, b: 0, a: 1 },
        })
        expect(begun).toBe(true)
        handle.dab(30, 30, 4, 1, 0)
        const result = handle.commitStroke()
        expect(result).not.toBe(null)

        // Tone-matched: the healed dest took the DARK destination tone, not the
        // bright source (a plain clone would have stamped ~210 here).
        const dest = readPixel(tex, 30, 30)
        expect(dest.r).toBeLessThan(110)

        // Source patch and a far dark pixel are unchanged.
        expect(readPixel(tex, 11, 11).r).toBeGreaterThan(180)
        expect(readPixel(tex, 0, 0).r).toBeLessThan(80)

        handle.release()
    })
})
