// MAL grain render — end-to-end proof against the SHIPPED library.mage (#248).
//
// Each grain-worthy MAL brush has a gray paper/tooth texture embedded, wired
// into its in-grain port. This test loads the
// real assets/mal/library.mage through the same loader + adapter the picker
// uses, picks a grained brush, and proves the embedded grain actually:
//   (a) resolves to a GPU texture id (the gray JPEG loads via the registry's
//       getBrushGrainPath → grainAssetPath → resolveGrainTextureForNative), and
//   (b) modulates the painted dab — interior pixels of a flat procedural dab
//       vary under grain but are uniform without it.
// Shape is stripped to a procedural circle so grain is the ONLY source of
// interior variation; depth/scale are amplified so the assertion has a wide
// margin (the mechanism is what's under test, not the shipped depth value).

import { describeIf, test, expect } from "./framework"
import { hasArchive } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { loadMal } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"
import { presetToBrushSettings } from "../src/brush-library"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import type { BrushSettings } from "../src/brush"

const nativeReady =
    hasArchive() && hasNativeFS() &&
    typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu

describeIf(nativeReady, "MAL grain renders end-to-end (shipped library.mage)", () => {
    // A tight cluster near a 24px-radius dab's centre, where a crisp procedural
    // circle's own alpha is flat — so any spread here is grain, not falloff.
    const SAMPLES: Array<[number, number]> = []
    for (let dy = -4; dy <= 4; dy += 2) {
        for (let dx = -4; dx <= 4; dx += 2) SAMPLES.push([24 + dx, 24 + dy])
    }

    function paintInteriorAlphas(settings: BrushSettings): { alphas: number[]; grainTextureId?: string } {
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        const handle = magerie.canvas!.create(48, 48)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)
        handle.beginStroke(layer, opts)
        handle.dab(24, 24, 12, 1, 0)
        handle.commitStroke()
        const tex = magerie.gpu!.readbackTexture(layerTex)!
        const alphas = SAMPLES.map(([x, y]) => tex.data[(y * tex.width + x) * 4 + 3])
        handle.release()
        return { alphas, grainTextureId: opts.grainTextureId }
    }

    const range = (xs: number[]) => Math.max(...xs) - Math.min(...xs)

    test("a grained MAL brush's embedded grain loads and modulates the dab", () => {
        const result = loadMal({})
        if (!result.ok) throw new Error(`the shipped MAL library did not load: ${result.error}`)
        const reg = result.registry
        try {
            const presets = getMalBrushPresets(reg)
            // Prefer Charcoal: its embedded grain (charcoal_coarse) has the
            // coarse, high-contrast tooth this test needs to see modulate the
            // interior. Graphite (Pencil) is deliberately smooth and varies
            // too little at a fine scale to prove the mechanism. Fall back to
            // any grained brush so the test still runs if the set changes.
            const grained = presets.find(p => p.name === "Charcoal" && p.definition.grainAssetPath)
                ?? presets.find(p => p.definition.grainAssetPath)
            // The shipped library must have at least one grained brush.
            expect(grained).toBeDefined()
            if (!grained) return

            const base = presetToBrushSettings(grained, 24, { r: 0, g: 0, b: 0 }, 1)
            // Procedural circle (strip shape) so grain is the only interior
            // variation; full depth + FINE grain (low Scale % = small grain) so
            // the tooth varies a lot across the small interior sample cluster.
            // Scale is now a percent: 11% → ~0.19x native (fine).
            // grainApply is forced to "multiply" (the texturizing path): the
            // dry-media brushes (Pencil, Charcoal) ship grainApply "height",
            // where full-pressure dabs crush the tooth to a solid interior by
            // design (grainDepthMin 0). This test proves the embedded grain
            // *can* modulate the dab, so it exercises the multiply mode.
            const proceduralNoShape: Partial<BrushSettings> = {
                shapeTexturePath: undefined,
                shapeTextureId: undefined,
                grainMode: "texturized",
                grainApply: "multiply",
                grainDepth: 1,
                grainScale: 0.11,
            }
            const grainOn = paintInteriorAlphas({ ...base, ...proceduralNoShape })
            const grainOff = paintInteriorAlphas({
                ...base, ...proceduralNoShape,
                grainTexturePath: undefined,
                grainTextureId: undefined,
            })

            // (a) the embedded gray grain JPEG resolved to a real texture id.
            expect(grainOn.grainTextureId).toBeDefined()
            // The dab actually painted (not a blank canvas).
            expect(Math.max(...grainOn.alphas)).toBeGreaterThan(0)
            // (b) grain spreads the interior alpha; without it the procedural
            // dab interior is ~uniform.
            expect(range(grainOff.alphas)).toBeLessThan(12)
            expect(range(grainOn.alphas)).toBeGreaterThan(range(grainOff.alphas) + 30)
        } finally {
            reg.close()
        }
    })
})
