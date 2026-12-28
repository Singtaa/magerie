// Two draws of an unchanged scene are the same pixels (#760 follow-up).
//
// The stale-frame check (#760 phase 0) compares the frame on screen with the
// scene drawn again. That only means something if drawing the same scene
// twice gives the same pixels. On Windows it did not. The mesh path (filled
// and stroked paths, icons, connection curves) drew into an 8x MSAA target,
// and on an RTX 3080 that target came out differently for bit-identical
// vertices, indices and state: read straight from the samples, a few hundred
// edge pixels per dense frame differed, some with all their samples
// collapsed to the mean of the other draw's. Same at 4x, in RGBA8 and
// RGBA16F, with sample-rate shading; the D3D11 debug layer was silent; WARP
// and single-sample were exact. The mesh path now draws single-sample
// offscreen (its AA is the tessellator's fringe) and composites through D2D
// as before. Background: docs/windows-notes.md "Mesh AA: why single-sample".
//
// The Mac has the same class: Metal's 4x MSAA (Apple Silicon) flips a few
// edge samples on bit-identical vertices about once in 150-600 frames, and
// single-sample is exact (measured with every batch hashed and the raw
// samples dumped). The Mac UI draws everything into its MSAA target, so it
// does not change what people see: while the stale check is on, Metal renders
// single-sample, for the screen and the check's redraw alike
// (IRenderer::SetExactRendering). So this asserts what is guaranteed: the
// check-mode render on both platforms, which on Windows is also the shipped
// render (SetExactRendering is a no-op there).
//
// The Windows box's RTX 3080 also changes frames at rest (#760): a bit
// cleared in a 4x2 block, or a whole 4x4 tile scrambled, in whichever read-back
// sat in its memory. The check reports that as `resident`: with nothing
// drawn between two checks, the second one's read of the screen re-reads the
// first one's redraw, and drawing code cannot change pixels nothing wrote. A
// red the card explains (check i's screen read, or check i+1's re-read of
// redraw i, changed at rest over the red's box) is logged, not failed.
//
// A scene of overlapping filled and stroked circles (one large mesh batch) is
// drawn again and compared, many times over. On the MSAA path this scene
// differed on every redraw; the count is there because a sparser scene (the
// steam-showcase poster) differed only about once in a hundred. On the Mac
// with the check rendering 4x, 600 redraws of it differed 2-8 times a run.

import React from "react"
import { View, Path } from "../src/components"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"

const CHECKS = 150

/** A red's evidence (#760: the full-suite flake that shows a few times in
 *  hundreds of runs): every pixel that differs in the box corner the check
 *  returns, as "x,y shown>redraw" in RGBA hex, plus both frames' corner as
 *  hex rows, so a red names the pixels and not only their count. */
function boxEvidence(i: number, bp: NonNullable<ReturnType<typeof magerie.checkStaleFrame>>["boxPixels"]): { differing: string; dump: string } {
    if (!bp) return { differing: "no box pixels", dump: "" }
    const hex = (px: Uint8Array, o: number) => Array.from(px.subarray(o, o + 4), v => v.toString(16).padStart(2, "0")).join("")
    const differing: string[] = []
    const rows: string[] = [`[mesh-det #${i}] box ${bp.x},${bp.y} ${bp.width}x${bp.height} (RGBA hex; shown | redraw)`]
    for (let y = 0; y < bp.height; y++) {
        const shown: string[] = [], redraw: string[] = []
        for (let x = 0; x < bp.width; x++) {
            const o = (y * bp.width + x) * 4
            shown.push(hex(bp.shown, o)); redraw.push(hex(bp.redraw, o))
            if (shown[x] !== redraw[x]) differing.push(`${bp.x + x},${bp.y + y} ${shown[x]}>${redraw[x]}`)
        }
        rows.push(`[mesh-det #${i}] ${shown.join(" ")} | ${redraw.join(" ")}`)
    }
    return { differing: differing.slice(0, 12).join(" "), dump: rows.join("\n") }
}

/** A circle as four cubic Beziers, the shape vector Frames draw. */
function circleD(cx: number, cy: number, r: number): string {
    const k = r * 0.5522847498
    return `M ${cx + r} ${cy} C ${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} `
        + `C ${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} `
        + `C ${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} `
        + `C ${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} Z`
}

const FILLS = ["#ffc457", "#f7a8bd", "#ffd1c2", "#5b3f86", "#e8503a", "#ffe9a3"]
const STROKES = ["#f07a3a", "#2b1e5a", "#ffd36b", "#7a3df0"]

