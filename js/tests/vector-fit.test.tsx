// Vector authoring Phase 0 (#350): freehand -> editable cubic fit + d-string.
//
// De-risks the painter-first thesis: proves the fit tracks known shapes within
// tolerance, bounds anchor counts, preserves hard corners, and that the emitted
// cubic `d` string actually parses and renders on the native <Path> element.

import { View, Path } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    getPathBounds,
} from "./framework"
import {
    fitAnchors,
    vectorPathToSvgPath,
    flattenVectorPath,
    vectorPathBounds,
} from "../src/vector"
import type { Point } from "../src/vector"
import type { VectorPath, VectorPathStyle } from "../src/graph-model"

// Sample generators (simulate dense pointer input over known shapes)

function sampleLine(x0: number, y0: number, x1: number, y1: number, n: number): Point[] {
    const out: Point[] = []
    for (let i = 0; i <= n; i++) {
        const t = i / n
        out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t })
    }
    return out
}

function sampleArc(cx: number, cy: number, r: number, a0: number, a1: number, n: number): Point[] {
    const out: Point[] = []
    for (let i = 0; i <= n; i++) {
        const a = a0 + (a1 - a0) * (i / n)
        out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) })
    }
    return out
}

function sampleSine(x0: number, x1: number, amp: number, baseY: number, n: number): Point[] {
    const out: Point[] = []
    for (let i = 0; i <= n; i++) {
        const t = i / n
        const x = x0 + (x1 - x0) * t
        out.push({ x, y: baseY + amp * Math.sin(t * Math.PI * 2) })
    }
    return out
}

/** L-shape: a horizontal arm then a vertical arm meeting at a sharp 90 degree corner. */
function sampleL(corner: Point, armLen: number, n: number): Point[] {
    const arm1 = sampleLine(corner.x - armLen, corner.y, corner.x, corner.y, n)
    const arm2 = sampleLine(corner.x, corner.y, corner.x, corner.y + armLen, n)
    return [...arm1, ...arm2.slice(1)]
}

// Fidelity metric

function distToPolyline(p: Point, poly: Point[]): number {
    let best = Infinity
    for (let i = 0; i < poly.length - 1; i++) {
        best = Math.min(best, distToSegment(p, poly[i], poly[i + 1]))
    }
    return best
}

function distToSegment(p: Point, a: Point, b: Point): number {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y)
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    t = t < 0 ? 0 : t > 1 ? 1 : t
    return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
}

const STYLE: VectorPathStyle = { fill: "none", stroke: "#ffffff", strokeWidth: 2 }

function pathFrom(anchors: ReturnType<typeof fitAnchors>, closed = false): VectorPath {
    return { id: "test", anchors, closed, style: STYLE }
}

/** Max distance from each input sample to the fitted (flattened) curve. */
function maxFitError(input: Point[], anchors: ReturnType<typeof fitAnchors>, closed = false): number {
    const poly = flattenVectorPath(pathFrom(anchors, closed), 24)
    let maxD = 0
    for (const p of input) maxD = Math.max(maxD, distToPolyline(p, poly))
    return maxD
}

// Fit fidelity + anchor-count bounds

describe("vector fit - fidelity", () => {
    test("straight line fits to a single 2-anchor segment", () => {
        const input = sampleLine(0, 0, 200, 100, 50)
        const anchors = fitAnchors(input, { errorTolerance: 2 })
        expect(anchors).toHaveLength(2)
        expect(maxFitError(input, anchors)).toBeLessThan(1)
    })

    test("circle arc fits within tolerance with a bounded anchor count", () => {
        // 270 degree arc: distinct endpoints (a well-posed open fit). A full
        // closed circle is a Phase 2+ closed-fit case, not an open stroke.
        const input = sampleArc(150, 150, 100, 0, Math.PI * 1.5, 160)
        const anchors = fitAnchors(input, { errorTolerance: 2 })
        // 270 degrees needs >= 3 cubics; a good fit stays well under a dozen.
        expect(anchors.length).toBeGreaterThanOrEqual(3)
        expect(anchors.length).toBeLessThanOrEqual(12)
        expect(maxFitError(input, anchors)).toBeLessThan(3)
    })

    test("sine wave fits within tolerance", () => {
        const input = sampleSine(0, 300, 60, 150, 120)
        const anchors = fitAnchors(input, { errorTolerance: 2 })
        expect(anchors.length).toBeGreaterThanOrEqual(3)
        expect(maxFitError(input, anchors)).toBeLessThan(3)
    })

    test("lower tolerance yields a closer fit (more anchors)", () => {
        const input = sampleSine(0, 300, 60, 150, 120)
        const coarse = fitAnchors(input, { errorTolerance: 8 })
        const fine = fitAnchors(input, { errorTolerance: 0.5 })
        expect(fine.length).toBeGreaterThanOrEqual(coarse.length)
        expect(maxFitError(input, fine)).toBeLessThan(maxFitError(input, coarse) + 1e-6)
    })
})

// Corner preservation

