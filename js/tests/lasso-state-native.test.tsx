// LassoState native binding — exercises the magerie.lasso.state.* API
// added in issue #140. Pins lifecycle (apply / clear / invert / clip
// polygons / translate), version bumps, mask-cache hit behavior, and
// parity of `maskForCanvas` against the existing
// `magerie.lasso.rasterizeOpsToMask` math.

import { describe, test, expect } from "./framework"
import { buildInvertedOps } from "../src/lasso"

describe("magerie.lasso.state (#140)", () => {
    // Reset between tests — the singleton survives the test process.
    function reset() {
        magerie.lasso!.state.clear()
        magerie.lasso!.state.setClipPolygons([])
        magerie.lasso!.state.clearCache()
    }

    test("initial state: empty, version=0", () => {
        reset()
        expect(magerie.lasso!.state.isEmpty()).toBe(true)
        expect(magerie.lasso!.state.opCount()).toBe(0)
        expect(magerie.lasso!.state.cacheSize()).toBe(0)
    })

    test("applyOp appends an op and bumps version", () => {
        reset()
        const v0 = magerie.lasso!.state.version()
        magerie.lasso!.state.applyOp("replace", [
            { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
        ])
        expect(magerie.lasso!.state.opCount()).toBe(1)
        expect(magerie.lasso!.state.isEmpty()).toBe(false)
        expect(magerie.lasso!.state.version()).toBeGreaterThan(v0)
    })

    test("applyOp rejects degenerate polygons (< 3 vertices)", () => {
        reset()
        const v0 = magerie.lasso!.state.version()
        magerie.lasso!.state.applyOp("replace", [{ x: 0, y: 0 }])
        magerie.lasso!.state.applyOp("replace", [{ x: 0, y: 0 }, { x: 1, y: 1 }])
        expect(magerie.lasso!.state.opCount()).toBe(0)
        expect(magerie.lasso!.state.version()).toBe(v0)
    })

    test("clear empties ops", () => {
        reset()
        magerie.lasso!.state.applyOp("replace", [
            { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 },
        ])
        expect(magerie.lasso!.state.isEmpty()).toBe(false)
        magerie.lasso!.state.clear()
        expect(magerie.lasso!.state.opCount()).toBe(0)
        expect(magerie.lasso!.state.isEmpty()).toBe(true)
    })

    test("translate shifts polygons, bumps version", () => {
        reset()
        magerie.lasso!.state.applyOp("replace", [
            { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
        ])
        const v0 = magerie.lasso!.state.version()
        magerie.lasso!.state.translate(5, 5)
        expect(magerie.lasso!.state.version()).toBeGreaterThan(v0)
        // (0,0) translation should be a no-op.
        const v1 = magerie.lasso!.state.version()
        magerie.lasso!.state.translate(0, 0)
        expect(magerie.lasso!.state.version()).toBe(v1)
    })

    test("setClipPolygons replaces clip polys + bumps version", () => {
        reset()
        const v0 = magerie.lasso!.state.version()
        magerie.lasso!.state.setClipPolygons([
            [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
        ])
        expect(magerie.lasso!.state.version()).toBeGreaterThan(v0)
    })

    test("maskForCanvas: rasterizes selection into the canvas's pixel space", () => {
        reset()
        const handle = magerie.canvas!.create(32, 32)!
        handle.addLayer()

        // Selection covers (8, 8) - (24, 24) in world coords. With
        // pxPerUnit=1 and origin (0, 0), the mask covers the same
        // canvas pixel range.
        magerie.lasso!.state.applyOp("replace", [
            { x: 8, y: 8 }, { x: 24, y: 8 }, { x: 24, y: 24 }, { x: 8, y: 24 },
        ])

        const maskId = magerie.lasso!.state.maskForCanvas(
            handle.id, 0, 0, 1, "test-hash"
        )
        expect(maskId).not.toBe("")

        const data = magerie.gpu!.readbackTexture(maskId)!
        // Center pixel (16, 16) — inside the selection: alpha = 255.
        const insideIdx = (16 * data.width + 16) * 4
        expect(data.data[insideIdx + 3]).toBeGreaterThan(200)
        // Corner pixel (2, 2) — outside the selection: alpha = 0.
        const outsideIdx = (2 * data.width + 2) * 4
        expect(data.data[outsideIdx + 3]).toBeLessThan(10)

        handle.release()
    })

    test("maskForCanvas: cache hit returns the same texture id without re-uploading", () => {
        reset()
        const handle = magerie.canvas!.create(16, 16)!
        handle.addLayer()
        magerie.lasso!.state.applyOp("replace", [
            { x: 4, y: 4 }, { x: 12, y: 4 }, { x: 12, y: 12 }, { x: 4, y: 12 },
        ])
        expect(magerie.lasso!.state.cacheSize()).toBe(0)
        const a = magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h")
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        const b = magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h")
        expect(b).toBe(a)
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        handle.release()
    })

    // One mask per canvas (#820): every selection edit or node move bumps
    // the key, and the cache used to keep each old canvas-size mask until
    // the canvas went (64 MB apiece at 4096 square).
    test("maskForCanvas: a version bump replaces the canvas's mask, freeing the old one", () => {
        reset()
        const handle = magerie.canvas!.create(16, 16)!
        handle.addLayer()
        magerie.lasso!.state.applyOp("replace", [
            { x: 4, y: 4 }, { x: 12, y: 4 }, { x: 12, y: 12 }, { x: 4, y: 12 },
        ])
        const a = magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h")
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        // New op → version bumps → different cache key.
        magerie.lasso!.state.applyOp("union", [
            { x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 3 },
        ])
        const b = magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h")
        expect(b).not.toBe(a)
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        expect(magerie.gpu!.hasTexture(a)).toBe(false)
        expect(magerie.gpu!.hasTexture(b)).toBe(true)
        // A new transform for the same canvas replaces it too.
        magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h2")
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        expect(magerie.gpu!.hasTexture(b)).toBe(false)
        handle.release()
    })

    test("a canvas bound to a replaced mask keeps it alive until it lets go (#820)", () => {
        reset()
        const handle = magerie.canvas!.create(16, 16)!
        handle.addLayer()
        magerie.lasso!.state.applyOp("replace", [
            { x: 4, y: 4 }, { x: 12, y: 4 }, { x: 12, y: 12 }, { x: 4, y: 12 },
        ])
        const a = magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h")
        handle.setSelectionMask(a)
        magerie.lasso!.state.applyOp("union", [
            { x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 3 },
        ])
        const b = magerie.lasso!.state.maskForCanvas(handle.id, 0, 0, 1, "h")
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        // Out of the cache, still the canvas's mask: its dabs sample it.
        expect(magerie.gpu!.hasTexture(a)).toBe(true)
        handle.setSelectionMask(b)
        expect(magerie.gpu!.hasTexture(a)).toBe(false)
        // The canvas's own ref on b goes with it; the cache's with the
        // release listener.
        handle.release()
        expect(magerie.lasso!.state.cacheSize()).toBe(0)
        expect(magerie.gpu!.hasTexture(b)).toBe(false)
    })

    test("releasing a canvas drops its cached masks (#820)", () => {
        reset()
        const a = magerie.canvas!.create(16, 16)!; a.addLayer()
        const b = magerie.canvas!.create(16, 16)!; b.addLayer()
        magerie.lasso!.state.applyOp("replace", [
            { x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }, { x: 2, y: 8 },
        ])
        const aMask = magerie.lasso!.state.maskForCanvas(a.id, 0, 0, 1, "h")
        magerie.lasso!.state.maskForCanvas(b.id, 0, 0, 1, "h")
        expect(magerie.lasso!.state.cacheSize()).toBe(2)
        a.release()
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        expect(magerie.gpu!.hasTexture(aMask)).toBe(false)
        b.release()
        expect(magerie.lasso!.state.cacheSize()).toBe(0)
    })

    test("invalidateCanvasCache: drops entries for the given canvas", () => {
        reset()
        const a = magerie.canvas!.create(16, 16)!; a.addLayer()
        const b = magerie.canvas!.create(16, 16)!; b.addLayer()
        magerie.lasso!.state.applyOp("replace", [
            { x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }, { x: 2, y: 8 },
        ])
        magerie.lasso!.state.maskForCanvas(a.id, 0, 0, 1, "h")
        magerie.lasso!.state.maskForCanvas(b.id, 0, 0, 1, "h")
        expect(magerie.lasso!.state.cacheSize()).toBe(2)
        magerie.lasso!.state.invalidateCanvasCache(a.id)
        expect(magerie.lasso!.state.cacheSize()).toBe(1)
        // The remaining entry should still be valid (canvas b).
        const bMask = magerie.lasso!.state.maskForCanvas(b.id, 0, 0, 1, "h")
        expect(bMask).not.toBe("")
        a.release(); b.release()
    })

    test("maskForCanvas: parity with magerie.lasso.rasterizeOpsToMask", () => {
        // Same ops, same params — the cached upload should match the
        // raw rasterizer's byte output. Pin equivalence so any
        // divergence in the inverted-ops / clipping path is caught.
        reset()
        const handle = magerie.canvas!.create(32, 32)!
        handle.addLayer()
        const ops = [
            { type: "replace" as const, polygon: [
                { x: 4, y: 4 }, { x: 28, y: 4 }, { x: 28, y: 28 }, { x: 4, y: 28 },
            ]},
            { type: "subtract" as const, polygon: [
                { x: 10, y: 10 }, { x: 22, y: 10 }, { x: 22, y: 22 }, { x: 10, y: 22 },
            ]},
        ]
        for (const op of ops) {
            magerie.lasso!.state.applyOp(op.type, op.polygon)
        }
        const stateMaskId = magerie.lasso!.state.maskForCanvas(
            handle.id, 0, 0, 1, "h"
        )
        const stateBytes = magerie.gpu!.readbackTexture(stateMaskId)!.data

        const rawBytes = magerie.lasso!.rasterizeOpsToMask(ops, 0, 0, 1, 32, 32)

        // stateBytes is RGBA (4 bytes per pixel, alpha-mask uses the .a
        // channel); rawBytes is raw alpha (1 byte per pixel).
        let maxDiff = 0
        for (let i = 0; i < rawBytes.length; i++) {
            const got = stateBytes[i * 4 + 3]
            const want = rawBytes[i]
            const d = Math.abs(got - want)
            if (d > maxDiff) maxDiff = d
        }
        expect(maxDiff).toBeLessThanOrEqual(2)
        handle.release()
    })

    // An inversion is ordinary ops (#244): Cmd+Shift+I bakes the complement
    // with buildInvertedOps, and native rasterizes it like any selection.
    test("inverted selection: mask is the clip-polygon-minus-userOps region", () => {
        reset()
        const handle = magerie.canvas!.create(32, 32)!
        handle.addLayer()
        // User selection: small square at (12, 12) - (20, 20).
        const userSquare = [{ x: 12, y: 12 }, { x: 20, y: 12 }, { x: 20, y: 20 }, { x: 12, y: 20 }]
        // Clip polygon: the whole canvas.
        const clip = [[{ x: 0, y: 0 }, { x: 32, y: 0 }, { x: 32, y: 32 }, { x: 0, y: 32 }]]
        for (const op of buildInvertedOps([{ type: "replace", polygon: userSquare }], clip)) {
            magerie.lasso!.state.applyOp(op.type, op.polygon)
        }
        magerie.lasso!.state.setClipPolygons(clip)
        const maskId = magerie.lasso!.state.maskForCanvas(
            handle.id, 0, 0, 1, "h"
        )
        expect(maskId).not.toBe("")
        const data = magerie.gpu!.readbackTexture(maskId)!
        // Center pixel (16, 16) — inside the user selection → after
        // inversion it's OUTSIDE the inverted mask.
        const centerIdx = (16 * data.width + 16) * 4
        expect(data.data[centerIdx + 3]).toBeLessThan(10)
        // Edge pixel (4, 4) — outside the user selection → after
        // inversion it's INSIDE the inverted mask.
        const edgeIdx = (4 * data.width + 4) * 4
        expect(data.data[edgeIdx + 3]).toBeGreaterThan(200)
        handle.release()
    })
})
