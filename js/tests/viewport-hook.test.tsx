import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, advanceFrames, getText, stubNative } from "./framework"
import { View, Text } from "magerie-react"
import { useViewport, computeFitViewport, MIN_SCALE, MAX_SCALE } from "../src/node-graph/hooks/useViewport"
import type { GraphNode } from "../src/node-graph/types"

// Test Harness

function ViewportTestHarness() {
    const {
        viewportX,
        viewportY,
        viewportScale,
        getViewport,
        worldToScreen,
        screenToWorld,
        handleScroll,
        handleMagnify,
        handleLayout,
        zoomToFit,
        containerSize,
    } = useViewport()

    const viewport = getViewport()

    // Test coordinate transforms
    const screenPt = worldToScreen(100, 200)
    const worldPt = screenToWorld(100, 200)

    // Roundtrip: worldToScreen(screenToWorld(x, y)) should give back x, y
    const roundtrip = worldToScreen(worldPt.x, worldPt.y)

    return (
        <View
            testID="viewport-container"
            style={{ flex: 1, backgroundColor: "#1a1a2e" }}
            onScroll={handleScroll}
            onLayout={handleLayout}
        >
            <Text testID="vp-x">{viewport.x.toString()}</Text>
            <Text testID="vp-y">{viewport.y.toString()}</Text>
            <Text testID="vp-scale">{viewport.scale.toString()}</Text>
            <Text testID="screen-x">{screenPt.x.toString()}</Text>
            <Text testID="screen-y">{screenPt.y.toString()}</Text>
            <Text testID="world-x">{worldPt.x.toString()}</Text>
            <Text testID="world-y">{worldPt.y.toString()}</Text>
            <Text testID="roundtrip-x">{roundtrip.x.toFixed(6)}</Text>
            <Text testID="roundtrip-y">{roundtrip.y.toFixed(6)}</Text>
            <Text testID="container-w">{containerSize.current.width.toString()}</Text>
            <Text testID="container-h">{containerSize.current.height.toString()}</Text>

            {/* Buttons for triggering actions */}
            <View
                testID="btn-zoom-in"
                style={{ height: 20 }}
                onPress={() => {
                    handleMagnify({ magnification: 0.5, x: 400, y: 300 })
                }}
            />
            <View
                testID="btn-zoom-out"
                style={{ height: 20 }}
                onPress={() => {
                    handleMagnify({ magnification: -0.5, x: 400, y: 300 })
                }}
            />
            <View
                testID="btn-zoom-way-in"
                style={{ height: 20 }}
                onPress={() => {
                    // Try to zoom way past max
                    handleMagnify({ magnification: 10, x: 400, y: 300 })
                }}
            />
            <View
                testID="btn-zoom-way-out"
                style={{ height: 20 }}
                onPress={() => {
                    // Try to zoom way past min
                    handleMagnify({ magnification: -0.99, x: 400, y: 300 })
                }}
            />
            <View
                testID="btn-zoom-to-fit"
                style={{ height: 20 }}
                onPress={() => {
                    const nodes: GraphNode[] = [
                        {
                            id: "n1",
                            type: "generator",
                            x: 100,
                            y: 100,
                            label: "A",
                            inputs: [],
                            outputs: [],
                        },
                        {
                            id: "n2",
                            type: "filter",
                            x: 500,
                            y: 400,
                            label: "B",
                            inputs: [],
                            outputs: [],
                        },
                    ]
                    zoomToFit(nodes)
                }}
            />
            <View
                testID="btn-zoom-to-fit-empty"
                style={{ height: 20 }}
                onPress={() => {
                    zoomToFit([])
                }}
            />
        </View>
    )
}

// Tests

