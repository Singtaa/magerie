// The Handbook's recipe "Paint a watercolor wash"
// (website/content/docs/paint-a-watercolor-wash.md), done as the page says on
// the board with the pipeline behind it, each step asserting what the page
// promises a person will see.
//
// Checked: 1 an Image node from the Omni menu; 2 B twice opens the Brushes
// picker and Watercolor is "a wash already": translucent, where an opaque
// brush (Paint) covers; 3 a light wash, built up in thin passes (a second
// pass deepens it), then a second colour painted into it bleeds with it
// where they meet (the crossing carries the first colour, where Paint's
// covers it) and deepens; 4 an Image Exporter wired to the Image saves a PNG
// that is the picture the Image shows. "Want to tune it?": a Brush node on
// the Watercolor style, Wetness, Edge and Bloom up, its Export toggle on,
// joins the picker; picked, it paints a wash that bleeds.
//
// Stubbed: the current colour. App owns its colour well, outside the board,
// so the harness's colorRef stands in for a person picking a colour there.
// The save dialog answers with its proposed name (stubSaves). Real: the
// Brushes picker (the board's own PaintToolbar, opened by a second B as App
// maps the key), the shipped Library's brushes (MalProvider), the strokes,
// the pipeline and App's own useImageExport.
//
// Left unchecked: "colors pool at the edges" and Edge's dark rim (no
// measure separates a rim from a soft edge reliably on a three-stroke wash);
// "Take it further" (variations, not steps).

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach, flushAll, pointerSequence } from "./framework"
import type { Pixels } from "./framework"
import { releaseBoard, hoverBoard } from "./graph-content-area-harness"
import { getRect, pressKey, click, elementExists, getText, dragFromTo } from "./framework/utils"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { addViaOmni, panToShow, wire, strokeAcross, picture, meanIn, pressButton, stubSaves, readSaved, meanDiff, saveFolder, removeFolder, caughtUp } from "./recipe-steps"
import { isGPUAvailable } from "../src/pipeline"
import { MalProvider, getMalSingleton } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"

// eslint-disable-next-line magerie/no-raw-hex-colors -- the two paint colours a person picks: a pale blue and a rose
const PALE_BLUE = "#9cc4ec", ROSE = "#e0607e"

type Box = { x0: number; y0: number; x1: number; y1: number }
const box = (x0: number, y0: number, x1: number, y1: number): Box => ({ x0, y0, x1, y1 })
// The wash: three strokes across, y 0.40 to 0.50, x 0.25 to 0.75. The second
// pass covers x 0.25 to 0.40; the rose runs down at x 0.6, through the wash.
const WASH_BODY = box(0.3, 0.42, 0.36, 0.48)
const WHOLE_WASH = box(0.28, 0.42, 0.72, 0.48)
const ONE_PASS = box(0.66, 0.42, 0.72, 0.48)
const CROSSING = box(0.585, 0.42, 0.615, 0.48)
const ROSE_ALONE = box(0.585, 0.27, 0.615, 0.33)

/** Blue over red of a box's paint: how much of the blue a rose carries. */
const blueness = (p: Pixels, b: Box) => meanIn(p, b, "b") / Math.max(1, meanIn(p, b, "r"))

/** One stroke down a node's canvas at `at` (0..1 of its width). */
function strokeDown(nodeId: string, at: number, from: number, to: number): void {
    const r = getRect(`node-${nodeId}`)
    const pen = { pressure: 1, tiltX: 0.0001 }
    const x = r.x + r.width * at
    pointerSequence([{ type: "down", x, y: r.y + r.height * from, ...pen }])
    for (let y = r.y + r.height * from + 8; y <= r.y + r.height * to; y += 8) pointerSequence([{ type: "move", x, y, ...pen }])
    pointerSequence([{ type: "up", x, y: r.y + r.height * to, ...pen }])
    magerie.forceRender()
    advanceFrames(1)
}

interface Board { board: PipelineBoardApi; pickColor: (hex: string) => void }

function mountBoard(): Board {
    let api: PipelineBoardApi | null = null
    const colorRef: { current: ((hex: string) => void) | null } = { current: null }
    mountTestHarness(<MalProvider><PipelineBoard graph={{ nodes: [], connections: [] }} colorRef={colorRef} secondBOpensPicker onReady={(a) => { api = a }} /></MalProvider>)
    advanceFrames(2)
    return {
        board: api!,
        pickColor: (hex) => {
            colorRef.current!(hex)
            flushAll()
        },
    }
}

