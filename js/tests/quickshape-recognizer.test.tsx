// QuickShape recognizer unit tests.
// Synthetic point clouds for each Phase 1 shape, plus jitter/refusal cases.

import { describe, test, expect } from "./framework"
import {
    recognize,
    resampleByArclength,
    pathLength,
    bboxDiagonal,
    DEFAULT_RECOGNIZER_OPTIONS,
} from "../src/brush/quickshape"
import type { StrokePoint, RecognizedShape } from "../src/brush/quickshape"

// Synthetic stroke generators

function pt(x: number, y: number, pressure: number = 1, t: number = 0): StrokePoint {
    return { x, y, pressure, t }
}

function lineStroke(x0: number, y0: number, x1: number, y1: number, n: number = 30, jitter: number = 0): StrokePoint[] {
    const out: StrokePoint[] = []
    for (let i = 0; i < n; i++) {
        const u = i / (n - 1)
        const jx = jitter > 0 ? (Math.random() * 2 - 1) * jitter : 0
        const jy = jitter > 0 ? (Math.random() * 2 - 1) * jitter : 0
        out.push(pt(x0 + (x1 - x0) * u + jx, y0 + (y1 - y0) * u + jy, 0.5 + 0.5 * u, i * 16))
    }
    return out
}

function circleStroke(cx: number, cy: number, r: number, n: number = 80, jitter: number = 0, sweep: number = 2 * Math.PI): StrokePoint[] {
    const out: StrokePoint[] = []
    for (let i = 0; i < n; i++) {
        const a = (i / (n - 1)) * sweep
        const jx = jitter > 0 ? (Math.random() * 2 - 1) * jitter : 0
        const jy = jitter > 0 ? (Math.random() * 2 - 1) * jitter : 0
        out.push(pt(cx + r * Math.cos(a) + jx, cy + r * Math.sin(a) + jy, 0.6, i * 16))
    }
    return out
}

function ellipseStroke(cx: number, cy: number, rx: number, ry: number, theta: number, n: number = 80): StrokePoint[] {
    const cosT = Math.cos(theta), sinT = Math.sin(theta)
    const out: StrokePoint[] = []
    for (let i = 0; i < n; i++) {
        const a = (i / (n - 1)) * 2 * Math.PI
        const lx = rx * Math.cos(a)
        const ly = ry * Math.sin(a)
        out.push(pt(cx + cosT * lx - sinT * ly, cy + sinT * lx + cosT * ly, 0.5, i * 16))
    }
    return out
}

function rectStroke(cx: number, cy: number, w: number, h: number, theta: number = 0, perEdge: number = 25): StrokePoint[] {
    const cosT = Math.cos(theta), sinT = Math.sin(theta)
    const hw = w / 2, hh = h / 2
    const corners = [
        { x: -hw, y: -hh },
        { x: hw, y: -hh },
        { x: hw, y: hh },
        { x: -hw, y: hh },
        { x: -hw, y: -hh },
    ]
    const out: StrokePoint[] = []
    let t = 0
    for (let s = 0; s < 4; s++) {
        const a = corners[s]
        const b = corners[s + 1]
        for (let i = 0; i < perEdge; i++) {
            const u = i / perEdge
            const lx = a.x + (b.x - a.x) * u
            const ly = a.y + (b.y - a.y) * u
            out.push(pt(cx + cosT * lx - sinT * ly, cy + sinT * lx + cosT * ly, 0.5, t * 16))
            t++
        }
    }
    // Close at the start corner
    out.push(pt(cx + cosT * corners[0].x - sinT * corners[0].y, cy + sinT * corners[0].x + cosT * corners[0].y, 0.5, t * 16))
    return out
}

function quadStroke(corners: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }], perEdge: number = 25): StrokePoint[] {
    const out: StrokePoint[] = []
    const seq = [corners[0], corners[1], corners[2], corners[3], corners[0]]
    let t = 0
    for (let s = 0; s < 4; s++) {
        const a = seq[s]
        const b = seq[s + 1]
        for (let i = 0; i < perEdge; i++) {
            const u = i / perEdge
            out.push(pt(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, 0.5, t * 16))
            t++
        }
    }
    out.push(pt(corners[0].x, corners[0].y, 0.5, t * 16))
    return out
}