describe("useViewport Hook", () => {
    beforeEach(() => {
        mountTestHarness(<ViewportTestHarness />)
    })

    test("initial viewport state is scale=1, offset=(0,0)", () => {
        expect(getText("vp-x")).toBe("0")
        expect(getText("vp-y")).toBe("0")
        expect(getText("vp-scale")).toBe("1")
    })

    test("worldToScreen at identity viewport passes through", () => {
        // With scale=1, offset=(0,0): worldToScreen(100, 200) = (100, 200)
        expect(getText("screen-x")).toBe("100")
        expect(getText("screen-y")).toBe("200")
    })

    test("screenToWorld at identity viewport passes through", () => {
        // With scale=1, offset=(0,0): screenToWorld(100, 200) = (100, 200)
        expect(getText("world-x")).toBe("100")
        expect(getText("world-y")).toBe("200")
    })

    test("worldToScreen and screenToWorld are inverse of each other", () => {
        // roundtrip: worldToScreen(screenToWorld(100, 200)) should equal (100, 200)
        expect(getText("roundtrip-x")).toBe("100.000000")
        expect(getText("roundtrip-y")).toBe("200.000000")
    })

    test("scroll event changes viewport offset", () => {
        magerie.injectScrollOnElement("viewport-container", -30, -20)
        magerie.flushLayout()
        advanceFrames(1)

        // Scroll deltaX/deltaY are added to viewport offset
        const x = parseFloat(getText("vp-x"))
        const y = parseFloat(getText("vp-y"))
        expect(x).toBe(-30)
        expect(y).toBe(-20)
    })

    test("multiple scrolls accumulate offset", () => {
        magerie.injectScrollOnElement("viewport-container", -10, -5)
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectScrollOnElement("viewport-container", -20, -15)
        magerie.flushLayout()
        advanceFrames(1)

        const x = parseFloat(getText("vp-x"))
        const y = parseFloat(getText("vp-y"))
        expect(x).toBe(-30)
        expect(y).toBe(-20)
    })

    test("zoom in increases scale", () => {
        magerie.injectClickOnElement("btn-zoom-in")
        magerie.flushLayout()
        advanceFrames(1)

        const scale = parseFloat(getText("vp-scale"))
        expect(scale).toBeGreaterThan(1)
    })

    test("zoom out decreases scale", () => {
        magerie.injectClickOnElement("btn-zoom-out")
        magerie.flushLayout()
        advanceFrames(1)

        const scale = parseFloat(getText("vp-scale"))
        expect(scale).toBeLessThan(1)
    })

    test("zoom is clamped to MAX_SCALE", () => {
        magerie.injectClickOnElement("btn-zoom-way-in")
        magerie.flushLayout()
        advanceFrames(1)

        const scale = parseFloat(getText("vp-scale"))
        expect(scale).toBeLessThanOrEqual(MAX_SCALE)
    })

    test("zoom is clamped to MIN_SCALE", () => {
        magerie.injectClickOnElement("btn-zoom-way-out")
        magerie.flushLayout()
        advanceFrames(1)

        const scale = parseFloat(getText("vp-scale"))
        expect(scale).toBeGreaterThanOrEqual(MIN_SCALE)
    })

    test("zoomToFit with nodes sets viewport to show all nodes", () => {
        magerie.injectClickOnElement("btn-zoom-to-fit")
        magerie.flushLayout()
        advanceFrames(1)

        const scale = parseFloat(getText("vp-scale"))
        const x = parseFloat(getText("vp-x"))
        const y = parseFloat(getText("vp-y"))

        // Scale should have changed from default 1.0 to fit the nodes
        expect(scale).not.toBe(1)
        expect(scale).toBeGreaterThanOrEqual(MIN_SCALE)
        expect(scale).toBeLessThanOrEqual(MAX_SCALE)

        // Offset should be non-zero (centering the nodes)
        // With nodes at (100,100) and (500,400), the center is around (330, 290) accounting for node size
        // The viewport should translate to center these nodes
        expect(x).not.toBe(0)
    })

    test("zoomToFit with empty nodes resets to default view", () => {
        // First zoom in so we have a non-default state
        magerie.injectClickOnElement("btn-zoom-in")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("btn-zoom-to-fit-empty")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("vp-x")).toBe("0")
        expect(getText("vp-y")).toBe("0")
        expect(getText("vp-scale")).toBe("1")
    })
})

