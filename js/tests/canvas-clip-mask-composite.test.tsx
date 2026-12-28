// Native Canvas composite honors clip masks (#388 step 1).
//
// Before this, the native Canvas composite paths (CompositeTextureId +
// RefreshMultiLayerComposite) dropped clip-mask semantics — only the JS pipeline
// composeLayerRange honored them. Since a plain painted multi-layer node shows
// the native composite at rest (shouldUsePipelineOutput is false for it), a
// clip-masked layer was silently un-clipped. Both native composite paths now go
// through a shared clip-mask-aware builder (BuildCompositeInputs) that mirrors
// composeLayerRange's clipBaseIdx resolution, so a clip layer is masked to the
// layer below — and to its DISPLAY-OVERRIDE alpha when the base carries one
// (#388), which is what a filtered base layer should clip to.

import { describe, test, expect } from "./framework"

const W = 8
const H = 8

function makeTex(w: number, h: number, r: number, g: number, b: number, a: number): string {
    return magerie.gpu!.createBlankTexture(w, h, r / 255, g / 255, b / 255, a / 255)
}

// Fill the left half of a layer opaque, leaving the right half transparent.
function fillLeftHalf(canvas: { layerTextureId: (id: string) => string; markCompositeDirty: () => void }, nativeId: string, r: number, g: number, b: number) {
    const tex = canvas.layerTextureId(nativeId)
    const left = makeTex(W / 2, H, r, g, b, 255)
    magerie.gpu!.blitTexture(tex, left, 0, 0, 0, 0, W / 2, H, 0, 1.0)
    magerie.gpu!.releaseTexture(left)
    canvas.markCompositeDirty()
}

function fillFull(canvas: { layerTextureId: (id: string) => string; markCompositeDirty: () => void }, nativeId: string, r: number, g: number, b: number) {
    const tex = canvas.layerTextureId(nativeId)
    const f = makeTex(W, H, r, g, b, 255)
    magerie.gpu!.blitTexture(tex, f, 0, 0, 0, 0, W, H, 0, 1.0)
    magerie.gpu!.releaseTexture(f)
    canvas.markCompositeDirty()
}

function readPixel(textureId: string, x: number, y: number): { r: number; g: number; b: number; a: number } {
    const t = magerie.gpu!.readbackTexture(textureId)!
    const i = (y * t.width + x) * 4
    return { r: t.data[i], g: t.data[i + 1], b: t.data[i + 2], a: t.data[i + 3] }
}

const baseProps = { name: "", visible: true, opacity: 1, blendMode: "normal" as const, locked: false, alphaLock: false }

describe("magerie.canvas — clip-mask composite parity (#388 step 1)", () => {
    test("clip-mask top layer is clipped to the base layer's alpha at rest", () => {
        const canvas = magerie.canvas!.create(W, H)!
        const L1 = canvas.addLayer({ ...baseProps, name: "base", clippingMask: false })
        const L2 = canvas.addLayer({ ...baseProps, name: "clip", clippingMask: true })
        fillLeftHalf(canvas, L1, 0, 0, 255) // base: left half opaque blue, right transparent
        fillFull(canvas, L2, 255, 0, 0)     // clip layer: opaque red everywhere
        try {
            const composite = canvas.compositeTextureId()
            const left = readPixel(composite, 1, 4)
            const right = readPixel(composite, 6, 4)
            // Left: base is opaque → the red clip layer shows (red over blue = red).
            expect(left.r).toBeGreaterThan(200)
            // Right: base is transparent → the clip layer is masked out → transparent.
            // Without clip support the red would bleed across the whole canvas.
            if (right.a > 40) {
                throw new Error(`clip mask not honored: right pixel rgba=(${right.r},${right.g},${right.b},${right.a}), expected transparent`)
            }
            expect(right.a).toBeLessThan(40)
        } finally {
            canvas.release()
        }
    })

    test("clip-mask clips to the base layer's DISPLAY-OVERRIDE alpha (#388 interaction)", () => {
        const canvas = magerie.canvas!.create(W, H)!
        const L1 = canvas.addLayer({ ...baseProps, name: "base", clippingMask: false })
        const L2 = canvas.addLayer({ ...baseProps, name: "clip", clippingMask: true })
        // L1 raw is fully TRANSPARENT; its override is left-half opaque. The clip
        // must mask L2 to the OVERRIDE's alpha (what a filtered base displays),
        // not the raw (all-transparent) layer.
        fillFull(canvas, L2, 255, 0, 0) // clip layer: opaque red everywhere
        const override = makeTex(W, H, 1, 1, 1, 0) // start transparent
        const leftWhite = makeTex(W / 2, H, 255, 255, 255, 255)
        magerie.gpu!.blitTexture(override, leftWhite, 0, 0, 0, 0, W / 2, H, 0, 1.0)
        magerie.gpu!.releaseTexture(leftWhite)
        try {
            canvas.setLayerDisplayTexture(L1, override)
            const composite = canvas.compositeTextureId()
            const left = readPixel(composite, 1, 4)
            const right = readPixel(composite, 6, 4)
            // Left: override opaque → clip shows red. If the clip used the RAW
            // (transparent) base instead, left would be masked out too.
            expect(left.r).toBeGreaterThan(200)
            // Right: override transparent → clip masked out → transparent.
            if (right.a > 40) {
                throw new Error(`clip did not use the base override: right rgba=(${right.r},${right.g},${right.b},${right.a})`)
            }
            expect(right.a).toBeLessThan(40)
        } finally {
            canvas.setLayerDisplayTexture(L1, "")
            magerie.gpu!.releaseTexture(override)
            canvas.release()
        }
    })
})
