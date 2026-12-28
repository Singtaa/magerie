// Watercolor keeps its ink along a long stroke: it must not run out when the
// stroke gets a little long. Procreate's Watercolor 2 on the rig
// (rig-output/watercolor2-*): ink per 100 px flat
// within 6% over 900 px, 115 widths at 7.85 px and 36 at 25.2 px, fast and
// slow. Thin Pigment still runs dry; that end is a choice.

import { describe, describeIf, test, expect, repoPath } from "./framework"
import { hasArchive } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { isGPUAvailable, createGPUContext } from "../src/pipeline"
import { loadMal, MAL_PRESET_PREFIX } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"
import { chargeLoad, type BrushGPU } from "../src/brush"
import { presetToBrushSettings, type BrushPreset } from "../src/brush-library"
import { generateAutoPreview } from "../src/node-graph"
import { getBrushCategory, categoryParams } from "../src/brush-simple"

const SIZE = 6
const WIDTH = SIZE * 2
const loadAt = (charge: number, widths: number) => chargeLoad(charge, SIZE, widths * WIDTH)

function watercolor() {
    const c = getBrushCategory("watercolor")
    if (!c) throw new Error("no watercolor category")
    return c
}

function pigmentCharge(t: number): number {
    const m = watercolor().macros.find(x => x.key === "pigment")
    if (!m) throw new Error("no Pigment macro")
    return (m.apply(t).charge as number | undefined) ?? 1
}

function withShipped(fn: (preset: BrushPreset) => void) {
    const result = loadMal({ candidatePaths: [repoPath("assets/mal/library.mage")] })
    if (!result.ok) throw new Error(result.error)
    try {
        const id = `${MAL_PRESET_PREFIX}mal-watercolor-brush`
        const preset = getMalBrushPresets(result.registry).find(p => p.id === id)
        if (!preset) throw new Error(`${id} left the shipped MAL library`)
        fn(preset)
    } finally {
        result.registry.close()
    }
}

describe("Watercolor run-dry (recipe)", () => {
    test("the default Pigment still carries full paint at 120 widths", () => {
        expect(loadAt(categoryParams(watercolor()).charge as number, 120)).toBe(1)
    })

    test("Thin still runs dry within 16 widths; Loaded never does", () => {
        expect(loadAt(pigmentCharge(0), 16)).toBe(0)
        expect(loadAt(pigmentCharge(1), 10000)).toBe(1)
    })

    test("more Pigment never runs dry sooner", () => {
        const charges = [0, 0.2, 0.4, 0.6, 0.8, 1].map(pigmentCharge)
        expect(charges.every((c, i) => i === 0 || c >= charges[i - 1])).toBe(true)
    })
})

describeIf(hasArchive() && hasNativeFS(), "Watercolor run-dry (shipped brush)", () => {
    test("the shipped Watercolor has the recipe's charge", () => {
        withShipped(preset => {
            expect(preset.definition.charge).toBeCloseTo(categoryParams(watercolor()).charge as number, 5)
        })
    })
})

const W = 1200
const H = 80

/** Darkness (1 - red) summed down each column. */
function columnInk(data: Uint8Array): number[] {
    const ink = new Array<number>(W).fill(0)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) ink[x] += 1 - data[(y * W + x) * 4] / 255
    }
    return ink
}

const mean = (a: number[], from: number, to: number) => a.slice(from, to).reduce((s, v) => s + v, 0) / (to - from)

describeIf(hasArchive() && hasNativeFS() && isGPUAvailable(), "Watercolor run-dry (shipped brush, pixels)", () => {
    test("a 90-width stroke ends as dark as it starts", () => {
        withShipped(preset => {
            const gpu = createGPUContext()!
            const settings = presetToBrushSettings(preset, SIZE, { r: 0, g: 0, b: 0 }, 1)
            // 1080 px at 720 px/s (the rig's fast lane), pen at half pressure.
            const path = Array.from({ length: 361 }, (_, i) => ({ x: (60 + i * 3) / W, y: 0.5, pressure: 0.5, t: (i * 3 / 720) * 1000 }))
            const tex = generateAutoPreview(gpu as unknown as BrushGPU, W, H, settings, path)
            if (!tex) throw new Error("no preview texture")
            const rb = gpu.readbackTexture(tex)
            gpu.releaseTexture(tex)
            if (!rb) throw new Error("readback failed")
            const ink = columnInk(rb.data)
            const start = mean(ink, 120, 228)
            const end = mean(ink, 1012, 1120)
            expect(`start ${start > 1}`).toBe("start true")
            expect(`end/start ${(end / start).toFixed(2)} >= 0.85: ${end / start >= 0.85}`).toMatch(/: true$/)
        })
    })
})