/** B twice, then the picker's entry: the brush the board now paints with. */
function pickBrush(presetId: string): void {
    pressKey("b", "KeyB")
    pressKey("b", "KeyB")
    flushAll()
    expect(elementExists("brush-dropdown-panel")).toBe(true)
    expect(elementExists(`dropdown-preset-${presetId}`)).toBe(true)
    click(`dropdown-preset-${presetId}`)
    flushAll()
    expect(elementExists("brush-dropdown-panel")).toBe(false)
    expect(getText("debug-active-preset")).toBe(presetId)
}

function libraryBrush(name: string): string {
    const preset = getMalBrushPresets(getMalSingleton()!).find(p => p.name === name)
    if (!preset) throw new Error(`no ${name} in the shipped Library`)
    return preset.id
}

/** A Brush node's macro slider dragged to its top end: "up", as the page says. */
function macroUp(brush: string, key: string): void {
    const r = getRect(`brush-macro-${key}-${brush}`)
    expect(dragFromTo(r.x + r.width * 0.5, r.y + r.height * 0.5, r.x + r.width + 40, r.y + r.height * 0.5, { steps: 8 })).toBe(true)
    advanceFrames(2)
}

const paramOf = (board: PipelineBoardApi, id: string, key: string) =>
    (board.graph().nodes.find(n => n.id === id)?.params as Record<string, number> | undefined)?.[key] ?? 0

/** A light wash in one pass: three strokes across, as a loose area. */
function lightWash(img: string): void {
    for (const at of [0.4, 0.45, 0.5]) strokeAcross(img, at, 0.25, 0.75)
}