describe("vector fit - corners", () => {
    test("a sharp L corner is preserved as a single corner anchor", () => {
        const corner = { x: 150, y: 100 }
        const input = sampleL(corner, 100, 60)
        const anchors = fitAnchors(input, { errorTolerance: 2 })

        const corners = anchors.filter(a => a.corner === true)
        expect(corners).toHaveLength(1)
        // The corner anchor sits at the bend.
        expect(corners[0].x).toBeCloseTo(corner.x, 0)
        expect(corners[0].y).toBeCloseTo(corner.y, 0)
        // Two straight arms + a corner = a small anchor count.
        expect(anchors.length).toBeLessThanOrEqual(5)
        expect(maxFitError(input, anchors)).toBeLessThan(2)
    })

    test("a smooth curve produces no corner anchors", () => {
        const input = sampleArc(150, 150, 100, 0, Math.PI, 80)
        const anchors = fitAnchors(input, { errorTolerance: 2 })
        expect(anchors.filter(a => a.corner === true)).toHaveLength(0)
    })
})

// Degenerate inputs

describe("vector fit - degenerate inputs", () => {
    test("empty input yields no anchors", () => {
        expect(fitAnchors([])).toHaveLength(0)
    })

    test("a single point yields one corner anchor with no handles", () => {
        const anchors = fitAnchors([{ x: 5, y: 7 }])
        expect(anchors).toHaveLength(1)
        expect(anchors[0]).toMatchObject({ x: 5, y: 7, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true })
    })

    test("coincident points collapse to a single anchor", () => {
        const dup = Array.from({ length: 20 }, () => ({ x: 10, y: 10 }))
        expect(fitAnchors(dup)).toHaveLength(1)
    })

    test("two points yield a straight 2-anchor segment", () => {
        const anchors = fitAnchors([{ x: 0, y: 0 }, { x: 90, y: 0 }])
        expect(anchors).toHaveLength(2)
        expect(anchors[0].x).toBeCloseTo(0, 3)
        expect(anchors[1].x).toBeCloseTo(90, 3)
    })
})

// d-string + geometry helpers

describe("vector pathData", () => {
    test("open path d-string starts with M, has cubics, no Z", () => {
        const anchors = fitAnchors(sampleArc(150, 150, 100, 0, Math.PI, 60), { errorTolerance: 2 })
        const d = vectorPathToSvgPath(pathFrom(anchors, false))
        expect(d.startsWith("M ")).toBeTruthy()
        expect(d.includes("C ")).toBeTruthy()
        expect(d.includes("Z")).toBeFalsy()
    })

    test("closed path d-string ends with Z", () => {
        const anchors = fitAnchors(sampleArc(150, 150, 100, 0, Math.PI * 1.5, 120), { errorTolerance: 2 })
        const d = vectorPathToSvgPath(pathFrom(anchors, true))
        expect(d.trim().endsWith("Z")).toBeTruthy()
    })

    test("single-anchor path emits a lone moveto", () => {
        expect(vectorPathToSvgPath(pathFrom([{ x: 3, y: 4, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }]))).toBe("M 3 4")
    })

    test("empty path emits an empty string", () => {
        expect(vectorPathToSvgPath(pathFrom([]))).toBe("")
    })

    test("bounds enclose every anchor point", () => {
        const anchors = fitAnchors(sampleArc(150, 150, 100, 0, Math.PI * 1.5, 120), { errorTolerance: 2 })
        const b = vectorPathBounds(pathFrom(anchors))!
        expect(b).not.toBeNull()
        for (const a of anchors) {
            expect(a.x).toBeGreaterThanOrEqual(b.minX - 1e-6)
            expect(a.x).toBeLessThanOrEqual(b.maxX + 1e-6)
            expect(a.y).toBeGreaterThanOrEqual(b.minY - 1e-6)
            expect(a.y).toBeLessThanOrEqual(b.maxY + 1e-6)
        }
        // A radius-100 circle spans ~200 in each axis.
        expect(b.maxX - b.minX).toBeGreaterThan(180)
        expect(b.maxY - b.minY).toBeGreaterThan(180)
    })
})

// Native <Path> render verification (the d-string actually parses + renders)

function VectorFitRenderHarness() {
    const circle = fitAnchors(sampleArc(150, 150, 100, 0, Math.PI * 1.5, 120), { errorTolerance: 2 })
    const lshape = fitAnchors(sampleL({ x: 120, y: 80 }, 120, 60), { errorTolerance: 2 })
    const circleD = vectorPathToSvgPath(pathFrom(circle, true))
    const lD = vectorPathToSvgPath(pathFrom(lshape, false))
    return (
        <View testID="vec-render-root" style={{ flex: 1, backgroundColor: "#101014" }}>
            <Path testID="vec-circle" d={circleD} style={{ width: 300, height: 300, stroke: "#ffffff", strokeWidth: 2, fill: "#3b82f644" }} />
            <Path testID="vec-lshape" d={lD} style={{ width: 300, height: 300, stroke: "#22c55e", strokeWidth: 3 }} />
        </View>
    )
}

describe("vector fit - native render", () => {
    beforeEach(() => {
        mountTestHarness(<VectorFitRenderHarness />)
        advanceFrames(2)
    })

    test("fitted circle d-string renders a non-degenerate path", () => {
        const b = getPathBounds("vec-circle")
        expect(b).not.toBeNull()
        // ~200px diameter shape rendered (proves the native parser accepted the cubics).
        expect(b!.width).toBeGreaterThan(150)
        expect(b!.height).toBeGreaterThan(150)
    })

    test("fitted L-shape d-string renders a non-degenerate path", () => {
        const b = getPathBounds("vec-lshape")
        expect(b).not.toBeNull()
        expect(b!.width).toBeGreaterThan(80)
        expect(b!.height).toBeGreaterThan(80)
    })
})
