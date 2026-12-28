// The Airbrush's one pass darkens with its size, as Procreate's Soft Airbrush
// does (27 Oct rig runs, finger touches, so full pressure): 0.80 with a mark
// 24.5 px wide, 0.843 with a mark 58.6 px wide, 0.8595 with a mark 119.8 px
// wide, 0.866 at Maximum size, a mark 204 px wide. Not a straight line: it
// rises steeply at first and most of the rise is in by 120 px. Dab spacing is a
// fraction of the diameter, so without flowSizeGain our one pass reads the
// same at every size (0.803 at Max). The shipped MAL Airbrush, one straight
// stroke at full pressure on each stroke engine, read as the rig's mark
// instrument reads darkness: the mean of the core, the middle half of the
// rows the mark fills at half its peak.

import { test, expect, describeIf, readTexture } from "./framework"
import type { Pixels } from "./framework"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import { brushDefinitionToSettings } from "../src/brush-library"
import type { BrushSettings, Dab } from "../src/brush"
import { loadMal } from "../src/mal"
import type { BrushNodeParams } from "../src/node-types"
import { isGPUAvailable } from "../src/pipeline"
import { coordinatorOn, STROKE_ENGINES } from "./test-helpers"
import type { StrokeEngineName } from "./test-helpers"

const W = 1000
const X0 = 150
const X1 = 850
/** The columns read: the middle of the stroke, no end reaches them. */
const READ_X0 = 300
const READ_X1 = 700

function airbrush(diameter: number): BrushSettings {
    const mal = loadMal()
    if (!mal.ok) throw new Error(`airbrush flow size: ${mal.error}`)
    const node = mal.registry.getNode("mal-airbrush-brush")
    if (!node) throw new Error("airbrush flow size: no mal-airbrush-brush in the bundled library")
    const params = node.params as unknown as BrushNodeParams
    const settings = brushDefinitionToSettings(params, diameter / 2 / params.sizeMax, { r: 0, g: 0, b: 0 }, 1)
    settings.shapeTexturePath = mal.registry.getBrushShapePath("mal-airbrush-brush") ?? undefined
    return settings
}

/** One stroke X0 to X1 at 720 px/s sampled at 240 Hz, pressure 1; the
 *  layer's texels. */
function paint(engine: StrokeEngineName, settings: BrushSettings, h: number): Pixels {
    const dabs: Dab[] = []
    const coordinator = coordinatorOn(engine, dab => { dabs.push(dab) }, () => { dabs.length = 0 })
    coordinator.setCatchupEnabled(true)
    const y = h / 2
    coordinator.beginStroke(X0, y, 1, settings, "airbrush-flow-size", 0, 0, 0, "pen")
    let i = 0
    for (let x = X0 + 3; x <= X1; x += 3) coordinator.strokeTo(x, y, 1, ++i / 240, 0, 0)
    coordinator.endStroke()

    const handle = magerie.canvas!.create(W, h)!
    try {
        const layer = handle.addLayer()
        const buf = new Float32Array(dabs.length * 5)
        dabs.forEach((d, k) => buf.set([d.x, d.y, d.size, d.dabOpacity, d.rotation], k * 5))
        handle.renderDabs(layer, buf, brushSettingsToCanvasStrokeOpts(settings), 5)
        return readTexture(handle.layerTextureId(layer))
    } finally {
        handle.release()
    }
}

/** The instrument's darkness and width (px at half the peak). */
function readMark(img: Pixels, h: number): { darkness: number; width: number } {
    const profile: number[] = []
    for (let y = 0; y < h; y++) {
        let s = 0
        for (let x = READ_X0; x < READ_X1; x++) s += img.at(x, y).a / 255
        profile.push(s / (READ_X1 - READ_X0))
    }
    let peakK = 0
    for (let k = 1; k < h; k++) if (profile[k] > profile[peakK]) peakK = k
    const half = profile[peakK] / 2
    const crossing = (step: 1 | -1): number => {
        for (let k = peakK; k + step >= 0 && k + step < h; k += step) {
            const a = profile[k]
            const b = profile[k + step]
            if (a >= half && b < half) return k + (step * (a - half)) / (a - b)
        }
        return step > 0 ? h - 1 : 0
    }
    const top = crossing(-1)
    const width = crossing(1) - top
    const mid = top + width / 2
    const q = Math.max(1, Math.round(width / 4))
    let sum = 0
    let n = 0
    for (let k = Math.round(mid) - q; k <= Math.round(mid) + q; k++) { sum += profile[k]; n++ }
    return { darkness: sum / n, width }
}

/** The one pass of the brush sized so its mark is `markPx` wide. */
function onePassAt(engine: StrokeEngineName, markPx: number): { darkness: number; width: number; diameter: number } {
    const h = Math.max(160, Math.ceil(markPx * 4))
    let diameter = markPx * 1.75
    let r = readMark(paint(engine, airbrush(diameter), h), h)
    for (let round = 0; round < 3; round++) {
        diameter *= markPx / r.width
        r = readMark(paint(engine, airbrush(diameter), h), h)
    }
    return { ...r, diameter }
}

describeIf(isGPUAvailable() && !!magerie.canvas, "Airbrush one pass darkens with size, as Procreate's Soft Airbrush", () => {
    for (const engine of STROKE_ENGINES) {
        test(`[${engine}] a 24.5 px mark stays 0.80`, () => {
            const r = onePassAt(engine, 24.5)
            expect(Math.abs(r.width - 24.5)).toBeLessThan(1)
            // The bound of the other three sizes: the 0.1.37 tip reads 0.017 off here, the old one under 0.01.
            expect(Math.abs(r.darkness - 0.80)).toBeLessThan(0.02)
        })

        test(`[${engine}] a 58.6 px mark reads Procreate's 0.843`, () => {
            const r = onePassAt(engine, 58.6)
            expect(Math.abs(r.width - 58.6) / 58.6).toBeLessThan(0.05)
            expect(Math.abs(r.darkness - 0.843)).toBeLessThan(0.02)
        })

        test(`[${engine}] a 119.8 px mark reads Procreate's 0.8595`, () => {
            const r = onePassAt(engine, 119.8)
            expect(Math.abs(r.width - 119.8) / 119.8).toBeLessThan(0.05)
            expect(Math.abs(r.darkness - 0.8595)).toBeLessThan(0.02)
        })

        test(`[${engine}] a 204 px mark at Max reads Procreate's 0.866`, () => {
            const r = onePassAt(engine, 204)
            expect(Math.abs(r.width - 204) / 204).toBeLessThan(0.05)
            expect(Math.abs(r.darkness - 0.866)).toBeLessThan(0.02)
        })
    }
})
