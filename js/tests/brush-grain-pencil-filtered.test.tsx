// The shipped Pencil's grain, measured where it is seen: all the brushes, the
// Pencil most, looked super grainy on Windows.
//
// The measure: in the stroke's flat core, the mean absolute difference
// between each pixel's ink and its four neighbours' mean, over the core's
// mean ink, so a darker or lighter stroke reads the same. Each run prints
// [GRAIN-MEASURE] lines for a cross-platform compare.
//
// 1. The stroke itself: shape and grain are sampled FILTERED in the textured
//    kernel (#309, #552). It reads 0.1491 at 24 px, pressure 0.7; both
//    samplers planted to point read 0.1659.
// 2. The board drawing it: the Image node's ImageControl draws its canvas
//    filtered at every zoom. Nearest from 1x up (58baf3a55) made 100% zoom
//    on a 2x display draw every grain texel as a hard 2x2 block: the same
//    stroke on screen read 0.235 against 0.082 drawn linear.

import { View, Image } from "magerie-react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, Pixels, readRegion } from "./framework"
import { ImageControl } from "../src/node-graph/controls"
import { presetToBrushSettings, getMalBrushPresets } from "../src/brush-library"
import { getMalSingleton } from "../src/mal"
import { isGPUAvailable } from "../src/pipeline"
import { withTicks, imageNode, playCase, stroke } from "./test-helpers"
import type { CanvasReadback } from "./test-helpers"

const W = 480
const H = 160
const Y = 80
const TICKS = { anchor: 1000, hz: 60 }
const INK = { r: 0, g: 0, b: 0 }

interface Reading { darkness: number; hf: number; n: number }

/** The Pencil's committed stroke, `widthPx` wide at full press, left to
 *  right at pressure `p`. */
function play(widthPx: number, p: number): CanvasReadback {
    const preset = getMalBrushPresets(getMalSingleton()!).find(b => b.id === "mal:mal-pencil-brush")
    if (!preset) throw new Error("no shipped Pencil in the bundled library")
    const brush = presetToBrushSettings(preset, widthPx / 2 / preset.definition.sizeMax, INK, 1)
    const events = stroke({ at: 1000, hz: 240, n: 240, path: u => [40 + u * (W - 80), Y], pressure: () => p })
    const run = playCase({
        name: `grain/pencil-${widthPx}-${p}`,
        setup: { nodes: [imageNode("A", 0, 0, W, H)], brush, ticks: TICKS, settle: true },
        events: withTicks(events, TICKS, 600),
    }, { readback: true })
    return run.canvases![0]
}

/** The core: the middle half of the stroke's length, the rows whose mean
 *  ink is at least 80% of the darkest row's (the flat band, off the edge
 *  fade). `ink` is one value per pixel, row by row. */
function measure(c: { width: number; height: number; ink: number[] }): Reading {
    const a = (x: number, y: number) => c.ink[y * c.width + x]
    const x0 = Math.round(c.width * 0.25)
    const x1 = Math.round(c.width * 0.75)
    const rowMean: number[] = []
    for (let y = 0; y < c.height; y++) {
        let s = 0
        for (let x = x0; x < x1; x++) s += a(x, y)
        rowMean.push(s / (x1 - x0))
    }
    const peak = Math.max(...rowMean)
    let sum = 0
    let hf = 0
    let n = 0
    for (let y = 1; y < c.height - 1; y++) {
        if (rowMean[y] < peak * 0.8) continue
        for (let x = x0; x < x1; x++) {
            const v = a(x, y)
            const nb = (a(x - 1, y) + a(x + 1, y) + a(x, y - 1) + a(x, y + 1)) / 4
            sum += v
            hf += Math.abs(v - nb)
            n++
        }
    }
    const mean = n ? sum / n : 0
    return { darkness: mean / 255, hf: mean > 0 ? hf / n / mean : 0, n }
}

/** The rows the stroke is on and a few beside them: a whole canvas at 2 device
 *  pixels per texel is taller than the frame of a 1x display (#1537). */
