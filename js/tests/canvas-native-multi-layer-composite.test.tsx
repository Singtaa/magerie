// Native Canvas.CompositeTextureId returns a real bottom-up composite
// of all visible layers (not just the topmost). Surface for #137 Phase
// 4 display overlay: a layered Image node painted on a new top layer
// shouldn't erase the lower layers from the visible composite.

import { describe, test, expect } from "./framework"

const W = 8
const H = 8

// `r,g,b,a` are 0-255 ints (mirrors `readPixel`'s units); converted to
// the 0-1 floats that `createBlankTexture` expects.
function fillLayer(handle: { layerTextureId: (id: string) => string }, layerId: string, r: number, g: number, b: number, a: number) {
    const tex = handle.layerTextureId(layerId)
    if (!tex) return
    const filled = magerie.gpu!.createBlankTexture(W, H, r / 255, g / 255, b / 255, a / 255)
    // Blit with blendMode=0 (Normal) + opacity=1.0 over the layer's
    // previous content. For a transparent base this is equivalent to
    // a copy; for a non-transparent base it's still a clean replace
    // because Normal blend with top.a=1 zeros the base.rgb contribution.
    magerie.gpu!.blitTexture(tex, filled, 0, 0, 0, 0, W, H, 0, 1.0)
    magerie.gpu!.releaseTexture(filled)
}

function readPixel(textureId: string, x: number, y: number): { r: number; g: number; b: number; a: number } {
    const tex = magerie.gpu!.readbackTexture(textureId)!
    const idx = (y * tex.width + x) * 4
    return {
        r: tex.data[idx],
        g: tex.data[idx + 1],
        b: tex.data[idx + 2],
        a: tex.data[idx + 3],
    }
}

