// The Handbook's recipe "Make a repeating pattern"
// (website/content/docs/make-a-repeating-pattern.md), done as the page says
// on the board with the pipeline behind it, each step asserting what the
// page promises a person will see.
//
// Checked: 1 a motif painted clear of the edges on an Image; 2 a Tile wired
// in repeats it into a grid of Repeat X by Repeat Y copies, at the canvas's
// size, Mirror flips alternating cells, and a new stroke on the original
// updates every tile at once; 3 an Image Exporter wired to the Tile saves a
// file at the canvas's size, the pattern the Tile shows.
//
// Left unchecked: "which helps hide the seams" (a judgement of the eye);
// "For a bigger file, start from a bigger canvas" and
// the "Take it further" variations (Pattern, Gradient Map).

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach } from "./framework"
import type { Pixels } from "./framework"
import { releaseBoard, hoverBoard } from "./graph-content-area-harness"
import { getRect, pressKey, click } from "./framework/utils"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { addViaOmni, wire, typeValue, strokeAcross, picture, meanIn, pressButton, stubSaves, readSaved, meanDiff, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { isGPUAvailable } from "../src/pipeline"

/** Red in cell (i, j) of an n x m grid, over a box in cell coordinates. */
function redInCell(p: Pixels, n: number, m: number, i: number, j: number, box: { x0: number; y0: number; x1: number; y1: number }): number {
    return meanIn(p, { x0: (i + box.x0) / n, y0: (j + box.y0) / m, x1: (i + box.x1) / n, y1: (j + box.y1) / m }, "r")
}

// The motif: a short stroke left of the middle, clear of the edges.
const MOTIF = { x0: 0.33, y0: 0.47, x1: 0.47, y1: 0.53 }
const MOTIF_FLIPPED = { x0: 0.53, y0: 0.47, x1: 0.67, y1: 0.53 }
const SECOND = { x0: 0.33, y0: 0.27, x1: 0.47, y1: 0.33 }

describeIf(isGPUAvailable(), "Handbook, Make a repeating pattern (make-a-repeating-pattern.md)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("1. Paint one tile, 2. Repeat it (Repeat X, Repeat Y, Mirror, live), 3. Export at the canvas's size", async () => {
        let api: PipelineBoardApi | null = null
        mountTestHarness(<PipelineBoard graph={{ nodes: [], connections: [] }} onReady={(a) => { api = a }} />)
        advanceFrames(2)
        const board = api!
        const area = getRect("node-graph")
        hoverBoard(area.x + area.width * 0.2, area.y + area.height * 0.3)

        // 1. Paint one tile: a motif clear of the edges.
        const img = addViaOmni(board, "image", "image")
        pressKey("b", "KeyB")
        strokeAcross(img, 0.5, 0.3, 0.5)
        const tile = await picture(board, img)
        expect(tile.width).toBe(tile.height)
        expect(meanIn(tile, MOTIF, "r")).toBeGreaterThan(150)
        pressKey("v", "KeyV")

        // 2. Repeat it: Repeat X by Repeat Y copies, at the canvas's size.
        hoverBoard(area.x + area.width * 0.55, area.y + area.height * 0.3)
        const tiler = addViaOmni(board, "tile", "tile")
        wire(board, img, "out-image", tiler, "in-image")
        const n = typeValue(tiler, "repeatX", 3)
        const m = typeValue(tiler, "repeatY", 4)
        expect(`${n}x${m}`).toBe("3x4")
        const grid = await picture(board, tiler)
        expect(`${grid.width}x${grid.height}`).toBe(`${tile.width}x${tile.height}`)
        const missing: string[] = []
        for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) if (redInCell(grid, n, m, i, j, MOTIF) < 100) missing.push(`${i},${j}`)
        expect(missing).toEqual([])
        // Mirror flips alternating cells: the second column's motif sits
        // right of its middle, the first column's stays left.
        click(`toggle-control-${tiler}-mirror`)
        advanceFrames(1)
        const mirrored = await picture(board, tiler)
        expect(redInCell(mirrored, n, m, 0, 0, MOTIF)).toBeGreaterThan(100)
        expect(redInCell(mirrored, n, m, 1, 0, MOTIF_FLIPPED)).toBeGreaterThan(100)
        expect(redInCell(mirrored, n, m, 1, 0, MOTIF)).toBeLessThan(60)
        click(`toggle-control-${tiler}-mirror`)
        advanceFrames(1)

        // Now go back and paint on the original canvas: every tile updates.
        click(`node-${img}`)
        pressKey("b", "KeyB")
        strokeAcross(img, 0.3, 0.3, 0.5)
        const updated = await picture(board, tiler)
        const stale: string[] = []
        for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) if (redInCell(updated, n, m, i, j, SECOND) < 100) stale.push(`${i},${j}`)
        expect(stale).toEqual([])
        pressKey("v", "KeyV")

        // 3. Export: it comes out at the canvas's size.
        hoverBoard(area.x + area.width * 0.8, area.y + area.height * 0.3)
        const exporter = addViaOmni(board, "image exporter", "export")
        wire(board, tiler, "out-image", exporter, "in-image")
        const dir = saveFolder("pattern")
        try {
            const saves = stubSaves(dir)
            await caughtUp(board, exporter)
            await pressButton(exporter, "exportButton")
            expect(board.exports).toEqual([exporter])
            // Saved, at the canvas's size: the file is the pattern the Tile shows.
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const saved = await readSaved(magerie.fs.join(dir, saves.asks[0]))
            expect(`${saved.pixels.width}x${saved.pixels.height}`).toBe(`${tile.width}x${tile.height}`)
            expect(meanDiff(saved.pixels, await picture(board, tiler))).toBeLessThan(2)
        } finally { removeFolder(dir) }
        console.log(`[recipe repeating-pattern] ${n}x${m} copies of a ${tile.width}x${tile.height} canvas`)
    })
})
