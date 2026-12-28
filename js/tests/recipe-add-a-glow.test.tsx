// The Handbook's recipe "Add a glow" (website/content/docs/add-a-glow.md),
// done as the page says on the board with the pipeline behind it, each step
// asserting what the page promises a person will see.
//
// Checked: 1 a bright stroke on an Image; 2 a Blur wired in, Radius up: the
// shape becomes a soft halo, spreading past where the default Radius puts
// light; 3 a Blend with the canvas on A and the blur on
// B, mode Screen: only lightens, the halo adds light around the art without
// dimming it, a lower Opacity is a subtler glow; 4 an Image Exporter wired to
// the Blend saves a PNG that is the picture the Blend shows; "Paint into it
// live": the glow follows a
// new stroke.
//
// Left unchecked: "on a dark background" (the canvas stays as it comes: the
// page asks for a dark fill and gives no step for it); "Bigger bloom" and "Colored halo" (variations, not steps).

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach } from "./framework"
import type { Pixels } from "./framework"
import { releaseBoard, hoverBoard } from "./graph-content-area-harness"
import { getRect } from "./framework/utils"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { addViaOmni, wire, typeValue, sliderValue, pickOption, strokeAcross, picture, meanIn, pressButton, stubSaves, readSaved, meanDiff, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { isGPUAvailable } from "../src/pipeline"
import { pressKey, click } from "./framework/utils"

// Inside a stroke across the middle, and inside a second one lower down, in
// picture coordinates.
const STROKE = { x0: 0.35, y0: 0.47, x1: 0.65, y1: 0.53 }
const LOWER = { x0: 0.35, y0: 0.72, x1: 0.65, y1: 0.78 }

// Where a stroke's paint starts, up from a row inside it (0..1 of the height).
function topEdge(p: Pixels, inside: number): number {
    const x = p.width >> 1
    let y = Math.floor(p.height * inside)
    while (y > 0 && (p.at(x, y).a ?? 255) > 16) y--
    return y / p.height
}

// A band 10 to 40 px (of 1024) above a stroke's edge: clear on the canvas,
// so only a glow can put light there.
const bandAbove = (edge: number) => ({ x0: 0.35, y0: edge - 0.04, x1: 0.65, y1: edge - 0.01 })

describeIf(isGPUAvailable(), "Handbook, Add a glow (add-a-glow.md)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("1. Paint something bright, 2. Blur a copy, 3. Screen it back over the original, 4. Export, and the glow follows live paint", async () => {
        let api: PipelineBoardApi | null = null
        mountTestHarness(<PipelineBoard graph={{ nodes: [], connections: [] }} onReady={(a) => { api = a }} />)
        advanceFrames(2)
        const board = api!
        const area = getRect("node-graph")
        hoverBoard(area.x + area.width * 0.2, area.y + area.height * 0.3)

        // 1. Paint something bright.
        const img = addViaOmni(board, "image", "image")
        pressKey("b", "KeyB")
        strokeAcross(img, 0.5)
        const art = await picture(board, img)
        expect(meanIn(art, STROKE, "r")).toBeGreaterThan(150)
        const ABOVE = bandAbove(topEdge(art, 0.5))
        const artAbove = meanIn(art, ABOVE, "a")
        // Liveness: the band is clear on the canvas itself.
        expect(artAbove).toBeLessThan(5)
        pressKey("v", "KeyV")

        // 2. Blur a copy: the shape becomes a soft halo.
        hoverBoard(area.x + area.width * 0.45, area.y + area.height * 0.3)
        const blur = addViaOmni(board, "blur", "blur")
        wire(board, img, "out-image", blur, "in-image")
        const r0 = sliderValue(blur, "radius")
        // Radius up spreads the halo: more light in the band than the
        // default Radius puts there.
        const haloAtDefault = meanIn(await picture(board, blur), ABOVE, "a")
        const r1 = typeValue(blur, "radius", 60)
        expect(r1).toBeGreaterThan(Math.max(r0, 15))
        const halo = await picture(board, blur)
        expect(meanIn(halo, ABOVE, "a")).toBeGreaterThan(haloAtDefault + 10)
        expect(meanIn(halo, STROKE, "a")).toBeLessThan(meanIn(art, STROKE, "a"))

        // 3. Screen it back over the original.
        hoverBoard(area.x + area.width * 0.7, area.y + area.height * 0.3)
        const blend = addViaOmni(board, "blend", "blend")
        wire(board, img, "out-image", blend, "in-a")
        wire(board, blur, "out-image", blend, "in-b")
        pickOption(blend, "mode", "screen")
        const glow = await picture(board, blend)
        // The sharp art keeps its light, and light lands around it.
        expect(meanIn(glow, STROKE, "r")).toBeGreaterThan(meanIn(art, STROKE, "r") - 3)
        const glowAbove = meanIn(glow, ABOVE, "r") + meanIn(glow, ABOVE, "a")
        expect(glowAbove).toBeGreaterThan(meanIn(art, ABOVE, "r") + artAbove + 10)
        // Lower Opacity for a subtler glow.
        expect(typeValue(blend, "opacity", 50)).toBe(50)
        const subtle = await picture(board, blend)
        expect(meanIn(subtle, ABOVE, "r") + meanIn(subtle, ABOVE, "a")).toBeLessThan(glowAbove)

        // 4. Export: the Blend into an Image Exporter, then its button.
        hoverBoard(area.x + area.width * 0.85, area.y + area.height * 0.3)
        const exporter = addViaOmni(board, "image exporter", "export")
        wire(board, blend, "out-image", exporter, "in-image")
        const dir = saveFolder("glow")
        try {
            const saves = stubSaves(dir)
            await caughtUp(board, exporter)
            await pressButton(exporter, "exportButton")
            expect(board.exports).toEqual([exporter])
            // Saved: the file is the glow the Blend shows.
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const saved = await readSaved(magerie.fs.join(dir, saves.asks[0]))
            expect(saved.format).toBe("png")
            expect(meanDiff(saved.pixels, await picture(board, blend))).toBeLessThan(2)
            // The glow is a thin band on a clear canvas, which a mean over
            // the whole picture hardly sees: the file has it above the stroke.
            expect(meanIn(saved.pixels, ABOVE, "r") + meanIn(saved.pixels, ABOVE, "a")).toBeGreaterThan(meanIn(art, ABOVE, "r") + artAbove + 10)
        } finally { removeFolder(dir) }

        // Paint into it live: a new stroke on the original, and the glow
        // follows it there.
        const before = await picture(board, blend)
        const lowerArt = await picture(board, img)
        expect(meanIn(lowerArt, LOWER, "a")).toBeLessThan(5)
        click(`node-${img}`)
        pressKey("b", "KeyB")
        strokeAcross(img, 0.75)
        const LOWER_ABOVE = bandAbove(topEdge(await picture(board, img), 0.75))
        // The same band, read before the stroke.
        const quietBefore = meanIn(before, LOWER_ABOVE, "r") + meanIn(before, LOWER_ABOVE, "a")
        const after = await picture(board, blend)
        expect(meanIn(after, LOWER, "r")).toBeGreaterThan(150)
        expect(meanIn(after, LOWER_ABOVE, "r") + meanIn(after, LOWER_ABOVE, "a")).toBeGreaterThan(quietBefore + 10)
        console.log(`[recipe add-a-glow] radius ${r0} -> ${r1}, halo ${haloAtDefault.toFixed(1)} -> ${meanIn(halo, ABOVE, "a").toFixed(1)}; glow above the stroke ${glowAbove.toFixed(1)}, subtler ${(meanIn(subtle, ABOVE, "r") + meanIn(subtle, ABOVE, "a")).toFixed(1)}`)
    })
})