describeIf(isGPUAvailable(), "Handbook, Paint a watercolor wash (paint-a-watercolor-wash.md)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    test("1. Make a canvas, 2. Watercolor from the picker, 3. a wash in thin passes and a second colour bleeding into it, 4. Export", async () => {
        const { board, pickColor } = mountBoard()
        const area = getRect("node-graph")
        hoverBoard(area.x + area.width * 0.2, area.y + area.height * 0.3)

        // 1. Make a canvas.
        const img = addViaOmni(board, "image", "image")

        // 2. B twice for the brush picker, then Watercolor.
        pressKey("b", "KeyB")
        // Liveness: one B is the brush on the first Library brush, no picker.
        expect(elementExists("brush-dropdown-panel")).toBe(false)
        expect(getText("debug-active-preset")).toBe(libraryBrush("Pencil"))
        pressKey("v", "KeyV")
        pickBrush(libraryBrush("Watercolor"))

        // 3. A light colour, a loose area: a wash, translucent.
        pickColor(PALE_BLUE)
        lightWash(img)
        const wash = await picture(board, img)
        const whole = meanIn(wash, WHOLE_WASH, "a")
        expect(whole).toBeGreaterThan(120)
        // Paint, opaque, reads about 247 here.
        expect(whole).toBeLessThan(230)
        const body = meanIn(wash, WASH_BODY, "a")
        expect(blueness(wash, WASH_BODY)).toBeGreaterThan(1.3)
        // Thin passes: a second pass over the left deepens it there.
        for (const at of [0.4, 0.45, 0.5]) strokeAcross(img, at, 0.25, 0.4)
        const built = await picture(board, img)
        expect(meanIn(built, WASH_BODY, "a")).toBeGreaterThan(body + 10)
        expect(Math.abs(meanIn(built, ONE_PASS, "a") - meanIn(wash, ONE_PASS, "a"))).toBeLessThan(5)

        // A second colour, painted into the wash: they bleed at the seam,
        // and deepen where they cross.
        pickColor(ROSE)
        strokeDown(img, 0.6, 0.2, 0.75)
        const after = await picture(board, img)
        const rose = blueness(after, ROSE_ALONE)
        expect(meanIn(after, ROSE_ALONE, "a")).toBeGreaterThan(120)
        expect(rose).toBeLessThan(0.8)
        // Paint, opaque, covers the wash: about rose + 0.01 here.
        expect(blueness(after, CROSSING)).toBeGreaterThan(rose + 0.05)
        expect(meanIn(after, CROSSING, "a")).toBeGreaterThan(Math.max(meanIn(after, ROSE_ALONE, "a"), meanIn(wash, ONE_PASS, "a")) + 20)

        // 4. Export: the Image into an Image Exporter, then its button.
        pressKey("v", "KeyV")
        hoverBoard(area.x + area.width * 0.75, area.y + area.height * 0.3)
        const exporter = addViaOmni(board, "image exporter", "export")
        wire(board, img, "out-image", exporter, "in-image")
        const dir = saveFolder("watercolor")
        try {
            const saves = stubSaves(dir)
            await caughtUp(board, exporter)
            await pressButton(exporter, "exportButton")
            expect(board.exports).toEqual([exporter])
            expect(saves.alerts).toEqual([])
            expect(saves.asks).toHaveLength(1)
            const saved = await readSaved(magerie.fs.join(dir, saves.asks[0]))
            expect(saved.format).toBe("png")
            const shown = await picture(board, img)
            expect(meanDiff(saved.pixels, shown)).toBeLessThan(2)
            // The bleed is a small part of the picture: the file has it.
            expect(blueness(saved.pixels, CROSSING)).toBeGreaterThan(blueness(saved.pixels, ROSE_ALONE) + 0.05)
        } finally { removeFolder(dir) }
        console.log(`[recipe watercolor] wash ${whole.toFixed(0)} across, ${body.toFixed(0)} -> ${meanIn(built, WASH_BODY, "a").toFixed(0)} after a second pass; rose blue/red ${rose.toFixed(2)}, at the crossing ${blueness(after, CROSSING).toFixed(2)}; crossing alpha ${meanIn(after, CROSSING, "a").toFixed(0)}`)
    })

    test("Want to tune it? A Brush node on Watercolor, Wetness, Edge and Bloom up, exported: it joins the picker and paints a wash that bleeds", async () => {
        const { board, pickColor } = mountBoard()
        const area = getRect("node-graph")
        hoverBoard(area.x + area.width * 0.2, area.y + area.height * 0.3)
        const img = addViaOmni(board, "image", "image")
        hoverBoard(area.x + area.width * 0.7, area.y + area.height * 0.3)
        const brush = addViaOmni(board, "brush", "brush")

        // The Watercolor category, then its macros up.
        click(`brush-cat-watercolor-${brush}`)
        advanceFrames(2)
        expect(elementExists(`brush-macro-wetness-${brush}`)).toBe(true)
        // The node runs past the window's foot: its macros panned into view.
        panToShow(`brush-macro-wetness-${brush}`, `brush-macro-bloom-${brush}`)
        const before = { dilution: paramOf(board, brush, "dilution"), wetEdges: paramOf(board, brush, "wetEdges"), burntEdges: paramOf(board, brush, "burntEdges") }
        macroUp(brush, "wetness")
        macroUp(brush, "edge")
        macroUp(brush, "bloom")
        // Wetness: more bleed (dilution); Edge and Bloom: the rim.
        expect(paramOf(board, brush, "dilution")).toBeGreaterThan(before.dilution + 0.1)
        expect(paramOf(board, brush, "wetEdges")).toBeGreaterThan(before.wetEdges + 0.2)
        expect(paramOf(board, brush, "burntEdges")).toBeGreaterThan(before.burntEdges + 0.1)

        // Its Export toggle: it joins the picker. Selected there, it paints.
        expect(board.graph().nodes.find(n => n.id === brush)?.exported).toBeFalsy()
        click(`brush-export-${brush}`)
        advanceFrames(1)
        expect(board.graph().nodes.find(n => n.id === brush)?.exported).toBe(true)
        pressKey("v", "KeyV")
        pickBrush(`node:${brush}`)
        panToShow(`node-${img}`)

        pickColor(PALE_BLUE)
        lightWash(img)
        const wash = await picture(board, img)
        const whole = meanIn(wash, WHOLE_WASH, "a")
        expect(whole).toBeGreaterThan(120)
        expect(whole).toBeLessThan(230)
        pickColor(ROSE)
        strokeDown(img, 0.6, 0.2, 0.75)
        const after = await picture(board, img)
        const rose = blueness(after, ROSE_ALONE)
        expect(meanIn(after, ROSE_ALONE, "a")).toBeGreaterThan(120)
        expect(blueness(after, CROSSING)).toBeGreaterThan(rose + 0.05)
        console.log(`[recipe watercolor node] dilution ${before.dilution.toFixed(2)} -> ${paramOf(board, brush, "dilution").toFixed(2)}, wetEdges ${before.wetEdges.toFixed(2)} -> ${paramOf(board, brush, "wetEdges").toFixed(2)}, burntEdges ${before.burntEdges.toFixed(2)} -> ${paramOf(board, brush, "burntEdges").toFixed(2)}; wash ${whole.toFixed(0)}; rose ${rose.toFixed(2)}, crossing ${blueness(after, CROSSING).toFixed(2)}`)
    })
})
