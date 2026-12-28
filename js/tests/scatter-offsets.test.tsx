// Properties of the file-drop scatter helper used by NodeGraph's
// handleFileDrop. Pins the geometry contract: empty cases, centered cluster,
// and a minimum nearest-neighbor distance tied to the spacing argument.

import { describe, test, expect } from "./framework"
import { computeScatterOffsets } from "../src/node-graph"
import { FILE_DROP_SPACING, FILE_DROP_JITTER_RATIO } from "../src/graph-model"

describe("computeScatterOffsets", () => {
    test("returns empty array for count <= 0", () => {
        expect(computeScatterOffsets(0, 280).length).toBe(0)
        expect(computeScatterOffsets(-3, 280).length).toBe(0)
    })

    test("single point sits at origin", () => {
        const out = computeScatterOffsets(1, 280, 0)
        expect(out.length).toBe(1)
        expect(Math.abs(out[0].dx)).toBeLessThan(0.0001)
        expect(Math.abs(out[0].dy)).toBeLessThan(0.0001)
    })

    test("centroid stays at origin without jitter", () => {
        for (const n of [2, 5, 10, 30, 100]) {
            const out = computeScatterOffsets(n, 280, 0)
            const cx = out.reduce((s, p) => s + p.dx, 0) / n
            const cy = out.reduce((s, p) => s + p.dy, 0) / n
            expect(Math.abs(cx)).toBeLessThan(0.0001)
            expect(Math.abs(cy)).toBeLessThan(0.0001)
        }
    })

    test("nearest-neighbor distance holds spacing without jitter", () => {
        // Vogel's golden-angle sunflower scales nearest-neighbor distance
        // with the `spacing` argument. The exact ratio depends on N and the
        // centroid recentering — for small N it runs well above `spacing`,
        // approaching a smaller asymptote as N grows. 0.80x is a loose floor
        // that catches "I broke the spiral math" without flaking.
        const SPACING = 280
        const N = 30
        const out = computeScatterOffsets(N, SPACING, 0)
        let minDist = Infinity
        for (let i = 0; i < N; i++) {
            for (let j = i + 1; j < N; j++) {
                const dx = out[i].dx - out[j].dx
                const dy = out[i].dy - out[j].dy
                const d = Math.sqrt(dx * dx + dy * dy)
                if (d < minDist) minDist = d
            }
        }
        expect(minDist).toBeGreaterThan(SPACING * 0.80)
    })

    test("jitter is bounded and randomized but not catastrophic", () => {
        const SPACING = 300
        const N = 20
        // Inject a deterministic non-trivial RNG so we can pin the worst case
        // without flakiness.
        let seed = 0
        const random = () => {
            seed = (seed * 9301 + 49297) % 233280
            return seed / 233280
        }
        const a = computeScatterOffsets(N, SPACING, 0.10, random)
        const b = computeScatterOffsets(N, SPACING, 0.10, random)
        // Different RNG states across calls produce different positions.
        let differingSlots = 0
        for (let i = 0; i < N; i++) {
            if (Math.abs(a[i].dx - b[i].dx) > 0.001 || Math.abs(a[i].dy - b[i].dy) > 0.001) {
                differingSlots++
            }
        }
        expect(differingSlots).toBeGreaterThan(0)
        // Jittered min distance stays above NODE_WIDTH (200) so default-sized
        // image nodes don't visibly overlap.
        let minDist = Infinity
        for (let i = 0; i < N; i++) {
            for (let j = i + 1; j < N; j++) {
                const dx = a[i].dx - a[j].dx
                const dy = a[i].dy - a[j].dy
                const d = Math.sqrt(dx * dx + dy * dy)
                if (d < minDist) minDist = d
            }
        }
        expect(minDist).toBeGreaterThan(200)
    })

    test("production constants keep slots distinct (no exact duplicates)", () => {
        // Guard against accidentally tuning FILE_DROP_SPACING / FILE_DROP_JITTER_RATIO
        // to values that collapse two slots onto the same point. We don't require
        // visual non-overlap (image nodes are meant to overlap — that's the stack
        // feel), only that adjacent slots are visibly distinct.
        let seed = 0
        const random = () => {
            seed = (seed * 9301 + 49297) % 233280
            return seed / 233280
        }
        const out = computeScatterOffsets(20, FILE_DROP_SPACING, FILE_DROP_JITTER_RATIO, random)
        let minDist = Infinity
        for (let i = 0; i < out.length; i++) {
            for (let j = i + 1; j < out.length; j++) {
                const dx = out[i].dx - out[j].dx
                const dy = out[i].dy - out[j].dy
                const d = Math.sqrt(dx * dx + dy * dy)
                if (d < minDist) minDist = d
            }
        }
        expect(minDist).toBeGreaterThan(FILE_DROP_SPACING * 0.5)
    })
})
