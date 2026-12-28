// Transitions Tests
// Tests CSS-like transition property for automatic animations

import { useState, useEffect } from "react"
import { View, Text, Pressable } from "magerie-react"
// Note: Using Pressable for buttons to ensure click events trigger React state updates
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

interface TransitionState {
    isActive: boolean
    clickCount: number
    timingTransitionActive: boolean
    springTransitionActive: boolean
    multiPropertyActive: boolean
}

function TransitionTestHarness() {
    const [state, setState] = useState<TransitionState>({
        isActive: false,
        clickCount: 0,
        timingTransitionActive: false,
        springTransitionActive: false,
        multiPropertyActive: false,
    })

    const toggleActive = () => {
        setState(s => ({
            ...s,
            isActive: !s.isActive,
            clickCount: s.clickCount + 1,
        }))
    }

    const toggleTiming = () => {
        setState(s => ({ ...s, timingTransitionActive: !s.timingTransitionActive }))
    }

    const toggleSpring = () => {
        setState(s => ({ ...s, springTransitionActive: !s.springTransitionActive }))
    }

    const toggleMulti = () => {
        setState(s => ({ ...s, multiPropertyActive: !s.multiPropertyActive }))
    }

    return (
        <View testID="transitions-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 10, gap: 8 }}>
            {/* No transition - immediate change */}
            <View
                testID="no-transition"
                style={{
                    width: 80,
                    height: 30,
                    backgroundColor: state.isActive ? "#22c55e" : "#e94560",
                    borderRadius: 4,
                }}
            />

            {/* Timing transition - string format */}
            <View
                testID="timing-string"
                style={{
                    width: 80,
                    height: 30,
                    backgroundColor: state.timingTransitionActive ? "#3b82f6" : "#e94560",
                    borderRadius: 4,
                    transition: "all 200ms ease-out",
                }}
            />

            {/* Timing transition - number format (duration only) */}
            <View
                testID="timing-number"
                style={{
                    width: 80,
                    height: 30,
                    backgroundColor: state.timingTransitionActive ? "#8b5cf6" : "#e94560",
                    borderRadius: 4,
                    transition: 300,
                }}
            />

            {/* Spring transition */}
            <View
                testID="spring-transition"
                style={{
                    width: 80,
                    height: 30,
                    backgroundColor: state.springTransitionActive ? "#f97316" : "#e94560",
                    borderRadius: 4,
                    transform: [{ scale: state.springTransitionActive ? 1.2 : 1 }],
                    transition: "spring",
                }}
            />

            {/* Object format transition - different per property */}
            <View
                testID="object-transition"
                style={{
                    width: 80,
                    height: 30,
                    backgroundColor: state.multiPropertyActive ? "#06b6d4" : "#e94560",
                    opacity: state.multiPropertyActive ? 1 : 0.6,
                    borderRadius: 4,
                    transition: {
                        backgroundColor: { duration: 400, easing: "easeInOut" },
                        opacity: 200,
                    },
                }}
            />

            {/* Transform transition */}
            <View
                testID="transform-transition"
                style={{
                    width: 80,
                    height: 30,
                    backgroundColor: "#ec4899",
                    borderRadius: 4,
                    transform: [
                        { translateX: state.isActive ? 50 : 0 },
                        { scale: state.isActive ? 1.1 : 1 },
                    ],
                    transition: { transform: "spring" },
                }}
            />

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="is-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.isActive ? "true" : "false"}
                </Text>
                <Text testID="click-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.clickCount.toString()}
                </Text>
                <Text testID="timing-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.timingTransitionActive ? "true" : "false"}
                </Text>
                <Text testID="spring-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.springTransitionActive ? "true" : "false"}
                </Text>
                <Text testID="multi-active" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.multiPropertyActive ? "true" : "false"}
                </Text>
            </View>

            {/* Toggle buttons - using Pressable to ensure state updates work */}
            <Pressable
                testID="toggle-btn"
                onPress={toggleActive}
                style={{ padding: 10, backgroundColor: "#22c55e", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Toggle</Text>
            </Pressable>
            <Pressable
                testID="timing-btn"
                onPress={toggleTiming}
                style={{ padding: 10, backgroundColor: "#3b82f6", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Timing</Text>
            </Pressable>
            <Pressable
                testID="spring-btn"
                onPress={toggleSpring}
                style={{ padding: 10, backgroundColor: "#f97316", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Spring</Text>
            </Pressable>
            <Pressable
                testID="multi-btn"
                onPress={toggleMulti}
                style={{ padding: 10, backgroundColor: "#06b6d4", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Multi</Text>
            </Pressable>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<TransitionTestHarness />)
    advanceFrames(2)
}

// Tests

describe("Transitions - Animation Triggering", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("spring transition triggers animation", () => {
        // Record initial state
        const initialAnimating = magerie.hasActiveAnimations()

        // Trigger spring transition
        magerie.injectClickOnElement("spring-btn")
        magerie.flushLayout()
        advanceFrames(1)

        // Check if animation started
        const nowAnimating = magerie.hasActiveAnimations()
        // Spring transition should trigger animation
        expect(nowAnimating).toBe(true)
    })

    test("timing transition triggers animation", () => {
        // Trigger timing transition
        magerie.injectClickOnElement("timing-btn")
        magerie.flushLayout()
        advanceFrames(1)

        // Timing transitions also create animations
        const animating = magerie.hasActiveAnimations()
        expect(animating).toBe(true)
    })
})

describe("Transitions - Transform Changes", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("toggle moves transform-transition element via translateX animation", () => {
        const initialRect = getRect("transform-transition")

        // Toggle active state (affects transform: translateX 0 -> 50)
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()

        // Advance time to let spring animation progress
        magerie.advanceTime(200)
        magerie.flushLayout()

        const newRect = getRect("transform-transition")

        // X position should have increased due to translateX animation toward 50
        expect(newRect.x).toBeGreaterThan(initialRect.x)
    })
})

