// Pen-lift cost against canvas size (brush engine review 2026-10-11, finding A).
//
// CommitStroke used to blend the stroke onto the layer over the WHOLE canvas
// and leave the cached composite dirty, so the next composite read rebuilt
// every layer over the whole canvas: two full-canvas passes per pen lift,
// whatever the stroke's size (140-152 ms of GPU at 4096^2 on the Windows
// box). It now writes the stroke's padded bounds and refreshes the composite
// there (paint-commit-bounds.test.tsx holds it byte-exact).
//
// Method: a two-layer 4096^2 canvas (top layer at reduced opacity, so it keeps
// a cached composite), a short stroke (radius 20, about 140x60 px) on the
// bottom layer, then the composite read the board's next frame makes, then a
// 1x1 readback of the composite: it cannot return before the commit and the
// composite have finished on the GPU, so the time is CPU + GPU. Each iteration
// paints STROKES strokes. `full` is the old path (setFullCommitForTests), on
// the same canvas, so `./bench.sh --filter paint-commit` shows both.

import { bench, benchSuite } from "./runner"

const SIZE = 4096
const STROKES = 10
const RADIUS = 20

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

let canvas: { handle: Handle; layer: string; probe: string } | null = null

function makeCanvas() {
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    const layer = handle.addLayer()
    const top = handle.addLayer()
    const fill = magerie.gpu!.createBlankTexture(SIZE, SIZE, 0.2, 0.4, 0.6, 1.0)
    magerie.gpu!.blitTexture(handle.layerTextureId(layer), fill, 0, 0, 0, 0, SIZE, SIZE, 0, 1.0)
    magerie.gpu!.blitTexture(handle.layerTextureId(top), fill, 0, 0, 0, 0, SIZE, SIZE, 0, 1.0)
    magerie.gpu!.releaseTexture(fill)
    handle.setLayerProps(top, { opacity: 0.5 })
    handle.compositeTextureId()
    const probe = magerie.gpu!.createBlankTexture(1, 1, 0, 0, 0, 0)
    return { handle, layer, probe }
}

function release() {
    if (!canvas) return
    magerie.gpu!.releaseTexture(canvas.probe)
    canvas.handle.release()
    canvas = null
}

function strokes(full: boolean) {
    if (!canvas) return
    const { handle, layer, probe } = canvas
    handle.setFullCommitForTests(full)
    for (let s = 0; s < STROKES; s++) {
        const x0 = 400 + (s % 5) * 600, y0 = 400 + Math.floor(s / 5) * 1600
        handle.beginStroke(layer, {
            size: 2 * RADIUS, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal",
            color: { r: 0.9, g: 0.2, b: 0.1, a: 1 },
        })
        for (let i = 0; i <= 20; i++) handle.dab(x0 + i * 5, y0 + i * 1.5, RADIUS, 1, 0, true)
        handle.commitStroke()
        // The read the board's next frame makes, then wait for the GPU.
        const comp = handle.compositeTextureId()
        magerie.gpu!.blitTexture(probe, comp, 0, 0, x0, y0, 1, 1, 0, 1.0)
        magerie.gpu!.readbackTexture(probe)
    }
}

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu

benchSuite("paint-commit", () => {
    if (!native) return
    for (const full of [true, false]) {
        bench(`${full ? "full" : "bounded"} x${STROKES} strokes 2L ${SIZE}`, () => strokes(full), {
            setup: () => { release(); canvas = makeCanvas() },
            warmup: 1,
            iterations: 5,
        })
    }
})
