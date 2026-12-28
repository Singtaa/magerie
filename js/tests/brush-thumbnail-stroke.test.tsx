// A thumbnail sizes its stroke from what the brush draws:
// a brush whose look lives outside its core (Glow's halo, a soft or speckled
// spread) gets room; a hard tip stays at 1x. And the stroke keeps its
// proportion at any tile size.

import { describe, describeIf, test, expect, repoPath } from "./framework"
import { getBrushThumbnail, strokeScaleFor, defaultStrokeSize } from "../src/node-graph"
import { brushDefinitionToSettings, type BrushPreset } from "../src/brush-library"
import { createDefaultBrushDefinition, type BrushDefinition, type BrushGPU } from "../src/brush"
import { isGPUAvailable } from "../src/pipeline"

const withTip = (tip: string | undefined, extra: Partial<BrushDefinition> = {}) => {
    const s = brushDefinitionToSettings({ ...createDefaultBrushDefinition(), ...extra }, 8, { r: 0, g: 0, b: 0 }, 1)
    s.shapeTexturePath = tip ? repoPath(tip) : undefined
    return s
}

describeIf(isGPUAvailable(), "thumbnail stroke scale, from the tip", () => {
    test("a procedural tip and a hard round texture draw at 1x", () => {
        expect(strokeScaleFor(withTip(undefined))).toBe(1)
        expect(strokeScaleFor(withTip("assets/brush-shapes/hard.png"))).toBe(1)
    })

    test("Glow's narrow core gets room for its halo", () => {
        expect(strokeScaleFor(withTip("assets/brush-shapes/glow.png"))).toBeGreaterThan(1.3)
    })

    test("a soft tip spreads past its core, so it gets room too", () => {
        expect(strokeScaleFor(withTip("assets/brush-shapes/soft.png"))).toBeGreaterThan(1.3)
    })

    test("the tip grows, the jitter's spread stays as at 1x (a Spray does not clump)", () => {
        const s = withTip("assets/brush-shapes/glow.png", { jitterLateral: 0.4, jitterLinear: 0.2 })
        const scale = strokeScaleFor(s)
        expect(scale).toBeGreaterThan(1.1)
        const W = 256, base = W * 0.041
        const d = defaultStrokeSize(s, W)
        expect(d.size / base).toBeCloseTo(scale, 5)
        // Jitter is a fraction of size: its absolute reach is unchanged.
        expect(d.jitterLateral * d.size).toBeCloseTo(0.4 * base, 5)
        expect(d.jitterLinear * d.size).toBeCloseTo(0.2 * base, 5)
    })
})

describeIf(isGPUAvailable(), "thumbnail stroke keeps its proportion", () => {
    test("a 256 tile covers the same share as a 128 one", () => {
        const def = createDefaultBrushDefinition()
        const preset = (id: string): BrushPreset => ({ id, name: "Round", definition: { ...def, shapeAssetPath: undefined } } as unknown as BrushPreset)
        const gpu = magerie.gpu! as unknown as BrushGPU & typeof magerie.gpu
        const inked = (size: number) => {
            const tex = getBrushThumbnail(gpu, preset(`node:prop-${size}`), undefined, size)!
            const rb = magerie.gpu!.readbackTexture(tex)!
            let n = 0
            for (let i = 0; i < rb.data.length; i += 4) if (rb.data[i + 1] > 64) n++
            return n / (rb.width * rb.height)
        }
        const ratio = inked(256) / inked(128)
        expect(ratio).toBeGreaterThan(0.8)
        expect(ratio).toBeLessThan(1.25)
    })
})
