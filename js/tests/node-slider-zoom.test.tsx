// Node slider under board zoom — the handle must track the fill bar and the
// cursor when the world container carries a sharedTransform scale (board
// zoom != 1).
//
// Regression (user report 2026-07-08): at zoom != 1 the percentage-based fill
// bar followed the cursor but the pill handle strayed. The handle's
// layout-space `left` was computed from getScreenRect().width, which includes
// the board zoom, so the handle position scaled twice. Also pins the value
// mapping: the handle inset subtracted from screen coordinates must be scaled
// by the zoom, or the value under the cursor drifts near the track ends
// (the right edge read 98 instead of 100 at 2x).

import React, { useState } from "react"
import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
    getElement,
    pointerSequence,
} from "./framework"
import { ThemeProvider } from "../src/theme"
import { SLIDER_HANDLE_WIDTH } from "../src/components"
import { NumberControl } from "../src/node-graph/controls"

const W = 800
const H = 600
const SLIDER_W = 200 // world units
const ZOOM = 2

// Identity self-transform + top-left origin so the world container's
// sharedTransform scale anchors at (0, 0): screen = scale * world.
// Mirrors NodeGraph.tsx's world container (same setup as
// transform-nested-scale-drag.test.tsx).
const WORLD_STYLE_BASE = {
    position: "absolute" as const,
    left: 0, top: 0, width: W, height: H,
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

function ZoomedSlider({ onFinal }: { onFinal: (v: number) => void }) {
    const [value, setValue] = useState(0)
    return (
        <View testID="slider-wrap" style={{ position: "absolute", left: 50, top: 50, width: SLIDER_W }}>
            <NumberControl
                label="Value"
                value={value}
                min={0}
                max={100}
                step={1}
                dragMode="absolute"
                trackTestID="track"
                valueTestID="val"
                onChange={(v, phase) => {
                    setValue(v)
                    if (phase !== "live") onFinal(v)
                }}
            />
        </View>
    )
}

describe("Node slider under board zoom", () => {
    let scId: number

    beforeEach(() => {
        magerie.setWindowSize(W, H)
        scId = magerie.createSharedValue(ZOOM)
    })

    afterEach(() => {
        magerie.destroySharedValue(scId)
    })

    function mountZoomed(onFinal: (v: number) => void) {
        mountTestHarness(
            <ThemeProvider>
                <View style={{ width: W, height: H }}>
                    <View sharedTransform={{ scale: scId }} style={WORLD_STYLE_BASE}>
                        <ZoomedSlider onFinal={onFinal} />
                    </View>
                </View>
            </ThemeProvider>
        )
    }

    test("handle sits under the cursor after a mid-track drag at 2x zoom", () => {
        let final = -1
        mountZoomed(v => { final = v })

        const rect = getElement("track").getScreenRect()
        // Sanity: the screen rect reflects the 2x zoom.
        expect(rect.width).toBeCloseTo(SLIDER_W * ZOOM, 0)

        const midX = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2
        // A drag that ends mid-track.
        pointerSequence([
            { type: "down", x: midX - 20, y },
            { type: "move", x: midX, y },
            { type: "up", x: midX, y },
        ])

        // Mid-track is exactly fraction 0.5 regardless of inset handling.
        expect(final).toBe(50)

        // The handle must sit centered under the cursor — the same spot the
        // percentage-based fill bar ends. The buggy screen-width-in-layout-
        // space math put it ~200px to the right at 2x.
        const handle = getElement("track-handle").getScreenRect()
        expect(Math.abs(handle.x + handle.width / 2 - midX)).toBeLessThan(6)
    })

    test("value mapping scales the handle inset: right end reads max at 2x zoom", () => {
        let final = -1
        mountZoomed(v => { final = v })

        const rect = getElement("track").getScreenRect()
        const y = rect.y + rect.height / 2
        // Screen position of the handle center at fraction 1: half a handle
        // width, scaled by the zoom, in from the right edge.
        const endX = rect.x + rect.width - (SLIDER_HANDLE_WIDTH / 2) * ZOOM
        pointerSequence([
            { type: "down", x: endX - 20, y },
            { type: "move", x: endX, y },
            { type: "up", x: endX, y },
        ])

        // Unscaled-inset math reads 98 here.
        expect(final).toBe(100)
    })
})
