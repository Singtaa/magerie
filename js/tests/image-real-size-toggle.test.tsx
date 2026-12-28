// Shift+Alt+F toggles image nodes between texture size (1:1) and half (1:2).
// Pins the toggle math so the keybinding in NodeGraph behaves symmetrically
// regardless of the starting node size.

import { describe, test, expect } from "./framework"
import { computeRealSizeToggle } from "../src/node-graph"

const BOUNDS = { minWidth: 80, minHeight: 80, maxWidth: 4096, maxHeight: 4096 }

describe("computeRealSizeToggle — full / half toggle", () => {
    test("arbitrary starting size snaps to half texture size first", () => {
        const r = computeRealSizeToggle(200, 200, 1024, 768, BOUNDS)
        expect(r.width).toBe(512)
        expect(r.height).toBe(384)
        expect(r.half).toBe(true)
    })

    test("at full texture size switches to half", () => {
        const r = computeRealSizeToggle(1024, 768, 1024, 768, BOUNDS)
        expect(r.width).toBe(512)
        expect(r.height).toBe(384)
        expect(r.half).toBe(true)
    })

    test("at half size switches to full", () => {
        const r = computeRealSizeToggle(512, 384, 1024, 768, BOUNDS)
        expect(r.width).toBe(1024)
        expect(r.height).toBe(768)
        expect(r.half).toBe(false)
    })

    test("odd texture dimensions round half to nearest integer", () => {
        const r = computeRealSizeToggle(1025, 769, 1025, 769, BOUNDS)
        expect(r.width).toBe(513)
        expect(r.height).toBe(385)
        expect(r.half).toBe(true)
    })

    test("texture larger than max clamps half first, then toggles to full at max", () => {
        const r = computeRealSizeToggle(100, 100, 8000, 8000, BOUNDS)
        expect(r.width).toBe(4000)
        expect(r.height).toBe(4000)
        expect(r.half).toBe(true)
        // Now at clamped "half", next call returns full
        const r2 = computeRealSizeToggle(4000, 4000, 8000, 8000, BOUNDS)
        expect(r2.width).toBe(4096)
        expect(r2.height).toBe(4096)
        expect(r2.half).toBe(false)
    })

    test("tiny texture clamps to min size in both states", () => {
        // Both full and half clamp to the 80px floor — toggle resolves to
        // identical sizes so the caller skips emitting a resize.
        const full = computeRealSizeToggle(200, 200, 40, 40, BOUNDS)
        expect(full.width).toBe(80)
        expect(full.height).toBe(80)
        // Starting at the min (which matches clamped full) toggles to half
        // which also clamps to min — caller detects no-op via width/height
        // equality and should skip the resize action.
        const half = computeRealSizeToggle(80, 80, 40, 40, BOUNDS)
        expect(half.width).toBe(80)
        expect(half.height).toBe(80)
    })
})

// imageRealSize call-site bounds — the Shift+Alt+F handler in NodeGraph
// passes Number.POSITIVE_INFINITY for max so the keybind can put a node at
// true texture pixel size. These tests cover that path: 1:1 ↔ 1:2 of texture,
// regardless of how large the texture is.
const UNLIMITED = { minWidth: 64, minHeight: 64, maxWidth: Infinity, maxHeight: Infinity }

describe("computeRealSizeToggle — unlimited max (Shift+Alt+F call site)", () => {
    test("non-square texture toggles between 1:2 and 1:1", () => {
        // 1024x768 (4:3). Half = texture/2 (first stop), full = texture.
        const half = computeRealSizeToggle(240, 240, 1024, 768, UNLIMITED)
        expect(half.width).toBe(512)
        expect(half.height).toBe(384)
        expect(half.half).toBe(true)
        const full = computeRealSizeToggle(512, 384, 1024, 768, UNLIMITED)
        expect(full.width).toBe(1024)
        expect(full.height).toBe(768)
        expect(full.half).toBe(false)
        const back = computeRealSizeToggle(1024, 768, 1024, 768, UNLIMITED)
        expect(back.width).toBe(512)
        expect(back.height).toBe(384)
        expect(back.half).toBe(true)
    })

    test("very large non-square texture — no cap applied", () => {
        // 4096x3072 phone-camera shot. Half (first stop) lands at 2048x1536;
        // full reaches true 1:1 since max is unlimited, instead of
        // collapsing to (800, 800) like under the manual-resize cap.
        const half = computeRealSizeToggle(240, 240, 4096, 3072, UNLIMITED)
        expect(half.width).toBe(2048)
        expect(half.height).toBe(1536)
        const full = computeRealSizeToggle(2048, 1536, 4096, 3072, UNLIMITED)
        expect(full.width).toBe(4096)
        expect(full.height).toBe(3072)
    })

    test("portrait orientation preserves aspect at 1:2 then 1:1", () => {
        const half = computeRealSizeToggle(240, 240, 768, 1024, UNLIMITED)
        expect(half.width).toBe(384)
        expect(half.height).toBe(512)
        const full = computeRealSizeToggle(384, 512, 768, 1024, UNLIMITED)
        expect(full.width).toBe(768)
        expect(full.height).toBe(1024)
    })

    test("small non-square scales up uniformly to meet min, preserving aspect", () => {
        // 100x80 (1.25). Half-natural (50x40) is below min and gets scaled
        // up uniformly to (80, 64). Full fits at 1:1 (above min).
        const half = computeRealSizeToggle(240, 240, 100, 80, UNLIMITED)
        expect(half.width).toBe(80)
        expect(half.height).toBe(64)
        const full = computeRealSizeToggle(80, 64, 100, 80, UNLIMITED)
        expect(full.width).toBe(100)
        expect(full.height).toBe(80)
    })
})
