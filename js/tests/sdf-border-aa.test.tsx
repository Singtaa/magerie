// SDF border AA (#513-class): borders must reach FULL alpha at any zoom.
//
// Root cause pinned here: the Metal SDF fragment shader used a fixed
// aa = 1.0 in LOCAL (pre-transform) units for stroke + fill AA. For a
// hairline border the two smoothstep ramps overlap - the band capped at
// ~48% alpha smeared over ~3 layout px, and board zoom scaled the smear
// in device px. Every abutting hard-edged quad then seamed against it:
// bright subpixel lines at the crop-overlay window edges, the hairline
// gap between the Image node's selection outline and its resize handle.
// Fixed with derivative-based AA (fwidth(dist) * 0.5): ~1 device px
// feather regardless of zoom, full-alpha band interior.
//
// The repro renders the crop-overlay structure (translucent dim bands +
// 1px accent-bordered window over white) at FRACTIONAL layout coords
// under a fractional scale transform - the worst case the board zoom
// produces - and asserts:
//   1. some device row reads the PURE accent color (full-alpha core;
//      impossible before the fix, best row leaked ~13% white), or as much
//      of it as the line covers: at 100% scale the 1.37 px line covers no
//      row whole (#1537), and
//   2. abutting translucent quads (dim/dim junction) stay watertight.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, getRect } from "./framework"
import { View } from "../src/magerie-react"

const ACCENT = { r: 63, g: 199, b: 235 }  // #3fc7eb

function readPx(x: number, y: number): { r: number; g: number; b: number } {
    return magerie.readPixel(x, y) ?? { r: -1, g: -1, b: -1 }
}

function maxChannelDelta(px: { r: number; g: number; b: number }) {
    return Math.max(
        Math.abs(px.r - ACCENT.r),
        Math.abs(px.g - ACCENT.g),
        Math.abs(px.b - ACCENT.b),
    )
}

describe("SDF border AA: full-alpha borders under fractional zoom", () => {
    test("crop-overlay structure: border core is pure accent; dim/dim junction watertight", () => {
        const SIZE = 200
        const winTop = 60.37
        const winBot = 140.37
        const winL = 40.2
        const winR = 160.2
        mountTestHarness(
            <View style={{ padding: 40 }}>
                <View style={{ width: SIZE, height: SIZE, transform: [{ scale: 1.37 }] }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: SIZE, height: SIZE, backgroundColor: "#ffffff" }} />
                    <View style={{ position: "absolute", left: 0, top: 0, width: SIZE, height: winTop, backgroundColor: "rgba(0,0,0,0.5)" }} />
                    <View style={{ position: "absolute", left: 0, top: winBot, width: SIZE, height: SIZE - winBot, backgroundColor: "rgba(0,0,0,0.5)" }} />
                    <View style={{ position: "absolute", left: 0, top: winTop, width: winL, height: winBot - winTop, backgroundColor: "rgba(0,0,0,0.5)" }} />
                    <View style={{ position: "absolute", left: winR, top: winTop, width: SIZE - winR, height: winBot - winTop, backgroundColor: "rgba(0,0,0,0.5)" }} />
                    <View testID="window" style={{ position: "absolute", left: winL, top: winTop, width: winR - winL, height: winBot - winTop, borderWidth: 1, borderColor: "#3fc7eb" }} />
                </View>
            </View>,
        )
        advanceFrames(2)
        magerie.forceRender()

        // scale 1.37 about the box center (100,100), box at (40,40):
        const sy = (y: number) => 140 + (y - 100) * 1.37
        const sx = (x: number) => 140 + (x - 100) * 1.37
        const midX = Math.round(sx(100))

        // 1. Border core: of the device rows around each horizontal edge,
        //    the best must be pure accent. Pre-fix best was (97,209,239) on
        //    the top edge - a 34-channel miss; tolerance 12 splits red/green.
        //    That needs a row the line covers whole. At 2x (2.74 px) there
        //    is always one; at 1x (1.37 px) the best row can be covered 80%,
        //    and the uncovered part may be white (#1537).
        const dpr = magerie.getDevicePixelRatio()
        const box = getRect("window")
        const line = 1.37 * dpr
        const WHITE_MISS = 255 - ACCENT.r
        for (const top of [box.y * dpr, (box.y + box.height) * dpr - line]) {
            let best = 255
            let covered = 0
            for (let row = Math.floor(top) - 3; row <= Math.floor(top) + 6; row++) {
                const px = magerie.readDevicePixel(Math.round(midX * dpr), row) ?? { r: -1, g: -1, b: -1 }
                best = Math.min(best, maxChannelDelta(px))
                covered = Math.max(covered, Math.min(row + 1, top + line) - Math.max(row, top))
            }
            const allowed = 12 + (1 - covered) * WHITE_MISS
            const read = `off by ${best}, allowed ${allowed.toFixed(0)} (line at ${top.toFixed(2)}, ${line.toFixed(2)} px, best row covered ${covered.toFixed(2)})`
            expect(`${best <= allowed}: ${read}`).toBe(`true: ${read}`)
        }

        // 2. Watertight abutting translucent quads: the top band / left slab
        //    junction shows the flat 50% dim, no bright or dark seam row.
        const ctlX = Math.round(sx(20))
        for (let y = Math.floor(sy(winTop)) - 3; y <= Math.floor(sy(winTop)) + 4; y++) {
            const px = readPx(ctlX, y)
            expect(Math.abs(px.r - 128) <= 3).toBe(true)
            expect(Math.abs(px.g - 128) <= 3).toBe(true)
            expect(Math.abs(px.b - 128) <= 3).toBe(true)
        }
    })
})

