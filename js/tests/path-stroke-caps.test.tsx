// Native stroke caps on an open <Path> (field 2026-09-11): the round END cap
// swept its half circle into the stroke body, so every open round-capped
// stroke ended flat while its start was round (a Lottie cat's tail). Pinned
// by pixels at both ends for all three caps.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { View, Path } from "../src/components"

describe("path stroke caps - open strokes paint their caps at BOTH ends", () => {
    test("round and square extend past the endpoints; butt stops at them", () => {
        mountTestHarness(<View style={{ width: 800, height: 600 }}>
            <Path d="M200,100 L300,100" style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600, stroke: "#ff0000", strokeWidth: 8, strokeCap: "round", fill: "none" }} />
            <Path d="M200,200 L300,200" style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600, stroke: "#ff0000", strokeWidth: 8, strokeCap: "square", fill: "none" }} />
            <Path d="M200,300 L300,300" style={{ position: "absolute", left: 0, top: 0, width: 800, height: 600, stroke: "#ff0000", strokeWidth: 8, strokeCap: "butt", fill: "none" }} />
        </View>)
        flushAll()
        magerie.forceRender()
        const red = (x: number, y: number) => { const p = magerie.readPixel(x, y)!; return p.r > 200 && p.g < 80 }
        // Liveness: the bodies paint.
        expect(red(250, 100) && red(250, 200) && red(250, 300)).toBe(true)
        // Round: 2 px past each end is inside the 4 px cap radius; 6 px past is not.
        expect(red(302, 100)).toBe(true)
        expect(red(198, 100)).toBe(true)
        expect(red(306, 100)).toBe(false)
        // Square: 3 px past each end is inside the 4 px extension.
        expect(red(303, 200)).toBe(true)
        expect(red(197, 200)).toBe(true)
        // Butt: nothing past the endpoints.
        expect(red(302, 300)).toBe(false)
        expect(red(198, 300)).toBe(false)
    })
})
