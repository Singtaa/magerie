// A mesh batch never brings back an earlier batch's pixels (#767).
//
// On Windows the mesh path (filled and stroked paths, icons, connection
// curves) draws each batch into one offscreen texture and composites the
// batch's box onto the frame through D2D. Batches follow one another inside a
// frame whenever another primitive comes between them, so the texture still
// holds the previous batch's pixels when the next one draws. Only the part
// inside the new batch's box is read back, and that part has to be clear: a
// red square from batch A, covered by an opaque white View, would otherwise
// come back on top of the white when batch B's box spans it. The scene runs
// on the Mac too, where every batch draws straight into the frame.

import React from "react"
import { View, Path } from "../src/components"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"

const FULL = { position: "absolute" as const, left: 0, top: 0, width: 400, height: 400 }
const square = (x: number, y: number, s: number) => `M ${x} ${y} L ${x + s} ${y} L ${x + s} ${y + s} L ${x} ${y + s} Z`

/** Batch A: a red square at 100-140. Then (cover) a white View over it,
 *  which ends batch A. Batch B: two blue squares, at 60-70 and 180-190, so
 *  its box spans A's square while none of its own triangles touch it. */
function Scene({ cover, batchB }: { cover: boolean; batchB: boolean }) {
    return (
        <View testID="mesh-clear-root" style={{ flex: 1, backgroundColor: "#202020" }}>
            <Path d={square(100, 100, 40)} style={{ ...FULL, fill: "#ff0000" }} />
            {cover && <View style={{ position: "absolute", left: 90, top: 90, width: 60, height: 60, backgroundColor: "#ffffff" }} />}
            {batchB && <Path d={`${square(60, 60, 10)} ${square(180, 180, 10)}`} style={{ ...FULL, fill: "#0000ff" }} />}
        </View>
    )
}

function pixel(x: number, y: number) {
    magerie.forceRender()
    const p = magerie.readPixel(x, y)
    if (!p) throw new Error(`no pixel at ${x},${y}`)
    return p
}

describe("mesh batches: a batch's box shows only that batch (#767)", () => {
    test("an earlier batch's pixels under a later batch's box stay covered", () => {
        // Liveness: batch A draws red where the probe reads, batch B draws
        // blue in both its squares.
        mountTestHarness(<Scene cover={false} batchB={true} />)
        flushAll()
        const red = pixel(120, 120)
        expect(red.r).toBeGreaterThan(red.g * 4)
        expect(red.r).toBeGreaterThan(red.b * 4)
        const blueA = pixel(65, 65), blueB = pixel(185, 185)
        expect(blueA.b).toBeGreaterThan(blueA.r * 4)
        expect(blueB.b).toBeGreaterThan(blueB.r * 4)

        // The white View ends batch A and covers it; batch B's box spans it.
        mountTestHarness(<Scene cover={true} batchB={true} />)
        flushAll()
        const covered = pixel(120, 120)
        expect(`${covered.r},${covered.g},${covered.b}`).toBe(`${pixel(95, 95).r},${pixel(95, 95).g},${pixel(95, 95).b}`)
        expect(covered.g).toBeGreaterThan(covered.r * 0.9)
        expect(covered.b).toBeGreaterThan(covered.r * 0.9)
        const stillBlue = pixel(185, 185)
        expect(stillBlue.b).toBeGreaterThan(stillBlue.r * 4)
    })
})
