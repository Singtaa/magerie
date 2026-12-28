/**
 * Two paradigms:
 * - State-driven (`useAnimation`, `useSpringAnimation`, `useTimingAnimation`):
 *   a style with transitions, applied through React. For
 *   state toggles (hover, active, disabled) and event-triggered animations.
 * - SharedValue (`useSharedValue`, `useAnimatedStyle`, `withSpring`,
 *   `withTiming`, `interpolate`): values animate natively, outside React. For
 *   gestures and one value driving many properties.
 */

import type { SpringConfig, TimingConfig } from "../magerie"

export type { SpringConfig, TimingConfig }

export type SpringPreset = "default" | "bouncy" | "stiff" | "gentle" | "wobbly" | "molasses"

/** Pixels, degrees, and colours as hex strings. */
export interface AnimatableValues {
    opacity?: number
    translateX?: number
    translateY?: number
    scale?: number
    scaleX?: number
    scaleY?: number
    rotation?: number
    backgroundColor?: string
    borderColor?: string
    borderRadius?: number
    borderWidth?: number
}

export interface UseAnimationConfig {
    /** Defaults to "spring" if no duration is given. */
    type?: "spring" | "timing"
    stiffness?: number
    damping?: number
    mass?: number
    /** Individually set stiffness/damping/mass override it. */
    preset?: SpringPreset
    /** ms, timing only. */
    duration?: number
    /** ms */
    delay?: number
    /** e.g. "easeOut", "easeInOut", "linear". */
    easing?: string
}

/** From `withSpring()` / `withTiming()`: assigning it to `SharedValue.value`
 *  animates instead of setting. */
export interface AnimatedAssignment {
    readonly __animatedValue: true
    readonly toValue: number
    readonly type: "spring" | "timing"
    readonly config: SpringConfig | TimingConfig
}

/** A number that lives natively, outside React. Writing a plain number sets
 *  it; writing an AnimatedAssignment animates it. */
export interface SharedValue<T extends number = number> {
    value: number | AnimatedAssignment

    readonly id: number

    cancelAnimation(): void

    isAnimating(): boolean
}

export type AnimatedStyleFunction = () => import("../styles").ViewStyle

export interface UseAnimatedStyleConfig {
    /**
     * The hook re-renders each frame while one of these animates. Without
     * them it never re-renders on its own.
     */
    dependencies?: SharedValue[]
}
