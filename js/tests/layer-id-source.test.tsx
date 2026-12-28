// #673: a recorded take names its own layers.
//
// `generateLayerId()` defaults to Date.now() + Math.random(), and a layer id is
// on screen in a take even though nobody can see it: hidden debug-state
// <Text>s (parked at left: -9999) print it, and an offscreen Text still
// rasterizes its glyphs into the SHARED glyph atlas. A different random suffix
// inserts a different set of glyphs, which moves every glyph packed after it
// to a different atlas cell - and a glyph is not sampled bit-identically at
// every cell. Two takes of stroke-feel differed on 42 frames, two antialiasing
// pixels on the 's' of the caption "cross flick", with the caption's own 's'
// measured at atlas x=211 in a matching take and 240 / 241 / 261 in three
// that were not. With the id source pinned, every take landed it at 211.
//
// Two halves. Shots build their graph at IMPORT time, before any take starts,
// so their canvas layers go through `shotLayers()` (a pinned source around
// `initializeLayers()`); layers created DURING a take go through the
// recorder's `setLayerIdSource` counter, restored in its `finally` like
// `setStrokeIdSource` (#672). The shot half is the one that bit: the recorder
// seam alone left stroke-feel's canvas with a Date.now() id.

import { describe, test, expect } from "./framework"
import { generateLayerId, createDefaultLayer, setLayerIdSource } from "../src/nodes"
import { shotLayers } from "./video"

describe("layer id source (#673)", () => {
    test("an installed source names every new layer", () => {
        let n = 0
        setLayerIdSource(() => `layer-take-${++n}`)
        try {
            expect(generateLayerId()).toBe("layer-take-1")
            expect(createDefaultLayer().id).toBe("layer-take-2")
        } finally {
            setLayerIdSource(null)
        }
    })

    test("restoring gives live ids back: unique and `layer-` prefixed", () => {
        setLayerIdSource(() => "layer-take-x")
        expect(generateLayerId()).toBe("layer-take-x")
        setLayerIdSource(null)
        const a = generateLayerId()
        const b = generateLayerId()
        // `layer-` is load-bearing: parseCanvasAssetId splits per-layer
        // canvas assets on the literal `-layer-` separator.
        expect(a.startsWith("layer-")).toBe(true)
        expect(a).not.toBe(b)
        expect(a).not.toBe("layer-take-x")
    })

    test("shotLayers restores the live source behind it", () => {
        const first = shotLayers().layers[0].id
        const second = shotLayers().layers[0].id
        expect(/^layer-shot-\d+$/.test(first)).toBe(true)
        // Unique across calls: the counter is module-wide, so two shots'
        // canvases never share an id.
        expect(second).not.toBe(first)
        expect(generateLayerId().startsWith("layer-shot-")).toBe(false)
    })
})
