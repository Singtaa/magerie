// NativeStrokeSession — end-to-end verification of the stroke lifecycle
// the wrapper exposes on top of `magerie.canvas`. Pins the boundary: dab
// takes resolved values (radius, opacity, rotation), no native dynamics
// math.

import { describe, test, expect } from "./framework"
import {
    NativeStrokeSession,
    createNativeStrokeSession,
} from "../src/canvas"
import { applyWetMix, Rng } from "../src/brush"
import type { CanvasStrokeOpts } from "../src/magerie"

const baseOpts = (
    color: { r: number; g: number; b: number; a: number },
    extras: Partial<CanvasStrokeOpts> = {},
): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1,
    blendMode: "normal",
    color,
    ...extras,
})

describe("NativeStrokeSession (N2d-skeleton)", () => {
    test("create / dab / commit paints pixels end-to-end", () => {
        const session = createNativeStrokeSession(32, 32)
        expect(session).not.toBeNull()
        expect(session!.isActive).toBe(false)

        // Add a layer via the underlying handle (session intentionally
        // exposes only the stroke lifecycle; layer ops live on the
        // CanvasHandle directly).
        const handle = magerie.canvas!.get(session!.canvasId)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        expect(session!.begin(layer, baseOpts({ r: 1, g: 0, b: 0, a: 1 }, { size: 16 }))).toBe(true)
        expect(session!.isActive).toBe(true)
        session!.dab(16, 16, 8, 1, 0)
        const result = session!.commit()
        expect(result).not.toBeNull()
        expect(result!.layerId).toBe(layer)
        expect(session!.isActive).toBe(false)

        const tex = magerie.gpu!.readbackTexture(layerTex)!
        const c = (16 * tex.width + 16) * 4
        expect(tex.data[c + 0]).toBeGreaterThan(0) // red
        expect(tex.data[c + 3]).toBeGreaterThan(0) // alpha

        session!.release()
    })

    test("cancel restores pre-stroke pixels", () => {
        const session = createNativeStrokeSession(16, 16)!
        const handle = magerie.canvas!.get(session.canvasId)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Baseline: paint green.
        session.begin(layer, baseOpts({ r: 0, g: 1, b: 0, a: 1 }))
        session.dab(8, 8, 6, 1, 0)
        session.commit()
        const baseline = magerie.gpu!.readbackTexture(layerTex)!
        const bIdx = (8 * baseline.width + 8) * 4
        const baselineGreen = baseline.data[bIdx + 1]

        // Begin red, cancel — pixels should revert to baseline.
        session.begin(layer, baseOpts({ r: 1, g: 0, b: 0, a: 1 }))
        session.dab(8, 8, 6, 1, 0)
        session.cancel()
        expect(session.isActive).toBe(false)

        const restored = magerie.gpu!.readbackTexture(layerTex)!
        expect(restored.data[bIdx + 1]).toBe(baselineGreen)
        expect(restored.data[bIdx + 0]).toBe(0)  // no red survived

        session.release()
    })

    test("setSelectionMask clips the dab, and clearing it lifts the clip", () => {
        const session = createNativeStrokeSession(16, 16)!
        const handle = magerie.canvas!.get(session.canvasId)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)
        const alphaAt = (x: number, y: number) => {
            const t = magerie.gpu!.readbackTexture(layerTex)!
            return t.data[(y * t.width + x) * 4 + 3]
        }
        const paint = () => {
            session.begin(layer, baseOpts({ r: 1, g: 0, b: 0, a: 1 }))
            session.dab(8, 8, 4, 1, 0)
            session.commit()
        }

        // An empty selection: the dab lands nowhere.
        const empty = magerie.gpu!.createBlankTexture(16, 16, 0, 0, 0, 0)
        session.setSelectionMask(empty)
        paint()
        expect(alphaAt(8, 8)).toBe(0)

        // Cleared: the same dab paints.
        session.setSelectionMask("")
        paint()
        expect(alphaAt(8, 8)).toBeGreaterThan(0)

        magerie.gpu!.releaseTexture(empty)
        session.release()
    })

    test("the constructor wraps an existing canvas handle", () => {
        // (Null without `magerie.canvas`: type-level only, untestable in-process.)
        const session = new NativeStrokeSession(magerie.canvas!.create(8, 8)!)
        expect(session.canvasId.startsWith("canvas-")).toBe(true)
        session.release()
    })

    // Layer, history and texture surface

    test("addLayer / removeLayer / listLayers forward to canvas", () => {
        const session = createNativeStrokeSession(16, 16)!
        expect(session.listLayers()).toEqual([])
        const a = session.addLayer()
        const b = session.addLayer()
        expect(session.listLayers()).toEqual([a, b])
        expect(session.removeLayer(a)).toBe(true)
        expect(session.listLayers()).toEqual([b])
        session.release()
    })

    test("activeLayerId / setActiveLayer / currentTextureId", () => {
        const session = createNativeStrokeSession(16, 16)!
        const a = session.addLayer()
        const b = session.addLayer()
        // First addLayer becomes active by default.
        expect(session.activeLayerId).toBe(a)
        const aTex = session.currentTextureId
        expect(aTex).not.toBe("")
        session.setActiveLayer(b)
        expect(session.activeLayerId).toBe(b)
        expect(session.currentTextureId).not.toBe(aTex)
        session.release()
    })

    test("undo / redo / historyCursor / historySize forward through", () => {
        const session = createNativeStrokeSession(16, 16)!
        const layer = session.addLayer()
        expect(session.historyCursor()).toBe(0)

        session.begin(layer, baseOpts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        session.dab(8, 8, 5, 1, 0)
        session.commit()
        expect(session.historyCursor()).toBe(1)
        expect(session.historySize()).toBe(1)

        expect(session.undo()).toBe(true)
        expect(session.historyCursor()).toBe(0)
        expect(session.historySize()).toBe(1)
        expect(session.redo()).toBe(true)
        expect(session.historyCursor()).toBe(1)
        session.clearHistory()
        expect(session.historySize()).toBe(0)
        session.release()
    })

    test("clear() blanks the active layer with undo", () => {
        const session = createNativeStrokeSession(16, 16)!
        const layer = session.addLayer()
        const tex = session.currentTextureId

        session.begin(layer, baseOpts({ r: 1, g: 0, b: 0, a: 1 }, { size: 10 }))
        session.dab(8, 8, 5, 1, 0)
        session.commit()
        const painted = magerie.gpu!.readbackTexture(tex)!
        expect(painted.data[(8 * painted.width + 8) * 4 + 0]).toBeGreaterThan(100)

        session.clear()
        const cleared = magerie.gpu!.readbackTexture(tex)!
        expect(cleared.data[(8 * cleared.width + 8) * 4 + 3]).toBeLessThan(10)
        expect(session.historyCursor()).toBe(2)  // paint + clear
        // Undo brings the paint back.
        session.undo()
        const restored = magerie.gpu!.readbackTexture(tex)!
        expect(restored.data[(8 * restored.width + 8) * 4 + 0]).toBeGreaterThan(100)
        session.release()
    })

    test("replaceCanvas swaps in external texture with undo", () => {
        const session = createNativeStrokeSession(16, 16)!
        const layer = session.addLayer()
        const tex = session.currentTextureId

        // Build a synthetic source: 16×16 opaque blue.
        const blue = magerie.gpu!.createBlankTexture(16, 16, 0, 0, 1, 1)
        session.replaceCanvas(blue)
        const replaced = magerie.gpu!.readbackTexture(tex)!
        expect(replaced.data[(8 * replaced.width + 8) * 4 + 2]).toBeGreaterThan(200)  // blue
        expect(session.historyCursor()).toBe(1)

        // Undo: back to original transparent layer.
        session.undo()
        const undone = magerie.gpu!.readbackTexture(tex)!
        expect(undone.data[(8 * undone.width + 8) * 4 + 3]).toBeLessThan(10)

        magerie.gpu!.releaseTexture(blue)
        session.release()
    })

    test("wet-mix opacity (applyWetMix → dab) reduces final alpha vs. raw dab", () => {
        // Pins the production wet-mix flow: StrokeCoordinator
        // resolves per-dab opacity through `applyWetMix` before
        // handing it to the wrapper's dab(). With dilution > 0 the
        // effective opacity drops, and the on-canvas alpha drops in
        // proportion. No native plumbing required — the math lives
        // in JS, the wrapper just forwards.

        const sessionFull = createNativeStrokeSession(16, 16)!
        const handleFull = magerie.canvas!.get(sessionFull.canvasId)!
        const layerFull = handleFull.addLayer()
        sessionFull.begin(layerFull, baseOpts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 }))
        sessionFull.dab(8, 8, 6, 1.0, 0)
        sessionFull.commit()
        const full = magerie.gpu!.readbackTexture(handleFull.layerTextureId(layerFull))!
        const fullA = full.data[(8 * full.width + 8) * 4 + 3]
        sessionFull.release()

        // Now mimic StrokeCoordinator's wet-mix fold: half dilution
        // halves opacity at the per-dab level.
        const sessionWet = createNativeStrokeSession(16, 16)!
        const handleWet = magerie.canvas!.get(sessionWet.canvasId)!
        const layerWet = handleWet.addLayer()
        const dilOpts = baseOpts({ r: 1, g: 0, b: 0, a: 1 }, { size: 12 })
        // `dilution: 0.5` halves the effective opacity (jitter=0).
        // applyWetMix's signature uses BrushSettings from
        // brush/types.ts, not CanvasStrokeOpts — but the only fields
        // it reads are dilution/charge/attack/wetnessJitter/size, all
        // of which we provide. Cast keeps the type checker happy.
        const settings = { size: 12, dilution: 0.5 } as unknown as Parameters<typeof applyWetMix>[1]
        const dabOpacity = applyWetMix(1.0, settings, 0, new Rng(42))
        expect(dabOpacity).toBeCloseTo(0.5, 4)
        sessionWet.begin(layerWet, dilOpts)
        sessionWet.dab(8, 8, 6, dabOpacity, 0)
        sessionWet.commit()
        const wet = magerie.gpu!.readbackTexture(handleWet.layerTextureId(layerWet))!
        const wetA = wet.data[(8 * wet.width + 8) * 4 + 3]
        sessionWet.release()

        expect(wetA).toBeGreaterThan(0)
        expect(wetA).toBeLessThan(fullA * 0.75)
    })
})