// Hover-suppression gate (#326) — every viewport change flags the native
// hover catch-up gate, debounce-released once the interaction goes idle.

describe("useViewport: viewport-interacting gate (#326)", () => {
    let calls: boolean[]
    let original: (v: boolean) => void

    beforeEach(() => {
        mountTestHarness(<ViewportTestHarness />)
        calls = []
        original = magerie.setViewportInteracting
        // Spy on the native binding; still forward so the real gate toggles.
        stubNative(magerie, "setViewportInteracting", (v: boolean) => {
            calls.push(v)
            if (original) original.call(magerie, v)
        })
    })

    test("a viewport scroll flags the gate busy", () => {
        magerie.injectScrollOnElement("viewport-container", -10, -5)
        magerie.flushLayout()
        advanceFrames(1)
        // The viewport mutation funnels through triggerRender, which marks busy.
        expect(calls[0]).toBe(true)
    })

    test("a zoom (magnify) flags the gate busy", () => {
        magerie.injectClickOnElement("btn-zoom-in")
        magerie.flushLayout()
        advanceFrames(1)
        expect(calls).toContain(true)
    })

    test("the gate is released once the interaction goes idle", async () => {
        magerie.injectScrollOnElement("viewport-container", -10, -5)
        magerie.flushLayout()
        advanceFrames(1)
        // Wait past the debounce window (VIEWPORT_IDLE_MS = 120) for the
        // trailing clear that re-arms the one settle hover walk.
        await new Promise<void>((r) => setTimeout(r, 250))
        expect(calls).toContain(false)
        expect(calls[calls.length - 1]).toBe(false)
    })
})

describe("useViewport coordinate transform inverse property", () => {
    test("transforms remain inverse after zoom", () => {
        mountTestHarness(<ViewportTestHarness />)

        // Zoom in first
        magerie.injectClickOnElement("btn-zoom-in")
        magerie.flushLayout()
        advanceFrames(1)

        // After zoom, roundtrip should still hold
        // The roundtrip is recalculated on each render
        const rx = parseFloat(getText("roundtrip-x"))
        const ry = parseFloat(getText("roundtrip-y"))
        expect(Math.abs(rx - 100)).toBeLessThan(0.01)
        expect(Math.abs(ry - 200)).toBeLessThan(0.01)
    })
})

// computeFitViewport — pure fit math shared by zoomToFit + fitWorldRect (#256)

describe("computeFitViewport", () => {
    test("centers the (padded) box in the container", () => {
        // 100x100 box at the origin, 50px padding -> 200x200 region centered at
        // (50,50). In an 800x600 container the fit scale is min(800/200, 600/200,
        // MAX_SCALE) = 3, and the box center lands at the container center.
        const fit = computeFitViewport({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, { width: 800, height: 600 }, MIN_SCALE, MAX_SCALE)
        expect(fit).not.toBeNull()
        expect(fit!.scale).toBeCloseTo(3, 5)
        // center (50,50) maps to container center (400,300): 400 - 50*3 = 250.
        expect(fit!.x).toBeCloseTo(250, 5)
        expect(fit!.y).toBeCloseTo(150, 5)
    })

    test("clamps scale to MAX_SCALE for a tiny box (no padding)", () => {
        // padding=0 so the box itself is tiny; otherwise the 50px default
        // padding dominates and the fit scale stays well under MAX_SCALE.
        const fit = computeFitViewport({ minX: 0, minY: 0, maxX: 1, maxY: 1 }, { width: 800, height: 600 }, MIN_SCALE, MAX_SCALE, 0)
        expect(fit!.scale).toBe(MAX_SCALE)
    })

    test("returns null for a degenerate container", () => {
        expect(computeFitViewport({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, { width: 0, height: 0 }, MIN_SCALE, MAX_SCALE)).toBeNull()
    })
})
