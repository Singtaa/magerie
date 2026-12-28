// Pixel-parity guard for the region-clipped multi-layer composite path
// (#215). Canvas::Dab refreshes only the dab footprint into the
// cached composite texture during a live stroke; pixels outside the
// footprint must still reflect the correct multi-layer blend of the
// underlying layer stack. This test pins that contract so the region-
// clip optimization can't silently regress to "blank outside dab".
//
// The test is platform-agnostic: it works against today's full-canvas
// RefreshMultiLayerComposite AND against the region-clipped variant.
// Same observable bytes, less GPU work — that's the deal.
//
// Strategy:
//   1. 32×32 canvas with 3 visible layers, each filled with a
//      distinguishable solid color so the composite at any pixel
//      tells us exactly which layers contributed.
//   2. Force CompositeTextureId() once before the stroke so the
//      multi-layer cache is allocated and fresh (the region-clipped
//      Dab path inherits this baseline outside dab footprints).
//   3. Begin a stroke and stamp dabs only in the LEFT half of the
//      canvas. After commit, sample:
//        • a pixel inside a dab → painted blend
//        • a pixel between dabs (still in stroke bbox)  → painted or layer
//        • a pixel in the RIGHT half (outside all dabs) → layer composite
//      The last check is the key invariant: stale-outside-region bugs
//      surface here as transparent or pre-stroke pixels.

import { describe, test, expect } from "./framework"

const W = 32
const H = 32

function fillLayer(handle: { layerTextureId: (id: string) => string }, layerId: string, r: number, g: number, b: number, a: number) {
    const tex = handle.layerTextureId(layerId)
    if (!tex) return
    const filled = magerie.gpu!.createBlankTexture(W, H, r / 255, g / 255, b / 255, a / 255)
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

describe("magerie.canvas — multi-layer composite during stroke (region-clip parity)", () => {
    test("pixels outside dab footprints retain the pre-stroke layer composite", () => {
        const handle = magerie.canvas!.create(W, H)!
        // Bottom-up: opaque red, opaque green at 0.5 opacity (so it
        // blends visibly with red below), opaque blue at 0.25 opacity
        // (so the top doesn't fully mask the lower layers).
        const L1 = handle.addLayer({ name: "red" })
        const L2 = handle.addLayer({ name: "green-50" })
        const L3 = handle.addLayer({ name: "blue-25" })
        fillLayer(handle, L1, 255, 0, 0, 255)
        fillLayer(handle, L2, 0, 255, 0, 255)
        fillLayer(handle, L3, 0, 0, 255, 255)
        handle.setLayerProps(L2, { name: "green-50", visible: true, opacity: 0.5, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        handle.setLayerProps(L3, { name: "blue-25", visible: true, opacity: 0.25, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        handle.setActiveLayer(L3)

        // Prime the multi-layer composite cache. CompositeTextureId()
        // recomputes on each call, so this snapshots "what the right
        // half should look like for the duration of the test".
        const baselineComposite = handle.compositeTextureId()
        const expectedRight = readPixel(baselineComposite, 26, 16)  // far-right column

        // Sanity: composite is non-trivial (multi-layer blend produced
        // non-zero contributions from each layer).
        expect(expectedRight.a).toBeGreaterThan(0)

        // Begin a stroke on the top layer with a distinguishable
        // bright-yellow brush. Stamp three dabs only in the LEFT
        // half so the right half stays untouched.
        const beginOk = handle.beginStroke(L3, {
            r: 1.0, g: 1.0, b: 0.0, a: 1.0,
            opacity: 1.0,
            hardness: 1.0,
            blendMode: "normal",
        })
        expect(beginOk).toBe(true)

        handle.dab(4, 16, 3, 1.0, 0)
        handle.dab(8, 16, 3, 1.0, 0)
        handle.dab(12, 16, 3, 1.0, 0)

        // Read the cached composite WHILE the stroke is in progress.
        // This exercises the in-Dab refresh path (today's
        // RefreshMultiLayerComposite; after #215 the region-clipped
        // variant). The composite id is stable across Dab calls — we
        // can read the same handle.
        const liveComposite = handle.compositeTextureId()

        // The far-right column was never inside any dab footprint.
        // Today's full-canvas refresh and the region-clipped refresh
        // must BOTH leave these bytes identical to the pre-stroke
        // baseline. Stale-outside-region bugs surface here.
        const liveRight = readPixel(liveComposite, 26, 16)
        expect(liveRight.r).toBe(expectedRight.r)
        expect(liveRight.g).toBe(expectedRight.g)
        expect(liveRight.b).toBe(expectedRight.b)
        expect(liveRight.a).toBe(expectedRight.a)

        // A pixel near the top edge of the canvas is also outside the
        // stroke bbox (dabs were on row 16, radius 3).
        const expectedTop = readPixel(baselineComposite, 16, 2)
        const liveTop = readPixel(liveComposite, 16, 2)
        expect(liveTop.r).toBe(expectedTop.r)
        expect(liveTop.g).toBe(expectedTop.g)
        expect(liveTop.b).toBe(expectedTop.b)
        expect(liveTop.a).toBe(expectedTop.a)

        // Inside a dab footprint, the composite must show the painted
        // contribution — exact value depends on stroke-layer blend
        // math, but it must differ from the original layer composite.
        const liveInside = readPixel(liveComposite, 8, 16)
        const differsR = liveInside.r !== expectedRight.r
        const differsG = liveInside.g !== expectedRight.g
        const differsB = liveInside.b !== expectedRight.b
        expect(differsR || differsG || differsB).toBe(true)

        handle.commitStroke()
        handle.release()
    })

    test("multi-dab strokes leave gaps untouched in the cached composite", () => {
        // Same canvas setup as above but the gap test is the explicit
        // failure mode: dab 1 at x=4, dab 2 at x=24 (radius 2 each)
        // leaves x=14 firmly outside both footprints. The region-clipped
        // refresh must NOT zero or corrupt that gap pixel.
        const handle = magerie.canvas!.create(W, H)!
        const L1 = handle.addLayer({ name: "red" })
        const L2 = handle.addLayer({ name: "green-50" })
        fillLayer(handle, L1, 255, 0, 0, 255)
        fillLayer(handle, L2, 0, 255, 0, 255)
        handle.setLayerProps(L2, { name: "green-50", visible: true, opacity: 0.5, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
        handle.setActiveLayer(L2)

        const baseline = handle.compositeTextureId()
        const expectedGap = readPixel(baseline, 14, 16)
        expect(expectedGap.a).toBeGreaterThan(0)

        handle.beginStroke(L2, {
            r: 1.0, g: 1.0, b: 0.0, a: 1.0,
            opacity: 1.0,
            hardness: 1.0,
            blendMode: "normal",
        })
        handle.dab(4, 16, 2, 1.0, 0)
        handle.dab(24, 16, 2, 1.0, 0)

        const live = handle.compositeTextureId()
        const liveGap = readPixel(live, 14, 16)
        expect(liveGap.r).toBe(expectedGap.r)
        expect(liveGap.g).toBe(expectedGap.g)
        expect(liveGap.b).toBe(expectedGap.b)
        expect(liveGap.a).toBe(expectedGap.a)

        handle.commitStroke()
        handle.release()
    })
})
