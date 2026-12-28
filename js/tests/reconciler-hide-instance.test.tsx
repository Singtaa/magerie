// Reconciler hide/unhide (React Offscreen / Suspense) — #376
//
// Regression for the correctness landmine where hideInstance / unhideInstance
// were no-ops: a Suspense/Offscreen subtree stayed painted (and kept taking
// layout space) instead of being hidden. The fix adds a native `setHidden`
// (render-skip + Yoga display:none) wired through the four host-config hooks.
//
// Two layers of coverage:
//   1. Native mechanism — setHidden removes an element from the paint walk.
//   2. Real React Suspense — committed content is hidden (not painted) while a
//      child suspends, then reappears on resolve. This is the actual landmine
//      and exercises the hideInstance/unhideInstance wiring end to end.

import React, { Suspense } from "react"
import { render, View } from "magerie-react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    flushAll,
    getTestRoot,
    assertPixelColor,
} from "./framework"

const BG = { r: 16, g: 24, b: 32 }       // #101820 parent background
const FG = { r: 34, g: 204, b: 85 }      // #22cc55 content
const FB = { r: 204, g: 34, b: 34 }      // #cc2222 fallback

function centerOf(testId: string): { x: number; y: number } {
    const el = magerie.findElementByTestId(testId)
    if (!el) throw new Error(`element not found: ${testId}`)
    const r = el.getScreenRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
}

describe("Reconciler hide/unhide (#376)", () => {
    test("native setHidden removes the element from the paint walk", () => {
        mountTestHarness(
            <View style={{ position: "absolute", left: 40, top: 40, width: 300, height: 300, backgroundColor: "#101820" }}>
                <View testID="native-box" style={{ position: "absolute", left: 60, top: 60, width: 80, height: 80, backgroundColor: "#22cc55" }} />
            </View>
        )

        const c = centerOf("native-box")
        // Visible to start.
        assertPixelColor(c.x, c.y, FG)

        const el = magerie.findElementByTestId("native-box")!
        el.setHidden(true)
        expect(el.isHidden()).toBe(true)
        // No longer painted — the parent background shows through.
        assertPixelColor(c.x, c.y, BG)

        el.setHidden(false)
        expect(el.isHidden()).toBe(false)
        assertPixelColor(c.x, c.y, FG)
    })

    test("Suspense fallback hides committed content (hideInstance was a no-op)", () => {
        // A child that suspends when `suspend` is true. The thenable never
        // resolves; retries are driven by re-rendering with suspend=false.
        const pending = new Promise<void>(() => { })
        function Suspender({ suspend }: { suspend: boolean }) {
            if (suspend) throw pending
            return (
                <View testID="suspense-content" style={{ position: "absolute", left: 60, top: 60, width: 80, height: 80, backgroundColor: "#22cc55" }} />
            )
        }
        function Harness({ suspend }: { suspend: boolean }) {
            return (
                <View style={{ position: "absolute", left: 40, top: 40, width: 300, height: 300, backgroundColor: "#101820" }}>
                    <Suspense fallback={<View testID="suspense-fallback" style={{ position: "absolute", left: 0, top: 0, width: 20, height: 20, backgroundColor: "#cc2222" }} />}>
                        <Suspender suspend={suspend} />
                    </Suspense>
                </View>
            )
        }

        const root = getTestRoot()
        if (!root) throw new Error("no test root")

        // 1. Committed + visible.
        mountTestHarness(<Harness suspend={false} />)
        const c = centerOf("suspense-content")
        assertPixelColor(c.x, c.y, FG)

        // 2. Suspend: React keeps the content mounted but must hide it and show
        //    the fallback. Pre-fix this stayed painted (the bug).
        render(<Harness suspend={true} />, root)
        flushAll()
        expect(magerie.findElementByTestId("suspense-fallback") !== undefined).toBe(true)
        const hidden = magerie.findElementByTestId("suspense-content")
        expect(hidden !== undefined).toBe(true)          // still mounted...
        expect(hidden!.isHidden()).toBe(true)            // ...but hidden
        const hr = hidden!.getScreenRect()
        expect(hr.width).toBe(0)                          // display:none — out of layout
        expect(hr.height).toBe(0)
        assertPixelColor(c.x, c.y, BG)                   // not painted; bg shows through

        // 3. Resolve: content reappears, fallback gone.
        render(<Harness suspend={false} />, root)
        flushAll()
        expect(magerie.findElementByTestId("suspense-fallback") === undefined).toBe(true)
        const shown = magerie.findElementByTestId("suspense-content")!
        expect(shown.isHidden()).toBe(false)
        assertPixelColor(c.x, c.y, FG)
    })
})
