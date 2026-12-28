// Height/stencil grain (#552 rework) — the dry-media model the pencil now
// uses. Research base: Photoshop texture-"Height" semantics (depth = how far
// paint penetrates the texture height field; the paint that LANDS is
// full-strength, low points get NONE) and Procreate's page-locked 6B grain.
//
// The user-visible law this pins: crossing pencil strokes must NOT darken
// where they overlap. Multiply-mode grain makes every covered pixel
// fractional alpha, and fractional-over-fractional darkens on every overlap;
// height mode deposits opaque-or-nothing, and opaque over opaque cannot
// darken. Pressure (per-dab opacity) is consumed as the CUT DEPTH into the
// grain, so a light stroke literally paints the grain texture.

import { describe, describeIf, test, expect } from "./framework"
import { brushSettingsToCanvasStrokeOpts, resolveGrainTextureForNative } from "../src/canvas"
import { brushDefinitionToSettings } from "../src/brush-library"
import { createDefaultBrushDefinition, StrokeCoordinator } from "../src/brush"
import type { Dab } from "../src/brush"
import { BRUSH_CATEGORIES } from "../src/brush-simple"

describe("grain height mode — plumbing (#552)", () => {
    test("definition.grainApply → settings → opts", () => {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), grainApply: "height" },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        expect(settings.grainApply).toBe("height")
        expect(brushSettingsToCanvasStrokeOpts(settings).grainApply).toBe("height")
    })

    test("absent grainApply stays multiply (wet media unaffected)", () => {
        const opts = brushSettingsToCanvasStrokeOpts({
            size: 12, color: { r: 0, g: 0, b: 0 }, opacity: 1,
            spacing: 0.1, blendMode: "normal",
        })
        expect(opts.grainApply).toBeUndefined()
    })

    test("the Pencil recipe is height-mode dry media", () => {
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        expect(pencil.recipe.grainApply).toBe("height")
    })

    test("definition.grainDetail → settings → opts; pencil is a notch sharper", () => {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), grainApply: "height", grainDetail: 0.75 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        expect(settings.grainDetail).toBe(0.75)
        expect(brushSettingsToCanvasStrokeOpts(settings).grainDetail).toBe(0.75)
        // The user-tuned pencil look (2026-08-19): mip bias -1.5, one notch
        // sharper than the 0.5 default's -1.
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        expect(pencil.recipe.grainDetail).toBe(0.75)
    })

    test("the Charcoal recipe rides the dry-media stack (#552)", () => {
        // Height-grain rework 2026-08-20: same law as the pencil, tuned as
        // the soft stick. The ceiling rule is load-bearing (see the pencil
        // hard-press pins): buildup > 0 AND opacityMax = 1 AND flow = 1, or
        // hard-press scrubbing silently caps below solid.
        const charcoal = BRUSH_CATEGORIES.find(c => c.id === "charcoal")!
        expect(charcoal.recipe.grainApply).toBe("height")
        expect(charcoal.recipe.grainAssetPath).toBe("assets/brush-grains/charcoal_coarse.jpg")
        expect(charcoal.recipe.grainDepthMin).toBe(0)
        expect(charcoal.recipe.opacityMax).toBe(1)
        expect(charcoal.recipe.flow).toBe(1)
        expect(charcoal.recipe.buildup).toBeGreaterThan(0)
        // No macro may reintroduce a flow cap (the old Softness macro did).
        for (const m of charcoal.macros) {
            const out = m.apply(0) as Record<string, number>
            const out1 = m.apply(1) as Record<string, number>
            expect(out.flow).toBeUndefined()
            expect(out1.flow).toBeUndefined()
            expect(out.opacityMax ?? 1).toBe(1)
            expect(out1.opacityMax ?? 1).toBe(1)
        }
    })

    test("definition.grainDepthMin → settings → opts; pencil crushes to 0.15", () => {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), grainApply: "height", grainDepthMin: 0.2 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        expect(settings.grainDepthMin).toBe(0.2)
        expect(brushSettingsToCanvasStrokeOpts(settings).grainDepthMin).toBe(0.2)
        // The "press as hard as I can must reach solid" field ask
        // (2026-08-19): hard pressure flattens the pencil tooth COMPLETELY.
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        expect(pencil.recipe.grainDepthMin).toBe(0)
        // User-set defaults (2026-08-19): full-depth cut, 20% spacing.
        expect(pencil.recipe.grainDepth).toBe(1)
        expect(pencil.recipe.spacing).toBe(0.2)
    })
})

