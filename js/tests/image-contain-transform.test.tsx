// Image `contain`-mode transform — pins the math used by painting,
// hit-testing, and snap-to-texture on image nodes so the three sites
// can't silently diverge. See #38 P1.3.

import { describe, test, expect } from "./framework"
import { computeContainTransform } from "../src/node-graph"

describe("computeContainTransform — scale & letterbox", () => {
    test("square canvas in square container: no letterbox, scale = 1 when sizes match", () => {
        const tx = computeContainTransform(100, 100, 100, 100)
        expect(tx.scale).toBe(1)
        expect(tx.offsetX).toBe(0)
        expect(tx.offsetY).toBe(0)
        expect(tx.visibleWidth).toBe(100)
        expect(tx.visibleHeight).toBe(100)
    })

    test("wide canvas (2:1) in square container letterboxes vertically", () => {
        const tx = computeContainTransform(100, 100, 200, 100)
        expect(tx.scale).toBe(0.5)
        expect(tx.visibleWidth).toBe(100)
        expect(tx.visibleHeight).toBe(50)
        expect(tx.offsetX).toBe(0)
        expect(tx.offsetY).toBe(25)
    })

    test("tall canvas (1:2) in square container letterboxes horizontally", () => {
        const tx = computeContainTransform(100, 100, 100, 200)
        expect(tx.scale).toBe(0.5)
        expect(tx.visibleWidth).toBe(50)
        expect(tx.visibleHeight).toBe(100)
        expect(tx.offsetX).toBe(25)
        expect(tx.offsetY).toBe(0)
    })

    test("small canvas in large container is NOT upscaled (matches native cap at 1)", () => {
        // Native ImageElement contain mode caps scale at 1.0 so a tiny texture
        // renders at its intrinsic size, letterboxed — not stretched to fill.
        // See src/core/elements/ImageElement.cpp.
        const tx = computeContainTransform(400, 200, 100, 100)
        expect(tx.scale).toBe(1)
        expect(tx.visibleWidth).toBe(100)
        expect(tx.visibleHeight).toBe(100)
        expect(tx.offsetX).toBe(150) // (400-100)/2
        expect(tx.offsetY).toBe(50)  // (200-100)/2
    })

    test("tiny texture inside a much larger square node — painting coords land on the texture, not the letterbox", () => {
        // 16×16 texture inside a 128×128 image node. Native caps scale at 1,
        // centering the texture at (56..72, 56..72). A click at the node centre
        // must hit the texture centre (8, 8); a click in the empty letterbox
        // must map outside the texture, not to a plausible-looking inner pixel.
        const tx = computeContainTransform(128, 128, 16, 16)
        expect(tx.scale).toBe(1)
        expect(tx.offsetX).toBe(56)
        expect(tx.offsetY).toBe(56)

        // Node centre → texture centre
        const centre = tx.toTexture(64, 64)
        expect(centre.x).toBe(8)
        expect(centre.y).toBe(8)

        // Click well outside the 16×16 visible area
        const outside = tx.toTexture(20, 20)
        expect(outside.x).toBeLessThan(0)
        expect(outside.y).toBeLessThan(0)
    })
})

describe("computeContainTransform — toTexture mapping", () => {
    test("wide canvas letterboxed vertically: container hit maps into texture correctly", () => {
        const tx = computeContainTransform(100, 100, 200, 100)
        // Container center → texture center
        const center = tx.toTexture(50, 50)
        expect(center.x).toBe(100)
        expect(center.y).toBe(50)

        // Top of visible area (y=25) → texture y=0
        const top = tx.toTexture(50, 25)
        expect(top.y).toBe(0)
        // Bottom of visible area (y=75) → texture y=100
        const bottom = tx.toTexture(50, 75)
        expect(bottom.y).toBe(100)
    })

    test("hits inside letterbox padding produce out-of-texture coords (caller filters)", () => {
        const tx = computeContainTransform(100, 100, 200, 100)
        // Letterbox zone (y=0..24) maps to negative texture y
        const hit = tx.toTexture(50, 10)
        expect(hit.y).toBeLessThan(0)
    })
})

describe("computeContainTransform — containerSizeToTexture", () => {
    test("canvas smaller than container: scale capped at 1 → container size == texture size", () => {
        // Native contain never upscales, so on-screen pixels map 1:1 into the texture.
        const tx = computeContainTransform(200, 200, 100, 100)
        expect(tx.containerSizeToTexture(20)).toBe(20)
    })

    test("canvas larger than container: downscaled, container size converts up", () => {
        // Container 100, canvas 200 → scale 0.5 → 20px container = 40px texture
        const tx = computeContainTransform(100, 100, 200, 200)
        expect(tx.containerSizeToTexture(20)).toBe(40)
    })
})
