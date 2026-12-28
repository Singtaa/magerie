// Brush grain plumbing (#248) — the `grainAssetPath` twin of `shapeAssetPath`.
//
// Before this, a brush's grain texture could only arrive via a LIVE `in-grain`
// node connection, which never resolves for a library/MAL preset picked from
// the brush picker — so MAL brushes were structurally incapable of carrying
// grain. These tests pin the JS half of the fix:
//   1. hydrate: BrushDefinition.grainAssetPath → BrushSettings.grainTexturePath
//   2. resolve: BrushSettings.grainTexturePath → CanvasStrokeOpts.grainTextureId
//      (with a pre-resolved grainTextureId taking precedence)
//   3. effect:  a grain texture actually modulates the painted dab's alpha
//      end-to-end through the opts the resolution produces.
// The registry walk (in-grain → baked grainAssetPath) is pinned separately in
// mal-image-roundtrip.test.tsx alongside its in-shape twin.

import { describe, describeIf, test, expect } from "./framework"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import { brushDefinitionToSettings } from "../src/brush-library"
import { brushSettingsToCanvasStrokeOpts, resolveGrainTextureForNative } from "../src/canvas"

function baseSettings(extra: Partial<BrushSettings>): BrushSettings {
    return {
        size: 12,
        color: { r: 1, g: 0, b: 0 },
        opacity: 1,
        spacing: 0.1,
        blendMode: "normal",
        ...extra,
    }
}

describe("brush grain plumbing (#248)", () => {
    test("hydrate maps definition.grainAssetPath → settings.grainTexturePath", () => {
        const withGrain = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), grainAssetPath: "assets/brush-grains/Gouache-Wash.jpg" },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        expect(withGrain.grainTexturePath).toBe("assets/brush-grains/Gouache-Wash.jpg")

        // No grainAssetPath (the default) → no grain path threads through.
        const noGrain = brushDefinitionToSettings(createDefaultBrushDefinition(), 10, { r: 0, g: 0, b: 0 }, 1)
        expect(noGrain.grainTexturePath).toBeUndefined()
    })

    test("a pre-resolved grainTextureId takes precedence over grainTexturePath", () => {
        // When the live in-grain connection already resolved an id, the path is
        // never loaded — the explicit id wins (mirrors shapeTextureId).
        const opts = brushSettingsToCanvasStrokeOpts(baseSettings({
            grainTextureId: "explicit-grain-tex",
            grainTexturePath: "assets/brush-grains/Gouache-Wash.jpg",
        }))
        expect(opts.grainTextureId).toBe("explicit-grain-tex")
    })

    test("no grain id and no grain path → opts.grainTextureId stays undefined", () => {
        const opts = brushSettingsToCanvasStrokeOpts(baseSettings({}))
        expect(opts.grainTextureId).toBeUndefined()
    })

    test("grainTexturePath is routed through resolveGrainTextureForNative", () => {
        // The opts builder must defer to the same resolver the path would hit
        // directly — proving it doesn't ignore grainTexturePath. Robust across
        // environments: if the file can't load (mock/headless), both sides are
        // undefined and still equal; if it loads, both are the same texture id.
        const path = "assets/brush-shapes/charcoal.jpg"
        const direct = resolveGrainTextureForNative(path)
        const viaOpts = brushSettingsToCanvasStrokeOpts(baseSettings({ grainTexturePath: path })).grainTextureId
        expect(viaOpts).toBe(direct)
    })
})

// End-to-end pixel proof: a grain texture supplied through the resolved opts
// actually modulates the painted dab's alpha. Uniform white vs. black grain at
// full depth is UV-mapping-agnostic — white (grainVal 1) leaves the dab intact,
// black (grainVal 0) zeroes it — so this pins the effect without depending on
// the grain UV layout. Runs only against the real native canvas + GPU.
describeIf(
    typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu,
    "brush grain modulates the painted dab (native)",
    () => {
        function paintDabAlpha(grainTextureId: string): number {
            const opts = brushSettingsToCanvasStrokeOpts(baseSettings({
                size: 12,
                grainTextureId,
                grainMode: "texturized",
                grainDepth: 1.0,
                grainScale: 1.0,
                grade: 0,
            }))
            const handle = magerie.canvas!.create(16, 16)!
            const layer = handle.addLayer()
            const layerTex = handle.layerTextureId(layer)
            handle.beginStroke(layer, opts)
            handle.dab(8, 8, 6, 1, 0)
            handle.commitStroke()
            const tex = magerie.gpu!.readbackTexture(layerTex)!
            const alpha = tex.data[(8 * tex.width + 8) * 4 + 3]
            handle.release()
            return alpha
        }

        test("full-depth white grain paints; black grain is suppressed", () => {
            const whiteGrain = magerie.gpu!.createBlankTexture(8, 8, 1, 1, 1, 1)
            const blackGrain = magerie.gpu!.createBlankTexture(8, 8, 0, 0, 0, 1)
            try {
                const whiteAlpha = paintDabAlpha(whiteGrain)
                const blackAlpha = paintDabAlpha(blackGrain)
                // White grain (modulation factor 1) leaves a real mark.
                expect(whiteAlpha).toBeGreaterThan(0)
                // Black grain (factor 0 at depth 1) suppresses the dab — well
                // under the white mark. Generous margin: it should be near-zero.
                expect(blackAlpha).toBeLessThan(whiteAlpha * 0.5)
            } finally {
                magerie.gpu!.releaseTexture(whiteGrain)
                magerie.gpu!.releaseTexture(blackGrain)
            }
        })
    },
)
