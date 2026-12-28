// Image gradient — visual correctness of the GPU gradient texture
// (Windows D2DRenderer + Mac MetalRenderer). Pins:
//   1. `angle` is honored (angle=0 horizontal, angle=90 vertical).
//   2. Alpha premultiplication is single, not double — the midpoint of a
//      #ffffff → #ffffff00 strip lands at rgb≈127 (single premul), not
//      ≈64 (double premul). Catches the Windows-side bug where the CPU
//      port premultiplied AND UploadRGBA premultiplied again.
// Regression test for the Windows-side bug where `angle` was silently
// dropped + premul was wrong, breaking the HSV color picker.

import React from "react"
import { describe, test, mountTestHarness, expect, getRect } from "./framework"
import { View, Image } from "../src/components"

const SIZE = 64

describe("Image gradient — angle + premul", () => {
    test("angle=0 (horizontal) white-to-transparent: left opaque white, right transparent", () => {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <Image
                    testID="g-horiz"
                    gradient={{
                        type: "linear",
                        width: SIZE,
                        height: SIZE,
                        angle: 0,
                        startColor: "#ffffff",
                        endColor: "#ffffff00",
                    }}
                    style={{ position: "absolute", left: 0, top: 0, width: SIZE, height: SIZE }}
                    resizeMode="stretch"
                />
            </View>
        )
        magerie.forceRender()
        const r = getRect("g-horiz")
        const left   = magerie.readPixel(Math.round(r.x + 4),                Math.round(r.y + r.height / 2))!
        const middle = magerie.readPixel(Math.round(r.x + r.width / 2),      Math.round(r.y + r.height / 2))!
        const right  = magerie.readPixel(Math.round(r.x + r.width - 4),      Math.round(r.y + r.height / 2))!
        // Left: opaque white over black → near 255
        expect(left.r).toBeGreaterThan(200)
        // Right: fully transparent over black → near 0
        expect(right.r).toBeLessThan(40)
        // Middle (t≈0.5): #ffffff @ a=0.5 premul-composited over black should
        // be ~127. Catches double-premul (would land at ~64) AND zero-premul
        // (would land at ~255).
        expect(middle.r).toBeGreaterThan(100)
        expect(middle.r).toBeLessThan(160)
    })

    test("angle=90 (vertical) transparent-to-black: top transparent, bottom opaque black", () => {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#ffffff" }}>
                <Image
                    testID="g-vert"
                    gradient={{
                        type: "linear",
                        width: SIZE,
                        height: SIZE,
                        angle: 90,
                        startColor: "#00000000",
                        endColor: "#000000",
                    }}
                    style={{ position: "absolute", left: 0, top: 0, width: SIZE, height: SIZE }}
                    resizeMode="stretch"
                />
            </View>
        )
        magerie.forceRender()
        const r = getRect("g-vert")
        const top    = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + 4))!
        const bottom = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height - 4))!
        // Top is transparent → underlying white shows through
        expect(top.r).toBeGreaterThan(200)
        // Bottom is opaque black → composited is dark
        expect(bottom.r).toBeLessThan(40)
    })

    test("hue segment 0 (red→yellow, angle=90): top red, bottom yellow", () => {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#808080" }}>
                <Image
                    testID="g-hue-rs"
                    gradient={{
                        type: "linear",
                        width: 16,
                        height: SIZE,
                        angle: 90,
                        startColor: "#ff0000",
                        endColor: "#ffff00",
                    }}
                    style={{ position: "absolute", left: 0, top: 0, width: 16, height: SIZE }}
                    resizeMode="stretch"
                />
            </View>
        )
        magerie.forceRender()
        const r = getRect("g-hue-rs")
        const top    = magerie.readPixel(Math.round(r.x + 8), Math.round(r.y + 4))!
        const bottom = magerie.readPixel(Math.round(r.x + 8), Math.round(r.y + r.height - 4))!
        // Top should be red-ish (high R, low G/B)
        expect(top.r).toBeGreaterThan(200)
        expect(top.g).toBeLessThan(60)
        // Bottom should be yellow-ish (high R + high G, low B)
        expect(bottom.r).toBeGreaterThan(200)
        expect(bottom.g).toBeGreaterThan(200)
        expect(bottom.b).toBeLessThan(60)
    })
})
