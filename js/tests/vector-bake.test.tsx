// Vector bake mapping tests (#350 Phase 4): the pure world->texture mapping and
// helpers that feed rasterizeOpsToMask. GPU compositing is covered separately.

import { describe, test, expect } from "./framework"
import { bakeMapping, pathToFillOps, parseFill, rectAnchors } from "../src/vector"
import type { VectorPath, VectorPathStyle } from "../src/graph-model"

interface Readback { data: Uint8Array; width: number; height: number }

const STYLE: VectorPathStyle = { fill: "#3b82f6", stroke: "none", strokeWidth: 0 }
const rectPath = (x: number, y: number, w: number, h: number): VectorPath => ({ id: "t", anchors: rectAnchors(x, y, w, h), closed: true, style: STYLE })

describe("bakeMapping", () => {
    test("texture exactly fills the node (scale 1, no letterbox)", () => {
        const m = bakeMapping(100, 100, 200, 200, 200, 200)
        expect(m.originX).toBe(100)
        expect(m.originY).toBe(100)
        expect(m.pxPerUnit).toBe(1)
        expect(m.w).toBe(200)
        expect(m.h).toBe(200)
    })

    test("downscaled texture (canvas > node) raises pxPerUnit", () => {
        // node 100x100, canvas 200x200 -> contain scale 0.5, no letterbox.
        const m = bakeMapping(0, 0, 100, 100, 200, 200)
        expect(m.originX).toBe(0)
        expect(m.originY).toBe(0)
        expect(m.pxPerUnit).toBe(2)
        expect(m.w).toBe(200)
    })

    test("letterboxed texture offsets the origin (never upscales past 1)", () => {
        // canvas 128 in a 256 node -> scale capped at 1, letterbox 64 each side.
        const m = bakeMapping(50, 50, 256, 256, 128, 128)
        expect(m.originX).toBe(114) // 50 + 64
        expect(m.originY).toBe(114)
        expect(m.pxPerUnit).toBe(1)
    })

    test("aspect-mismatched node letterboxes one axis only", () => {
        // canvas 100x100 in a 100x200 node -> scale 1, vertical letterbox 50.
        const m = bakeMapping(0, 0, 100, 200, 100, 100)
        expect(m.originX).toBe(0)
        expect(m.originY).toBe(50)
        expect(m.pxPerUnit).toBe(1)
    })
})

describe("pathToFillOps", () => {
    test("a rect flattens to a single replace op with a closed polygon", () => {
        const ops = pathToFillOps(rectPath(10, 10, 80, 80))
        expect(ops).toHaveLength(1)
        expect(ops[0].type).toBe("replace")
        expect(ops[0].polygon.length).toBeGreaterThanOrEqual(4)
        // Polygon stays within the rect bounds.
        for (const p of ops[0].polygon) {
            expect(p.x).toBeGreaterThanOrEqual(10 - 1e-6)
            expect(p.x).toBeLessThanOrEqual(90 + 1e-6)
            expect(p.y).toBeGreaterThanOrEqual(10 - 1e-6)
            expect(p.y).toBeLessThanOrEqual(90 + 1e-6)
        }
    })

    test("a degenerate single-anchor path yields no ops", () => {
        const p: VectorPath = { id: "d", anchors: [{ x: 5, y: 5, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: STYLE }
        expect(pathToFillOps(p)).toHaveLength(0)
    })
})

describe("parseFill", () => {
    test("'none' and empty are null", () => {
        expect(parseFill("none")).toBeNull()
        expect(parseFill("")).toBeNull()
    })

    test("#rrggbb parses to normalized rgb with alpha 1", () => {
        expect(parseFill("#ff0000")).toEqual({ r: 1, g: 0, b: 0, a: 1 })
        expect(parseFill("#3b82f6")).toMatchObject({ r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 })
    })

    test("#rrggbbaa parses the alpha", () => {
        const c = parseFill("#00ff0080")!
        expect(c.r).toBe(0)
        expect(c.g).toBe(1)
        expect(c.b).toBe(0)
        expect(c.a).toBeCloseTo(128 / 255, 3)
    })

    test("3-digit shorthand expands", () => {
        expect(parseFill("#f00")).toEqual({ r: 1, g: 0, b: 0, a: 1 })
    })

    test("garbage is null", () => {
        expect(parseFill("#zzzzzz")).toBeNull()
        expect(parseFill("#ab")).toBeNull()
    })
})

// The GPU recipe the bake runs: rasterizeOpsToMask -> createMaskTexture ->
// blendTexturesMasked. Verifies it composites the fill into exactly the path's
// region at the pixel level (the novel, correctness-critical part of Phase 4).
describe("vector bake - GPU composite (pixel level)", () => {
    const gpu = magerie?.gpu
    const lasso = magerie?.lasso
    const available = !!(gpu?.createMaskTexture && gpu.blendTexturesMasked && gpu.readbackTexture && lasso?.rasterizeOpsToMask)

    test("a filled rect path composites red into its region only", () => {
        // Requires the GPU + lasso bindings (present in the test binary, like
        // the other GPU readback tests); fails loudly if a binding is missing.
        expect(available).toBe(true)
        const W = 64, H = 64
        // Node at world (0,0), size 64, canvas 64 -> origin (0,0), 1 px/unit.
        const map = bakeMapping(0, 0, W, H, W, H)
        const path = rectPath(16, 16, 32, 32) // world [16,48] x [16,48]
        const ops = pathToFillOps(path)
        const mask = lasso!.rasterizeOpsToMask(ops, map.originX, map.originY, map.pxPerUnit, map.w, map.h)

        const base = gpu!.createBlankTexture(W, H, 0, 0, 0, 0)!
        const maskId = gpu!.createMaskTexture(mask, W, H)!
        const fillTex = gpu!.createBlankTexture(W, H, 1, 0, 0, 1)!
        const final = gpu!.blendTexturesMasked(base, fillTex, maskId, 0, 1, 0)!
        const tex = gpu!.readbackTexture(final)! as Readback

        const at = (x: number, y: number) => {
            const i = (y * tex.width + x) * 4
            return { r: tex.data[i], g: tex.data[i + 1], b: tex.data[i + 2], a: tex.data[i + 3] }
        }
        // Center of the rect: opaque red.
        const c = at(32, 32)
        expect(c.a).toBeGreaterThan(200)
        expect(c.r).toBeGreaterThan(200)
        expect(c.g).toBeLessThan(60)
        // Outside the rect: untouched (transparent base).
        expect(at(4, 4).a).toBeLessThan(40)
        expect(at(60, 60).a).toBeLessThan(40)

        for (const id of [base, maskId, fillTex, final]) if (gpu!.hasTexture(id)) gpu!.releaseTexture(id)
    })
})
