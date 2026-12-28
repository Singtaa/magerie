// Render batches above the buffer pool's top bucket (#619 field crash).
//
// MetalBufferPool::BucketIndex clamps every request above 4MB to the 4MB
// bucket. Before the fix, Acquire handed that 4MB buffer back for a 9.9MB
// vertex batch (an SVG import of 181 dense paths) and FlushBatch's memcpy ran
// off the end of the mapping: EXC_BAD_ACCESS in _platform_memmove, the app
// gone on drop. Windows draws paths through Direct2D geometry, no vertex pool,
// so the bucket clamp is Mac-only; the test is cheap on both.
//
// One stroked zigzag with enough segments pushes a single batch well past
// 4MB (round joins tessellate ~a dozen vertices per segment). The assertion
// is survival plus a non-degenerate path bounds - the crash was the failure.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, getPathBounds } from "./framework"
import { View, Path } from "../src/components"

// 12000 segments = ~8.6MB of vertices in one batch (measured: 60000 -> 43MB).
const SEGMENTS = 12000
const ROWS_HEIGHT = (SEGMENTS / 200) * 4

function zigzagD(): string {
    const parts: string[] = ["M 0 0"]
    for (let i = 1; i <= SEGMENTS; i++) {
        // 2px steps across 400px, bouncing between two rows so every segment
        // is a real join, wrapping into a new pair of rows every 200 steps.
        const x = (i % 200) * 2
        const y = Math.floor(i / 200) * 4 + (i % 2) * 2
        parts.push(`L ${x} ${y}`)
    }
    return parts.join(" ")
}

function OversizeBatchHarness() {
    const d = React.useMemo(zigzagD, [])
    return (
        <View testID="oversize-root" style={{ flex: 1 }}>
            <Path testID="oversize-path" d={d} style={{ width: 400, height: ROWS_HEIGHT + 100, stroke: "#22c55e", strokeWidth: 3, strokeJoin: "round" }} />
        </View>
    )
}

describe("metal batch - vertex data above the pool's top bucket", () => {
    test("a single batch over 4MB renders instead of overrunning the pooled buffer", () => {
        mountTestHarness(<OversizeBatchHarness />)
        // Two frames: the first tessellates and flushes the oversized batch,
        // the second reuses the pooled oversize buffer (the capacity-matched
        // reuse path in Acquire).
        advanceFrames(2)
        magerie.forceRender()
        magerie.forceRender()
        const b = getPathBounds("oversize-path")
        expect(b).not.toBeNull()
        expect(b!.width).toBeGreaterThan(300)
        expect(b!.height).toBeGreaterThan(ROWS_HEIGHT - 20)
    })
})