describe("magerie.canvas — multi-layer composite", () => {
    test("single visible layer at full opacity returns the layer texture directly", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        fillLayer(handle, L1, 255, 0, 0, 255)
        const composite = handle.compositeTextureId()
        // Trivial-case optimization: returns the layer id verbatim.
        expect(composite).toBe(handle.layerTextureId(L1))
        const px = readPixel(composite, 4, 4)
        expect(px.r).toBe(255)
        expect(px.g).toBe(0)
        handle.release()
    })

    test("two opaque layers — top covers bottom (composite mirrors topmost)", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer({ name: "bottom" })
        const L2 = handle.addLayer({ name: "top" })
        fillLayer(handle, L1, 255, 0, 0, 255)
        fillLayer(handle, L2, 0, 255, 0, 255)
        const composite = handle.compositeTextureId()
        const px = readPixel(composite, 4, 4)
        // Top is fully opaque green over fully opaque red → composite = green.
        expect(px.r).toBe(0)
        expect(px.g).toBe(255)
        expect(px.b).toBe(0)
        handle.release()
    })

    test("transparent top layer reveals bottom layer (the user's missing-content bug)", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer({ name: "bottom" })
        const L2 = handle.addLayer({ name: "top" })
        fillLayer(handle, L1, 0, 0, 255, 255) // opaque blue
        // L2 left transparent (default state from AddLayer).
        const composite = handle.compositeTextureId()
        const px = readPixel(composite, 4, 4)
        // BEFORE the fix: compositeTextureId returned layers.back() (L2 =
        // transparent) so the user saw blank pixels here when they added
        // a new layer and the active layer rotated to the new top.
        // AFTER the fix: bottom layer shows through the transparent top.
        expect(px.r).toBe(0)
        expect(px.g).toBe(0)
        expect(px.b).toBe(255)
        expect(px.a).toBeGreaterThan(250)
        handle.release()
    })

    test("hidden top layer doesn't contribute to composite", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        const L2 = handle.addLayer()
        fillLayer(handle, L1, 255, 0, 0, 255)
        fillLayer(handle, L2, 0, 255, 0, 255)
        handle.setLayerProps(L2, { name: "", visible: false, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        const composite = handle.compositeTextureId()
        const px = readPixel(composite, 4, 4)
        // L2 is hidden — composite shows L1 only (red).
        expect(px.r).toBe(255)
        expect(px.g).toBe(0)
        expect(px.b).toBe(0)
        handle.release()
    })

    test("half-opacity top layer over opaque bottom blends through", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        const L2 = handle.addLayer()
        fillLayer(handle, L1, 0, 0, 0, 255) // opaque black
        fillLayer(handle, L2, 255, 255, 255, 255) // opaque white
        handle.setLayerProps(L2, { name: "", visible: true, opacity: 0.5, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        const composite = handle.compositeTextureId()
        const px = readPixel(composite, 4, 4)
        // White @ 0.5 over black @ 1.0 → mid-gray (~128).
        expect(px.r).toBeGreaterThan(110)
        expect(px.r).toBeLessThan(145)
        handle.release()
    })

    test("composite reuses its texture across calls (id stable)", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        const L2 = handle.addLayer()
        fillLayer(handle, L1, 200, 0, 0, 255)
        fillLayer(handle, L2, 0, 200, 0, 200) // partial alpha → non-trivial composite path
        const a = handle.compositeTextureId()
        const b = handle.compositeTextureId()
        // Same allocated composite texture id across calls (in-place recompose).
        expect(a).toBe(b)
        expect(a).not.toBe("")
        handle.release()
    })

    test("composite reflects paints on lower layer after recompose", () => {
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        const L2 = handle.addLayer()
        fillLayer(handle, L1, 50, 50, 50, 255)
        fillLayer(handle, L2, 0, 0, 0, 0) // transparent
        const compositeBefore = handle.compositeTextureId()
        const pxBefore = readPixel(compositeBefore, 4, 4)
        // Now repaint L1 to a different color. fillLayer is a raw GPU
        // write that bypasses Canvas methods, so post-#217 the caller
        // must mark the composite cache stale; otherwise the next read
        // short-circuits and returns the cached pre-repaint pixels.
        fillLayer(handle, L1, 200, 100, 30, 255)
        handle.markCompositeDirty()
        const compositeAfter = handle.compositeTextureId()
        const pxAfter = readPixel(compositeAfter, 4, 4)
        expect(pxBefore.r).toBe(50)
        expect(pxAfter.r).toBe(200)
        handle.release()
    })

    test("multi-layer composite stays live during a stroke — user's 'mousedown shows 1 dab, move shows nothing, mouseup shows full stroke' bug", () => {
        // Reproduce the user's setup: one Image node, paint on the bottom
        // layer, then add a top transparent layer, then paint on the top
        // layer. The composite texture is what ImageNode's overlay binds
        // to; the bug was that `Dab` only updated the layer texture in
        // place, not the cached composite, so the live preview stalled
        // until the next compositeTextureId() call (which only happened
        // on a playback tick — suspended during paint).
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer()
        const L2 = handle.addLayer() // top — transparent
        fillLayer(handle, L1, 0, 0, 50, 255) // dark blue bottom

        // Force allocation of the multi-layer composite. With L1 opaque
        // + L2 transparent both visible, this is a non-trivial case so
        // a composite texture is allocated and reused across calls.
        const compositeId = handle.compositeTextureId()
        const baseline = readPixel(compositeId, 4, 4)
        expect(baseline.b).toBeGreaterThan(40)

        // Set L2 active and begin a stroke painting opaque red dabs.
        // Each dab() call should refresh the composite so a reader of
        // the composite texture id sees the in-progress strokes mid-
        // stroke (no commit yet).
        handle.setActiveLayer(L2)
        const begun = handle.beginStroke(L2, {
            size: 8,
            opacity: 1.0,
            flow: 1.0,
            spacing: 0.1,
            hardness: 1.0,
            blendMode: "normal",
            renderingMode: "lightGlaze",
            color: { r: 1.0, g: 0.0, b: 0.0, a: 1.0 },
        })
        expect(begun).toBe(true)

        handle.dab(4, 4, 4, 1.0, 0)

        // BEFORE the fix the composite texture content was unchanged —
        // only the L2 layer texture had the live preview. The composite
        // stayed pinned to the pre-stroke state (just L1 blue).
        // AFTER the fix RefreshMultiLayerComposite runs from Dab so the
        // composite picks up the L2 stroke in real time.
        const midStroke = readPixel(compositeId, 4, 4)
        expect(midStroke.r).toBeGreaterThan(120) // visible red on top
        expect(midStroke.b).toBeLessThan(midStroke.r) // not just blue anymore

        handle.commitStroke()
        const postCommit = readPixel(compositeId, 4, 4)
        // After commit the composite should still show the stroke.
        expect(postCommit.r).toBeGreaterThan(120)

        handle.release()
    })
})