describeIf(
    typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu,
    "grain height mode — native kernel (#552)",
    () => {
        function heightOpts(extra: Record<string, unknown> = {}) {
            const opts = brushSettingsToCanvasStrokeOpts({
                size: 12,
                color: { r: 0, g: 0, b: 0 },
                opacity: 1,
                spacing: 0.1,
                blendMode: "normal",
                grainApply: "height",
                grainMode: "texturized",
                grainDepth: 1.0,
                // 0.25 fraction -> native multiplier 1.0: one grain texel per
                // canvas px, so tests can address grain regions spatially.
                grainScale: 0.25,
                grade: 0,
            })
            return { ...opts, ...extra }
        }

        function alphaAt(tex: { data: Uint8Array; width: number }, x: number, y: number): number {
            return tex.data[(y * tex.width + x) * 4 + 3]
        }

        test("crossing strokes do not darken the overlap (the X bug)", () => {
            // Uniform 0.6 grain, pen 0.7, depth 1 -> cut 0.3 < 0.6: everything
            // in the footprint is covered — at FULL strength in height mode.
            const gray = magerie.gpu!.createBlankTexture(8, 8, 0.6, 0.6, 0.6, 1)
            try {
                const handle = magerie.canvas!.create(24, 24)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                const opts = heightOpts({ grainTextureId: gray })

                // Stroke 1: horizontal through y=12. Full pressure: the
                // amplified-subtract law saturates marks there, which is
                // where the no-darkening guarantee lives (midtone crossings
                // deepen subtly, texture-modulated — like real graphite).
                handle.beginStroke(layer, opts)
                for (let x = 3; x <= 21; x += 3) handle.dab(x, 12, 5, 1.0, 0)
                handle.commitStroke()
                const after1 = magerie.gpu!.readbackTexture(layerTex)!
                const single = alphaAt(after1, 4, 12)

                // Stroke 2: vertical through x=12 — a separate committed
                // stroke, over-composited at the layer like a real X.
                handle.beginStroke(layer, opts)
                for (let y = 3; y <= 21; y += 3) handle.dab(12, y, 5, 1.0, 0)
                handle.commitStroke()
                const after2 = magerie.gpu!.readbackTexture(layerTex)!
                const overlap = alphaAt(after2, 12, 12)
                const singleStill = alphaAt(after2, 4, 12)
                handle.release()

                // Liveness: the deposits really are opaque (height mode), not
                // the multiply model's fractional wash.
                expect(single).toBeGreaterThan(240)
                // THE pin: the crossing is no darker than a single stroke.
                expect(overlap - singleStill).toBeLessThan(4)
            } finally {
                magerie.gpu!.releaseTexture(gray)
            }
        })

        test("subtract law: graded by grain height, light pressure draws LIGHT", () => {
            // Amplified subtract (Krita/Photoshop Height reference):
            // alpha = saturate(1.8*pen - (1-g)*depth). Two-level grain
            // (0.2 / 0.8): at pen 0.5 the peak is mid-dark GRADED ink and
            // the valley faint — nothing saturates, nothing is empty. At
            // pen 0.2 even the peaks stay light (the "can draw light" law —
            // regression of 2026-08-19: light strokes rendered dark).
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const v = x < 4 ? 51 : 204
                    const i = (y * 8 + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            const grain = magerie.gpu!.createTextureFromRGBA(bytes, 8, 8)
            try {
                const handle = magerie.canvas!.create(16, 16)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, heightOpts({ grainTextureId: grain }))
                handle.dab(8, 8, 6, 0.5, 0)
                handle.commitStroke()
                const tex = magerie.gpu!.readbackTexture(layerTex)!
                const valley = alphaAt(tex, 10, 8)
                const peak = alphaAt(tex, 6, 8)
                handle.release()
                // pen 0.5: lift 0.9 -> peak = 0.9 - 0.2 = 0.7, valley = 0.1.
                expect(peak).toBeGreaterThan(150)
                expect(peak).toBeLessThan(215)
                expect(valley).toBeGreaterThan(8)
                expect(valley).toBeLessThan(55)

                // Light pressure: pen 0.2 -> lift 0.36 -> even the peak stays
                // LIGHT (max possible 0.36).
                const h2 = magerie.canvas!.create(16, 16)!
                const l2 = h2.addLayer()
                const t2id = h2.layerTextureId(l2)
                h2.beginStroke(l2, heightOpts({ grainTextureId: grain }))
                h2.dab(8, 8, 6, 0.2, 0)
                h2.commitStroke()
                const t2 = magerie.gpu!.readbackTexture(t2id)!
                let maxA = 0
                for (let i = 3; i < t2.data.length; i += 4) maxA = Math.max(maxA, t2.data[i])
                h2.release()
                expect(maxA).toBeLessThan(120)
                expect(maxA).toBeGreaterThan(15)
            } finally {
                magerie.gpu!.releaseTexture(grain)
            }
        })

        test("scrubbing fills FOLLOWING the grain structure (coherent bites)", () => {
            // The buildup mechanism is a COHERENT per-dab depth bite: a dab
            // occasionally cuts deeper into the tooth, so scrub coverage
            // arrives as grain-shaped patches (never per-pixel noise). Three
            // model-honest pins on a two-level grain (0.2 deep / 0.549 near):
            //   1. ORDERING (exact, any realized bites): higher grain texels
            //      never end up lighter than lower ones.
            //   2. PROGRESSION: a scrub with buildup deepens the near-cut
            //      texels beyond the single-pass base band.
            //   3. ANTI-HAZE: without buildup the deep valley holds ZERO
            //      alpha - no translucent wash.
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const v = x < 4 ? 51 : 140
                    const i = (y * 8 + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            const grain = magerie.gpu!.createTextureFromRGBA(bytes, 8, 8)

            function paint(dabs: number, buildup: number): { near: number; deep: number } {
                const handle = magerie.canvas!.create(16, 16)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, heightOpts({ grainTextureId: grain, buildup }))
                for (let i = 0; i < dabs; i++) {
                    handle.dab(8 + (i * 0.017) % 0.9, 8 + (i * 0.023) % 0.9, 6, 0.4, 0)
                }
                handle.commitStroke()
                const tex = magerie.gpu!.readbackTexture(layerTex)!
                handle.release()
                let near = 0, deep = 0, n = 0
                for (let y = 6; y <= 10; y++) {
                    for (const x of [5, 6, 7]) { near += tex.data[(y * tex.width + x) * 4 + 3]; n++ }
                }
                near /= n; n = 0
                for (let y = 6; y <= 10; y++) {
                    for (const x of [9, 10, 11]) { deep += tex.data[(y * tex.width + x) * 4 + 3]; n++ }
                }
                deep /= n
                return { near, deep }
            }

            try {
                const single = paint(1, 0)
                // Realistic scrub length; the frequent-shallow bite retune
                // (field 2026-08-19: rare-deep bites read as scattered dark
                // dots) deliberately made each event subtle, so the pin is
                // SELF-CONTROLLED at equal dab counts - buildup vs not -
                // instead of demanding a large jump over one dab.
                const scrubbedFlat = paint(240, 0)
                const scrubbed = paint(240, 0.3)
                // 1. Structure (deterministic): subtract grades by grain
                // height - the higher texel carries real ink, the deep
                // valley is under the lift at this pressure.
                expect(single.near).toBeGreaterThan(single.deep + 40)
                expect(single.deep).toBeLessThan(8)
                // 2. Ordering under scrub - never inverted (equality allowed
                // once both saturate).
                expect(scrubbed.near).toBeGreaterThan(scrubbed.deep - 1)
                // 3. Progression - with buildup, the same scrub ends darker
                // than without it (bites + deposits are the ONLY difference;
                // this stays RED if the bite mechanism goes inert).
                expect(scrubbed.near).toBeGreaterThan(scrubbedFlat.near + 5)
                expect(scrubbed.near).toBeGreaterThan(single.near)
            } finally {
                magerie.gpu!.releaseTexture(grain)
            }
        })

        test("Depth Min: hard pressure crushes the tooth to solid", () => {
            // Two-level grain (0.2 deep / 0.8 peak), depth 1. The crush law:
            // depth slides Depth -> DepthMin by smoothstep(0.7, 1, pen) (the
            // gate opens only in the top ~30% of pressure - a mid-pressure
            // gate smoothed the whole working range watery, field
            // 2026-08-20). At pen 0.9 (gate 0.74) with min 0 the valley
            // saturates, while WITHOUT the param the same dab leaves it at
            // 1.62 - 0.8 = 0.82. At pen 0.8 the gate has barely opened -
            // the control pin keeps this RED against an inert param AND
            // pins the late gate itself.
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const v = x < 4 ? 51 : 204
                    const i = (y * 8 + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            const grain = magerie.gpu!.createTextureFromRGBA(bytes, 8, 8)

            function valleyAt(extra: Record<string, unknown>, pen = 0.8): number {
                const handle = magerie.canvas!.create(16, 16)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, { ...heightOpts({ grainTextureId: grain }), ...extra })
                handle.dab(8, 8, 6, pen, 0)
                handle.commitStroke()
                const tex = magerie.gpu!.readbackTexture(layerTex)!
                handle.release()
                // (10, 8) maps to the DEEP half of the tiled 8x8 grain
                // (10 mod 8 = 2 < 4 -> byte 51), same as the subtract-law pin.
                return alphaAt(tex, 10, 8)
            }

            try {
                // Control: without the crush, pen 0.8 leaves the deep texel
                // mid-dark (lift 1.44 - recess 0.8 = 0.64).
                const uncrushed = valleyAt({})
                expect(uncrushed).toBeGreaterThan(140)
                expect(uncrushed).toBeLessThan(185)

                // Late gate: at pen 0.8 the crush has barely opened (gate
                // smoothstep(0.7,1,0.8) = 0.26 -> depth 0.74 -> alpha 0.85)
                // - mid-firm marks keep most of their tooth.
                const midFirm = valleyAt({ grainDepthMin: 0 })
                expect(midFirm).toBeGreaterThan(190)
                expect(midFirm).toBeLessThan(235)

                // Crush at pen 0.9: gate 0.74 -> depth 0.26 -> saturates.
                expect(valleyAt({ grainDepthMin: 0 }, 0.9)).toBeGreaterThan(240)

                // Identity: min == depth is exactly the no-crush law.
                expect(valleyAt({ grainDepthMin: 1.0 })).toBe(uncrushed)
            } finally {
                magerie.gpu!.releaseTexture(grain)
            }
        })

        test("grainDetail is live: mip bias changes the mark on a mipped grain", () => {
            // The bias only exists where the grain has mips — synthetic
            // createTextureFromRGBA textures are single-level and clamp every
            // LOD to 0, so this pin loads the real graphite grain through the
            // mipped file loader (both platforms; CMake copies the asset next
            // to the binary and the resolver probes the candidate ladder).
            const grainId = resolveGrainTextureForNative("assets/brush-grains/graphite.jpg")
            if (!grainId) throw new Error("graphite.jpg did not resolve — mipped-grain discriminator has no teeth")

            function paint(detail: number | undefined): Uint8Array {
                const handle = magerie.canvas!.create(32, 32)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, {
                    ...heightOpts({ grainTextureId: grainId }),
                    // Native multiplier 0.25 = 4x minification: Nyquist LOD 2,
                    // so the 0..-2 detail bias has its full range to move.
                    grainScale: 0.25,
                    ...(detail === undefined ? {} : { grainDetail: detail }),
                })
                handle.dab(16, 16, 10, 0.5, 0)
                handle.commitStroke()
                const tex = magerie.gpu!.readbackTexture(layerTex)!
                handle.release()
                return tex.data
            }

            // Discriminator: exact-band (0) vs max-tooth (1) must render
            // differently — the param reaches the kernel.
            const soft = paint(0)
            const sharp = paint(1)
            let diff = 0
            for (let i = 3; i < soft.length; i += 4) diff += Math.abs(soft[i] - sharp[i])
            expect(diff).toBeGreaterThan(100)

            // Default identity: omitted == explicit 0.5, byte-exact (the
            // pre-param kernels shipped with a hardcoded -1 bias).
            const omitted = paint(undefined)
            const half = paint(0.5)
            let mismatches = 0
            for (let i = 0; i < omitted.length; i++) {
                if (omitted[i] !== half[i]) mismatches++
            }
            expect(mismatches).toBe(0)
        })

        test("the tip samples full-band in height mode, one level sharper in multiply", () => {
            // ca8cd97a: height mode reads the tip at its footprint LOD + 0.25,
            // multiply mode at LOD - 1 (#309). A 64 px tip with a white level
            // 0 and every smaller level black shows the LOD in the coverage:
            // trilinear between levels 0 and 1 leaves shape alpha = 1 - LOD
            // below LOD 1, and 0 from LOD 1 up. The D3D textured stamp read
            // LOD - 1 in both modes until 2026-10-10.
            const gpu = magerie.gpu!
            const level0 = gpu.createBlankTexture(64, 64, 1, 1, 1, 1)
            const smaller: string[] = []
            for (let s = 32; s >= 1; s >>= 1) smaller.push(gpu.createBlankTexture(s, s, 0, 0, 0, 1))
            const tip = gpu.buildMipChain!(level0, smaller)
            gpu.releaseTexture(level0)
            for (const id of smaller) gpu.releaseTexture(id)
            if (!tip) throw new Error("buildMipChain failed: a tip without mips cannot show its LOD")
            const white = gpu.createBlankTexture(8, 8, 1, 1, 1, 1)

            // Centre alpha of two dabs far apart, each on a pixel centre.
            // Unbatched runs the per-dab kernel; batched, the fused one (two
            // dabs on the float stroke buffer).
            function centres(radius: number, grainApply: "height" | "multiply", batched: boolean): number[] {
                const handle = magerie.canvas!.create(160, 64)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, heightOpts({
                    grainApply, grainTextureId: white, brushShapeTextureId: tip, hardness: 0,
                    // White grain: the height cut passes everything; multiply
                    // ignores the grain outright.
                    grainDepth: grainApply === "height" ? 1 : 0,
                }))
                if (batched) handle.beginDabBatch()
                handle.dab(40.5, 32.5, radius, 1.0, 0)
                handle.dab(120.5, 32.5, radius, 1.0, 0)
                if (batched) handle.endDabBatch()
                handle.commitStroke()
                const tex = gpu.readbackTexture(layerTex)!
                handle.release()
                return [alphaAt(tex, 40, 32), alphaAt(tex, 120, 32)]
            }

            try {
                for (const batched of [false, true]) {
                    // Radius 24: 64 texels over 48 px, log2 = 0.415.
                    // Multiply LOD 0: the white level alone, full coverage
                    // (liveness: the tip and its level 0 reach the kernel).
                    for (const a of centres(24, "multiply", batched)) expect(a).toBeGreaterThan(250)
                    // Height LOD 0.665: shape 0.335, silhouette mask
                    // smoothstep(0.15, 0.45, 0.335) = 0.672, alpha ~171.
                    for (const a of centres(24, "height", batched)) {
                        expect(a).toBeGreaterThan(150)
                        expect(a).toBeLessThan(195)
                    }
                    // Radius 12: log2 = 1.415. Multiply LOD 0.415: alpha ~149.
                    for (const a of centres(12, "multiply", batched)) {
                        expect(a).toBeGreaterThan(130)
                        expect(a).toBeLessThan(170)
                    }
                    // Height LOD 1.665: black levels only, nothing lands.
                    for (const a of centres(12, "height", batched)) expect(a).toBeLessThan(6)
                }
                // Both kernels share the per-dab constants: identical bytes.
                expect(centres(24, "height", true)).toEqual(centres(24, "height", false))
                expect(centres(12, "multiply", true)).toEqual(centres(12, "multiply", false))
            } finally {
                gpu.releaseTexture(tip)
                gpu.releaseTexture(white)
            }
        })

        test("pressure is penetration: hard press cuts into the valleys", () => {
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const v = x < 4 ? 51 : 204
                    const i = (y * 8 + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            const grain = magerie.gpu!.createTextureFromRGBA(bytes, 8, 8)
            try {
                const handle = magerie.canvas!.create(16, 16)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, heightOpts({ grainTextureId: grain }))
                handle.dab(8, 8, 6, 1.0, 0)   // lift 1.8 - 0.8 = 1.0: saturates
                handle.commitStroke()
                const tex = magerie.gpu!.readbackTexture(layerTex)!
                const valley = alphaAt(tex, 10, 8)
                handle.release()
                expect(valley).toBeGreaterThan(240)
            } finally {
                magerie.gpu!.releaseTexture(grain)
            }
        })

        test("a mouse Pencil stroke keeps the tooth; a hard pen stroke goes solid (#861)", () => {
            // The whole chain from the Pencil recipe: its dabs (StrokeCoordinator,
            // mouse vs pen, both at the 1.0 a mouse reports) through the height
            // kernel with the Pencil's crush (depth 1, Depth Min 0), over the
            // two-level grain. Before the fix the mouse stroke was the hard one.
            const bytes = new Uint8Array(8 * 8 * 4)
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const v = x < 4 ? 51 : 204
                    const i = (y * 8 + x) * 4
                    bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = 255
                }
            }
            const grain = magerie.gpu!.createTextureFromRGBA(bytes, 8, 8)
            const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
            const def: Record<string, unknown> = { ...pencil.recipe }
            for (const m of pencil.macros) Object.assign(def, m.apply(m.defaultValue))
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const settings = brushDefinitionToSettings(def as any, 20, { r: 0, g: 0, b: 0 }, 1)

            /** The stroke's alpha along its centre row, x 16..39 (smoothing ends
             *  the stroke short of its last sample, near x 41). */
            function centreRow(deviceClass: "mouse" | "pen"): number[] {
                const dabs: Dab[] = []
                const coord = new StrokeCoordinator((d: Dab) => { dabs.push({ ...d }) })
                coord.setCatchupEnabled(false)
                coord.beginStroke(8, 8, 1, settings, `pencil-${deviceClass}`, undefined, 0, 0, deviceClass)
                for (let x = 16; x <= 56; x += 8) coord.strokeTo(x, 8, 1)
                coord.endStroke()
                expect(dabs.length).toBeGreaterThan(10)
                const handle = magerie.canvas!.create(64, 16)!
                const layer = handle.addLayer()
                const layerTex = handle.layerTextureId(layer)
                handle.beginStroke(layer, heightOpts({ grainTextureId: grain, grainDepthMin: settings.grainDepthMin }))
                for (const d of dabs) handle.dab(d.x, d.y, d.size, d.dabOpacity, 0)
                handle.commitStroke()
                const tex = magerie.gpu!.readbackTexture(layerTex)!
                const row: number[] = []
                for (let x = 16; x < 40; x++) row.push(alphaAt(tex, x, 8))
                handle.release()
                return row
            }

            try {
                expect(settings.grainDepthMin).toBe(0)
                const pen = centreRow("pen")
                const mouse = centreRow("mouse")
                // A hard pen crushes the tooth: solid along the whole row.
                expect(Math.min(...pen)).toBeGreaterThan(240)
                // The mouse painted (peaks inked) but left the valleys open.
                expect(Math.max(...mouse)).toBeGreaterThan(100)
                expect(Math.min(...mouse)).toBeLessThan(60)
            } finally {
                magerie.gpu!.releaseTexture(grain)
            }
        })
    },
)
