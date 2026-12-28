// Brush Simple-mode recipe liveness + contact sheet (#552 Phase 2).
//
// Every category baseline AND every macro extreme (t=0 / t=1, others at
// default) must render a NON-BLANK auto-preview — a recipe that renders
// nothing is worse than no category chip. The same pass composites all tiles
// into one contact-sheet PNG for human curve review:
//
//   build/brush-simple-contact-sheet.png
//   rows = categories (BRUSH_CATEGORIES order)
//   cols = baseline | m1@0 | m1@1 | m2@0 | m2@1 | ... (per-category macro count)
//
// Headless texture note: loadImageFromFile resolves relative paths
// differently per launch mode, so the shape path is probed against known
// candidates; the liveness gate asserts the probe found one (otherwise every
// textured tile silently falls back to a procedural circle and the test
// stops proving the recipes' real look).

import { describe, describeIf, test, expect, repoPath } from "./framework"
import { isGPUAvailable, createGPUContext, type GPUContext } from "../src/pipeline"
import type { BrushGPU, BrushDefinition, BrushSettings } from "../src/brush"
import { generateAutoPreview } from "../src/node-graph"
import { brushDefinitionToSettings } from "../src/brush-library"
import { BRUSH_CATEGORIES, type BrushCategoryDef } from "../src/brush-simple"

const TILE_W = 240
const TILE_H = 160
// Baseline + 2 extremes per macro; sized to the largest category (ink has 4).
const COLS = 1 + 2 * Math.max(...BRUSH_CATEGORIES.map(c => c.macros.length))

/** The repo's brush shapes, checked to load: a tile whose shape fails to load
 *  falls back to a procedural circle and renders without its texture. */
function shapePathPrefix(gpu: GPUContext): string {
    const prefix = repoPath("assets/brush-shapes/")
    if (!gpu.loadImageFromFile(`${prefix}charcoal.jpg`)) throw new Error(`${prefix}charcoal.jpg did not load`)
    return prefix
}

/** Baseline params for a category: recipe + every macro at its default. */
function baselineDefinition(cat: BrushCategoryDef): BrushDefinition {
    const def: Record<string, unknown> = { ...cat.recipe }
    for (const m of cat.macros) Object.assign(def, m.apply(m.defaultValue))
    return def as unknown as BrushDefinition
}

function tileSettings(
    def: BrushDefinition,
    shapePrefix: string | undefined,
): BrushSettings {
    const settings = brushDefinitionToSettings(def, 14, { r: 0, g: 0, b: 0 }, 1)
    if (def.shapeAssetPath && shapePrefix) {
        settings.shapeTexturePath = shapePrefix + def.shapeAssetPath.slice("assets/brush-shapes/".length)
    }
    return settings
}

describeIf(isGPUAvailable(), "brush simple recipes (#552)", () => {
    test("every category x macro extreme renders non-blank; contact sheet written", () => {
        const gpu = createGPUContext()!
        const shapePrefix = shapePathPrefix(gpu)

        const rows = BRUSH_CATEGORIES.length
        // White-filled: with per-category macro counts, short rows leave
        // unused cells — zero-init rendered them as black blocks.
        const sheet = new Uint8Array(COLS * TILE_W * rows * TILE_H * 4).fill(255)
        const sheetW = COLS * TILE_W
        const failures: string[] = []

        const renderTile = (row: number, col: number, label: string, def: BrushDefinition) => {
            const settings = tileSettings(def, shapePrefix)
            const texId = generateAutoPreview(gpu as unknown as BrushGPU, TILE_W, TILE_H, settings)
            if (!texId) { failures.push(`${label}: generateAutoPreview returned nothing`); return }
            const rb = gpu.readbackTexture(texId)
            gpu.releaseTexture(texId)
            if (!rb) { failures.push(`${label}: readback failed`); return }
            // Non-blank gate: the stroke paints on a white base, so count
            // VISIBLE texels (r < 230; channel-order invariant — the stroke
            // is grayscale). Deliberately a visibility bar, not a darkness
            // bar: soft airbrush passes and soaked watercolor washes are
            // legitimately pale, but a truly blank tile counts ~0.
            let inked = 0
            for (let i = 0; i < rb.data.length; i += 4) {
                if (rb.data[i] < 230) inked++
            }
            if (inked < 400) failures.push(`${label}: only ${inked} inked texels (blank-ish)`)
            // Blit into the sheet.
            const x0 = col * TILE_W
            const y0 = row * TILE_H
            for (let y = 0; y < TILE_H; y++) {
                const src = y * TILE_W * 4
                const dst = ((y0 + y) * sheetW + x0) * 4
                sheet.set(rb.data.subarray(src, src + TILE_W * 4), dst)
            }
        }

        BRUSH_CATEGORIES.forEach((cat, row) => {
            const base = baselineDefinition(cat)
            renderTile(row, 0, `${cat.id} baseline`, base)
            cat.macros.forEach((m, mi) => {
                renderTile(row, 1 + mi * 2, `${cat.id}/${m.key}@0`, { ...base, ...m.apply(0) })
                renderTile(row, 2 + mi * 2, `${cat.id}/${m.key}@1`, { ...base, ...m.apply(1) })
            })
        })

        // Write the contact sheet for human review (best-effort side artifact;
        // the assertions above are the gate).
        const sheetTex = gpu.createTextureFromRGBA(sheet, sheetW, rows * TILE_H)
        if (sheetTex) {
            const png = gpu.encodeTextureToPng?.(sheetTex)
            gpu.releaseTexture(sheetTex)
            if (png && png.byteLength > 0) {
                const buf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
                magerie.fs.writeFileBuffer("brush-simple-contact-sheet.png", buf)
            }
        }

        if (failures.length > 0) {
            // The runner truncates multi-line error text; log the list so it
            // lands in build/Release/magerie_test_output.txt.
            for (const f of failures) console.log(`[recipe-fail] ${f}`)
            throw new Error(`${failures.length} blank/failed recipe tiles — see [recipe-fail] lines in magerie_test_output.txt`)
        }
    })

    test("category baselines are visually distinct from each other", () => {
        // Cheap distinctness gate: no two category baselines may produce a
        // near-identical dark-texel count AND identical shape asset. Catches
        // copy-paste recipes that forgot to change the character params.
        const gpu = createGPUContext()!
        const shapePrefix = shapePathPrefix(gpu)
        const seen = new Map<string, string>()
        for (const cat of BRUSH_CATEGORIES) {
            const def = baselineDefinition(cat)
            const settings = tileSettings(def, shapePrefix)
            const texId = generateAutoPreview(gpu as unknown as BrushGPU, TILE_W, TILE_H, settings)
            expect(texId).toBeDefined()
            const rb = gpu.readbackTexture(texId!)
            gpu.releaseTexture(texId!)
            let inked = 0
            for (let i = 0; i < rb!.data.length; i += 4) if (rb!.data[i] < 230) inked++
            const key = `${def.shapeAssetPath ?? "circle"}:${inked}`
            const prev = seen.get(key)
            if (prev) throw new Error(`categories "${prev}" and "${cat.id}" render identically (${key})`)
            seen.set(key, cat.id)
        }
    })
})
