// PEN Phase 1 — pointer-event tilt plumbing.
//
// Verifies the native → binding → JS surface for stylus tilt: an injected
// pointer event carrying pressure / tilt arrives on the JS PointerEvent with
// those fields populated (and a plain mouse event leaves them at the inert
// defaults). This exercises the injectPointerEvent extension + the
// ElementBindingsHelpers tilt exposure that the real NSEvent tablet path feeds.
//
// The tilt BEHAVIOR (altitude→size, azimuth→rotation) is covered by the
// StrokeCoordinator unit tests in brush-tilt-pressure-curve.test.tsx; real pen
// feel is verified manually on the tablet.

import React from "react"
import { describe, test, expect, mountTestHarness, pointerSequence } from "./framework"
import { View } from "magerie-react"

describe("pointer tilt plumbing", () => {
    function mountProbe(): { last: Record<string, number | string | undefined> } {
        const last: Record<string, number | string | undefined> = {}
        const record = (e: any) => {
            last.type = "down"
            last.tiltX = e.tiltX
            last.tiltY = e.tiltY
            last.pressure = e.pressure
            last.twist = e.twist
            last.pointerType = e.pointerType
        }
        function Probe() {
            return (
                <View
                    testID="tilt-probe"
                    style={{ width: 300, height: 300, backgroundColor: "#222" }}
                    onPointerDown={record}
                />
            )
        }
        mountTestHarness(<Probe />)
        return { last }
    }

    function probeCenter(): { cx: number; cy: number } {
        const rect = magerie.findElementByTestId("tilt-probe")!.getScreenRect()
        return { cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 }
    }

    test("injected tilt + pressure + twist reach the JS PointerEvent", () => {
        const { last } = mountProbe()
        const { cx, cy } = probeCenter()
        // 0.5 and -0.25 are exact in float32; pressure/twist tolerate the cast.
        pointerSequence([{ type: "down", x: cx, y: cy, tiltX: 0.5, tiltY: -0.25, pressure: 0.8, twist: 30 }])

        expect(last.type).toBe("down")
        expect(Math.abs((last.tiltX as number) - 0.5)).toBeLessThan(1e-6)
        expect(Math.abs((last.tiltY as number) - (-0.25))).toBeLessThan(1e-6)
        expect(Math.abs((last.pressure as number) - 0.8)).toBeLessThan(1e-5)
        expect(Math.abs((last.twist as number) - 30)).toBeLessThan(1e-4)
    })

    test("a plain mouse event leaves tilt at 0 and pressure at a mouse's 1.0 (#861)", () => {
        const { last } = mountProbe()
        const { cx, cy } = probeCenter()
        pointerSequence([{ type: "down", x: cx, y: cy }])

        expect(last.tiltX).toBe(0)
        expect(last.tiltY).toBe(0)
        expect(Math.abs((last.pressure as number) - 1)).toBeLessThan(1e-6)
    })

    test("pointerType classifies the source: tilt-carrying injection = pen, plain = mouse", () => {
        // #395 P1c: pointerType is the device-class signal the stroke pipeline
        // consumes (StrokeCoordinator.deviceClass). The injection path marks an
        // event as Pen when it carries tilt, matching the native tablet path.
        const { last } = mountProbe()
        const { cx, cy } = probeCenter()
        pointerSequence([{ type: "down", x: cx, y: cy, tiltX: 0.3, pressure: 0.7 }])
        expect(last.pointerType).toBe("pen")

        pointerSequence([{ type: "down", x: cx, y: cy }])
        expect(last.pointerType).toBe("mouse")
    })
})