/** Deterministic layout: a grid of overlapping suns with offsets that put
 *  their edges on fractional device pixels, so most of them are AA edges. */
const DISCS = Array.from({ length: 48 }, (_, i) => {
    const col = i % 8, row = Math.floor(i / 8)
    return {
        cx: 80 + col * 140 + (row % 2) * 37.3,
        cy: 90 + row * 115 + (col % 3) * 11.7,
        r: 52 + ((i * 37) % 41) + 0.37,
        fill: FILLS[i % FILLS.length],
        stroke: STROKES[i % STROKES.length],
        width: 3 + (i % 4) * 1.5,
    }
})

function Scene() {
    return (
        <View testID="mesh-det-root" style={{ flex: 1, backgroundColor: "#2b1e5a" }}>
            {DISCS.map((d, i) => (
                <Path
                    key={i}
                    testID={`mesh-det-disc-${i}`}
                    d={circleD(d.cx, d.cy, d.r)}
                    style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, fill: d.fill, stroke: d.stroke, strokeWidth: d.width, strokeJoin: "round" }}
                />
            ))}
        </View>
    )
}

describe("mesh path: two draws of an unchanged scene match (#760)", () => {
    test("a dense filled-and-stroked vector scene redraws to the same pixels, every time", () => {
        mountTestHarness(<Scene />)
        flushAll()
        magerie.setStaleFrameCheck(true)
        magerie.forceRender()
        try {
            type Box = { minX: number; minY: number; maxX: number; maxY: number }
            const reds: { i: number; box: Box; line: string; pixels: string }[] = []
            const atRest: { i: number; box: Box; line: string }[] = []
            let compared = 0, residentCompared = 0
            const note = (i: number, r: NonNullable<ReturnType<typeof magerie.checkStaleFrame>>) => {
                if (r.resident.checked) residentCompared++
                if (r.resident.changedPixels === 0) return
                const b = r.resident.box
                atRest.push({ i, box: b, line: `#${i}: ${r.resident.changedPixels} px (max ${r.resident.maxDelta}) in [${b.minX},${b.minY}]-[${b.maxX},${b.maxY}]` })
            }
            for (let i = 0; i < CHECKS; i++) {
                const r = magerie.checkStaleFrame({ boxPixels: true })!
                if (!r.baseline || r.pending) { magerie.forceRender(); continue }
                compared++
                note(i, r)
                if (r.stale) {
                    const red = { i, box: r.box, line: `#${i}: ${r.diffPixels} px (max ${r.maxDelta}) in [${r.box.minX},${r.box.minY}]-[${r.box.maxX},${r.box.maxY}]`, pixels: "" }
                    // The first three reds' boxes go to the log whole.
                    if (reds.length < 3) {
                        const ev = boxEvidence(i, r.boxPixels)
                        console.log(ev.dump)
                        red.pixels = ev.differing
                    }
                    reds.push(red)
                }
            }
            // One more check re-reads the last redraw, for a red on its side.
            const tail = magerie.checkStaleFrame()!
            if (tail.baseline && !tail.pending) note(CHECKS, tail)
            // A red is the card's when the read-back changed at rest over its
            // box: check i's read of the screen (the shown side) or check
            // i+1's re-read of redraw i (the redraw side).
            const overlaps = (a: Box, b: Box) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY
            const byCard = (red: { i: number; box: Box }) => atRest.some(c => (c.i === red.i || c.i === red.i + 1) && overlaps(c.box, red.box))
            const real = reds.filter(red => !byCard(red))
            if (atRest.length > 0) {
                console.log(`[mesh-det] the read-back changed at rest (the GPU or its driver, not drawing; #760): ${atRest.map(c => c.line).join("; ")}.`
                    + ` Reds it explains: ${reds.filter(byCard).map(red => "#" + red.i).join(", ") || "none"}`)
            }
            // Liveness: the check ran and compared frames, nearly every time,
            // and the at-rest comparison ran beside it.
            expect(compared).toBeGreaterThan(CHECKS - 5)
            expect(residentCompared).toBeGreaterThan(CHECKS - 10)
            const first = real.find(red => red.pixels)
            expect(real.length === 0 ? "every redraw matched" : `${real.length} of ${compared} redraws differed: ${real.slice(0, 5).map(red => red.line).join("; ")}.`
                + (first ? ` First dumped red's pixels (x,y shown>redraw): ${first.pixels}` : ""))
                .toBe("every redraw matched")
        } finally {
            magerie.setStaleFrameCheck(false)
        }
    })
})