describe("QuickShape recognizer — pre-processing", () => {
    test("resampleByArclength produces N points with preserved endpoints", () => {
        const input = lineStroke(0, 0, 100, 0, 30)
        const out = resampleByArclength(input, 64)
        expect(out.length).toBe(64)
        expect(out[0].x).toBeCloseTo(0, 6)
        expect(out[63].x).toBeCloseTo(100, 6)
    })

    test("resampleByArclength handles degenerate (all-coincident) input", () => {
        const input = [pt(50, 50), pt(50, 50), pt(50, 50)]
        const out = resampleByArclength(input, 16)
        expect(out.length).toBe(16)
        for (const p of out) {
            expect(p.x).toBe(50)
            expect(p.y).toBe(50)
        }
    })

    test("resampleByArclength preserves pressure at endpoints", () => {
        const input: StrokePoint[] = [pt(0, 0, 0.1, 0), pt(50, 0, 0.5, 16), pt(100, 0, 0.9, 32)]
        const out = resampleByArclength(input, 64)
        expect(out[0].pressure).toBeCloseTo(0.1, 4)
        expect(out[63].pressure).toBeCloseTo(0.9, 4)
        // Midpoint should be between
        expect(out[32].pressure).toBeGreaterThan(0.4)
        expect(out[32].pressure).toBeLessThan(0.6)
    })

    test("pathLength matches euclidean sum", () => {
        const input = lineStroke(0, 0, 300, 400, 50)  // 3-4-5 → 500 units
        expect(pathLength(input)).toBeCloseTo(500, 1)
    })

    test("bboxDiagonal computes the diagonal of the AABB", () => {
        const input = lineStroke(0, 0, 30, 40, 10)  // 3-4-5
        expect(bboxDiagonal(input)).toBeCloseTo(50, 4)
    })
})

describe("QuickShape recognizer — line", () => {
    test("clean horizontal line classifies as line with high confidence", () => {
        const shape = recognize(lineStroke(50, 100, 250, 100))
        expect(shape).not.toBe(null)
        expect(shape!.type).toBe("line")
        expect(shape!.confidence).toBeGreaterThan(0.8)
    })

    test("clean diagonal line classifies as line", () => {
        const shape = recognize(lineStroke(50, 50, 250, 200))
        expect(shape).not.toBe(null)
        expect(shape!.type).toBe("line")
    })

    test("line endpoints land on the projection extremes", () => {
        const shape = recognize(lineStroke(0, 0, 200, 0, 30, 0)) as RecognizedShape & { type: "line" }
        expect(shape.type).toBe("line")
        const min = Math.min(shape.from.x, shape.to.x)
        const max = Math.max(shape.from.x, shape.to.x)
        expect(min).toBeCloseTo(0, 0)
        expect(max).toBeCloseTo(200, 0)
    })

    test("very jittery line below threshold is rejected", () => {
        // Heavy jitter (~30% of length) — should not classify as line.
        const input = lineStroke(0, 0, 100, 0, 40, 30)
        expect(recognize(input)?.type ?? "none").not.toBe("line")
    })

    test("two-point degenerate input returns null", () => {
        expect(recognize([pt(0, 0), pt(1, 0)])).toBe(null)
    })

    test("empty input returns null", () => {
        expect(recognize([])).toBe(null)
    })
})

describe("QuickShape recognizer — circle", () => {
    test("clean circle classifies as circle", () => {
        const shape = recognize(circleStroke(200, 200, 80))
        expect(shape).not.toBe(null)
        expect(shape!.type).toBe("circle")
    })

    test("circle center and radius approximate input", () => {
        const shape = recognize(circleStroke(200, 200, 80)) as RecognizedShape & { type: "circle" }
        expect(shape.type).toBe("circle")
        expect(shape.cx).toBeCloseTo(200, 0)
        expect(shape.cy).toBeCloseTo(200, 0)
        expect(shape.r).toBeCloseTo(80, 0)
    })

    test("slightly imperfect circle with closure gap still classifies", () => {
        // Sweep slightly under 2π so endpoints don't perfectly meet.
        const shape = recognize(circleStroke(200, 200, 80, 80, 0, 1.95 * Math.PI))
        expect(shape).not.toBe(null)
        expect(["circle", "ellipse"]).toContain(shape!.type)
    })

    test("circle with light jitter classifies", () => {
        const shape = recognize(circleStroke(200, 200, 100, 80, 3))
        expect(shape).not.toBe(null)
        expect(["circle", "ellipse"]).toContain(shape!.type)
    })
})

