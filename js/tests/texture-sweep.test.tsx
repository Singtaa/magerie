// The test runner's texture sweep (#1271). A texture lives in the native
// registry until its last reference goes, so one a suite made and never
// released stayed until the test process ended: 1.3 GB of them by the end of
// a full, about a quarter of what the process held. After each top-level
// suite's teardown the runner frees every texture made since the suite began,
// and records them on the suite (runner.ts, sweepTextures).
//
// Three suites, in this order (a file's suites stay in one shard):
//   1. the native sweep on its own: it counts and frees what was made since
//      its mark, whoever still holds a reference, and nothing made before it;
//   2. a suite that makes textures and never releases them, and warms the
//      canvas2d text cache, which keeps its rasters past a suite by design;
//   3. the next suite finds the textures gone (alive in a count-only run,
//      MAGERIE_TEXTURE_SWEEP=count, where the runner only counts), and the
//      text cache handing out a live raster: the runner empties the cache
//      before it sweeps, so a hit cannot name a texture the sweep freed.

import { describe, test, expect, skip, missing, notInRun } from "./framework"
import { getTextRaster, DEFAULT_FONT_SPEC } from "../src/canvas2d"
import { createGPUContext } from "../src/pipeline"

const SIZE = 64
const CACHED_TEXT = "Sweep"
let leftBehind: string[] = []
let warmedRaster: string | undefined

describe("texture sweep (#1271): the native sweep", () => {
    test("counts and frees what was made since the mark, held or not, and nothing made before it", () => {
        const gpu = magerie.gpu
        if (!gpu || !magerie._textureMarkForTests || !magerie._textureSweepForTests) return skip(missing("gpu"))
        const before = gpu.createBlankTexture(SIZE, SIZE, 1, 0, 0, 1)
        const mark = magerie._textureMarkForTests()!
        const made = [gpu.createBlankTexture(SIZE, SIZE, 0, 1, 0, 1), gpu.createBlankTexture(SIZE * 2, SIZE, 0, 0, 1, 1)]
        // Held twice, as a cache would hold it: the sweep frees it anyway.
        gpu.retainTexture(made[0])
        try {
            // Liveness: all three exist before anything is swept.
            expect([before, ...made].every(id => gpu.hasTexture(id))).toBe(true)
            const counted = magerie._textureSweepForTests(mark, false)!
            expect(counted).toEqual({ count: 2, bytes: SIZE * SIZE * 4 + SIZE * 2 * SIZE * 4 })
            // Counting frees nothing.
            expect(made.every(id => gpu.hasTexture(id))).toBe(true)
            const swept = magerie._textureSweepForTests(mark, true)!
            expect(swept.count).toBe(2)
            expect(made.filter(id => gpu.hasTexture(id))).toEqual([])
            expect(gpu.hasTexture(before)).toBe(true)
            // A second sweep finds nothing left.
            expect(magerie._textureSweepForTests(mark, true)!.count).toBe(0)
        } finally {
            gpu.releaseTexture(before)
        }
    })
})

describe("texture sweep (#1271): a suite that leaves textures behind", () => {
    test("makes three textures and never releases them", () => {
        const gpu = magerie.gpu
        if (!gpu || !magerie._textureMarkForTests) return skip(missing("gpu"))
        leftBehind = [0, 1, 2].map(i => gpu.createBlankTexture(SIZE, SIZE, i / 2, 1, 1, 1))
        expect(leftBehind.every(id => gpu.hasTexture(id))).toBe(true)
    })

    test("warms the text cache, whose raster outlives the suite", () => {
        const ctx = createGPUContext()
        if (!ctx || !magerie._textureMarkForTests) return skip(missing("gpu"))
        warmedRaster = getTextRaster(ctx, CACHED_TEXT, DEFAULT_FONT_SPEC, 24)?.textureId
        expect(warmedRaster !== undefined && magerie.gpu!.hasTexture(warmedRaster)).toBe(true)
    })
})

describe("texture sweep (#1271): the suite after it", () => {
    test("finds them freed by the runner (alive in a count-only run)", () => {
        const gpu = magerie.gpu
        if (!gpu || !magerie._textureMarkForTests) return skip(missing("gpu"))
        if (leftBehind.length === 0) return skip(notInRun("the suite that leaves textures behind"))
        const counting = magerie.getenv?.("MAGERIE_TEXTURE_SWEEP") === "count"
        expect(leftBehind.filter(id => gpu.hasTexture(id)).length).toBe(counting ? 3 : 0)
    })

    test("gets a live raster from the text cache the suite before warmed", () => {
        const ctx = createGPUContext()
        if (!ctx || !magerie._textureMarkForTests) return skip(missing("gpu"))
        if (warmedRaster === undefined) return skip(notInRun("the suite that warms the text cache"))
        const raster = getTextRaster(ctx, CACHED_TEXT, DEFAULT_FONT_SPEC, 24)
        expect(raster !== null && magerie.gpu!.hasTexture(raster.textureId)).toBe(true)
    })
})
