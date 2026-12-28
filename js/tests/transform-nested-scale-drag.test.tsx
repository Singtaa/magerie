// Nested sharedTransform composition — a dragged node inside a zoomed board.
//
// Reproduces the Windows-only "node moves a different amount than the cursor
// after zoom" bug. The node graph drives board zoom with a `scale`
// sharedTransform on the world container and the live drag offset with a
// translate-only `sharedTransform` on the dragged node (see NodeGraph.tsx).
// For the node to track the cursor 1:1, the child's translate must inherit the
// parent's scale during compositing: screen movement = offset * scale.
//
// D2DRenderer composed the child transform in the wrong order for D2D's
// row-vector matrices (current * child applies the child OUTERMOST, in screen
// space), so the translate did not pick up the ancestor scale: a node moved
// `offset` px instead of `offset * scale` px — a zoom-proportional drift.
// Metal composes child-innermost, so this always passed on Mac and the
// regression only showed on Windows.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness } from "./framework"

const W = 800
const H = 600

// Identity self-transform + top-left origin so the world container's
// sharedTransform scale anchors at (0, 0): screen = scale * world.
// Mirrors NodeGraph.tsx's world container.
const WORLD_STYLE_BASE = {
    position: "absolute" as const,
    left: 0, top: 0, width: W, height: H,
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

function isRed(px: { r: number; g: number; b: number } | null | undefined): boolean {
    return !!px && px.r > 150 && px.g < 100 && px.b < 100
}

describe("Nested sharedTransform - dragged node under board zoom", () => {
    let scId: number
    let offId: number

    beforeEach(() => {
        magerie.setWindowSize(W, H)
        scId = magerie.createSharedValue(2)   // board zoomed 2x
        offId = magerie.createSharedValue(0)  // drag offset, world units
    })

    afterEach(() => {
        magerie.destroySharedValue(scId)
        magerie.destroySharedValue(offId)
    })

    test("drag offset scales with board zoom (screen move = offset * scale)", () => {
        mountTestHarness(
            <View style={{ width: W, height: H, backgroundColor: "#000000" }}>
                {/* World container: zoomed 2x, top-left origin (no pan). */}
                <View sharedTransform={{ scale: scId }} style={WORLD_STYLE_BASE}>
                    {/* Dragged node: translate-only sharedTransform, like dragSharedTransform. */}
                    <View
                        testID="node"
                        sharedTransform={{ translateX: offId }}
                        style={{
                            position: "absolute",
                            left: 100, top: 100, width: 40, height: 40,
                            backgroundColor: "#ff0000",
                        }}
                    />
                </View>
            </View>
        )

        // Apply a 50-world-unit drag offset. At scale 2 the node's left edge
        // must move from screen x=200 (world 100 * 2) to x=300 (world 150 * 2)
        // — a 100px screen move, NOT 50px. Correctly-composed span: 300..380.
        // Buggy unscaled-translate span: 250..330.
        magerie.setSharedValue(offId, 50)
        magerie.forceRender()

        // y=240 is inside the node's screen span (top 100*2=200 .. 280).
        // x=360 is inside the correct node (300..380) but outside the buggy
        // unscaled node (250..330): red only when the translate scaled.
        expect(isRed(magerie.readPixel(360, 240))).toBe(true)
        // x=270 is inside the buggy node but outside the correct one: must be
        // background once the translate properly inherits the parent scale.
        expect(isRed(magerie.readPixel(270, 240))).toBe(false)
    })
})
