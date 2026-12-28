// Viewport Culling Tests
// Tests native C++ viewport culling that skips rendering offscreen children
//
// Viewport culling is enabled via the `viewportCull` prop on View, which requires
// a `sharedTransform` binding. The C++ render loop uses the SharedTransform values
// to compute the visible world-space region and skips children outside it.
//
// Since culling is a render-time optimization (no visual difference for on-screen
// elements), we verify correctness via pixel checks: children that should be visible
// after pan/zoom operations produce the expected pixels at the expected positions.

import React from "react"
import { View, Path } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
    assertPixelColor,
} from "./framework"

describe("Viewport Culling", () => {
    const W = 800
    const H = 600

    // Shared values for viewport transform — created/destroyed per test
    let txId: number
    let tyId: number
    let scId: number
    let transform: { translateX: number; translateY: number; scale: number }

    beforeEach(() => {
        magerie.setWindowSize(W, H)
        txId = magerie.createSharedValue(0)
        tyId = magerie.createSharedValue(0)
        scId = magerie.createSharedValue(1)
        transform = { translateX: txId, translateY: tyId, scale: scId }
    })

    afterEach(() => {
        magerie.destroySharedValue(txId)
        magerie.destroySharedValue(tyId)
        magerie.destroySharedValue(scId)
    })

    test("children inside viewport are rendered", () => {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="in-view"
                        style={{
                            position: "absolute",
                            left: 200, top: 200,
                            width: 50, height: 50,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // Child at (200, 200) is inside viewport — red pixel at center
        assertPixelColor(225, 225, { r: 255, g: 0, b: 0 })
    })

    test("multiple children at different positions render correctly", () => {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View style={{ position: "absolute", left: 100, top: 100, width: 50, height: 50, backgroundColor: "#ff0000" }} />
                    <View style={{ position: "absolute", left: 300, top: 100, width: 50, height: 50, backgroundColor: "#00ff00" }} />
                    <View style={{ position: "absolute", left: 500, top: 400, width: 50, height: 50, backgroundColor: "#0000ff" }} />
                </View>
            </View>
        )
        magerie.forceRender()

        // All three children are inside viewport — verify each color
        assertPixelColor(125, 125, { r: 255, g: 0, b: 0 })
        assertPixelColor(325, 125, { r: 0, g: 255, b: 0 })
        assertPixelColor(525, 425, { r: 0, g: 0, b: 255 })
    })

    test("children at viewport boundary render", () => {
        // Child near right edge of viewport — should still be visible
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="edge-child"
                        style={{
                            position: "absolute",
                            left: W - 60, top: H / 2,
                            width: 50, height: 50,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // Child at (740, 300) — within viewport — red pixel
        assertPixelColor(W - 60 + 25, H / 2 + 25, { r: 255, g: 0, b: 0 })
    })

    test("panning reveals offscreen children", () => {
        // Child at world pos (2000, 300) — initially outside viewport
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="far-child"
                        style={{
                            position: "absolute",
                            left: 2000, top: 300,
                            width: 50, height: 50,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )

        // Pan viewport: translateX = -1600
        // Visible world: cullLeft = 1500, cullRight = 2500
        // Child at 2000 is within [1500, 2500] → visible
        // On screen: child appears at (2000 - 1600, 300) = (400, 300)
        magerie.setSharedValue(txId, -1600)
        magerie.forceRender()

        // Verify the child's red pixels at its new screen position
        assertPixelColor(400 + 25, 300 + 25, { r: 255, g: 0, b: 0 })
    })

    test("panning hides previously visible children", () => {
        // Child at world pos (200, 200) — initially visible
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="near-child"
                        style={{
                            position: "absolute",
                            left: 200, top: 200,
                            width: 50, height: 50,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // Initially visible
        assertPixelColor(225, 225, { r: 255, g: 0, b: 0 })

        // Pan far right — child at world (200) moves to screen (-4800) → off-screen + culled
        magerie.setSharedValue(txId, -5000)
        magerie.markLayoutDirty()
        magerie.forceRender()

        // Screen position (225, 225) should now show black background
        assertPixelColor(225, 225, { r: 0, g: 0, b: 0 })
    })

    test("zooming out reveals more children", () => {
        // Child at world pos (900, 300) — outside viewport at scale=1 (900 > 800)
        // Transform origin defaults to center (0.5, 0.5) = (400, 300) for 800x600 container
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="zoom-child"
                        style={{
                            position: "absolute",
                            left: 900, top: 300,
                            width: 100, height: 100,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )

        // Zoom out to 0.5 around center (400, 300):
        // Point (900, 300) → translate(-400,-300) = (500, 0) → scale(0.5) = (250, 0)
        //   → translate(400, 300) = (650, 300). Visual size = (50, 50).
        // Cull check: cullRight = -100 + 800/0.5 + 200 = 1700 → 900 < 1700 → not culled
        magerie.setSharedValue(scId, 0.5)
        magerie.markLayoutDirty()
        magerie.forceRender()

        // Child center on screen: (650 + 25, 300 + 25) = (675, 325)
        assertPixelColor(675, 325, { r: 255, g: 0, b: 0 })
    })

    // A Path has a 0x0 layout rect and draws its geometry: it is culled by
    // that geometry's box (#1116), so a wire wholly off screen costs nothing
    // and a wire crossing the view draws even with both ends off screen.
    function wireScene(d: string | null) {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    {d !== null && <Path testID="wire" d={d} style={{ stroke: "#ff0000", strokeWidth: 4 }} />}
                </View>
            </View>
        )
        magerie.forceRender()
        const stats = magerie.getRenderStats()
        if (!stats) throw new Error("render stats unavailable")
        return stats.verticesRegular
    }

    test("a wire wholly off screen draws no vertices", () => {
        const none = wireScene(null)
        const onScreen = wireScene("M 100 300 C 300 200 500 400 700 300")
        // Liveness: the same wire on screen does draw.
        expect(onScreen).toBeGreaterThan(none)
        // Off the right edge, past the 100 px margin (cull right = 1000).
        const offScreen = wireScene("M 3000 300 C 3200 200 3400 400 3600 300")
        expect(offScreen).toBe(none)
    })

    test("a wire crossing the view with both ends off screen still draws", () => {
        wireScene("M -3000 300 L 3800 300")
        assertPixelColor(400, 300, { r: 255, g: 0, b: 0 }, 15)

        // Panned so both ends stay off screen and the middle crosses the view.
        magerie.setSharedValue(txId, -1000)
        magerie.markLayoutDirty()
        magerie.forceRender()
        assertPixelColor(400, 300, { r: 255, g: 0, b: 0 }, 15)
    })

    test("a wire that starts off screen draws once panned in", () => {
        wireScene("M 3000 300 L 3600 300")
        assertPixelColor(400, 300, { r: 0, g: 0, b: 0 })
        // World x 3300 to screen x 400.
        magerie.setSharedValue(txId, -2900)
        magerie.markLayoutDirty()
        magerie.forceRender()
        assertPixelColor(400, 300, { r: 255, g: 0, b: 0 }, 15)
    })

    test("a zero-size Path renders where its geometry is", () => {
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <Path
                        testID="connection-path"
                        d="M 100 300 L 700 300"
                        style={{
                            stroke: "#ff0000",
                            strokeWidth: 4,
                        }}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // The Path should render — verify red stroke at midpoint
        assertPixelColor(400, 300, { r: 255, g: 0, b: 0 }, 15)
    })

    test("degenerate scale does not break rendering", () => {
        // Scale near zero → canCull = false → all children render (no crash)
        magerie.setSharedValue(scId, 0.0001)

        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="survive-child"
                        style={{
                            position: "absolute",
                            left: 100, top: 100,
                            width: 50, height: 50,
                            backgroundColor: "#00ff00",
                        }}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // The child should still exist and be reachable (no crash)
        const elem = magerie.findElementByTestId("survive-child")
        expect(elem).toBeDefined()
    })

    test("viewportCull without sharedTransform renders children normally", () => {
        // viewportCull enabled but no sharedTransform → culling disabled → children render
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    style={{ flex: 1 }}
                >
                    <View
                        testID="no-transform-child"
                        style={{
                            position: "absolute",
                            left: 100, top: 100,
                            width: 50, height: 50,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )
        magerie.forceRender()

        // Child should render normally — culling has no effect without sharedTransform
        assertPixelColor(125, 125, { r: 255, g: 0, b: 0 })
    })

    test("viewportCull prop removal preserves rendering", () => {
        // With viewportCull — in-view child renders
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    viewportCull={100}
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View style={{ position: "absolute", left: 200, top: 200, width: 50, height: 50, backgroundColor: "#ff0000" }} />
                </View>
            </View>
        )
        magerie.forceRender()
        assertPixelColor(225, 225, { r: 255, g: 0, b: 0 })

        // Without viewportCull — in-view child still renders
        mountTestHarness(
            <View style={{ flex: 1, backgroundColor: "#000000" }}>
                <View
                    sharedTransform={transform}
                    style={{ flex: 1 }}
                >
                    <View style={{ position: "absolute", left: 200, top: 200, width: 50, height: 50, backgroundColor: "#ff0000" }} />
                </View>
            </View>
        )
        magerie.forceRender()
        assertPixelColor(225, 225, { r: 255, g: 0, b: 0 })
    })
})
