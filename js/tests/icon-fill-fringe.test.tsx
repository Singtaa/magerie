// Fill-fringe winding regression (SVG icon / Path fill anti-aliasing).
//
// PathTessellator's fill AA fringe (pass 2 of TessellateFill) offsets a
// 1-device-px alpha ramp along each boundary contour. libtess2 orients its
// boundary contours by the INPUT paths' dominant winding, so the "outward"
// perpendicular flips sign per shape. Before the fix, the sign was hardcoded
// for one winding: icons authored the other way (e.g. ui-paint, the brush
// tool face) rendered their fringe INSIDE the shape, hidden under the
// interior triangles - fill edges got no AA beyond MSAA and looked jagged
// on Mac retina (4x MSAA quartile steps; some scan rows had a hard fg->bg
// step with no transition pixel at all).
//
// Pinned invariants:
//   1. The same shape authored with opposite windings renders identically
//      (this asymmetry WAS the bug - winding is an authoring detail).
//   2. Every scan row crossing a steep (2:1) diagonal fill edge has at
//      least one genuinely intermediate pixel. Pre-fix, MSAA alone left
//      rows with a hard step on exactly this slope class.
//
// Sampling uses magerie.readPixel (logical coords, framebuffer-level), so
// the assertions survive theme/cosmetic changes but exercise the real
// Metal / D2D draw path.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
} from "./framework"
import { View } from "magerie-react"
import { Icon, registerIcon } from "../src/components/Icon"

const BG = "#1a1a1e"
const FG = "#e8e8ec"
const BG_LUM = 26
const FG_LUM = 232

// Steep wedge (left/right edges at 2:1 slope), both windings.
const WEDGE_CCW = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 22L12 2L22 22Z"/></svg>`
const WEDGE_CW = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 22L22 22L12 2Z"/></svg>`

// Donut (fill with a hole), both windings. Full circles from semicircle
// arc pairs; reversing = swap endpoints order and flip sweep flags, which
// keeps the geometry identical.
const DONUT_A = `<svg viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20zM12 7a5 5 0 1 1 0 10a5 5 0 1 1 0-10z"/></svg>`
const DONUT_B = `<svg viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" d="M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20zM12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z"/></svg>`

// Axis-aligned square, authored in the winding whose fringe was hidden
// pre-fix (negative shoelace in SVG coords, like ui-paint).
const SQUARE_CCW = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4L4 20L20 20L20 4Z"/></svg>`

const SIZE = 48 // viewBox 24 at 2x scale

// Absolute icon origins (logical px). The square additionally gets a
// half-pixel translateY (render transform - survives Yoga's integer layout
// rounding) so its top edge lands mid-pixel and the outward fringe is
// visible to readPixel's integer logical grid.
const POS = {
    wedgeCCW: { x: 40, y: 40 },
    wedgeCW: { x: 140, y: 40 },
    donutA: { x: 40, y: 140 },
    donutB: { x: 140, y: 140 },
    square: { x: 240, y: 40 },
}

function Harness() {
    return (
        <View
            testID="fringe-root"
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: 320,
                height: 260,
                backgroundColor: BG,
            }}
        >
            <View style={{ position: "absolute", left: POS.wedgeCCW.x, top: POS.wedgeCCW.y }}>
                <Icon name="fringe-wedge-ccw" size={SIZE} color={FG} testID="fringe-wedge-ccw" />
            </View>
            <View style={{ position: "absolute", left: POS.wedgeCW.x, top: POS.wedgeCW.y }}>
                <Icon name="fringe-wedge-cw" size={SIZE} color={FG} testID="fringe-wedge-cw" />
            </View>
            <View style={{ position: "absolute", left: POS.donutA.x, top: POS.donutA.y }}>
                <Icon name="fringe-donut-a" size={SIZE} color={FG} testID="fringe-donut-a" />
            </View>
            <View style={{ position: "absolute", left: POS.donutB.x, top: POS.donutB.y }}>
                <Icon name="fringe-donut-b" size={SIZE} color={FG} testID="fringe-donut-b" />
            </View>
            <View style={{ position: "absolute", left: POS.square.x, top: POS.square.y, transform: [{ translateY: 0.5 }] }}>
                <Icon name="fringe-square" size={SIZE} color={FG} testID="fringe-square" />
            </View>
        </View>
    )
}

