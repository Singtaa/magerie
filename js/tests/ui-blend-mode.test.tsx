// Blend modes on the UI engine's compositing layer (#642).
//
// `docs/archive/design/ui-layer-masks-design.md` § 3.3 shaped `CompositingLayerSpec` as a
// struct so this could slot in beside the layer mask, and named blend modes as
// the intended next occupant. This is that occupant.
//
// The engine half: a View with `blendMode` composites against whatever has been
// painted underneath it, through the same kernel `gpu.blendTextures` runs.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getRect, skip, missing } from "./framework"
import { View } from "magerie-react"
import { VIEW_BLEND_MODES, viewBlendModeCode } from "../src/styles"
import type { ViewBlendMode } from "../src/styles"
import { BLEND_MODE_MAP } from "../src/nodes/blend"
import { isGPUAvailable } from "../src/pipeline"

describe("view blend modes - the vocabulary", () => {
    test("every shared key agrees with the node stack's map, over one numbering", () => {
        // Two maps, because `nodes` and `styles` are different layers and
        // neither imports the other - but ONE numbering, IRenderer.h's. This is
        // what stops them drifting when a code is added or renumbered.
        for (const [name, code] of Object.entries(VIEW_BLEND_MODES)) {
            const other = (BLEND_MODE_MAP as Record<string, number>)[name]
            if (other === undefined) throw new Error(`${name} is in VIEW_BLEND_MODES but not BLEND_MODE_MAP`)
            expect(`${name}=${code}`).toBe(`${name}=${other}`)
        }
    })

    test("an unknown or absent mode reads as normal, so a bad value paints", () => {
        expect(viewBlendModeCode(undefined)).toBe(0)
        expect(viewBlendModeCode("normal")).toBe(0)
        expect(viewBlendModeCode("not-a-mode")).toBe(0)
        expect(viewBlendModeCode("multiply")).toBe(1)
    })
})

describe("view blend modes - on screen", () => {
    /** Half-grey over half-grey: multiply darkens it, screen lightens it, and
     *  normal leaves it. Three claims from one backdrop. */
    const swatch = (mode: ViewBlendMode | undefined) => (
        <View testID="bm-root" style={{ width: 200, height: 120, backgroundColor: "#000000" }}>
            {/* eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colours */}
            <View testID="bm-backdrop" style={{ position: "absolute", left: 0, top: 0, width: 200, height: 120, backgroundColor: "#808080" }} />
            <View
                testID="bm-top"
                style={{ position: "absolute", left: 40, top: 20, width: 120, height: 80, backgroundColor: "#808080", ...(mode ? { blendMode: mode } : {}) }}
            />
        </View>
    )

    const centrePixel = () => {
        const r = getRect("bm-top")
        magerie.forceRender()
        return magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
    }

    test("multiply darkens against the backdrop, screen lightens, normal leaves it", () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        mountTestHarness(swatch(undefined))
        flushAll()
        const plain = centrePixel()
        expect(!!plain && Math.abs(plain.r - 128) <= 6).toBe(true)

        mountTestHarness(swatch("multiply"))
        flushAll()
        const mult = centrePixel()
        // 0.5 * 0.5 = 0.25 -> ~64.
        expect(!!mult && Math.abs(mult.r - 64) <= 8).toBe(true)

        mountTestHarness(swatch("screen"))
        flushAll()
        const scr = centrePixel()
        // 1 - (0.5 * 0.5) = 0.75 -> ~191.
        expect(!!scr && Math.abs(scr.r - 191) <= 8).toBe(true)
    })

    // The blended result is drawn from a second set out of the compositing
    // pool, and the pool hands out the first idle set big enough, so the two
    // sets can differ in size. The quad was mapped by the layer's set: with a
    // set the size of the layer's first in the pool and a bigger one after it,
    // the layer took the first, the result the bigger, and the quad sampled
    // that set's old texels. After frame-states-e2e played a Frame with
    // Contents up, multiply read 169 here (28 Oct 2026).
    test("multiply still darkens after a frame that left a bigger layer in the pool", () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        // An empty pool: a set idle for more than 3 frames is freed
        // (PurgeCompositingPool), and the tests above left swatch-sized ones.
        mountTestHarness(<View />)
        flushAll()
        for (let i = 0; i < 5; i++) magerie.forceRender()
        // Two group-opacity layers, the small one drawn first: two idle sets,
        // in that order.
        mountTestHarness(
            <View style={{ width: 900, height: 600 }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 200, height: 120, opacity: 0.5 }}>
                    {/* eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colours */}
                    <View style={{ width: 200, height: 120, backgroundColor: "#ffffff" }} />
                </View>
                <View style={{ position: "absolute", left: 0, top: 0, width: 900, height: 600, opacity: 0.5 }}>
                    {/* eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colours */}
                    <View style={{ width: 900, height: 600, backgroundColor: "#ffffff" }} />
                </View>
            </View>,
        )
        flushAll()
        magerie.forceRender()

        mountTestHarness(swatch("multiply"))
        flushAll()
        const mult = centrePixel()
        expect(mult?.r ?? -1).toBeGreaterThan(56)
        expect(mult?.r ?? 999).toBeLessThan(72)
    })
})