describe("QuickShape recognizer — ellipse", () => {
    test("axis-aligned ellipse classifies as ellipse", () => {
        const shape = recognize(ellipseStroke(200, 200, 120, 60, 0)) as RecognizedShape & { type: "ellipse" }
        expect(shape.type).toBe("ellipse")
        expect(shape.cx).toBeCloseTo(200, 0)
        expect(shape.cy).toBeCloseTo(200, 0)
        expect(shape.rx).toBeCloseTo(120, 0)
        expect(shape.ry).toBeCloseTo(60, 0)
    })

    test("rotated ellipse classifies as ellipse with theta", () => {
        const shape = recognize(ellipseStroke(200, 200, 100, 50, Math.PI / 4)) as RecognizedShape & { type: "ellipse" }
        expect(shape.type).toBe("ellipse")
        // Theta should be near π/4 (or π/4 ± π since ellipse has 180° symmetry).
        const t = shape.theta
        const closest = Math.min(
            Math.abs(t - Math.PI / 4),
            Math.abs(t - Math.PI / 4 - Math.PI),
            Math.abs(t - Math.PI / 4 + Math.PI),
        )
        expect(closest).toBeLessThan(0.1)
    })

    test("near-circular ellipse (aspect > 0.92) classifies as circle", () => {
        const shape = recognize(ellipseStroke(200, 200, 100, 95, 0))
        expect(shape!.type).toBe("circle")
    })
})

describe("QuickShape recognizer — rect / square / quad", () => {
    test("axis-aligned square classifies as rect with aspect~1", () => {
        const shape = recognize(rectStroke(200, 200, 120, 120)) as RecognizedShape & { type: "rect" }
        expect(shape.type).toBe("rect")
        const aspect = Math.min(shape.w, shape.h) / Math.max(shape.w, shape.h)
        expect(aspect).toBeGreaterThan(0.92)
    })

    test("axis-aligned rectangle classifies as rect", () => {
        const shape = recognize(rectStroke(200, 200, 200, 100)) as RecognizedShape & { type: "rect" }
        expect(shape.type).toBe("rect")
        expect(shape.w).toBeGreaterThan(shape.h)
    })

    test("rotated rectangle classifies as rect with theta", () => {
        const shape = recognize(rectStroke(200, 200, 200, 100, Math.PI / 6)) as RecognizedShape & { type: "rect" }
        expect(shape.type).toBe("rect")
        // Theta from corner-based fit; allow ±π flips and ±π/2 swaps.
        const t = shape.theta
        const candidates = [
            Math.PI / 6, Math.PI / 6 + Math.PI, Math.PI / 6 - Math.PI,
            Math.PI / 6 + Math.PI / 2, Math.PI / 6 - Math.PI / 2,
        ]
        const closest = Math.min(...candidates.map(c => Math.abs(t - c)))
        expect(closest).toBeLessThan(0.15)
    })

    test("non-rectangular quad (parallelogram) classifies as quad", () => {
        const shape = recognize(quadStroke([
            { x: 100, y: 100 },
            { x: 300, y: 100 },
            { x: 350, y: 250 },
            { x: 150, y: 250 },
        ]))
        expect(shape).not.toBe(null)
        expect(shape!.type).toBe("quad")
    })
})

describe("QuickShape recognizer — refusal", () => {
    test("scribble (random walk) returns null or low-confidence shape", () => {
        const out: StrokePoint[] = []
        let x = 100, y = 100
        for (let i = 0; i < 60; i++) {
            x += (Math.random() * 2 - 1) * 30
            y += (Math.random() * 2 - 1) * 30
            out.push(pt(x, y, 0.5, i * 16))
        }
        const shape = recognize(out, { minConfidence: 0.7 })
        // Null, or at least the confidence it was asked for: the recognizer must not lie about quality.
        expect(shape === null || shape.confidence >= 0.7, "null or confidence >= 0.7").toBe(true)
    })

    test("very short stroke returns null", () => {
        const shape = recognize([pt(0, 0), pt(1, 0)])
        expect(shape).toBe(null)
    })

    test("minConfidence threshold gates output", () => {
        // Slightly noisy circle that scores ~0.7-0.8 confidence.
        const noisy = circleStroke(200, 200, 80, 80, 6)
        const lowBar = recognize(noisy, { minConfidence: 0.3 })
        const highBar = recognize(noisy, { minConfidence: 0.99 })
        // The low bar accepts; the high bar may reject, and if it accepts, the confidence is that high.
        expect(lowBar?.confidence ?? 0).toBeGreaterThan(0.3)
        expect(highBar === null || highBar.confidence >= 0.99, "null or confidence >= 0.99").toBe(true)
    })
})

