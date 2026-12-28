// Undo-region memory profile (PERF_AUDIT #6 / #268).
//
// NOT a timing bench: emits [info] lines quantifying the paint-undo snapshot
// stack. Historical (written before P1a and #766): BeginStroke copied the
// full layer and the stack kept up to 100 of those. Snapshots are now cropped
// to what each stroke touched, and there is no depth cap: the history
// tiers' shared budget bounds it (#766).
//
// Measures empirically (not from estimate): undo depth (the cap), real GPU
// texture growth via getTextureCount, the full-canvas-vs-touched-bounds
// over-allocation ratio (commitStroke bounds), and absolute MB at realistic
// canvas sizes x history depth x node count. Decides whether #268's cheap
// byte-budget cap is worth pulling forward.

import { bench, benchSuite } from "./runner"
import type { CanvasStrokeOpts } from "../../src/magerie"

const MB = 1024 * 1024

function strokeOpts(): CanvasStrokeOpts {
    return { size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 } }
}

function profileCanvas(S: number, fillStrokes: number): void {
    const c = magerie.canvas?.create(S, S)
    if (!c) { console.log(`  [info] undo-mem ${S}x${S}: magerie.canvas unavailable`); return }
    const layer = c.addLayer()
    const gpu = magerie.gpu
    const baseCount = gpu?.getTextureCount() ?? -1

    // A tiny corner dab — the worst-case waste (snapshot >> touched pixels).
    c.beginStroke(layer, strokeOpts())
    c.dab(8, 8, 6, 1, 0)
    const tiny = c.commitStroke()

    // A short, typical stroke — ~10 dabs over ~100px.
    c.beginStroke(layer, strokeOpts())
    for (let i = 0; i < 10; i++) c.dab(20 + i * 10, 20, 6, 1, 0)
    const typical = c.commitStroke()

    // Fill the undo stack past the 100-entry cap.
    for (let i = 0; i < fillStrokes; i++) {
        c.beginStroke(layer, strokeOpts())
        c.dab(8, 8, 6, 1, 0)
        c.commitStroke()
    }

    const depth = c.historySize()
    const afterCount = gpu?.getTextureCount() ?? -1
    const grew = afterCount - baseCount
    const totalStrokes = fillStrokes + 2
    const snapMB = (depth * S * S * 4) / MB

    const tinyArea = tiny ? Math.max(1, tiny.bounds.w * tiny.bounds.h) : 1
    const ratio = Math.round((S * S) / tinyArea)

    console.log(`  [info] undo-mem ${S}x${S}: ${totalStrokes} strokes -> historySize=${depth} (cap 100), live textures +${grew}`)
    console.log(`  [info]   snapshot stack = ${depth} x ${S}^2 x4B = ${snapMB.toFixed(0)} MB for ONE node`)
    if (tiny) console.log(`  [info]   tiny dab touched ${tiny.bounds.w}x${tiny.bounds.h}px, snapshot allocated ${S}^2 -> ${ratio}x over-allocation`)
    if (typical) console.log(`  [info]   typical 10-dab stroke touched ${typical.bounds.w}x${typical.bounds.h}px (snapshot still full ${S}^2)`)

    c.release()
}

benchSuite("undo-region memory", () => {
    bench("profile", () => {
        profileCanvas(1024, 110)
        profileCanvas(2048, 110)
        // Headline: a saturated (depth-100) stack at realistic sizes x nodes.
        for (const S of [1024, 2048]) {
            const perNodeMB = (100 * S * S * 4) / MB
            console.log(`  [info] saturated stack ${S}^2: ${perNodeMB.toFixed(0)} MB/node | x5 nodes = ${(perNodeMB * 5 / 1024).toFixed(2)} GB | x10 = ${(perNodeMB * 10 / 1024).toFixed(2)} GB`)
        }
    }, { warmup: 0, iterations: 1 })
})
