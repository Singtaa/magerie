// Paint category tuning pins (#552, 2026-09-04). The Paint recipe is a dot-
// spray tip (paint_spray.png) with a tileable cloud grain; it only closes to
// solid paint through intra-stroke buildup at tight spacing. These pins
// measure the probe-ladder behaviour on the REAL replay pipeline so a recipe
// or kernel change that turns paint back into speckle fails here:
//   light pressure = a translucent wash, full pressure = solid,
//   Dry Brush breaks coverage, the shipped assets actually resolve, and the
//   body is STREAKED along the stroke (bristles), not fuzzy spray.

import { describeIf, test, expect } from "./framework"
import { isGPUAvailable, createGPUContext } from "../src/pipeline"
import type { BrushGPU, BrushDefinition, BrushSettings } from "../src/brush"
import { generateAutoPreview } from "../src/node-graph"
import { brushDefinitionToSettings } from "../src/brush-library"
import { resolveShapeTextureForNative, resolveGrainTextureForNative } from "../src/canvas"
import { BRUSH_CATEGORIES } from "../src/brush-simple"

interface StrokePoint { x: number; y: number; pressure: number }
const W = 220
const H = 48

function line(p: number): StrokePoint[] {
    const pts: StrokePoint[] = []
    for (let i = 0; i <= 60; i++) pts.push({ x: 0.05 + (0.9 * i) / 60, y: 0.5, pressure: p })
    return pts
}

function settingsFor(macros: Record<string, number>): BrushSettings {
    const cat = BRUSH_CATEGORIES.find(c => c.id === "paint")!
    const def: Record<string, unknown> = { ...cat.recipe }
    for (const m of cat.macros) Object.assign(def, m.apply(macros[m.key] ?? m.defaultValue))
    return brushDefinitionToSettings(def as unknown as BrushDefinition, 36, { r: 0, g: 0, b: 0 }, 1)
}

/** Mean darkness (1 - red/255; the preview is opaque black paint on white)
 *  over the stroke's core band (middle third of the tile height, inner 70%
 *  of its width) - the number a viewer reads as "coverage". */
function coreCoverage(gpu: ReturnType<typeof createGPUContext> & object, settings: BrushSettings, path: StrokePoint[]): number {
    const tex = generateAutoPreview(gpu as unknown as BrushGPU, W, H, settings, path)
    if (!tex) throw new Error("generateAutoPreview returned nothing")
    const rb = gpu.readbackTexture(tex)!
    gpu.releaseTexture(tex)
    let sum = 0
    let n = 0
    for (let y = Math.floor(H / 3); y < Math.floor((2 * H) / 3); y++) {
        for (let x = Math.floor(W * 0.15); x < Math.floor(W * 0.85); x++) {
            sum += 255 - rb.data[(y * W + x) * 4]
            n++
        }
    }
    return sum / n / 255
}

describeIf(isGPUAvailable(), "paint category tuning (#552)", () => {
    test("the shipped tip + grain resolve (no silent fallback)", () => {
        const s = settingsFor({})
        expect(s.shapeTexturePath).toContain("paint_spray.png")
        expect(s.grainTexturePath).toContain("paint_cloud.png")
        expect(resolveShapeTextureForNative(s.shapeTexturePath)).toBeDefined()
        expect(resolveGrainTextureForNative(s.grainTexturePath)).toBeDefined()
    })

    test("pressure ladder: translucent wash at a light touch, solid at full press", () => {
        const gpu = createGPUContext()!
        const base = settingsFor({})
        const light = coreCoverage(gpu, base, line(0.2))
        const mid = coreCoverage(gpu, base, line(0.6))
        const full = coreCoverage(gpu, base, line(1))
        expect(light).toBeGreaterThan(0.2)    // it paints
        expect(light).toBeLessThan(0.65)      // ...as a wash, not solid
        expect(mid).toBeGreaterThan(light)
        expect(full).toBeGreaterThan(mid)
        expect(full).toBeGreaterThan(0.85)    // solid paint, not speckle
    })

    test("Dry Brush breaks the coverage that Loaded closes", () => {
        const gpu = createGPUContext()!
        const loaded = coreCoverage(gpu, settingsFor({ loading: 1 }), line(0.7))
        const dry = coreCoverage(gpu, settingsFor({ loading: 0 }), line(0.7))
        expect(loaded).toBeGreaterThan(0.7)   // pen 0.7 is not a full press; the ladder pins full at > 0.85
        expect(dry).toBeLessThan(loaded * 0.85)
    })

    test("Coarse bristles thin the coverage relative to Smooth at the same pressure", () => {
        const gpu = createGPUContext()!
        const smooth = coreCoverage(gpu, settingsFor({ bristles: 0 }), line(0.7))
        const coarse = coreCoverage(gpu, settingsFor({ bristles: 1 }), line(0.7))
        expect(smooth).toBeGreaterThan(coarse)
    })
})