// Yoga pixel-grid rounding: sibling junctions must be watertight (the second
// hairline mechanism, fixed in src/core/layout/yoga/algorithm/PixelGrid.cpp)
//
// Upstream Yoga rounds a node's POSITION in local space but its DIMENSIONS
// edge-based in absolute space. Under an ancestor at a fractional position
// (any dragged node), two siblings sharing an edge expressed as (top) vs
// (top + height) rounded up to 1px apart - the backdrop showed through as a
// hairline ~30% of positions (79/250 in this sweep pre-fix). The local
// modification rounds positions edge-consistently in absolute space; the
// sweep must stay at zero.

describe("yoga rounding: abutting siblings under fractional origin", () => {
    test("junction sweep: no backdrop leaks across 250 fractional positions", () => {
        const N = 250
        const COL_W = 3
        const cols: React.ReactNode[] = []
        for (let k = 0; k < N; k++) {
            const h = 40 + k * 0.00293
            cols.push(
                <View key={k} style={{ position: "absolute", left: k * COL_W, top: 0, width: COL_W, height: 100 }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: COL_W, height: 100, backgroundColor: "#ffffff" }} />
                    <View style={{ position: "absolute", left: 0, top: 0, width: COL_W, height: h, backgroundColor: "rgba(0,0,0,0.5)" }} />
                    <View style={{ position: "absolute", left: 0, top: h, width: COL_W, height: 100 - h, backgroundColor: "rgba(0,0,0,0.5)" }} />
                </View>,
            )
        }
        mountTestHarness(
            <View style={{ position: "absolute", left: 20.37, top: 20.61 }}>
                <View style={{ width: N * COL_W, height: 100 }}>{cols}</View>
            </View>,
        )
        advanceFrames(2)
        magerie.forceRender()
        let bright = 0
        let dark = 0
        for (let k = 0; k < N; k++) {
            const h = 40 + k * 0.00293
            const x = Math.round(20.37 + k * COL_W + 1)
            const jy = 20.61 + h
            for (let y = Math.floor(jy) - 2; y <= Math.floor(jy) + 2; y++) {
                const p = readPx(x, y)
                if (p.r > 140) { bright++; break }
                if (p.r >= 0 && p.r < 116) { dark++; break }
            }
        }
        expect(bright).toBe(0)
        expect(dark).toBe(0)
    })

    test("junction sweep at NEGATIVE fractional absolutes (board-panned shape)", () => {
        // Same invariant through roundValueToPixelGrid's negative-fraction
        // branch: children at negative layout absolutes, translated back
        // on-screen by a parent transform (how panned board content sits).
        const N = 200
        const COL_W = 3
        const cols: React.ReactNode[] = []
        for (let k = 0; k < N; k++) {
            const h = 40 + k * 0.00293
            cols.push(
                <View key={k} style={{ position: "absolute", left: k * COL_W, top: 0, width: COL_W, height: 100 }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: COL_W, height: 100, backgroundColor: "#ffffff" }} />
                    <View style={{ position: "absolute", left: 0, top: 0, width: COL_W, height: h, backgroundColor: "rgba(0,0,0,0.5)" }} />
                    <View style={{ position: "absolute", left: 0, top: h, width: COL_W, height: 100 - h, backgroundColor: "rgba(0,0,0,0.5)" }} />
                </View>,
            )
        }
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 800, height: 400, transform: [{ translateX: 700 }, { translateY: 320 }] }}>
                <View style={{ position: "absolute", left: -650.37, top: -280.61 }}>
                    <View style={{ width: N * COL_W, height: 100 }}>{cols}</View>
                </View>
            </View>,
        )
        advanceFrames(2)
        magerie.forceRender()
        let bright = 0
        let dark = 0
        for (let k = 0; k < N; k++) {
            const h = 40 + k * 0.00293
            const x = Math.round(700 - 650.37 + k * COL_W + 1)
            const jy = 320 - 280.61 + h
            for (let y = Math.floor(jy) - 2; y <= Math.floor(jy) + 2; y++) {
                const p = readPx(x, y)
                if (p.r > 140) { bright++; break }
                if (p.r >= 0 && p.r < 116) { dark++; break }
            }
        }
        expect(bright).toBe(0)
        expect(dark).toBe(0)
    })
})
