// Taper paint e2e — StrokeCoordinator -> native canvas -> committed pixels.
//
// Unit tests (brush-preview.test.tsx) pin the dab SEQUENCE the coordinator
// produces, and canvas-native-binding pins clearStrokeLayer at the pixel
// level. This test closes the seam between them: it wires a StrokeCoordinator
// to a real native CanvasHandle exactly the way usePainting does (onDab stamps
// via begin/dab; onBeforeRestamp resets via clearStrokeLayer each event for
// the tip-relative end-taper re-render), paints a horizontal stroke, commits,
// and reads back the pixels — proving end taper actually narrows the painted
// tail through the production paint path.

import { describe, test, expect } from "./framework"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import { createDefaultBrushDefinition, type BrushSettings } from "../src/brush"
import { brushDefinitionToSettings } from "../src/brush-library"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"

forEachStrokeEngine("taper paint e2e (StrokeCoordinator -> native pixels)", (engine) => {
    const W = 220, H = 64, Y = 32, X0 = 14, X1 = 206

    interface Readback { data: Uint8Array; width: number; height: number }

    /** Paint a solid horizontal stroke with the given end taper through the
     *  real coordinator -> native canvas path (re-render-from-buffer when
     *  taperEndLength > 0, exactly as usePainting drives it), commit, read back. */
    function paintStroke(taperEndLength: number): Readback {
        const handle = magerie.canvas!.create(W, H)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)

        // Solid round brush: no pressure dynamics, full opacity, tight spacing.
        const settings: BrushSettings = brushDefinitionToSettings(
            {
                ...createDefaultBrushDefinition(),
                sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1,
                spacing: 0.05, taperEndLength, taperSize: 1, taperTip: 0,
            },
            6, { r: 1, g: 0, b: 0 }, 1,
        )
        const opts = brushSettingsToCanvasStrokeOpts(settings)

        let begun = false
        const coord = coordinatorOn(engine, 
            (dab) => {
                if (!begun) { handle.beginStroke(layer, opts); begun = true }
                handle.dab(dab.x, dab.y, dab.size, dab.dabOpacity, dab.rotation)
            },
            // Tip-relative re-render reset: the coordinator fires this before
            // re-stamping the whole buffer each event (and at lift).
            () => { handle.clearStrokeLayer() },
        )

        // Fast cadence (5ms/step) so the end-taper velocity gate engages (a
        // slow lift would gate it off). Both strokes share the cadence, so the
        // velocity layer cancels and the coverage difference is the geometric
        // end taper.
        coord.beginStroke(X0, Y, 1.0, settings, "taper-e2e", 0)
        const steps = 24
        for (let i = 1; i <= steps; i++) {
            coord.strokeTo(X0 + (X1 - X0) * (i / steps), Y, 1.0, i * 0.005)
        }
        coord.endStroke()
        if (begun) handle.commitStroke()

        const tex = magerie.gpu!.readbackTexture(layerTex)! as Readback
        handle.release()
        return tex
    }

    /** Count opaque (alpha > 128) texels in a column. */
    function columnCoverage(tex: Readback, x: number): number {
        let n = 0
        for (let y = 0; y < tex.height; y++) {
            if (tex.data[(y * tex.width + x) * 4 + 3] > 128) n++
        }
        return n
    }

    /** Total opaque texels across the whole canvas. */
    function totalCoverage(tex: Readback): number {
        let n = 0
        for (let i = 3; i < tex.data.length; i += 4) {
            if (tex.data[i] > 128) n++
        }
        return n
    }

    test("end taper removes tail pixels (tapered stroke covers less than flat)", () => {
        // Scale-independent: end taper narrows (and at taperTip 0, ends in a
        // point), so a tapered stroke must paint strictly fewer opaque texels
        // than the same stroke without taper. Avoids assuming where the taper
        // zone falls (which depends on TAPER_LENGTH_SCALE).
        const tapered = totalCoverage(paintStroke(0.6))
        const flat = totalCoverage(paintStroke(0))
        expect(flat).toBeGreaterThan(0)
        expect(tapered).toBeLessThan(flat)
    })

    test("end taper leaves the stroke start unchanged", () => {
        // End taper only thins the trailing stretch; a column near the start
        // (well before any taper zone) is identical with and without taper.
        const tapered = paintStroke(0.6)
        const flat = paintStroke(0)
        const startX = X0 + 12  // a few px past the start cap, full width for both
        const startTapered = columnCoverage(tapered, startX)
        const startFlat = columnCoverage(flat, startX)
        expect(startFlat).toBeGreaterThan(0)
        expect(Math.abs(startTapered - startFlat)).toBeLessThanOrEqual(2)
    })
})

describe("dab batch mode (#39): BeginDabBatch/EndDabBatch == per-dab", () => {
    const W = 96, H = 96
    interface Readback { data: Uint8Array; width: number; height: number }

    // Overlapping dabs with VARYING opacity, so a dropped dab OR a reorder
    // would change the composited result - the equivalence test pins both flush
    // correctness AND birth-order preservation through the batch.
    const DABS: Array<[number, number, number, number]> = [
        [30, 48, 11, 1.0], [38, 48, 11, 0.7], [46, 48, 11, 1.0],
        [54, 48, 11, 0.7], [62, 48, 11, 1.0], [48, 40, 10, 0.8], [48, 56, 10, 0.8],
    ]

    function paint(batched: boolean): Readback {
        const settings: BrushSettings = brushDefinitionToSettings(
            {
                ...createDefaultBrushDefinition(),
                sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1, spacing: 0.05,
            },
            22, { r: 1, g: 0, b: 0 }, 1,
        )
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        const handle = magerie.canvas!.create(W, H)!
        const layer = handle.addLayer()
        const layerTex = handle.layerTextureId(layer)
        handle.beginStroke(layer, opts)
        if (batched) handle.beginDabBatch()
        for (const [x, y, rad, op] of DABS) handle.dab(x, y, rad, op, 0)
        if (batched) handle.endDabBatch()
        handle.commitStroke()
        const tex = magerie.gpu!.readbackTexture(layerTex)! as Readback
        handle.release()
        return tex
    }

    test("batched dabs commit byte-identical pixels to the per-dab path", () => {
        const perDab = paint(false)
        const batched = paint(true)
        expect(batched.width).toBe(perDab.width)
        expect(batched.height).toBe(perDab.height)
        // Sanity: the dabs actually painted something (not two blank canvases).
        let opaque = 0
        for (let i = 3; i < perDab.data.length; i += 4) if (perDab.data[i] > 0) opaque++
        expect(opaque).toBeGreaterThan(0)
        // Equivalence: every byte matches. A wrong layer, dropped dab, swapped
        // textured branch, wrong bbox, or reorder would diverge here.
        let diff = 0
        for (let i = 0; i < perDab.data.length; i++) if (perDab.data[i] !== batched.data[i]) diff++
        expect(diff).toBe(0)
    })
})
