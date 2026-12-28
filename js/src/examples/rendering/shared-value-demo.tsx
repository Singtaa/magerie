// SharedValue Animation Demo - Reanimated-style Animations
// Demonstrates useSharedValue, withSpring, withTiming, and interpolate

import { useState, useEffect, useRef } from "react"
import {
    createApp,
    View,
    Text,
    Pressable,
    StyleSheet,
    useSharedValue,
    withSpring,
    withTiming,
    interpolate,
} from "magerie-react"
import type { SharedValue } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        flexDirection: "column",
        padding: 40,
        gap: 30,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
        marginBottom: 10,
    },
    subtitle: {
        fontSize: 14,
        color: "#888888",
        marginBottom: 20,
    },
    section: {
        flexDirection: "column",
        gap: 10,
    },
    sectionTitle: {
        fontSize: 14,
        fontWeight: "semibold",
        color: "#888888",
    },
    row: {
        flexDirection: "row",
        gap: 20,
        alignItems: "center",
    },
    card: {
        backgroundColor: "#2d2d44",
        borderRadius: 12,
        padding: 16,
        gap: 12,
    },
    label: {
        fontSize: 12,
        color: "#aaaaaa",
    },
})

/**
 * Simple hook that polls a SharedValue and forces re-renders while animating.
 *
 * TODO: this should use requestAnimationFrame (registered in
 * src/core/scripting/JSRuntime.cpp:169-190) for paint-frame sync. The
 * setTimeout 16ms cadence here drifts off real frames and the displayed
 * number can visibly stutter at high refresh rates. Was left this way
 * because the original author thought RAF wasn't available in QuickJS;
 * it is. Demo only — production code uses sharedTransform which bypasses
 * React entirely.
 *
 * Returns [currentValue, triggerAnimation] where triggerAnimation should be called
 * after starting an animation to kick off the polling.
 */
function useAnimatedValue(sharedValue: SharedValue): [number, () => void] {
    const [tick, setTick] = useState(0)
    const pollingRef = useRef(false)

    // Start polling when animation begins
    const startPolling = () => {
        if (pollingRef.current) return
        pollingRef.current = true

        const poll = () => {
            setTick(t => t + 1)
            if (sharedValue.isAnimating()) {
                setTimeout(poll, 16)
            } else {
                pollingRef.current = false
            }
        }
        poll()
    }

    // Check if we need to start polling (e.g., animation started from another component)
    if (sharedValue.isAnimating() && !pollingRef.current) {
        startPolling()
    }

    return [sharedValue.value as number, startPolling]
}

/**
 * Hook for multiple SharedValues
 * Returns [values, triggerAnimation]
 */
function useAnimatedValues(...sharedValues: SharedValue[]): [number[], () => void] {
    const [tick, setTick] = useState(0)
    const pollingRef = useRef(false)

    const isAnyAnimating = () => sharedValues.some(sv => sv.isAnimating())

    const startPolling = () => {
        if (pollingRef.current) return
        pollingRef.current = true

        const poll = () => {
            setTick(t => t + 1)
            if (isAnyAnimating()) {
                setTimeout(poll, 16)
            } else {
                pollingRef.current = false
            }
        }
        poll()
    }

    if (isAnyAnimating() && !pollingRef.current) {
        startPolling()
    }

    return [sharedValues.map(sv => sv.value as number), startPolling]
}

/**
 * Basic SharedValue button - scale animation on press
 */
function SharedValueButton({ label }: { label: string }) {
    const scale = useSharedValue(1)
    const [currentScale, triggerAnimation] = useAnimatedValue(scale)

    const handlePressIn = () => {
        scale.value = withSpring(0.92, { stiffness: 400, damping: 15 })
        triggerAnimation()
    }

    const handlePressOut = () => {
        scale.value = withSpring(1, { stiffness: 400, damping: 15 })
        triggerAnimation()
    }

    return (
        <Pressable onPressIn={handlePressIn} onPressOut={handlePressOut}>
            <View
                style={{
                    backgroundColor: "#e94560",
                    paddingHorizontal: 24,
                    paddingVertical: 12,
                    borderRadius: 8,
                    transform: [{ scale: currentScale }],
                }}
            >
                <Text style={{ fontSize: 14, fontWeight: "semibold", color: "#ffffff" }}>
                    {label} ({currentScale.toFixed(2)})
                </Text>
            </View>
        </Pressable>
    )
}