describeIf(isGPUAvailable(), "paint reads as bristles, not spray (#552)", () => {
    const FW = 320
    const FH = 120

    /** Darkness field of a straight horizontal stroke's core band, grain OFF
     *  so the measurement sees the hair structure, not the canvas texture. */
    function field(settings: BrushSettings): { w: number; h: number; d: Float32Array } {
        const gpu = createGPUContext()!
        const pts: StrokePoint[] = []
        for (let i = 0; i <= 80; i++) pts.push({ x: 0.05 + (0.9 * i) / 80, y: 0.5, pressure: 0.8 })
        const tex = generateAutoPreview(gpu as unknown as BrushGPU, FW, FH, settings, pts)
        if (!tex) throw new Error("generateAutoPreview returned nothing")
        const rb = gpu.readbackTexture(tex)!
        gpu.releaseTexture(tex)
        const y0 = Math.floor(FH * 0.3), y1 = Math.floor(FH * 0.7), x0 = Math.floor(FW * 0.2), x1 = Math.floor(FW * 0.8)
        const w = x1 - x0, h = y1 - y0
        const d = new Float32Array(w * h)
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = 1 - rb.data[((y0 + y) * FW + x0 + x) * 4] / 255
        return { w, h, d }
    }

    /** Structure metric: spread of the ROW means (how much one hair line
     *  differs from the next, across the stroke) against the spread of the
     *  COLUMN means (how much the stroke changes along its length). Hairs
     *  dragged along the stroke give a large ratio; spray gives ~1. */
    function streakRatio(f: { w: number; h: number; d: Float32Array }): number {
        const rowMeans: number[] = []
        for (let y = 0; y < f.h; y++) { let s = 0; for (let x = 0; x < f.w; x++) s += f.d[y * f.w + x]; rowMeans.push(s / f.w) }
        const colMeans: number[] = []
        for (let x = 0; x < f.w; x++) { let s = 0; for (let y = 0; y < f.h; y++) s += f.d[y * f.w + x]; colMeans.push(s / f.h) }
        const spread = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) }
        return spread(rowMeans) / Math.max(spread(colMeans), 1e-4)
    }

    test("the recipe rotates the tip with the stroke and adds no per-dab jitter", () => {
        const cat = BRUSH_CATEGORIES.find(c => c.id === "paint")!
        const r = cat.recipe as unknown as Record<string, unknown>
        expect(r.rotationMode).toBe("followStroke")
        expect(r.rotationScatter).toBe(0)
        expect(r.jitterLateral ?? 0).toBe(0)
        for (const m of cat.macros) expect((m.apply(m.defaultValue) as Record<string, unknown>).jitterLateral ?? 0).toBe(0)
    })

    test("the stroke body is streaked along the stroke, unlike the same tip with random rotation", () => {
        const cat = BRUSH_CATEGORIES.find(c => c.id === "paint")!
        const build = (extra: Record<string, unknown>): BrushSettings => {
            const def: Record<string, unknown> = { ...cat.recipe }
            for (const m of cat.macros) Object.assign(def, m.apply(m.defaultValue))
            Object.assign(def, { grainDepth: 0 }, extra)
            return brushDefinitionToSettings(def as unknown as BrushDefinition, 64, { r: 0, g: 0, b: 0 }, 1)
        }
        const bristle = streakRatio(field(build({})))
        // Same recipe with the default random per-dab rotation: the fuzzy
        // spray the first cut produced.
        const spray = streakRatio(field(build({ rotationMode: "random", rotationFollowStroke: false, rotationScatter: 1 })))
        expect(bristle).toBeGreaterThan(spray * 2)
        expect(bristle).toBeGreaterThan(3)
    })
})
