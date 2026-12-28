// Per-layer display-override compositor — native Canvas (#388, live filter
// Option B). `canvas.setLayerDisplayTexture(layerId, texId | "")` makes the
// native composite blend `texId` in place of a layer's raw texture, so the
// composite is filter-correct without the JS-side composeLayers + setTextureId
// push. Pinned invariants:
//   1. An override blends into the composite (not the raw layer pixels).
//   2. The override disqualifies the single-visible-layer fast path, so the
//      composite is a STABLE allocated id (not the override id, not the layer
//      id) — the live filter can swap the override id per frame and the
//      displayed composite id stays fixed (the Option-B win).
//   3. Updating the override to a new id refreshes the composite IN PLACE
//      (same composite id, new pixels).
//   4. Clearing ("") reverts to the raw layer texture.
//   5. An override on a lower layer shows through a transparent upper layer.

import { describe, test, expect } from "./framework"

const W = 8
const H = 8

function fillLayer(handle: { layerTextureId: (id: string) => string }, layerId: string, r: number, g: number, b: number, a: number) {
    const tex = handle.layerTextureId(layerId)
    if (!tex) return
    const filled = magerie.gpu!.createBlankTexture(W, H, r / 255, g / 255, b / 255, a / 255)
    magerie.gpu!.blitTexture(tex, filled, 0, 0, 0, 0, W, H, 0, 1.0)
    magerie.gpu!.releaseTexture(filled)
}

function makeTex(r: number, g: number, b: number, a: number): string {
    return magerie.gpu!.createBlankTexture(W, H, r / 255, g / 255, b / 255, a / 255)
}

function readPixel(textureId: string, x: number, y: number): { r: number; g: number; b: number; a: number } {
    const tex = magerie.gpu!.readbackTexture(textureId)!
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

describe("magerie.canvas — per-layer display override (#388)", () => {
    test("single-layer override: composite blends the override into a stable id, not the raw layer", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        fillLayer(handle, L1, 255, 0, 0, 255) // raw layer = red
        const override = makeTex(0, 255, 255, 255) // cyan
        try {
            handle.setLayerDisplayTexture(L1, override)
            const composite = handle.compositeTextureId()
            // The override disqualifies the single-layer fast path: the composite
            // is a freshly allocated stable texture, NOT the raw layer id and NOT
            // the override id verbatim.
            expect(composite).not.toBe(handle.layerTextureId(L1))
            expect(composite).not.toBe(override)
            expect(composite).not.toBe("")
            const px = readPixel(composite, 4, 4)
            // Composite shows the override (cyan), not the raw red layer.
            expect(px.r).toBeLessThan(60)
            expect(px.g).toBeGreaterThan(200)
            expect(px.b).toBeGreaterThan(200)
        } finally {
            handle.setLayerDisplayTexture(L1, "")
            magerie.gpu!.releaseTexture(override)
            handle.release()
        }
    })

    test("updating the override refreshes the composite in place (id stable, pixels change)", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        fillLayer(handle, L1, 255, 0, 0, 255)
        const cyan = makeTex(0, 255, 255, 255)
        const magenta = makeTex(255, 0, 255, 255)
        try {
            handle.setLayerDisplayTexture(L1, cyan)
            const idA = handle.compositeTextureId()
            expect(readPixel(idA, 4, 4).g).toBeGreaterThan(200) // cyan

            // Swap the override to a different texture id — mimics a fresh
            // runFilterGraph frame. The displayed composite id must NOT change
            // (in-place refresh), but the pixels must reflect the new override.
            handle.setLayerDisplayTexture(L1, magenta)
            const idB = handle.compositeTextureId()
            expect(idB).toBe(idA)
            const px = readPixel(idB, 4, 4)
            expect(px.r).toBeGreaterThan(200)
            expect(px.g).toBeLessThan(60)
            expect(px.b).toBeGreaterThan(200) // magenta
        } finally {
            handle.setLayerDisplayTexture(L1, "")
            magerie.gpu!.releaseTexture(cyan)
            magerie.gpu!.releaseTexture(magenta)
            handle.release()
        }
    })

    test("clearing the override reverts the composite to the raw layer", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        fillLayer(handle, L1, 255, 0, 0, 255)
        const override = makeTex(0, 255, 255, 255)
        try {
            handle.setLayerDisplayTexture(L1, override)
            expect(readPixel(handle.compositeTextureId(), 4, 4).g).toBeGreaterThan(200) // cyan

            handle.setLayerDisplayTexture(L1, "")
            const composite = handle.compositeTextureId()
            // No override + single visible full-opacity layer → fast path returns
            // the raw layer id directly.
            expect(composite).toBe(handle.layerTextureId(L1))
            const px = readPixel(composite, 4, 4)
            expect(px.r).toBe(255)
            expect(px.g).toBe(0)
        } finally {
            magerie.gpu!.releaseTexture(override)
            handle.release()
        }
    })

    test("override on a lower layer shows through a transparent upper layer", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer({ name: "bottom" })
        handle.addLayer({ name: "top" }) // transparent top
        fillLayer(handle, L1, 255, 0, 0, 255) // raw bottom = red
        const override = makeTex(0, 255, 255, 255) // cyan
        try {
            handle.setLayerDisplayTexture(L1, override)
            const px = readPixel(handle.compositeTextureId(), 4, 4)
            // Transparent top over the cyan-override bottom → cyan shows through.
            expect(px.r).toBeLessThan(60)
            expect(px.g).toBeGreaterThan(200)
            expect(px.b).toBeGreaterThan(200)
        } finally {
            handle.setLayerDisplayTexture(L1, "")
            magerie.gpu!.releaseTexture(override)
            handle.release()
        }
    })
})