/**
 * Interpolation demo - maps a single value to multiple outputs
 */
function InterpolationDemo() {
    const progress = useSharedValue(0)
    const [isExpanded, setIsExpanded] = useState(false)
    const [currentProgress, triggerAnimation] = useAnimatedValue(progress)

    const handlePress = () => {
        const newState = !isExpanded
        setIsExpanded(newState)
        progress.value = withSpring(newState ? 1 : 0, { stiffness: 200, damping: 15 })
        triggerAnimation()
    }

    const scale = interpolate(currentProgress, [0, 1], [1, 1.2])
    const translateY = interpolate(currentProgress, [0, 1], [0, -10])
    const opacity = interpolate(currentProgress, [0, 0.5, 1], [0.7, 1, 1])
    const borderRadius = interpolate(currentProgress, [0, 1], [8, 20])

    return (
        <Pressable onPress={handlePress}>
            <View
                style={{
                    backgroundColor: "#3498db",
                    width: 120,
                    height: 80,
                    justifyContent: "center",
                    alignItems: "center",
                    borderRadius: borderRadius,
                    opacity: opacity,
                    transform: [
                        { scale: scale },
                        { translateY: translateY },
                    ],
                }}
            >
                <Text style={{ fontSize: 11, fontWeight: "bold", color: "#ffffff" }}>
                    Interpolate
                </Text>
                <Text style={{ fontSize: 10, color: "#ffffff", opacity: 0.7 }}>
                    {isExpanded ? "Expanded" : "Tap me"}
                </Text>
            </View>
        </Pressable>
    )
}

/**
 * Timing animation demo
 */
function TimingDemo() {
    const rotation = useSharedValue(0)
    const [rotationCount, setRotationCount] = useState(0)
    const [currentRotation, triggerAnimation] = useAnimatedValue(rotation)

    const handlePress = () => {
        const newCount = rotationCount + 1
        setRotationCount(newCount)
        rotation.value = withTiming(newCount * 90, { duration: 300, easing: "easeOut" })
        triggerAnimation()
    }

    return (
        <Pressable onPress={handlePress}>
            <View
                style={{
                    backgroundColor: "#9b59b6",
                    width: 80,
                    height: 80,
                    borderRadius: 8,
                    justifyContent: "center",
                    alignItems: "center",
                    transform: [{ rotate: `${currentRotation}deg` }],
                }}
            >
                <Text style={{ fontSize: 11, fontWeight: "bold", color: "#ffffff" }}>
                    Timing
                </Text>
                <Text style={{ fontSize: 10, color: "#ffffff", opacity: 0.7 }}>
                    {Math.round(currentRotation)}°
                </Text>
            </View>
        </Pressable>
    )
}

/**
 * Multi-value animation - demonstrates coordinating multiple SharedValues
 */
