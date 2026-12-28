// The Handbook's recipe "Color grade a photo"
// (website/content/docs/color-grade-a-photo.md), steps 1 to 5 up to the save
// panel, done as the page says on the board with the pipeline behind it,
// each step asserting what the page promises a person will see.
//
// Checked: 1 a photo file dropped on the board lands as an Image node; 2 the
// Omni menu adds Curves, pointing at the photo shows its output dot, a drag
// from it to Curves' input wires them, the Curves menu reads Linear, Custom
// shows the curve, dragging the line into an S deepens the darks and
// brightens the lights, and S-Curve is in the same menu; 3 a Color Balance
// wired in, F twice fits it on screen, Shadows Yellow / Blue toward Blue
// cools the darks, Highlights Cyan / Red toward Red and Yellow / Blue toward
// Yellow warm the lights; 4 dragging the Curves line again changes the Color
// Balance result downstream; 5 an Image Exporter wired to the end, JPEG
// picked, Export Image saves the grade as a JPEG where the dialog points, and
// after more tuning a second press asks before it writes over the same file.
//
// Left unchecked: "The preview updates as you drag" (read here once the
// drag ends, not mid-drag); the "Take it further" variations. The save
// dialog is the OS's: here it answers with the name it proposes.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach, fileDrop, settle, pointerSequence } from "./framework"
import type { Pixels } from "./framework"
import { releaseBoard, hoverBoard } from "./graph-content-area-harness"
import { getRect, click, getText, pressKey, elementExists } from "./framework/utils"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { addViaOmni, wire, typeValue, pickOption, picture, meanIn, pressButton, selectByTop, pointBesideNode, stubSaves, readSaved, meanDiff, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { isGPUAvailable } from "../src/pipeline"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"

// A stand-in photo: a dark-to-light ramp, left to right, slightly warm.
function writePhoto(path: string): boolean {
    const w = 320, h = 200
    const px = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = Math.round((x / (w - 1)) * 255)
            const i = (y * w + x) * 4
            px[i] = Math.min(255, v + 6); px[i + 1] = v; px[i + 2] = Math.max(0, v - 6); px[i + 3] = 255
        }
    }
    const tex = magerie.gpu!.createTextureFromRGBA(px, w, h)
    const ok = magerie.gpu!.exportTexture(tex, path, "png", 100)
    magerie.gpu!.releaseTexture(tex)
    return ok
}

const DARKS = { x0: 0.12, y0: 0.3, x1: 0.2, y1: 0.7 }
const LIGHTS = { x0: 0.8, y0: 0.3, x1: 0.88, y1: 0.7 }
const luma = (p: Pixels, box: typeof DARKS) => (meanIn(p, box, "r") + meanIn(p, box, "g") + meanIn(p, box, "b")) / 3
const warmth = (p: Pixels, box: typeof DARKS) => meanIn(p, box, "r") - meanIn(p, box, "b")

/** A press on the curve's canvas at (t, v), dragged by dy points. */
function dragCurve(curves: string, t: number, v: number, dy: number): void {
    const r = getRect(`tone-curve-${curves}-points-canvas`)
    const x = r.x + r.width * t, y = r.y + r.height * (1 - v)
    pointerSequence([{ type: "down", x, y }])
    for (let i = 1; i <= 6; i++) pointerSequence([{ type: "move", x, y: y + (dy * i) / 6 }])
    pointerSequence([{ type: "up", x, y: y + dy }])
    advanceFrames(1)
}

