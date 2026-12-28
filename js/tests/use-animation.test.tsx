// useAnimation Tests
// Tests the declarative useAnimation hook for state-driven animations

import { useState, useEffect, useRef } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    useAnimation,
    useSpringAnimation,
    useTimingAnimation,
    useAnimatedStyle,
    useSharedValue,
    interpolate,
    interpolateColor,
} from "magerie-react"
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

// Test Harness Component

interface AnimationState {
    isActive: boolean
    springActive: boolean
    timingActive: boolean
    interpolateValue: number
}

function UseAnimationTestHarness() {
    const [state, setState] = useState<AnimationState>({
        isActive: false,
        springActive: false,
        timingActive: false,
        interpolateValue: 0,
    })

    // useAnimation - declarative animation
    const animStyle = useAnimation(
        {
            opacity: state.isActive ? 1 : 0.6,
            scale: state.isActive ? 1.15 : 1,
        },
        { type: "spring", stiffness: 300, damping: 15 }
    )

    // useSpringAnimation - spring-only shorthand
    const springStyle = useSpringAnimation(
        {
            scale: state.springActive ? 1.2 : 1,
        },
        { stiffness: 400, damping: 20 }
    )

    // useTimingAnimation - timing-only shorthand
    const timingStyle = useTimingAnimation(
        {
            opacity: state.timingActive ? 1 : 0.5,
        },
        { duration: 200, easing: "easeOut" }
    )

    // useSharedValue + useAnimatedStyle for interpolation
    const progress = useSharedValue(0)
    const interpolatedStyle = useAnimatedStyle(
        () => ({
            opacity: interpolate(progress.value as number, [0, 1], [0.3, 1]),
            scale: interpolate(progress.value as number, [0, 0.5, 1], [1, 1.2, 1]),
        }),
        { dependencies: [progress] }
    )

    const toggleActive = () => {
        setState(s => ({ ...s, isActive: !s.isActive }))
    }

    const toggleSpring = () => {
        setState(s => ({ ...s, springActive: !s.springActive }))
    }

    const toggleTiming = () => {
        setState(s => ({ ...s, timingActive: !s.timingActive }))
    }

    const setInterpolateValue = (value: number) => {
        setState(s => ({ ...s, interpolateValue: value }))
        progress.value = value
    }

    // Expose for test access
    useEffect(() => {
        ;(globalThis as Record<string, unknown>).toggleActive = toggleActive
        ;(globalThis as Record<string, unknown>).toggleSpring = toggleSpring
        ;(globalThis as Record<string, unknown>).toggleTiming = toggleTiming
        ;(globalThis as Record<string, unknown>).setInterpolateValue = setInterpolateValue
        ;(globalThis as Record<string, unknown>).progress = progress
    }, [])

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* useAnimation box */}
            <View
                testID="use-animation-box"
                style={[
                    {
                        width: 80,
                        height: 60,
                        backgroundColor: "#e94560",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                    },
                    animStyle,
                ]}
            >
                <Text style={{ color: "#fff", fontSize: 10 }}>useAnim</Text>
            </View>

            {/* useSpringAnimation box */}
            <View
                testID="spring-animation-box"
                style={[
                    {
                        width: 80,
                        height: 60,
                        backgroundColor: "#22c55e",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                    },
                    springStyle,
                ]}
            >
                <Text style={{ color: "#fff", fontSize: 10 }}>Spring</Text>
            </View>

            {/* useTimingAnimation box */}
            <View
                testID="timing-animation-box"
                style={[
                    {
                        width: 80,
                        height: 60,
                        backgroundColor: "#3b82f6",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                    },
                    timingStyle,
                ]}
            >
                <Text style={{ color: "#fff", fontSize: 10 }}>Timing</Text>
            </View>

            {/* useAnimatedStyle + interpolation box */}
            <View
                testID="interpolate-box"
                style={[
                    {
                        width: 80,
                        height: 60,
                        backgroundColor: "#8b5cf6",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                    },
                    interpolatedStyle,
                ]}
            >
                <Text style={{ color: "#fff", fontSize: 10 }}>Interp</Text>
            </View>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="is-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.isActive ? "true" : "false"}
                </Text>
                <Text testID="spring-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.springActive ? "true" : "false"}
                </Text>
                <Text testID="timing-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.timingActive ? "true" : "false"}
                </Text>
                <Text testID="interpolate-value" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.interpolateValue.toString()}
                </Text>
            </View>

            {/* Toggle buttons - using Pressable to ensure state updates work */}
            <Pressable
                testID="active-btn"
                onPress={toggleActive}
                style={{ padding: 10, backgroundColor: "#e94560", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Active</Text>
            </Pressable>
            <Pressable
                testID="spring-btn"
                onPress={toggleSpring}
                style={{ padding: 10, backgroundColor: "#22c55e", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Spring</Text>
            </Pressable>
            <Pressable
                testID="timing-btn"
                onPress={toggleTiming}
                style={{ padding: 10, backgroundColor: "#3b82f6", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Timing</Text>
            </Pressable>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<UseAnimationTestHarness />)
    advanceFrames(2)
}

// Tests

describe("useAnimation - Animation Triggering", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("useAnimation triggers animation on state change", () => {
        magerie.injectClickOnElement("active-btn")
        magerie.flushLayout()
        advanceFrames(1)

        // Animation should be active
        const animating = magerie.hasActiveAnimations()
        expect(animating).toBe(true)
    })

    test("useSpringAnimation triggers animation on state change", () => {
        magerie.injectClickOnElement("spring-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const animating = magerie.hasActiveAnimations()
        expect(animating).toBe(true)
    })

    test("useTimingAnimation triggers animation on state change", () => {
        magerie.injectClickOnElement("timing-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const animating = magerie.hasActiveAnimations()
        expect(animating).toBe(true)
    })
})

describe("Interpolation - interpolate function", () => {
    test("interpolate with two points", () => {
        // 0 -> 0, 100 -> 1
        const result = interpolate(50, [0, 100], [0, 1])
        expect(result).toBe(0.5)
    })

    test("interpolate with three points", () => {
        // 0 -> 1, 50 -> 1.5, 100 -> 1
        const atStart = interpolate(0, [0, 50, 100], [1, 1.5, 1])
        expect(atStart).toBe(1)

        const atMid = interpolate(50, [0, 50, 100], [1, 1.5, 1])
        expect(atMid).toBe(1.5)

        const atEnd = interpolate(100, [0, 50, 100], [1, 1.5, 1])
        expect(atEnd).toBe(1)
    })

    test("interpolate extends by default", () => {
        // Default behavior is "extend" (extrapolation)
        // Value below input range extrapolates
        const below = interpolate(-50, [0, 100], [0, 1])
        expect(below).toBe(-0.5)  // extrapolated: -50/100 = -0.5

        // Value above input range extrapolates
        const above = interpolate(150, [0, 100], [0, 1])
        expect(above).toBe(1.5)  // extrapolated: 150/100 = 1.5
    })

    test("interpolate clamps when specified", () => {
        // Value below input range - clamped
        const below = interpolate(-50, [0, 100], [0, 1], "clamp")
        expect(below).toBe(0)

        // Value above input range - clamped
        const above = interpolate(150, [0, 100], [0, 1], "clamp")
        expect(above).toBe(1)
    })
})

describe("Interpolation - interpolateColor function", () => {
    test("interpolateColor at midpoint blends colors", () => {
        const color = interpolateColor(0.5, [0, 1], ["#ff0000", "#0000ff"])
        // At midpoint, red and blue channels should each be approximately half
        expect(color.startsWith("#")).toBe(true)
        const r = parseInt(color.slice(1, 3), 16)
        const b = parseInt(color.slice(5, 7), 16)
        expect(r).toBeGreaterThan(100)
        expect(r).toBeLessThan(160)
        expect(b).toBeGreaterThan(100)
        expect(b).toBeLessThan(160)
    })

    test("interpolateColor at start returns first color", () => {
        const color = interpolateColor(0, [0, 1], ["#ff0000", "#0000ff"])
        // Should be close to red
        expect(color.toLowerCase()).toBe("#ff0000")
    })

    test("interpolateColor at end returns second color", () => {
        const color = interpolateColor(1, [0, 1], ["#ff0000", "#0000ff"])
        // Should be close to blue
        expect(color.toLowerCase()).toBe("#0000ff")
    })
})

