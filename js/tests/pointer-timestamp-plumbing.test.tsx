// P1c foundation — pointer-event timestamp + pointerType plumbing.
//
// Verifies the native -> binding -> JS surface for the device-aware input
// foundation: an injected pointer event carrying a per-sample `timestamp`
// arrives on the JS PointerEvent, and `pointerType` is exposed (mouse by
// default, pen when stylus tilt is present). The timestamp is what the brush
// smoothing / velocity estimator + deterministic replay consume as a precise
// per-sample dt (threaded native PointerEvent.timestamp -> ElementBindings ->
// styles PointerEvent -> useNodeGraphPointerHandlers -> continueStroke ->
// StrokeCoordinator.strokeTo(time)). Mirrors pointer-tilt-plumbing.test.tsx.
//
// The timestamp BEHAVIOR (real dt -> smoothing / velocity / replay) is covered
// by the StrokeCoordinator unit tests, which already drive an explicit time.

import React from "react"
import { describe, test, expect, mountTestHarness, pointerSequence } from "./framework"
import { View } from "magerie-react"

describe("pointer timestamp + pointerType plumbing (P1c)", () => {
    function mountProbe(): { last: Record<string, number | string | undefined> } {
        const last: Record<string, number | string | undefined> = {}
        const record = (e: any) => {
            last.timestamp = e.timestamp
            last.pointerType = e.pointerType
        }
        function Probe() {
            return (
                <View
                    testID="ts-probe"
                    style={{ width: 300, height: 300, backgroundColor: "#222" }}
                    onPointerDown={record}
                />
            )
        }
        mountTestHarness(<Probe />)
        return { last }
    }

    function probeCenter(): { cx: number; cy: number } {
        const rect = magerie.findElementByTestId("ts-probe")!.getScreenRect()
        return { cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 }
    }

    test("injected timestamp reaches the JS PointerEvent", () => {
        const { last } = mountProbe()
        const { cx, cy } = probeCenter()
        // A monotonic seconds value (deltas are what matter); 12.5 is exact.
        pointerSequence([{ type: "down", x: cx, y: cy, timestamp: 12.5 }])
        expect(Math.abs((last.timestamp as number) - 12.5)).toBeLessThan(1e-6)
    })

    test("a plain event has timestamp 0 (downstream falls back to the wall clock)", () => {
        const { last } = mountProbe()
        const { cx, cy } = probeCenter()
        pointerSequence([{ type: "down", x: cx, y: cy }])
        // 0 signals "platform did not stamp it"; beginStroke/continueStroke map
        // it to `undefined` so StrokeCoordinator uses Date.now() (within-stroke
        // consistent). The macOS NSEvent path always supplies a real value.
        expect(last.timestamp).toBe(0)
    })

    test("pointerType is mouse by default and pen when stylus tilt is present", () => {
        const { last } = mountProbe()
        const { cx, cy } = probeCenter()
        pointerSequence([{ type: "down", x: cx, y: cy }])
        expect(last.pointerType).toBe("mouse")

        // injectPointerEvent marks the event as a pen when tilt is supplied,
        // matching the NSEvent tablet path; pointerType reaches the JS event.
        pointerSequence([{ type: "down", x: cx, y: cy, tiltX: 0.4 }])
        expect(last.pointerType).toBe("pen")
    })
})
