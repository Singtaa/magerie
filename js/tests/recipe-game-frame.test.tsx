// The Handbook's recipe "Make a game-style avatar frame"
// (website/content/docs/make-a-game-frame.md), done as the page says on the
// board with the pipeline behind it, each step asserting what the page
// promises a person will see.
//
// Checked: 1 a Shape set to Ring, Angle 360 (a full circle, no gap), Thickness
// 0.15 (a wider band); 2 a Bevel fed the shape's Distance, Distance about 70:
// the rounding meets in the middle of the band (its height peaks there, not
// flat across it); 3 a Gradient Map from the Bevel's Height, a Material with
// it on Albedo, the Bevel's Normal on Normal, Metallic 1; 4 a Material
// Preview: the lit ring reads gold (red over green over blue), and more
// Ambient, in the gear's light panel, lifts its shaded side; 5 an Alpha Merge with the lit result on RGB and the
// Shape's Image on Alpha: everything but the ring goes clear; a Drop Shadow
// puts a soft shadow just outside it, below and right where its offset
// pushes it; 6 an Image Exporter on the Drop Shadow saves a transparent PNG.
//
// Done another way than a person: the gold ramp's two stops go in through the
// board's dispatch, as the stops editor commits them (its picker has tests).
//
// Left unchecked: "a smooth, rounded edge with no stair-stepping" (beyond the
// peak in the middle), "Normal Intensity up for a pronounced bevel", "Light
// Angle and Light Elevation until the highlight sits where you want it" (a
// judgement of the eye), "ready to drop into your UI" (another app's
// business), and the "Take it further" variations.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach } from "./framework"
import type { Pixels } from "./framework"
import { releaseBoard, hoverBoard } from "./graph-content-area-harness"
import { getRect, click, getText } from "./framework/utils"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { addViaOmni, wire, typeValue, typeValueAt, pickOption, picture, ringBand, pressButton, pointBesideNode, stubSaves, readSaved, meanDiff, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { isGPUAvailable } from "../src/pipeline"

/** The pixel on the ring's circle at an angle, mid-band. */
function onRing(p: Pixels, band: { inner: number; outer: number }, degrees: number, at = 0.5) {
    const r = (band.inner + (band.outer - band.inner) * at - 0.5) * p.width
    const a = (degrees * Math.PI) / 180
    return p.at(Math.round(p.width / 2 + r * Math.cos(a)), Math.round(p.height / 2 - r * Math.sin(a)))
}

describeIf(isGPUAvailable(), "Handbook, Make a game-style avatar frame (make-a-game-frame.md)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("1. Draw the ring, 2. Bevel the edge, 3. Make it gold metal, 4. Light it, 5. Cut it out and shadow it, 6. Export", async () => {
        let api: PipelineBoardApi | null = null
        mountTestHarness(<PipelineBoard graph={{ nodes: [], connections: [] }} onReady={(a) => { api = a }} />)
        advanceFrames(2)
        const board = api!
        const area = getRect("node-graph")
        const at = (fx: number, fy: number) => hoverBoard(area.x + area.width * fx, area.y + area.height * fy)

        // 1. Draw the ring: Ring, Angle 360, Thickness about 0.15.
        at(0.08, 0.1)
        const shape = addViaOmni(board, "shape", "sdfShape")
        // Each next node goes on clear board, set from the ring: the wires pan
        // the view, so a spot fixed on the window would land on a node.
        const beside = (col: number, row: number) => pointBesideNode(shape, col, row)
        pickOption(shape, "shape", "ring")
        expect(typeValue(shape, "angle", 360)).toBe(360)
        const thin = ringBand(await picture(board, shape))
        expect(typeValue(shape, "thickness", 0.15)).toBe(0.15)
        const ring = await picture(board, shape)
        const band = ringBand(ring)
        expect(band.outer - band.inner).toBeGreaterThan(thin.outer - thin.inner)
        // A full circle: lit all the way round, clear in the middle.
        const gaps = [0, 45, 90, 135, 180, 225, 270, 315].filter(d => (onRing(ring, band, d).a ?? 255) < 128 && onRing(ring, band, d).r < 128)
        expect(gaps).toEqual([])
        const centre = ring.at(ring.width >> 1, ring.height >> 1)
        expect(centre.r).toBeLessThan(64)

        // 2. Bevel the edge: from the Distance output, Distance about 70.
        beside(1, 0)
        const bevel = addViaOmni(board, "bevel", "bevel")
        wire(board, shape, "out-distance", bevel, "in-distance")
        expect(typeValue(bevel, "distance", 70)).toBe(70)
        const height = await picture(board, bevel, "out-image")
        // The rounding meets in the middle of the band: highest there.
        const mid = onRing(height, band, 30, 0.5).r
        const edge = onRing(height, band, 30, 0.12).r
        expect(mid).toBeGreaterThan(edge + 20)

        // 3. Make it gold metal.
        beside(2, 0)
        const gmap = addViaOmni(board, "gradient map", "gradientMap")
        wire(board, bevel, "out-image", gmap, "in-image")
        board.dispatch({ type: "paramChange", nodeId: gmap, paramKey: "colors", value: [{ position: 0, color: "#5a3a12" }, { position: 1, color: "#ffd75e" }], interim: false })
        advanceFrames(1)
        beside(1, 1)
        const material = addViaOmni(board, "material", "material")
        wire(board, gmap, "out-image", material, "in-albedo")
        wire(board, bevel, "out-normal", material, "in-normal")
        expect(typeValue(material, "metallic", 1)).toBe(1)

        // 4. Light it: the ring reads as gold, and Ambient lifts the shade.
        beside(2, 1)
        const light = addViaOmni(board, "material preview", "materialPreview")
        wire(board, material, "out-material", light, "in-material")
        const lit = await picture(board, light)
        const goldAt = [30, 120, 210, 300].map(d => onRing(lit, band, d))
        const notGold = goldAt.filter(c => !(c.r > c.g && c.g > c.b && c.r > 90))
        expect(notGold.length).toBeLessThanOrEqual(1)
        const shade = (p: Pixels) => Math.min(...[30, 120, 210, 300].map(d => { const c = onRing(p, band, d); return c.r + c.g + c.b }))
        const dim = shade(lit)
        click(`material-light-badge-${light}`)
        advanceFrames(2)
        const ambientValue = `material-light-ambient-value-${light}`
        const ambient0 = Number(getText(ambientValue).replace(/[^0-9.-]/g, ""))
        typeValueAt(ambientValue, Math.min(1, ambient0 + 0.4))
        expect(Number(getText(ambientValue).replace(/[^0-9.-]/g, ""))).toBeCloseTo(Math.min(1, ambient0 + 0.4), 2)
        expect(shade(await picture(board, light))).toBeGreaterThan(dim)

        // 5. Cut it out and shadow it.
        beside(3, 1)
        const cut = addViaOmni(board, "alpha merge", "alphaMerge")
        wire(board, light, "out-image", cut, "in-rgb")
        wire(board, shape, "out-image", cut, "in-alpha")
        const cutout = await picture(board, cut)
        expect(onRing(cutout, band, 60).a ?? 255).toBeGreaterThan(200)
        const c = cutout.at(cutout.width >> 1, cutout.height >> 1)
        expect(c.a).toBe(0)
        expect(cutout.at(4, 4).a).toBe(0)
        beside(4, 1)
        const shadow = addViaOmni(board, "drop shadow", "dropShadow")
        wire(board, cut, "out-image", shadow, "in-image")
        const shadowed = await picture(board, shadow)
        // Just outside the ring (6 px), below and right where the default
        // offset of 5, 5 pushes it: the shadow, some alpha, not full.
        const outside = [270, 300, 315, 330].map(d => onRing(shadowed, { inner: band.outer, outer: band.outer + 0.012 }, d).a ?? 0)
        expect(Math.max(...outside)).toBeGreaterThan(10)
        expect(Math.min(...outside)).toBeLessThan(250)
        expect(shadowed.at(4, 4).a).toBe(0)

        // 6. Export a transparent PNG.
        beside(4, 0)
        const exporter = addViaOmni(board, "image exporter", "export")
        wire(board, shadow, "out-image", exporter, "in-image")
        expect(getText(`select-control-${exporter}-format-value`)).toBe("PNG")
        const dir = saveFolder("frame")
        try {
            const saves = stubSaves(dir)
            await caughtUp(board, exporter)
            await pressButton(exporter, "exportButton")
            expect(board.exports).toEqual([exporter])
            // Saved: a transparent PNG, the ring and its shadow and nothing else.
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const saved = await readSaved(magerie.fs.join(dir, saves.asks[0]))
            expect(saved.format).toBe("png")
            const f = saved.pixels
            expect(f.at(4, 4).a).toBe(0)
            expect(f.at(f.width >> 1, f.height >> 1).a).toBe(0)
            expect(onRing(f, band, 60).a ?? 255).toBeGreaterThan(200)
            expect(meanDiff(f, shadowed)).toBeLessThan(2)
        } finally { removeFolder(dir) }
        console.log(`[recipe game-frame] band ${band.inner.toFixed(3)}-${band.outer.toFixed(3)}; height mid ${mid} edge ${edge}; lit ${goldAt.map(g => `${g.r},${g.g},${g.b}`).join(" ")}; shadow ${outside.join(",")}`)
    })
})
