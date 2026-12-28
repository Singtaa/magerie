// InfiniteGrid: zoom-stability + LOD tests (#238).
//
// The bug: BoardGrid's strokeWidth formula was `1.5/dpr/scale`, computed at
// React render time, but pinch zoom updates `scale` natively via
// SharedValues without a re-render, so line thickness in device pixels
// drifted during the gesture until the 500ms post-zoom debounce re-rendered.
//
// The fix is GridElement, which reads the live world transform inside
// Render(). The test mounts the grid inside a scaled container, changes the
// scale natively via setSharedValue (no React render in between), and
// asserts the on-screen line thickness matches the original scale's.
//
// The harness mirrors production: the inner View pairs `sharedTransform`
// with an identity `transform` + `transformOrigin: [0, 0]` so scale anchors
// at the top-left (screen = translate + scale * world). Without it the View
// scales about its centre and world-fixed lines drift on screen in ways the
// test math does not model. Production wiring: the world container in
// node-graph/NodeGraph.tsx (`sharedTransform={worldTransform}`).

import React from "react"
import { View, InfiniteGrid } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
} from "./framework"

const W = 800
const H = 600

// Identity self-transform + top-left origin so the parent's sharedTransform
// scale anchors at (0, 0). Matches NodeGraph.tsx:5809-5814.
const WORLD_STYLE_BASE = {
    position: "absolute" as const,
    left: 0, top: 0, width: W, height: H,
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

// Measure the on-screen thickness of a vertical line at approximate screen X
// `centerX` by scanning a horizontal window (centerX ± searchHalfWidth) at
// the given Y and counting consecutive pixels whose color is brighter than
// the background. Returns the run length in screen pixels.
//
// IMPORTANT: pick a `y` that does NOT coincide with a horizontal grid line
// at any tested scale, otherwise the scan returns the run length of the
// horizontal line crossing the window (huge, not the vertical line's
// thickness). With `baseSpacing=40` + `transformOrigin: [0, 0]`, y=305 is
// safe at scale ∈ {0.5, 1, 2}: world Y values 610/305/152.5 are all
// non-multiples of 40, so no horizontal line lives on that row.
function measureVerticalLineThickness(centerX: number, y: number, searchHalfWidth: number, bgBrightness: number): number {
    magerie.forceRender()
    let maxRun = 0
    let currentRun = 0
    let inRun = false
    for (let x = Math.max(0, centerX - searchHalfWidth); x <= Math.min(W - 1, centerX + searchHalfWidth); x++) {
        const px = magerie.readPixel(x, y)
        if (!px) continue
        const brightness = (px.r + px.g + px.b) / 3
        if (brightness > bgBrightness + 4) {
            if (!inRun) { inRun = true; currentRun = 1 } else { currentRun++ }
            if (currentRun > maxRun) maxRun = currentRun
        } else {
            inRun = false
            currentRun = 0
        }
    }
    return maxRun
}

describe("InfiniteGrid - rendering basics", () => {
    let scId: number
    let txId: number
    let tyId: number

    beforeEach(() => {
        magerie.setWindowSize(W, H)
        txId = magerie.createSharedValue(0)
        tyId = magerie.createSharedValue(0)
        scId = magerie.createSharedValue(1)
    })

    afterEach(() => {
        magerie.destroySharedValue(txId)
        magerie.destroySharedValue(tyId)
        magerie.destroySharedValue(scId)
    })

    test("draws visible major lines on a dark background", () => {
        mountTestHarness(
            <View style={{ width: W, height: H, backgroundColor: "#000000" }}>
                <View
                    sharedTransform={{ translateX: txId, translateY: tyId, scale: scId }}
                    style={WORLD_STYLE_BASE}
                >
                    <InfiniteGrid
                        baseSpacing={40}
                        majorEvery={5}
                        minorColor="#ffffff"
                        majorColor="#ffffff"
                        strokeWidthPx={2}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // Major lines at world X = 0, 200, 400, ... (40 * 5). At scale=1 with
        // viewport offset 0 and top-left origin, world coords map directly to
        // screen coords. We expect the on-screen line at x=200, away from
        // edges, to be brighter than the black background.
        const onLine = magerie.readPixel(200, 305)
        const offLine = magerie.readPixel(220, 305)
        expect(onLine).toBeTruthy()
        expect(offLine).toBeTruthy()
        if (onLine && offLine) {
            const onB = (onLine.r + onLine.g + onLine.b) / 3
            const offB = (offLine.r + offLine.g + offLine.b) / 3
            expect(onB).toBeGreaterThan(offB + 10)
        }
    })
})

describe("InfiniteGrid - zoom-stability (regression for issue #238)", () => {
    let scId: number
    let txId: number
    let tyId: number

    // strokeWidthPx=4 (~2 logical px on Retina, 4 on dpr=1) gives a clear
    // signal: any future regression where the on-screen thickness scales
    // with the live world scale would diverge by ≥2 logical px between the
    // before/after snapshots, well outside the ±1 tolerance + AA fringe.
    const STROKE_PX = 4

    beforeEach(() => {
        magerie.setWindowSize(W, H)
        txId = magerie.createSharedValue(0)
        tyId = magerie.createSharedValue(0)
        scId = magerie.createSharedValue(1)
    })

    afterEach(() => {
        magerie.destroySharedValue(txId)
        magerie.destroySharedValue(tyId)
        magerie.destroySharedValue(scId)
    })

    test("line thickness stays constant across native scale changes (no re-render)", () => {
        // Render once at scale=1 — establishes a strokeWidth baseline that
        // would be frozen at this scale if the path-based BoardGrid were
        // still in use.
        mountTestHarness(
            <View style={{ width: W, height: H, backgroundColor: "#000000" }}>
                <View
                    sharedTransform={{ translateX: txId, translateY: tyId, scale: scId }}
                    style={WORLD_STYLE_BASE}
                >
                    <InfiniteGrid
                        baseSpacing={40}
                        majorEvery={5}
                        minorColor="#ffffff"
                        majorColor="#ffffff"
                        strokeWidthPx={STROKE_PX}
                    />
                </View>
            </View>
        )

        // At scale=1, a major line lives at screen X=200 (world X=200). Search
        // window large enough to find the line even if anti-aliasing widens it.
        const tAt1 = measureVerticalLineThickness(200, 305, 8, 0)
        expect(tAt1).toBeGreaterThan(0)

        // Now change scale natively to 2.0, with no React re-render: the
        // native sharedTransform scales the world container, so the major
        // line at world X=200 now appears at screen X=400 (top-left origin).
        // setSharedValue updates the native value directly, as the
        // production pinch-zoom path does.
        magerie.setSharedValue(scId, 2.0)

        const tAt2 = measureVerticalLineThickness(400, 305, 10, 0)
        expect(tAt2).toBeGreaterThan(0)

        // The thickness should be the SAME at both scales (within ±1 pixel
        // for AA / coverage edge cases). With the old BoardGrid, this would
        // have approximately doubled (the path strokeWidth scaled along with
        // the geometry); with GridElement, it stays put because the native
        // Render() reads the live scale on every frame.
        expect(Math.abs(tAt1 - tAt2)).toBeLessThanOrEqual(1)
    })

    test("line thickness stays constant at zoomed-out scale (no re-render)", () => {
        mountTestHarness(
            <View style={{ width: W, height: H, backgroundColor: "#000000" }}>
                <View
                    sharedTransform={{ translateX: txId, translateY: tyId, scale: scId }}
                    style={WORLD_STYLE_BASE}
                >
                    <InfiniteGrid
                        baseSpacing={40}
                        majorEvery={5}
                        minorColor="#ffffff"
                        majorColor="#ffffff"
                        strokeWidthPx={STROKE_PX}
                    />
                </View>
            </View>
        )

        const tAt1 = measureVerticalLineThickness(200, 305, 8, 0)
        expect(tAt1).toBeGreaterThan(0)

        // Zoom out: world X=200 lands at screen X=100 (top-left origin, scale=0.5).
        magerie.setSharedValue(scId, 0.5)

        const tAtHalf = measureVerticalLineThickness(100, 305, 8, 0)
        expect(tAtHalf).toBeGreaterThan(0)

        // Without the fix, the on-screen thickness would have halved.
        expect(Math.abs(tAt1 - tAtHalf)).toBeLessThanOrEqual(1)
    })

    test("major-line position follows native pan without re-render", () => {
        mountTestHarness(
            <View style={{ width: W, height: H, backgroundColor: "#000000" }}>
                <View
                    sharedTransform={{ translateX: txId, translateY: tyId, scale: scId }}
                    style={WORLD_STYLE_BASE}
                >
                    <InfiniteGrid
                        baseSpacing={40}
                        majorEvery={5}
                        minorColor="#ffffff"
                        majorColor="#ffffff"
                        strokeWidthPx={STROKE_PX}
                    />
                </View>
            </View>
        )

        magerie.forceRender()
        const lineHereBefore = magerie.readPixel(200, 305)
        expect(lineHereBefore).toBeTruthy()
        const brightnessBefore = lineHereBefore ? (lineHereBefore.r + lineHereBefore.g + lineHereBefore.b) / 3 : 0
        expect(brightnessBefore).toBeGreaterThan(10)

        // Pan 50 pixels to the right — world X=200 should now be at screen X=250.
        magerie.setSharedValue(txId, 50)
        magerie.forceRender()

        const atOldPos = magerie.readPixel(200, 305)
        const atNewPos = magerie.readPixel(250, 305)
        expect(atNewPos).toBeTruthy()
        if (atOldPos && atNewPos) {
            const oldB = (atOldPos.r + atOldPos.g + atOldPos.b) / 3
            const newB = (atNewPos.r + atNewPos.g + atNewPos.b) / 3
            // The line has moved: new position should be brighter than the
            // (now empty) old position.
            expect(newB).toBeGreaterThan(oldB + 10)
        }
    })
})
