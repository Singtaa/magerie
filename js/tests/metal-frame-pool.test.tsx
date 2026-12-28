// A frame's Metal objects go when the frame ends (#1270).
//
// A test forces many frames inside one synchronous call, with no run loop
// turn between them. The renderer takes each frame's command buffer
// autoreleased, so without a pool of its own round the frame, every frame's
// buffer lived until the test returned. Under Metal API validation
// (./test.sh --metal-debug, every gate full) a kept buffer keeps each texture
// its frame used: a blurred panel's backdrop is two window-sized textures a
// frame, and one 3D editor test held 10 GB.
//
// The growth shows only under the validation layer; a plain run passes
// either way. The gate's full runs with it.

import React from "react"
import { describe, test, expect, skip, missing, mountTestHarness, advanceFrames } from "./framework"
import { View } from "magerie-react"

const FRAMES = 40

describe("a frame's Metal objects go when the frame ends (#1270)", () => {
    test("forty forced frames of a blurred panel do not keep forty frames of backdrop", () => {
        if (!magerie.gpu || !magerie.getMemoryFootprint) return skip(missing("gpu", "footprint"))
        mountTestHarness(
            <View testID="pool-root" style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, backgroundColor: "#203040" }}>
                <View style={{ position: "absolute", left: 100, top: 100, width: 400, height: 300, backgroundColor: "#c08040" }} />
                <View testID="pool-panel" style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, backgroundColor: "rgba(20, 20, 20, 0.4)", backdropBlur: 12 }} />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        // Warm up: the first frames make the pooled targets.
        for (let i = 0; i < 4; i++) magerie.forceRender()
        const before = magerie.getMemoryFootprint()
        if (before <= 0) return skip(missing("footprint"))
        for (let i = 0; i < FRAMES; i++) magerie.forceRender()
        const grownMB = (magerie.getMemoryFootprint() - before) / 1048576
        // Liveness: the last frame drew, and the panel blurred what is under
        // it: just outside the orange box's edge its colour has bled in.
        expect(magerie.getRenderStats()?.drawCalls ?? 0).toBeGreaterThan(0)
        const plain = magerie.readPixel(900, 600)!
        const bled = magerie.readPixel(502, 250)!
        expect(bled.r - plain.r).toBeGreaterThan(3)
        // Kept, a frame is two 2560x1600 textures, 32 MB: 1.3 GB over forty.
        expect(grownMB).toBeLessThan(200)
    })
})
