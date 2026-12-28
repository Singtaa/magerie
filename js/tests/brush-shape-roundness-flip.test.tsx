// Shape category: Roundness + Flip X/Y kernel verification (Phase 3).
//
// roundness squashes the dab's minor axis into an ellipse; flipX/flipY
// mirror the sampled shape. Both ride CanvasStrokeOpts -> StrokeOpts as
// per-stroke constants and are honored by the textured-stamp kernel
// (csBrushStampTextured / brushStampTextured MSL).
//
// The kernel computes, after rotating the canvas delta into shape-local
// space (`rotated`):
//     shaped = (rotated.x, rotated.y / max(roundness, 0.001))
//     if flipX: shaped.x = -shaped.x
//     if flipY: shaped.y = -shaped.y
// and uses `shaped` for BOTH the UV lookup and the footprint AA distance
// `length(shaped)`. roundness=1 + no flip collapses `shaped` to `rotated`,
// so a round dab is byte-identical to the pre-Phase-3 behavior.
//
// These assertions are geometric and asset-free: a SOLID-white shape makes
// shapeAlpha=1 everywhere, so the painted footprint IS the elliptical AA
// disc — roundness 0.5 paints a region ~2x wider than tall. A HALF-white
// shape is asymmetric, so flipX/flipY visibly move the painted mass to the
// opposite side of the dab.

import { describeIf, test, expect } from "./framework"

const HAS_NATIVE_GPU = typeof magerie !== "undefined" && !!magerie.gpu
    && typeof magerie.gpu.brushStampTextured === "function"
    && typeof magerie.gpu.createTextureFromRGBA === "function"

const CANVAS = 64
const CENTER = CANVAS / 2   // 32
const RADIUS = 16

type Img = { data: Uint8Array | number[]; width: number }

function alphaAt(img: Img, x: number, y: number): number {
    return img.data[(y * img.width + x) * 4 + 3]
}

/** A WxH RGBA texture; `fill(x, y)` returns the R/A value (0..255) for the
 *  red+alpha channels at that texel (G/B set to match R so any channel
 *  pick agrees). */
function makeShape(w: number, h: number, fill: (x: number, y: number) => number): string {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = fill(x, y)
            const i = (y * w + x) * 4
            bytes[i + 0] = v
            bytes[i + 1] = v
            bytes[i + 2] = v
            bytes[i + 3] = 255
        }
    }
    return magerie.gpu!.createTextureFromRGBA(bytes, w, h)
}

/** Stamp `shapeId` once at canvas center with the given roundness/flip and
 *  return the canvas RGBA. blendMode 0 (normal), hardness 0 (raw alpha),
 *  rotation 0, no grain/mask. */
function stamp(shapeId: string, roundness: number, flipX: number, flipY: number): Img {
    const gpu = magerie.gpu!
    const canvas = gpu.createBlankTexture(CANVAS, CANVAS, 0, 0, 0, 0)
    try {
        gpu.brushStampTextured(
            canvas, shapeId, CENTER, CENTER, RADIUS,
            0, 1, 0, 0, 1, 1, 0, 0,
            /* renderingMode */ 0, /* grainTexId */ "", /* grainDepth */ 0,
            /* grainScale */ 1, /* grainMode */ 0, /* grade */ 0, /* maskTexId */ "",
            roundness, flipX, flipY)
        const tex = gpu.readbackTexture(canvas)
        if (!tex) throw new Error("readbackTexture failed")
        return { data: tex.data, width: tex.width }
    } finally {
        gpu.releaseTexture(canvas)
    }
}

/** Painted half-extent along +/-axis from center: distance to the last
 *  pixel whose alpha crosses `thresh` walking outward from center. */
function paintedExtent(img: Img, axis: "x" | "y", thresh = 128): number {
    let extent = 0
    for (let d = 0; d < RADIUS + 4; d++) {
        const x = axis === "x" ? CENTER + d : CENTER
        const y = axis === "y" ? CENTER + d : CENTER
        if (x >= CANVAS || y >= CANVAS) break
        if (alphaAt(img, x, y) >= thresh) extent = d
    }
    return extent
}

/** Sum of alpha over a half of the canvas. */
function halfMass(img: Img, half: "left" | "right" | "top" | "bottom"): number {
    let sum = 0
    for (let y = 0; y < CANVAS; y++) {
        for (let x = 0; x < CANVAS; x++) {
            const inHalf =
                half === "left" ? x < CENTER :
                half === "right" ? x >= CENTER :
                half === "top" ? y < CENTER :
                y >= CENTER
            if (inHalf) sum += alphaAt(img, x, y)
        }
    }
    return sum
}

describeIf(HAS_NATIVE_GPU, "brush Shape: roundness + flip kernel (Phase 3)", () => {
    test("roundness=1 paints a symmetric (round) footprint", () => {
        const solid = makeShape(32, 32, () => 255)
        try {
            const img = stamp(solid, 1, 0, 0)
            const hx = paintedExtent(img, "x")
            const hy = paintedExtent(img, "y")
            // Round: horizontal and vertical extents agree within a pixel.
            expect(Math.abs(hx - hy)).toBeLessThanOrEqual(1)
            // And it actually reaches near the radius (sanity, not a no-op).
            expect(hx).toBeGreaterThanOrEqual(RADIUS - 2)
        } finally {
            magerie.gpu!.releaseTexture(solid)
        }
    })

    test("roundness=0.5 squashes the minor (y) axis: ~2x wider than tall", () => {
        const solid = makeShape(32, 32, () => 255)
        try {
            const img = stamp(solid, 0.5, 0, 0)
            const hx = paintedExtent(img, "x")
            const hy = paintedExtent(img, "y")
            // shaped.y = rotated.y / 0.5 = 2*rotated.y, so the painted
            // ellipse has Ry = Radius*0.5. Expect horizontal ~= 2x vertical.
            expect(hx).toBeGreaterThanOrEqual(RADIUS - 2)        // ~16
            expect(hy).toBeLessThanOrEqual(RADIUS / 2 + 2)        // ~8
            expect(hx).toBeGreaterThan(hy + 4)
        } finally {
            magerie.gpu!.releaseTexture(solid)
        }
    })

    test("flipX mirrors an asymmetric (left-white) shape across X", () => {
        // Left half white, right half black. uv.x < 0.5 maps to shaped.x < 0
        // (canvas left of center) when not flipped.
        const leftWhite = makeShape(32, 32, (x) => (x < 16 ? 255 : 0))
        try {
            const noFlip = stamp(leftWhite, 1, 0, 0)
            const flipped = stamp(leftWhite, 1, 1, 0)
            // Unflipped: mass on the left. Flipped: mass on the right.
            expect(halfMass(noFlip, "left")).toBeGreaterThan(halfMass(noFlip, "right") * 3)
            expect(halfMass(flipped, "right")).toBeGreaterThan(halfMass(flipped, "left") * 3)
        } finally {
            magerie.gpu!.releaseTexture(leftWhite)
        }
    })

    test("flipY mirrors an asymmetric (top-white) shape across Y", () => {
        const topWhite = makeShape(32, 32, (_x, y) => (y < 16 ? 255 : 0))
        try {
            const noFlip = stamp(topWhite, 1, 0, 0)
            const flipped = stamp(topWhite, 1, 0, 1)
            expect(halfMass(noFlip, "top")).toBeGreaterThan(halfMass(noFlip, "bottom") * 3)
            expect(halfMass(flipped, "bottom")).toBeGreaterThan(halfMass(flipped, "top") * 3)
        } finally {
            magerie.gpu!.releaseTexture(topWhite)
        }
    })
})