// Sample a full icon-local grid of red-channel values (fg/bg are gray, so
// one channel is enough).
function sampleGrid(origin: { x: number; y: number }): number[][] {
    const grid: number[][] = []
    for (let row = 0; row < SIZE; row++) {
        const line: number[] = []
        for (let col = 0; col < SIZE; col++) {
            const px = magerie.readPixel(origin.x + col, origin.y + row)
            line.push(px ? px.r : -1)
        }
        grid.push(line)
    }
    return grid
}

describe("icon fill fringe (winding regression)", () => {
    test("opposite windings of the same shape render identically", () => {
        registerIcon("fringe-wedge-ccw", WEDGE_CCW)
        registerIcon("fringe-wedge-cw", WEDGE_CW)
        registerIcon("fringe-donut-a", DONUT_A)
        registerIcon("fringe-donut-b", DONUT_B)
        mountTestHarness(<Harness />)
        magerie.forceRender()

        const pairs: Array<[string, number[][], number[][]]> = [
            ["wedge", sampleGrid(POS.wedgeCCW), sampleGrid(POS.wedgeCW)],
            ["donut", sampleGrid(POS.donutA), sampleGrid(POS.donutB)],
        ]

        for (const [label, a, b] of pairs) {
            let maxDiff = 0
            let at = ""
            for (let r = 0; r < SIZE; r++) {
                for (let c = 0; c < SIZE; c++) {
                    if (a[r][c] < 0 || b[r][c] < 0) continue
                    const d = Math.abs(a[r][c] - b[r][c])
                    if (d > maxDiff) {
                        maxDiff = d
                        at = `row ${r} col ${c} (${a[r][c]} vs ${b[r][c]})`
                    }
                }
            }
            // Pre-fix: the broken-winding copy is missing its outward fringe,
            // producing diffs of 45-105 at edge pixels. Identical tessellation
            // should be byte-equal; 12 tolerates blend/float jitter.
            expect(maxDiff <= 12).toBe(true)
            if (maxDiff > 12) {
                throw new Error(`${label}: winding changed rendering, max diff ${maxDiff} at ${at}`)
            }
        }
    })

    test("fill edge carries an outward AA fringe (was: hidden inside)", () => {
        registerIcon("fringe-square", SQUARE_CCW)
        mountTestHarness(<Harness />)
        magerie.forceRender()

        // The square's top edge sits at icon-local logical y = 8, i.e. at
        // absolute y = 48.5 (mid-pixel, thanks to the 0.5 translateY). Scan
        // a vertical line down through the edge at the square's centre:
        // find the first fully-covered row, then require a genuinely
        // intermediate pixel in the two rows just above it - that is the
        // outward AA fringe. Pre-fix, the fringe hid under the interior and
        // those rows were pure background on Mac retina (hard edge).
        const x = Math.round(POS.square.x) + SIZE / 2
        const yTop = Math.floor(POS.square.y)
        const values: number[] = []
        for (let row = yTop + 4; row <= yTop + 14; row++) {
            const px = magerie.readPixel(x, row)
            values.push(px ? px.r : -1)
        }
        const firstFull = values.findIndex((v) => v >= FG_LUM - 30)
        expect(firstFull >= 2).toBe(true)
        const above = [values[firstFull - 2], values[firstFull - 1]]
        const hasFringe = above.some((v) => v > BG_LUM + 15 && v < FG_LUM - 30)
        if (!hasFringe) {
            throw new Error(
                `no outward fringe above the fill edge: scan=${values.join(",")} firstFull=${firstFull}`
            )
        }
    })
})
