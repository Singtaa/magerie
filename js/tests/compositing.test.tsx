// Compositing Layer Tests
// Tests that opacity on parent elements with children uses group compositing
// (offscreen render target), preventing overlap artifacts.

import React from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
} from "./framework"

declare const magerie: {
    flushLayout(): void
    forceRender(): void
    readPixel(x: number, y: number): { r: number; g: number; b: number; a: number } | null
    getRenderStats(): { drawCallsTextured: number }
}

// Helper: read pixel with forceRender
function readPixelAt(x: number, y: number) {
    magerie.forceRender()
    return magerie.readPixel(x, y)
}

// Test Harness Components

function SolidRedHarness() {
    // Baseline: solid opaque red box, no opacity
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="solid"
                style={{
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 200,
                    height: 200,
                    backgroundColor: "#ff0000",
                }}
            />
        </View>
    )
}

function GroupOpacityHarness() {
    // Two overlapping red children inside a 50% opacity parent
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="group"
                style={{
                    opacity: 0.5,
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 200,
                    height: 100,
                }}
            >
                <View
                    testID="child1"
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        width: 120,
                        height: 100,
                        backgroundColor: "#ff0000",
                    }}
                />
                <View
                    testID="child2"
                    style={{
                        position: "absolute",
                        left: 80,
                        top: 0,
                        width: 120,
                        height: 100,
                        backgroundColor: "#ff0000",
                    }}
                />
            </View>
        </View>
    )
}

function LeafOpacityHarness() {
    // A single element with opacity — no compositing needed
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="leaf"
                style={{
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 100,
                    height: 100,
                    backgroundColor: "#ff0000",
                    opacity: 0.5,
                }}
            />
        </View>
    )
}

function ZeroOpacityHarness() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="hidden"
                style={{
                    opacity: 0,
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 100,
                    height: 100,
                }}
            >
                <View
                    style={{
                        width: 100,
                        height: 100,
                        backgroundColor: "#ff0000",
                    }}
                />
            </View>
        </View>
    )
}

function ClipCompositingHarness() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="clipper"
                style={{
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 80,
                    height: 80,
                    overflow: "hidden",
                }}
            >
                <View
                    testID="group"
                    style={{
                        opacity: 0.5,
                        width: 200,
                        height: 200,
                    }}
                >
                    <View
                        style={{
                            width: 200,
                            height: 200,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        </View>
    )
}

function RoundedClipCompositingHarness() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="rounded-clip"
                style={{
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 100,
                    height: 100,
                    borderRadius: 20,
                    overflow: "hidden",
                }}
            >
                <View
                    testID="group"
                    style={{
                        opacity: 0.5,
                        width: 100,
                        height: 100,
                    }}
                >
                    <View
                        style={{
                            width: 100,
                            height: 100,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        </View>
    )
}

function NestedCompositingHarness() {
    // Nested compositing: outer 0.5, inner 0.5 => should be 0.25 visible
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="outer"
                style={{
                    opacity: 0.5,
                    position: "absolute",
                    left: 20,
                    top: 20,
                    width: 100,
                    height: 100,
                }}
            >
                <View
                    testID="inner"
                    style={{
                        opacity: 0.5,
                        width: 100,
                        height: 100,
                    }}
                >
                    <View
                        style={{
                            width: 100,
                            height: 100,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        </View>
    )
}

function ShadowCompositingHarness() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View
                testID="group"
                style={{
                    opacity: 0.5,
                    position: "absolute",
                    left: 40,
                    top: 40,
                    width: 100,
                    height: 100,
                }}
            >
                <View
                    testID="shadowed"
                    style={{
                        width: 100,
                        height: 100,
                        backgroundColor: "#ff0000",
                        boxShadow: {
                            offsetX: 8,
                            offsetY: 8,
                            blurRadius: 12,
                            spreadRadius: 0,
                            color: "#ffffff80",
                        },
                    }}
                />
            </View>
        </View>
    )
}

// Tests

