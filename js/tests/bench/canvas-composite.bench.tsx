// Idle multi-layer composite cost (#217).
//
// Steady-state cost of calling `CompositeTextureId()` repeatedly on a
// multi-layer canvas with no edits in between. Pre-#217 every call
// cleared the cache and re-blended every visible layer (per-layer GPU
// op count × call count). With dirty-tracking the cache short-circuits
// to a single id return after the first build, so this benchmark
// median should drop to near-zero per call.
//
// Failure mode this guards against: a future regression that reintroduces
// the unconditional clear+blend (e.g. dropping the dirty short-circuit,
// or accidentally marking dirty on a read-only path) lights up here as
// a multi-millisecond per-batch regression.
//
// Strategy: 1024×1024 canvas with 5 fully-painted visible layers (one
// at non-default opacity for the non-trivial multi-layer cache path).
// Each benchmark call reads `compositeTextureId()` 100 times. With
// dirty-tracking the entire batch should complete in <1 ms; without
// it, it scales with layer count × canvas pixels × call count.

import { bench, benchSuite } from "./runner"

const CANVAS_W = 1024
const CANVAS_H = 1024
const READS_PER_CALL = 100

function makeIdleMultiLayerCanvas() {
    const handle = magerie.canvas!.create(CANVAS_W, CANVAS_H)!
    for (let i = 0; i < 5; i++) {
        const id = handle.addLayer({ name: `L${i}` })
        const r = (i * 50) / 255
        const g = ((i * 80) % 200) / 255
        const b = ((i * 120) % 200) / 255
        const filled = magerie.gpu!.createBlankTexture(CANVAS_W, CANVAS_H, r, g, b, 1.0)
        magerie.gpu!.blitTexture(handle.layerTextureId(id), filled, 0, 0, 0, 0, CANVAS_W, CANVAS_H, 0, 1.0)
        magerie.gpu!.releaseTexture(filled)
    }
    // One layer at non-default opacity so the canvas is forced into the
    // multi-layer cache path (the single-visible-at-1.0+Normal fast
    // path bypasses the cache entirely and would skew the measurement
    // toward zero regardless of #217).
    const ids = handle.listLayers()
    handle.setLayerProps(ids[ids.length - 1], {
        name: "top", visible: true, opacity: 0.5, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    })
    // Prime the cache once so the bench measures purely the idle-read
    // path (without the lazy-allocate cost of the first build).
    handle.compositeTextureId()
    return handle
}

let idleCanvas: ReturnType<typeof makeIdleMultiLayerCanvas> | null = null

benchSuite("canvas", () => {
    bench(`idle composite x${READS_PER_CALL} 5L 1024`, () => {
        if (!idleCanvas) return
        for (let i = 0; i < READS_PER_CALL; i++) {
            idleCanvas.compositeTextureId()
        }
    }, {
        setup: () => {
            if (idleCanvas) {
                idleCanvas.release()
                idleCanvas = null
            }
            idleCanvas = makeIdleMultiLayerCanvas()
        },
        warmup: 1,
        iterations: 5,
    })
})