describeIf(isGPUAvailable(), "Handbook, Color grade a photo (color-grade-a-photo.md)", () => {
    let doc: DocumentHandle | null = null
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
        doc?.close()
        doc = null
    })

    test("1. Drop in your photo, 2. Add contrast with Curves, 3. Warm it up with Color Balance, 4. Tune it, live, 5. Export", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `recipe color grade ${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
        doc = created.value
        const photoPath = magerie.fs.join(dir, "Lake.png")
        expect(writePhoto(photoPath)).toBe(true)

        let api: PipelineBoardApi | null = null
        mountTestHarness(<PipelineBoard graph={{ nodes: [], connections: [] }} doc={doc} onReady={(a) => { api = a }} />)
        advanceFrames(3)
        const board = api!

        // 1. Drop in your photo: it lands as an Image node.
        expect(fileDrop("node-graph", [photoPath])).toBe(true)
        await settle("the dropped photo's Image node", () => board.graph().nodes.some(n => n.type === "image"))
        const photo = board.graph().nodes.find(n => n.type === "image")!.id
        const original = await picture(board, photo)
        expect(luma(original, LIGHTS) - luma(original, DARKS)).toBeGreaterThan(120)

        // 2. Add contrast with Curves.
        pointBesideNode(photo, 1, 0)
        const curves = addViaOmni(board, "curves", "curves")
        // Point at the photo: a dot shows on its right edge, its output.
        const pr = getRect(`node-${photo}`)
        hoverBoard(pr.x + pr.width / 2, pr.y + pr.height / 2)
        advanceFrames(2)
        const out = board.graph().nodes.find(n => n.id === photo)!.outputs[0].id
        expect(elementExists(`port-${photo}-${out}`)).toBe(true)
        wire(board, photo, "out-image", curves, "in-image")
        // The Curves menu that reads Linear; Custom shows the curve.
        expect(getText(`select-control-${curves}-preset-value`)).toBe("Linear")
        expect(elementExists(`tone-curve-${curves}-points-canvas`)).toBe(false)
        click(`select-control-${curves}-preset-toggle`)
        expect(elementExists("node-dropdown-option-s-curve")).toBe(true)
        click("node-dropdown-option-custom")
        advanceFrames(1)
        expect(elementExists(`tone-curve-${curves}-points-canvas`)).toBe(true)
        // A gentle S: lift the top, drop the bottom.
        dragCurve(curves, 0.75, 0.75, -14)
        dragCurve(curves, 0.25, 0.25, 14)
        const contrast = await picture(board, curves)
        expect(luma(contrast, DARKS)).toBeLessThan(luma(original, DARKS) - 4)
        expect(luma(contrast, LIGHTS)).toBeGreaterThan(luma(original, LIGHTS) + 4)

        // 3. Warm it up with Color Balance; F twice fits it on screen.
        pointBesideNode(photo, 2, 0)
        const balance = addViaOmni(board, "color balance", "colorBalance")
        wire(board, curves, "out-image", balance, "in-image")
        selectByTop(balance)
        magerie.setFocusByTestId("node-graph")
        pressKey("f", "KeyF")
        advanceFrames(4)
        pressKey("f", "KeyF")
        // The view glides there on the wall clock; the window, not the board
        // element, is the screen (the board runs past its edge).
        const winH = (magerie.snapshotElementTree() as { rect: { h: number } } | null)?.rect.h ?? 800
        await settle("Color Balance fits on screen after F twice", () => {
            advanceFrames(1)
            const br = getRect(`node-${balance}`)
            return br.y >= 0 && br.y + br.height <= winH
        })
        expect(typeValue(balance, "shadowB", 0.2)).toBe(0.2)
        expect(typeValue(balance, "highlightR", 0.2)).toBe(0.2)
        expect(typeValue(balance, "highlightB", -0.2)).toBe(-0.2)
        const graded = await picture(board, balance)
        // Shadows slightly cool, highlights slightly warm.
        expect(warmth(graded, DARKS)).toBeLessThan(warmth(contrast, DARKS) - 2)
        expect(warmth(graded, LIGHTS)).toBeGreaterThan(warmth(contrast, LIGHTS) + 2)

        // 4. Tune it, live: drag the Curves line again, the grade follows.
        selectByTop(curves)
        magerie.setFocusByTestId("node-graph")
        pressKey("f", "KeyF")
        await settle("the Curves graph on screen after F", () => {
            advanceFrames(1)
            const cr = getRect(`tone-curve-${curves}-points-canvas`)
            return cr.y >= 0 && cr.y + cr.height <= winH && cr.x >= 0
        })
        dragCurve(curves, 0.75, 0.82, -14)
        const retuned = await picture(board, balance)
        expect(luma(retuned, LIGHTS)).toBeGreaterThan(luma(graded, LIGHTS) + 2)

        // 5. Export: an Image Exporter on the end, JPEG, Export Image twice.
        pointBesideNode(photo, 3, 0)
        const exporter = addViaOmni(board, "image exporter", "export")
        wire(board, balance, "out-image", exporter, "in-image")
        pickOption(exporter, "format", "jpeg")
        expect(getText(`select-control-${exporter}-format-value`)).toBe("JPEG")
        const saveDir = saveFolder("grade")
        try {
            const saves = stubSaves(saveDir)
            await caughtUp(board, exporter)
            await pressButton(exporter, "exportButton")
            // Choose where to save: the dialog, once. The file is the grade
            // Color Balance shows, as a JPEG.
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const path = magerie.fs.join(saveDir, saves.asks[0])
            const first = await readSaved(path)
            expect(first.format).toBe("jpeg")
            expect(meanDiff(first.pixels, await picture(board, balance))).toBeLessThan(4)
            // More tuning (the highlights back toward Blue: the lights sit
            // near white, with room in blue), Export Image again: no save
            // dialog; the app asks before it writes over the file, and with
            // Overwrite the same file holds the new grade.
            expect(typeValue(balance, "highlightB", 0.4)).toBe(0.4)
            const cooler = await picture(board, balance)
            await caughtUp(board, exporter)
            await pressButton(exporter, "exportButton")
            expect(board.exports).toEqual([exporter, exporter])
            expect(saves.asks).toHaveLength(1)
            expect(saves.alerts.map(a => a.split(":")[0])).toEqual(["Overwrite file?"])
            const listed = magerie.fs.readDir(saveDir)
            expect(listed.ok ? listed.value.map(e => e.name) : []).toEqual([saves.asks[0]])
            const second = await readSaved(path)
            expect(meanDiff(second.pixels, cooler)).toBeLessThan(4)
            expect(warmth(second.pixels, LIGHTS)).toBeLessThan(warmth(first.pixels, LIGHTS) - 5)
        } finally { removeFolder(saveDir) }
        console.log(`[recipe color-grade] darks ${luma(original, DARKS).toFixed(0)} -> ${luma(contrast, DARKS).toFixed(0)}, lights ${luma(original, LIGHTS).toFixed(0)} -> ${luma(contrast, LIGHTS).toFixed(0)}; warmth darks ${warmth(contrast, DARKS).toFixed(1)} -> ${warmth(graded, DARKS).toFixed(1)}, lights ${warmth(contrast, LIGHTS).toFixed(1)} -> ${warmth(graded, LIGHTS).toFixed(1)}`)
    })
})