describe("Compositing Layer", () => {
    test("group opacity: overlap region matches non-overlap region", () => {
        mountTestHarness(<GroupOpacityHarness />)
        const nonOverlap = readPixelAt(50, 60)
        const overlap = readPixelAt(110, 60)

        expect(nonOverlap).not.toBe(null)
        expect(overlap).not.toBe(null)

        if (nonOverlap && overlap) {
            // With proper compositing, both regions should be the same color
            // (red at 50% opacity over black background)
            // Allow tolerance for anti-aliasing and rendering differences
            const rDiff = Math.abs(nonOverlap.r - overlap.r)
            const gDiff = Math.abs(nonOverlap.g - overlap.g)
            const bDiff = Math.abs(nonOverlap.b - overlap.b)
            expect(rDiff).toBeLessThan(10)
            expect(gDiff).toBeLessThan(10)
            expect(bDiff).toBeLessThan(10)
        }
    })

    test("group opacity: color is approximately correct", () => {
        // First establish baseline: what does solid red look like?
        mountTestHarness(<SolidRedHarness />)
        const solidPixel = readPixelAt(100, 100)

        // Now test 50% opacity red
        mountTestHarness(<GroupOpacityHarness />)
        const opacityPixel = readPixelAt(50, 60)

        // Also read background (known empty area)
        const bgPixel = readPixelAt(300, 300)

        expect(solidPixel).not.toBe(null)
        expect(opacityPixel).not.toBe(null)
        expect(bgPixel).not.toBe(null)

        if (solidPixel && opacityPixel && bgPixel) {
            // 50% opacity pixel should be between background and solid
            expect(opacityPixel.r).toBeGreaterThan(bgPixel.r)
            expect(opacityPixel.r).toBeLessThan(solidPixel.r)
            // Should be red-dominant
            expect(opacityPixel.r).toBeGreaterThan(opacityPixel.g)
            expect(opacityPixel.r).toBeGreaterThan(opacityPixel.b)
        }
    })

    test("leaf element: no compositing needed, opacity still works", () => {
        // Baseline: solid red
        mountTestHarness(<SolidRedHarness />)
        const solidPixel = readPixelAt(60, 60)

        // 50% opacity leaf
        mountTestHarness(<LeafOpacityHarness />)
        const leafPixel = readPixelAt(60, 60)

        // Background
        const bgPixel = readPixelAt(300, 300)

        expect(solidPixel).not.toBe(null)
        expect(leafPixel).not.toBe(null)
        expect(bgPixel).not.toBe(null)

        if (solidPixel && leafPixel && bgPixel) {
            // Leaf at 50% opacity should be dimmer than solid
            expect(leafPixel.r).toBeLessThan(solidPixel.r)
            // But brighter than background
            expect(leafPixel.r).toBeGreaterThan(bgPixel.r)
        }
    })

    test("zero opacity: children not visible", () => {
        mountTestHarness(<ZeroOpacityHarness />)
        const elementPixel = readPixelAt(60, 60)
        // Read background pixel (area with no content)
        const bgPixel = readPixelAt(300, 300)

        expect(elementPixel).not.toBe(null)
        expect(bgPixel).not.toBe(null)

        if (elementPixel && bgPixel) {
            // Element at opacity 0 should match background exactly
            expect(Math.abs(elementPixel.r - bgPixel.r)).toBeLessThan(5)
            expect(Math.abs(elementPixel.g - bgPixel.g)).toBeLessThan(5)
            expect(Math.abs(elementPixel.b - bgPixel.b)).toBeLessThan(5)
        }
    })

    test("compositing inside overflow:hidden", () => {
        mountTestHarness(<ClipCompositingHarness />)

        // Inside the clip area
        const inside = readPixelAt(50, 50)
        // Outside the clip area (right of clipper at x=100)
        const outside = readPixelAt(150, 50)
        // Background
        const bg = readPixelAt(300, 300)

        expect(inside).not.toBe(null)
        expect(outside).not.toBe(null)
        expect(bg).not.toBe(null)

        if (inside && outside && bg) {
            // Inside should be brighter (has red content)
            expect(inside.r).toBeGreaterThan(bg.r)
            // Outside should match background
            expect(Math.abs(outside.r - bg.r)).toBeLessThan(5)
        }
    })

    test("compositing with rounded corners", () => {
        mountTestHarness(<RoundedClipCompositingHarness />)

        // Center of the rounded rect should show red at 50%
        const center = readPixelAt(70, 70)
        // Background
        const bg = readPixelAt(300, 300)

        expect(center).not.toBe(null)
        expect(bg).not.toBe(null)

        if (center && bg) {
            // Center should have red content
            expect(center.r).toBeGreaterThan(bg.r)
        }
    })

    test("nested compositing: combined opacity", () => {
        // Single-level opacity reference
        mountTestHarness(<LeafOpacityHarness />)
        const singleOpacity = readPixelAt(60, 60)

        // Nested opacity (0.5 * 0.5 = 0.25)
        mountTestHarness(<NestedCompositingHarness />)
        const nestedPixel = readPixelAt(60, 60)

        // Background
        const bg = readPixelAt(300, 300)

        expect(singleOpacity).not.toBe(null)
        expect(nestedPixel).not.toBe(null)
        expect(bg).not.toBe(null)

        if (singleOpacity && nestedPixel && bg) {
            // Nested (0.25 opacity) should be dimmer than single (0.5 opacity)
            expect(nestedPixel.r).toBeLessThan(singleOpacity.r)
            // But still brighter than background
            expect(nestedPixel.r).toBeGreaterThan(bg.r)
        }
    })

    test("shadow inside compositing layer is visible", () => {
        mountTestHarness(<ShadowCompositingHarness />)

        // Read center of element (should be red at 50%)
        const elementCenter = readPixelAt(90, 90)
        // Read shadow area (offset 8,8 with blur 12, slightly beyond element)
        const shadowArea = readPixelAt(148, 148)
        // Read far background
        const bg = readPixelAt(300, 300)

        expect(elementCenter).not.toBe(null)
        expect(shadowArea).not.toBe(null)
        expect(bg).not.toBe(null)

        if (elementCenter && shadowArea && bg) {
            // Element center should have content
            expect(elementCenter.r).toBeGreaterThan(bg.r)
            // Shadow area should have some brightness from the shadow
            const shadowBrightness = shadowArea.r + shadowArea.g + shadowArea.b
            const bgBrightness = bg.r + bg.g + bg.b
            expect(shadowBrightness).toBeGreaterThan(bgBrightness)
        }
    })
})