describe("QuickShape recognizer — performance & determinism", () => {
    /** Heap blocks one recognize() may allocate, read off the runtime's
     *  counting allocator (magerie.jsAllocationCount, #684). A count, so the
     *  same on every run and under any load; this used to be a single
     *  wall-clock sample against 50 ms.
     *
     *  macOS, a clean circle, with SHAPE_CHAIN held: 1,230 blocks at 1,000 and
     *  16,000 input points alike, in any file order. Input length stops at
     *  the arclength resample (targetSampleCount = 256); every fitter after
     *  it sees 256 points. 1,450 is under one extra block per resampled point
     *  (1,230 + 256 = 1,486), so a fitter that starts allocating per point
     *  fails it. */
    const ALLOCS_PER_RECOGNIZE_BUDGET = 1450
    /** Blocks per extra INPUT point, across 1,000 -> 16,000 points. Clean
     *  reads 0: only the resample walks the input, and it allocates its
     *  output (256 points), not per input point. Fitters run on the raw
     *  stroke instead read several per point. */
    const ALLOCS_PER_INPUT_POINT_BUDGET = 0.01

    /** One live object at every step of a stroke point's build (#832).
     *  QuickJS shares an object's shape only while some live object still
     *  has the next step: {} -> {x} -> {x, y} -> ... A point built where a
     *  step is missing clones a shape of its own, one heap block more per
     *  point. recognize() builds 512 points a call (resample + smooth), so
     *  without these the count moved with whatever earlier test files left
     *  alive: 1,750 alone, 2,262 after stroke-route-b, the same code both
     *  times. Held, every order reads 1,230. */
    const SHAPE_CHAIN = [{ x: 0 }, { x: 0, y: 0 }, { x: 0, y: 0, pressure: 0 }, { x: 0, y: 0, pressure: 0, t: 0 }]

    function blocksFor(stroke: StrokePoint[]): { blocks: number; shape: RecognizedShape | null } {
        expect(SHAPE_CHAIN.length).toBe(4)   // the reference that keeps the chain alive here
        const before = magerie.jsAllocationCount()
        const shape = recognize(stroke)
        return { blocks: magerie.jsAllocationCount() - before, shape }
    }

    test("recognize allocates per resampled point, never per input point", () => {
        const small = circleStroke(0, 0, 100, 1000)
        const large = circleStroke(0, 0, 100, 16000)
        // Warm: the first call pays one-off costs that are not per stroke.
        recognize(small)

        const s = blocksFor(small)
        const l = blocksFor(large)
        const perPoint = (l.blocks - s.blocks) / (large.length - small.length)
        console.log(`[quickshape] recognize heap blocks: ${s.blocks} at ${small.length} points, ${l.blocks} at `
            + `${large.length} (${perPoint.toFixed(4)} per extra point, budget ${ALLOCS_PER_INPUT_POINT_BUDGET})`)

        // Liveness: both strokes were really recognised, and the counter is
        // counting (a recognise builds a result object at the very least).
        expect(s.shape?.type).toBe("circle")
        expect(l.shape?.type).toBe("circle")
        expect(s.blocks >= 1).toBe(true)
        expect(s.blocks <= ALLOCS_PER_RECOGNIZE_BUDGET).toBe(true)
        expect(perPoint <= ALLOCS_PER_INPUT_POINT_BUDGET).toBe(true)
    })

    test("fits a 1000-point circle in under 50ms (best of 3)", () => {
        // The backstop for a slowdown that allocates nothing, which the block
        // count above cannot see. Clean is ~1 ms. The best of three, because
        // a single sample is "the call plus whatever else ran during it".
        const big = circleStroke(0, 0, 100, 1000)
        let best = Infinity
        let shape: RecognizedShape | null = null
        for (let r = 0; r < 3 && best >= 50; r++) {
            const start = Date.now()
            shape = recognize(big)
            best = Math.min(best, Date.now() - start)
        }
        expect(shape).not.toBe(null)
        expect(best).toBeLessThan(50)
    })

    test("recognize is deterministic on identical input", () => {
        const input = rectStroke(0, 0, 100, 50)
        const a = recognize(input)
        const b = recognize(input)
        expect(a!.type).toBe(b!.type)
        expect(a!.confidence).toBeCloseTo(b!.confidence, 6)
    })

    test("default options expose every threshold", () => {
        // Sanity check — guards against future option additions that aren't wired in.
        const opts = DEFAULT_RECOGNIZER_OPTIONS
        expect(opts.targetSampleCount).toBeGreaterThan(0)
        expect(opts.minConfidence).toBeGreaterThan(0)
        expect(opts.minConfidence).toBeLessThan(1)
        expect(opts.lineResidualThreshold).toBeGreaterThan(0)
    })
})