function strokeRows(c: CanvasReadback): Pick<CanvasReadback, "width" | "height" | "data"> {
    const ink = strokeInk(c)
    const rows = Array.from({ length: c.height }, (_, y) => y).filter(y => ink.slice(y * c.width, (y + 1) * c.width).some(v => v > 0))
    if (rows.length === 0) throw new Error("strokeRows: no stroke on the canvas")
    const top = Math.max(0, rows[0] - 8), bottom = Math.min(c.height, rows[rows.length - 1] + 9)
    return { width: c.width, height: bottom - top, data: c.data.slice(top * c.width * 4, bottom * c.width * 4) }
}

/** The stroke drawn at `mag` device pixels per texel over white, read back
 *  from the screen, ink as 1 - luminance. "board" is the Image node's own
 *  ImageControl (contain at the texture's size, then scaled as the board
 *  zoom scales it); "linear" a plain filtered Image, the reference. */
function onScreen(c: ReturnType<typeof strokeRows>, mag: number, how: "board" | "linear"): Reading {
    const gpu = magerie.gpu!
    // Black ink flattened on opaque white, so the node's transparency
    // checker never shows through and both paths draw the same texels.
    const alpha = strokeInk(c)
    const flat = new Uint8Array(c.width * c.height * 4)
    for (let i = 0; i < alpha.length; i++) flat.fill(255 - alpha[i], i * 4, i * 4 + 3)
    for (let i = 0; i < alpha.length; i++) flat[i * 4 + 3] = 255
    const tex = gpu.createTextureFromRGBA(flat, c.width, c.height)
    const dpr = magerie.getDevicePixelRatio()
    mountTestHarness(
        <View style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, backgroundColor: "#ffffff" }}>
            {how === "board" ? (
                <View style={{ position: "absolute", left: 0, top: 0, width: c.width, height: c.height, transformOrigin: [0, 0], transform: [{ scale: mag / dpr }] }}>
                    <ImageControl label="t" value="" outputTextureId={tex} displaySize={{ width: c.width, height: c.height }} />
                </View>
            ) : (
                <Image textureId={tex} resizeMode="stretch"
                    style={{ position: "absolute", left: 0, top: 0, width: c.width * mag / dpr, height: c.height * mag / dpr }} />
            )}
        </View>
    )
    advanceFrames(2)
    magerie.flushLayout()
    magerie.forceRender()
    const shot = readRegion({ x: 0, y: 0, width: c.width * mag / dpr, height: c.height * mag / dpr }, { device: true })
    gpu.releaseTexture(tex)
    const r = shot.channel("r"), g = shot.channel("g"), b = shot.channel("b")
    return measure({ width: shot.width, height: shot.height, ink: r.map((v, i) => 255 - (v + g[i] + b[i]) / 3) })
}

function measureStroke(c: CanvasReadback): Reading {
    return measure({ width: c.width, height: c.height, ink: strokeInk(c) })
}

/** The stroke's ink: its alpha, row by row. */
function strokeInk(c: Pick<CanvasReadback, "width" | "height" | "data">): number[] {
    return new Pixels(c.width, c.height, c.data, "stroke").channel("a")
}

function log(label: string, r: Reading): void {
    console.log(`[GRAIN-MEASURE] ${label} darkness=${r.darkness.toFixed(4)} hf=${r.hf.toFixed(4)} n=${r.n}`)
}

describeIf(isGPUAvailable() && !!getMalSingleton(), "Pencil grain stays filtered", () => {
    test("the stroke's core keeps the filtered grain (shape and grain sampled linear + mip)", () => {
        const r = measureStroke(play(24, 0.7))
        log("stroke w24 p0.7", r)
        // Liveness: a stroke landed and its core is a real band.
        expect(r.n).toBeGreaterThan(1000)
        expect(r.darkness).toBeGreaterThan(0.5)
        // Filtered 0.1491; point-sampled 0.1659.
        expect(r.hf).toBeLessThan(0.157)
    })

    test("at 100% on a 2x display the board draws the canvas linear, not point-sampled", () => {
        const stroke = strokeRows(play(24, 0.35))
        const board = onScreen(stroke, 2, "board")
        const linear = onScreen(stroke, 2, "linear")
        log("board 2x", board)
        log("linear 2x", linear)
        // Liveness: the stroke is on screen at the same darkness both ways.
        expect(linear.n).toBeGreaterThan(1000)
        expect(board.darkness).toBeWithin(linear.darkness, 0.01)
        // Linear 0.082; nearest 0.235.
        expect(board.hf).toBeLessThan(linear.hf * 1.2)
    })
})