// The batch flushes share one render encoder per target, and a layer's first
// pass clears it (MetalRenderer AcquireRenderEncoder). Two things that sharing
// could break and nothing above would see.
function EmptyLayerHarness({ opacity }: { opacity: number }) {
    // A group with children (so a layer is pushed at opacity < 1) that draws
    // nothing at all: the layer is only its clear.
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#ff0000" }}>
            <View style={{ opacity, position: "absolute", left: 20, top: 20, width: 200, height: 200 }}>
                <View style={{ width: 80, height: 80 }} />
                <View style={{ width: 80, height: 80 }} />
            </View>
        </View>
    )
}

function ClipThenUnclippedHarness() {
    // A clipped rounded (SDF) child, then a plain (regular-batch) sibling
    // drawn OUTSIDE that clip: the second flush must not inherit the first
    // flush's scissor.
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <View style={{ position: "absolute", left: 20, top: 20, width: 60, height: 60, overflow: "hidden" }}>
                <View style={{ width: 120, height: 120, borderRadius: 10, backgroundColor: "#0000ff" }} />
            </View>
            <View style={{ position: "absolute", left: 200, top: 200, width: 60, height: 60, backgroundColor: "#00ff00" }} />
        </View>
    )
}

describe("Render passes sharing an encoder", () => {
    test("an empty compositing layer clears to transparent: the background shows unchanged", () => {
        const draws = () => magerie.getRenderStats().drawCallsTextured
        mountTestHarness(<EmptyLayerHarness opacity={1} />)
        readPixelAt(0, 0)
        const texturedWithout = draws()
        mountTestHarness(<EmptyLayerHarness opacity={0.5} />)
        const inside = readPixelAt(100, 100)
        const texturedWith = draws()
        // Liveness: the layer was pushed and composited back (a textured quad).
        expect(texturedWith).toBeGreaterThan(texturedWithout)
        expect(inside).not.toBe(null)
        if (inside) {
            expect(inside.r).toBe(255)
            expect(inside.g).toBe(0)
            expect(inside.b).toBe(0)
        }
    })

    test("a clipped flush's scissor does not clip the next flush", () => {
        mountTestHarness(<ClipThenUnclippedHarness />)
        const clipped = readPixelAt(50, 50)
        const outsideClip = readPixelAt(90, 90)
        const sibling = readPixelAt(230, 230)
        expect(clipped).not.toBe(null)
        expect(outsideClip).not.toBe(null)
        expect(sibling).not.toBe(null)
        if (clipped && outsideClip && sibling) {
            // Liveness: the clip happened (blue inside, black past its edge).
            expect(clipped.b).toBeGreaterThan(200)
            expect(outsideClip.b).toBeLessThan(10)
            // The unclipped sibling drew.
            expect(sibling.g).toBeGreaterThan(200)
            expect(sibling.r).toBeLessThan(10)
        }
    })
})
