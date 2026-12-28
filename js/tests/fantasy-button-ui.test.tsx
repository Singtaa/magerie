// Fantasy button skin - layout pins + engine characterization (#576).
//
// The example exists as a renderer stress test for ornate UI: stacked
// gradients, thin bevel bands, small radii, SVG ornaments, glow, engraved
// text. This file pins that it lays out correctly, and CHARACTERIZES the two
// engine defects it surfaced so the fixes are noticed when they land.
//
// The characterization tests assert CURRENT (wrong) behavior on purpose. Each
// carries the issue number and the value it should flip to. Same convention as
// the UI belief audit's ink pins.

import React from "react"
import {
    describe, test, expect, mountTestHarness, getRect,
    expectElement, auditLayout,
} from "./framework"
import { View, Path } from "../src/components"
import { FantasyButtons } from "../src/examples/rendering/fantasy-buttons"

declare const magerie: any

describe("fantasy button skin (#576)", () => {
    test("lays out cleanly at a realistic window size", () => {
        magerie.setWindowSize?.(1100, 620)
        mountTestHarness(<FantasyButtons />)

        for (const id of ["btn-gold", "btn-steel", "btn-blood", "btn-wide", "icon-gold"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toHaveNonZeroSize()
        }
        // The engraved label and the gem must stay inside the button body -
        // the recessed face is absolutely positioned, so an inset change can
        // push its contents out without any layout error.
        expectElement("btn-gold-label").toBeInsideOf("btn-gold")
        expectElement("btn-gold-gem").toBeInsideOf("btn-gold")
        expectElement("btn-wide-label").toBeInsideOf("btn-wide")

        // Engraved text still has to be readable against the recessed face.
        expectElement("btn-gold-label").toMeetWCAG("AA")
        expectElement("btn-steel-label").toMeetWCAG("AA")

        expect(auditLayout("fantasy-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the wide variant grows the face, not the frame band", () => {
        magerie.setWindowSize?.(1100, 620)
        mountTestHarness(<FantasyButtons />)
        const normal = getRect("btn-gold")
        const wide = getRect("btn-wide")
        expect(wide.width).toBe(normal.width + 60)
        // Band width is fixed, so both keep the same height and the label
        // stays vertically centred in each.
        expect(wide.height).toBe(normal.height)
        const labelMid = (r: { y: number; height: number }) => r.y + r.height / 2
        expect(Math.abs(labelMid(getRect("btn-wide-label")) - labelMid(wide))).toBeLessThan(2)
    })

    // Contract: Path draws in point units (#577, resolved)
    test("Path draws in POINT UNITS - the styled size is a layout box, not a scale", () => {
        // This began life as a characterization of the #577 bug: Path accepted
        // a `viewBox` prop and silently ignored it, so callers who assumed SVG
        // scaling got none. #577 resolved by DELETING the prop rather than
        // implementing it - every call site was already passing an identity box,
        // so nothing on screen moved - and the behaviour it pinned is now the
        // documented contract rather than a defect. Same probes, opposite
        // meaning: they now assert what Path promises.
        magerie.setWindowSize?.(400, 300)
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000", padding: 40 }}>
                <Path testID="probe" d="M 0 0 L 32 0 L 32 32 L 0 32 Z"
                      style={{ position: "absolute", top: 40, left: 40, width: 64, height: 64,
                               fill: "#ffffff" }} />
            </View>
        )
        // The styled size is the LAYOUT box and is honoured as such...
        expect(getRect("probe").width).toBe(64)

        // Liveness gate: the path really painted, so the ink measurements below
        // read geometry rather than an empty frame.
        magerie.forceRender()
        expect(magerie.readPixel(56, 56)).not.toBe(null)
        expect(magerie.readPixel(56, 56).r).toBeGreaterThan(200)

        // ...while the INK is 32 points, because `d` is in points. A path whose
        // data outruns its styled box overflows it - that is the contract, and
        // the reason Path is the wrong tool for a scalable ornament.
        expect(magerie.readPixel(60, 60).r).toBeGreaterThan(200)   // inside 32pt
        expect(magerie.readPixel(90, 90).r).toBeLessThan(40)       // no scaling to 64pt
    })

    // Characterization: #578
    test("#578 - a CSS gradient runs the direction CSS says it does", () => {
        magerie.setWindowSize?.(400, 300)
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000", padding: 40 }}>
                <View testID="grad" style={{
                    position: "absolute", top: 40, left: 40, width: 100, height: 100,
                    backgroundGradient: "linear-gradient(180deg, #ffffff, #000000)",
                }} />
            </View>
        )
        magerie.forceRender()
        const left = magerie.readPixel(48, 90).r
        const right = magerie.readPixel(132, 90).r
        const top = magerie.readPixel(90, 48).r
        const bottom = magerie.readPixel(90, 132).r

        // Liveness gate: a gradient is actually painted (some axis varies).
        expect(Math.abs(left - right) + Math.abs(top - bottom)).toBeGreaterThan(60)

        // CSS 180deg means "to bottom": white at the top, black at the bottom.
        // Before #578 the engine ran it right-to-left, because the CSS angle
        // was passed straight into a field measured a quarter turn apart.
        expect(top - bottom).toBeGreaterThan(100)           // vertical ramps
        expect(Math.abs(left - right)).toBeLessThan(12)     // horizontal is FLAT
    })

    test("#578 - a fade to `transparent` no longer darkens below the backdrop", () => {
        magerie.setWindowSize?.(400, 300)
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000", padding: 40 }}>
                <View testID="plate" style={{
                    position: "absolute", top: 40, left: 40, width: 100, height: 140,
                    backgroundColor: "#808080",
                }}>
                    <View style={{
                        position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
                        backgroundGradient: { type: "linear", angle: 90, colors: ["#ffffff", "transparent"] },
                    }} />
                </View>
            </View>
        )
        magerie.forceRender()
        const top = magerie.readPixel(90, 44).r
        const dip = magerie.readPixel(90, 138).r   // ~70% down, where the dip peaks
        const end = magerie.readPixel(90, 178).r

        // Liveness gate: the gradient painted (top is much brighter than the plate).
        expect(top).toBeGreaterThan(200)
        // Ends on the plate value, as it should...
        expect(Math.abs(end - 128)).toBeLessThan(10)
        // ...and never dips below it on the way. Straight-alpha interpolation
        // dragged RGB toward the end stop's black as its alpha fell, so this
        // measured 112 - sixteen levels DARKER than the plate - before #578
        // moved the mix into premultiplied space.
        expect(dip).toBeGreaterThanOrEqual(126)
    })
})