function MultiValueDemo() {
    const x = useSharedValue(0)
    const y = useSharedValue(0)
    const [[currentX, currentY], triggerAnimation] = useAnimatedValues(x, y)

    const moveTo = (direction: string) => {
        const springConfig = { stiffness: 300, damping: 20 }

        switch (direction) {
            case "left":
                x.value = withSpring(-40, springConfig)
                y.value = withSpring(0, springConfig)
                break
            case "right":
                x.value = withSpring(40, springConfig)
                y.value = withSpring(0, springConfig)
                break
            case "up":
                x.value = withSpring(0, springConfig)
                y.value = withSpring(-30, springConfig)
                break
            case "down":
                x.value = withSpring(0, springConfig)
                y.value = withSpring(30, springConfig)
                break
            default:
                x.value = withSpring(0, springConfig)
                y.value = withSpring(0, springConfig)
        }
        triggerAnimation()
    }

    return (
        <View style={{ flexDirection: "column", alignItems: "center", gap: 8 }}>
            <Pressable onPress={() => moveTo("up")}>
                <View style={{ backgroundColor: "#444", padding: 8, borderRadius: 4 }}>
                    <Text style={{ fontSize: 10, color: "#fff" }}>UP</Text>
                </View>
            </Pressable>
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                <Pressable onPress={() => moveTo("left")}>
                    <View style={{ backgroundColor: "#444", padding: 8, borderRadius: 4 }}>
                        <Text style={{ fontSize: 10, color: "#fff" }}>L</Text>
                    </View>
                </Pressable>
                <Pressable onPress={() => moveTo("center")}>
                    <View
                        style={{
                            backgroundColor: "#27ae60",
                            width: 50,
                            height: 50,
                            borderRadius: 25,
                            justifyContent: "center",
                            alignItems: "center",
                            transform: [
                                { translateX: currentX },
                                { translateY: currentY },
                            ],
                        }}
                    >
                        <Text style={{ fontSize: 8, color: "#fff" }}>o</Text>
                    </View>
                </Pressable>
                <Pressable onPress={() => moveTo("right")}>
                    <View style={{ backgroundColor: "#444", padding: 8, borderRadius: 4 }}>
                        <Text style={{ fontSize: 10, color: "#fff" }}>R</Text>
                    </View>
                </Pressable>
            </View>
            <Pressable onPress={() => moveTo("down")}>
                <View style={{ backgroundColor: "#444", padding: 8, borderRadius: 4 }}>
                    <Text style={{ fontSize: 10, color: "#fff" }}>DN</Text>
                </View>
            </Pressable>
        </View>
    )
}

/**
 * Spring presets comparison
 */
function SpringPresetsDemo() {
    const defaultVal = useSharedValue(0)
    const bouncyVal = useSharedValue(0)
    const stiffVal = useSharedValue(0)
    const [active, setActive] = useState(false)

    const [[currentDefault, currentBouncy, currentStiff], triggerAnimation] = useAnimatedValues(
        defaultVal, bouncyVal, stiffVal
    )

    const handlePress = () => {
        const newActive = !active
        setActive(newActive)
        const target = newActive ? 80 : 0

        defaultVal.value = withSpring(target, { preset: "default" })
        bouncyVal.value = withSpring(target, { preset: "bouncy" })
        stiffVal.value = withSpring(target, { preset: "stiff" })
        triggerAnimation()
    }

    return (
        <Pressable onPress={handlePress}>
            <View style={styles.card}>
                <Text style={{ fontSize: 12, color: "#fff", marginBottom: 8 }}>
                    Tap to compare spring presets
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.label, { width: 50 }]}>Default</Text>
                    <View
                        style={{
                            backgroundColor: "#e74c3c",
                            width: 30,
                            height: 30,
                            borderRadius: 4,
                            transform: [{ translateX: currentDefault }],
                        }}
                    />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.label, { width: 50 }]}>Bouncy</Text>
                    <View
                        style={{
                            backgroundColor: "#f39c12",
                            width: 30,
                            height: 30,
                            borderRadius: 4,
                            transform: [{ translateX: currentBouncy }],
                        }}
                    />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.label, { width: 50 }]}>Stiff</Text>
                    <View
                        style={{
                            backgroundColor: "#27ae60",
                            width: 30,
                            height: 30,
                            borderRadius: 4,
                            transform: [{ translateX: currentStiff }],
                        }}
                    />
                </View>
            </View>
        </Pressable>
    )
}

/**
 * Main demo component
 */
function SharedValueDemo() {
    return (
        <View style={styles.container}>
            <Text style={styles.title}>SharedValue Animation API</Text>
            <Text style={styles.subtitle}>
                Reanimated-style animations with useSharedValue
            </Text>

            {/* Basic Buttons */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Basic SharedValue (press to animate)</Text>
                <View style={styles.row}>
                    <SharedValueButton label="Spring Button 1" />
                    <SharedValueButton label="Spring Button 2" />
                </View>
            </View>

            {/* Interpolation & Timing */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Interpolation & Timing</Text>
                <View style={styles.row}>
                    <InterpolationDemo />
                    <TimingDemo />
                    <MultiValueDemo />
                </View>
            </View>

            {/* Spring Presets */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Spring Presets Comparison</Text>
                <SpringPresetsDemo />
            </View>
        </View>
    )
}

createApp(<SharedValueDemo />, { nativeTitlebar: true })
