// MarchingAnts component tests.
//
// Covers:
//   - Pure polylinesToPathD generation (closed/open polylines, multi-subpath)
//   - Mounted MarchingAnts renders both underlay + dashed Paths
//   - The dashed Path's native dashOffset advances over time (animation loop)
//   - auditLayout reports no layout errors

import { View } from "magerie-react"
import { useSharedValue } from "../src/animation"
import { MarchingAnts, polylinesToPathD, type AntsPolyline } from "../src/lasso"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    auditLayout,
    elementExists,
    getElement,
    mountTestHarness,
} from "./framework"

// Pure helpers

describe("MarchingAnts - polylinesToPathD", () => {
    test("renders a closed quad as M/L/L/L/Z", () => {
        const polys: AntsPolyline[] = [{
            points: [
                { x: 10, y: 20 },
                { x: 110, y: 20 },
                { x: 110, y: 70 },
                { x: 10, y: 70 },
            ],
            closed: true,
        }]
        const d = polylinesToPathD(polys)
        expect(d).toBe("M 10 20 L 110 20 L 110 70 L 10 70 Z")
    })

    test("open polyline omits the Z command", () => {
        const polys: AntsPolyline[] = [{
            points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }],
            closed: false,
        }]
        expect(polylinesToPathD(polys)).toBe("M 0 0 L 50 0 L 50 50")
    })

    test("multiple polylines concatenate into one path string", () => {
        const polys: AntsPolyline[] = [
            { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false },
            { points: [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 25, y: 30 }], closed: true },
        ]
        expect(polylinesToPathD(polys)).toBe("M 0 0 L 10 0 M 20 20 L 30 20 L 25 30 Z")
    })

    test("polylines with fewer than 2 points are skipped", () => {
        const polys: AntsPolyline[] = [
            { points: [{ x: 5, y: 5 }] },
            { points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] },
        ]
        expect(polylinesToPathD(polys)).toBe("M 0 0 L 10 10")
    })

    test("empty input yields empty string", () => {
        expect(polylinesToPathD([])).toBe("")
    })
})

// Render harness

function MarchingAntsHarness() {
    const scale = useSharedValue(1)
    const polylines: AntsPolyline[] = [{
        points: [
            { x: 50, y: 40 },
            { x: 250, y: 40 },
            { x: 250, y: 160 },
            { x: 50, y: 160 },
        ],
        closed: true,
    }]
    return (
        <View testID="ma-root" style={{ width: 320, height: 240, backgroundColor: "#222" }}>
            <MarchingAnts polylines={polylines} viewportScale={scale} testID="ma" />
        </View>
    )
}

describe("MarchingAnts - mounted rendering", () => {
    beforeEach(() => {
        mountTestHarness(<MarchingAntsHarness />)
        advanceFrames(2)
    })

    test("renders both underlay and dashed Path elements", () => {
        expect(elementExists("ma-underlay")).toBe(true)
        expect(elementExists("ma-dashed")).toBe(true)
    })

    test("auditLayout reports no errors", () => {
        const errors = auditLayout("ma-root").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    test("dashed Path's native dashOffset advances over time", () => {
        // Initial offset captured after the first interval has had a chance to fire.
        // advanceFrames(2) in beforeEach gives ~32ms, which may or may not have
        // crossed the 50ms TICK_INTERVAL_MS. So we sample, advance well past at
        // least 4 ticks, and assert the second sample is strictly larger.
        const dashed = getElement("ma-dashed")
        const before = dashed.getStrokeDashOffset()
        // 25 frames × 16ms = 400ms — plenty for ~8 setInterval(50ms) ticks.
        advanceFrames(25)
        const after = dashed.getStrokeDashOffset()
        expect(after).toBeGreaterThan(before)
    })

    test("renders nothing when the polylines array is empty", () => {
        function EmptyHarness() {
            const scale = useSharedValue(1)
            return (
                <View testID="ma-empty-root" style={{ width: 100, height: 100 }}>
                    <MarchingAnts polylines={[]} viewportScale={scale} testID="ma-empty" />
                </View>
            )
        }
        mountTestHarness(<EmptyHarness />)
        advanceFrames(2)
        expect(elementExists("ma-empty-underlay")).toBe(false)
        expect(elementExists("ma-empty-dashed")).toBe(false)
    })
})
