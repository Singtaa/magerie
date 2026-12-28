// Brush node auto-preview regen cost (#547 items 3, 4).
//
// A slider drag on a Brush node regenerates its preview at the regen throttle
// (BrushNode REGEN_THROTTLE_MS, 33 ms: about 30 regens a second). One regen is
// what BrushNode.runAutoPreviewRegen does: replay the stroke through the
// stroke coordinator into a dab list (collectDabsForPath), stamp the dabs
// into the node's persistent preview canvas (renderDabs + composite), then
// hand the board a texture. Item 3: that texture is a fresh copyTexture of
// the composite on every regen, at the preview's 1024 px texture size, then
// freed a tick later. Item 4: the replay.
//
// Each iteration is one second of drag: REGENS regens, each with a new flow
// value, as the node runs them. `stage:*` splits the same work: the replay
// alone, and the copy plus its release alone. A 1x1 readback after each
// regen (or copy) waits for the GPU, so the times are CPU + GPU. `js` is the
// JS stroke coordinator for reference (native is the default, #770 P3).
//
// The preview texture is TEX_W x TEX_H: a 292 x 200 preview (the default
// Brush node) scaled so its long side is 1024, as BrushNode sizes it.

import { bench, benchSuite } from "./runner"
import { generateAutoPreview, acquirePreviewCanvas, collectDabsForPath } from "../../src/node-graph"
import { DEFAULT_BRUSH_PRESETS, brushNodeParamsToBrushSettings } from "../../src/brush-library"
import { setNativeStrokeCoordinator, isNativeStrokeCoordinator } from "../../src/brush"
import type { BrushGPU, BrushSettings } from "../../src/brush"
import type { BrushNodeParams } from "../../src/document"

const REGENS = 30
const TEX_W = 1024
const TEX_H = Math.round(200 * 1024 / 292)

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu

/** A recorded preview stroke: a 2 s zigzag sampled at 120 Hz, with pressure,
 *  in the 0-1 space BrushNode records it in. */
function recordedStroke(): Array<{ x: number; y: number; pressure: number; t: number }> {
    const pts = []
    for (let i = 0; i < 240; i++) {
        const u = i / 239
        pts.push({ x: 0.08 + 0.84 * u, y: 0.5 + 0.3 * Math.sin(u * Math.PI * 6), pressure: 0.3 + 0.6 * Math.sin(u * Math.PI), t: i * 1000 / 120 })
    }
    return pts
}

let canvas: ReturnType<typeof acquirePreviewCanvas> = null
let probe = ""
const stroke = recordedStroke()

function charcoal(flow: number): BrushSettings {
    const s = brushNodeParamsToBrushSettings({ ...DEFAULT_BRUSH_PRESETS[0].definition } as unknown as BrushNodeParams)
    s.size = 0.06 * TEX_W
    s.flow = flow
    return s
}

function setupCanvas(): void {
    canvas = acquirePreviewCanvas(TEX_W, TEX_H, canvas)
    if (!probe) probe = magerie.gpu!.createBlankTexture(1, 1, 0, 0, 0, 0)
}

/** Wait for the GPU: a 1x1 copy out of `tex`, read back. */
function sync(tex: string): void {
    magerie.gpu!.blitTexture(probe, tex, 0, 0, TEX_W / 2, TEX_H / 2, 1, 1, 0, 1.0)
    magerie.gpu!.readbackTexture(probe)
}

/** One second of drag, as BrushNode runs it. A regen that hands back a copy
 *  (before #547 item 3) has it freed, as the node does a tick later; one that
 *  hands back the canvas's own layer has nothing to free. */
function drag(): void {
    const gpu = magerie.gpu as unknown as BrushGPU
    const own = canvas!.handle.layerTextureId(canvas!.layerId)
    let previous: string | undefined
    for (let i = 0; i < REGENS; i++) {
        const tex = generateAutoPreview(gpu, TEX_W, TEX_H, charcoal(0.5 + i / (2 * REGENS)), stroke, canvas!, "bench-stroke")
        if (!tex) throw new Error("brush-preview-regen: no preview texture")
        sync(tex)
        if (previous && previous !== own) magerie.gpu!.releaseTexture(previous)
        previous = tex
    }
    if (previous && previous !== own) magerie.gpu!.releaseTexture(previous)
}

function replayOnly(): void {
    const points = stroke.map(p => ({ ...p, x: p.x * TEX_W, y: p.y * TEX_H }))
    for (let i = 0; i < REGENS; i++) {
        const dabs = collectDabsForPath(points, charcoal(0.5 + i / (2 * REGENS)), "bench-stroke")
        if (dabs.length === 0) throw new Error("brush-preview-regen: the replay made no dabs")
    }
}

function copyOnly(): void {
    const composite = canvas!.handle.compositeTextureId()
    for (let i = 0; i < REGENS; i++) {
        const tex = magerie.gpu!.copyTexture(composite)
        sync(tex)
        magerie.gpu!.releaseTexture(tex)
    }
}

function withEngine(nativeEngine: boolean, fn: () => void): () => void {
    return () => {
        const was = isNativeStrokeCoordinator()
        setNativeStrokeCoordinator(nativeEngine)
        try { fn() } finally { setNativeStrokeCoordinator(was) }
    }
}

benchSuite("brush-preview-regen", () => {
    if (!native) return
    const opts = { setup: setupCanvas, warmup: 2, iterations: 7 }
    bench(`drag x${REGENS} regens ${TEX_W}x${TEX_H}`, withEngine(true, drag), opts)
    bench(`stage:replay x${REGENS}`, withEngine(true, replayOnly), opts)
    bench(`stage:copy+release x${REGENS}`, copyOnly, opts)
    bench(`js drag x${REGENS} regens`, withEngine(false, drag), opts)
    bench(`js stage:replay x${REGENS}`, withEngine(false, replayOnly), opts)
})
