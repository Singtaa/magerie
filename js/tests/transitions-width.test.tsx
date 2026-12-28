// Width / Height Transition Tests
//
// Verifies that the native AnimatableProperty enum extension (added 2026-05)
// for Width/Height drives smooth layout animations rather than snapping.
// The harness toggles a wrapper between width 0 and 100 with a 200ms timing
// transition, then samples getRect() across the animation window.

import { useState, useCallback } from "react"
import { View, Pressable, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    getRect,
    mountTestHarness,
} from "./framework"

function WidthTransitionHarness({ duration = 200 }: { duration?: number }) {
    const [wide, setWide] = useState(false)
    const toggle = useCallback(() => setWide(w => !w), [])

    return (
        <View testID="harness-root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 8 }}>
            <View
                testID="width-target"
                style={{
                    width: wide ? 100 : 0,
                    height: 30,
                    overflow: "hidden",
                    backgroundColor: "#22c55e",
                    transition: `width ${duration}ms ease-out`,
                }}
            />
            <View
                testID="height-target"
                style={{
                    width: 50,
                    height: wide ? 80 : 0,
                    overflow: "hidden",
                    backgroundColor: "#3b82f6",
                    transition: `height ${duration}ms ease-out`,
                }}
            />
            {/* Control with no transition — should snap */}
            <View
                testID="snap-target"
                style={{
                    width: wide ? 100 : 0,
                    height: 30,
                    backgroundColor: "#e94560",
                }}
            />
            {/* Initial mount with explicit width (no prior value) — should
                snap to its initial size, no animation. */}
            <View
                testID="first-mount-target"
                style={{
                    width: 50,
                    height: 20,
                    backgroundColor: "#8b5cf6",
                    transition: "width 200ms ease-out",
                }}
            />
            <Pressable testID="toggle-btn" onPress={toggle}
                style={{ marginTop: 8, padding: 8, backgroundColor: "#555" }}>
                <Text style={{ color: "#fff" }}>Toggle</Text>
            </Pressable>
            <Text testID="state" style={{ color: "#fff" }}>{wide ? "wide" : "narrow"}</Text>
        </View>
    )
}

describe("Width transition — interpolates", () => {
    beforeEach(() => {
        mountTestHarness(<WidthTransitionHarness duration={200} />)
        advanceFrames(2)
    })

    test("starts at 0 width when collapsed", () => {
        expect(getRect("width-target").width).toBe(0)
    })

    test("toggling triggers a width animation (native flag flips)", () => {
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        advanceFrames(1)
        expect(magerie.hasActiveAnimations()).toBe(true)
    })

    test("width is between 0 and 100 mid-animation", () => {
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        // Advance ~half the duration; with ease-out the value should already
        // be well past 50% of the final width.
        magerie.advanceTime(100)
        magerie.flushLayout()
        const w = getRect("width-target").width
        expect(w > 0 && w < 100).toBe(true)
    })

    test("width settles at 100 after the animation completes", () => {
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        // Run past the 200ms duration with a safety margin.
        magerie.advanceTime(300)
        magerie.flushLayout()
        expect(getRect("width-target").width).toBe(100)
    })

    test("animates back to 0 on second toggle", () => {
        // Expand fully
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        magerie.advanceTime(300)
        magerie.flushLayout()
        expect(getRect("width-target").width).toBe(100)

        // Collapse — verify mid-flight then final
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        magerie.advanceTime(100)
        magerie.flushLayout()
        const mid = getRect("width-target").width
        expect(mid > 0 && mid < 100).toBe(true)

        magerie.advanceTime(300)
        magerie.flushLayout()
        expect(getRect("width-target").width).toBe(0)
    })
})

describe("Height transition — interpolates", () => {
    beforeEach(() => {
        mountTestHarness(<WidthTransitionHarness duration={200} />)
        advanceFrames(2)
    })

    test("height is between 0 and 80 mid-animation", () => {
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        magerie.advanceTime(100)
        magerie.flushLayout()
        const h = getRect("height-target").height
        expect(h > 0 && h < 80).toBe(true)
    })

    test("height settles at 80 after the animation completes", () => {
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        magerie.advanceTime(300)
        magerie.flushLayout()
        expect(getRect("height-target").height).toBe(80)
    })
})

describe("Width — no transition snaps immediately", () => {
    test("element without transition jumps to its new width in one frame", () => {
        mountTestHarness(<WidthTransitionHarness duration={200} />)
        advanceFrames(2)
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        // One frame after the toggle, no transition means the snap-target is
        // already at its final width — no need to advance animation time.
        advanceFrames(1)
        expect(getRect("snap-target").width).toBe(100)
    })
})

describe("Width — initial mount does not animate", () => {
    test("first-mount-target lands at its initial 50px width immediately", () => {
        mountTestHarness(<WidthTransitionHarness />)
        advanceFrames(2)
        // No prior value → animateOrSet's `oldValue !== undefined` guard
        // skips animation, snapping to the initial size.
        expect(getRect("first-mount-target").width).toBe(50)
    })
})
