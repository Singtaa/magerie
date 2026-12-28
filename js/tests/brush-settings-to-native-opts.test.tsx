// Forward the brush-shape texture id from JS BrushSettings to the
// native `CanvasStrokeOpts.brushShapeTextureId`. Regression coverage:
// without this forwarding the native session falls back to the
// procedural round brush and user-selected textured brushes render
// as plain circles.

import { describe, test, expect } from "./framework"
import { brushSettingsToCanvasStrokeOpts } from "../src/node-graph/hooks/usePainting"
import type { BrushSettings } from "../src/brush/types"

const baseSettings = (overrides: Partial<BrushSettings> = {}): BrushSettings => ({
    size: 12,
    color: { r: 0.5, g: 0.5, b: 0.5 },
    opacity: 1.0,
    spacing: 0.1,
    blendMode: "normal",
    renderingMode: "lightGlaze",
    ...overrides,
})

describe("brushSettingsToCanvasStrokeOpts — shape texture forwarding", () => {
    test("forwards a pre-resolved shapeTextureId to brushShapeTextureId", () => {
        const tex = magerie.gpu!.createBlankTexture(8, 8, 255, 255, 255, 255)
        const opts = brushSettingsToCanvasStrokeOpts(baseSettings({ shapeTextureId: tex }))
        expect(opts.brushShapeTextureId).toBe(tex)
        magerie.gpu!.releaseTexture(tex)
    })

    test("forwards undefined when neither shapeTextureId nor shapeTexturePath is set", () => {
        const opts = brushSettingsToCanvasStrokeOpts(baseSettings())
        expect(opts.brushShapeTextureId).toBeUndefined()
    })

    test("shapeTextureId takes precedence over shapeTexturePath", () => {
        const tex = magerie.gpu!.createBlankTexture(8, 8, 100, 100, 100, 255)
        const opts = brushSettingsToCanvasStrokeOpts(baseSettings({
            shapeTextureId: tex,
            shapeTexturePath: "/does/not/exist.png",
        }))
        // Returns the pre-resolved id without ever touching the path.
        expect(opts.brushShapeTextureId).toBe(tex)
        magerie.gpu!.releaseTexture(tex)
    })

    test("propagates color + opacity + blend mode + size unchanged", () => {
        const opts = brushSettingsToCanvasStrokeOpts(baseSettings({
            size: 24,
            opacity: 0.5,
            blendMode: "multiply",
            color: { r: 1, g: 0, b: 0 },
        }))
        expect(opts.size).toBe(24)
        expect(opts.opacity).toBe(0.5)
        expect(opts.blendMode).toBe("multiply")
        expect(opts.color).toEqual({ r: 1, g: 0, b: 0, a: 1.0 })
    })
})
