import { useRef, useEffect, useCallback } from "react"
import type { SpringConfig, TimingConfig } from "../magerie"
import type { AnimatedAssignment, SharedValue, SpringPreset } from "./types"
import { springs } from "./springs"

export type { AnimatedAssignment, SharedValue }

/** Fields set beside a preset override it. */
export function withSpring(
    toValue: number,
    config?: SpringConfig & { preset?: SpringPreset }
): AnimatedAssignment {
    let springConfig: SpringConfig
    if (config?.preset) {
        springConfig = { ...springs[config.preset] }
        if (config.stiffness !== undefined) springConfig.stiffness = config.stiffness
        if (config.damping !== undefined) springConfig.damping = config.damping
        if (config.mass !== undefined) springConfig.mass = config.mass
    } else {
        springConfig = config ?? springs.default
    }

    return {
        __animatedValue: true,
        toValue,
        type: "spring",
        config: springConfig,
    }
}

/** Defaults to 300 ms easeOut. */
export function withTiming(
    toValue: number,
    config?: TimingConfig
): AnimatedAssignment {
    return {
        __animatedValue: true,
        toValue,
        type: "timing",
        config: config ?? { duration: 300, easing: "easeOut" },
    }
}

/** The native value is destroyed on unmount. */
export function useSharedValue<T extends number = number>(initialValue: T): SharedValue<T> {
    const idRef = useRef<number | null>(null)

    if (idRef.current === null) {
        idRef.current = magerie.createSharedValue(initialValue)
    }

    const id = idRef.current

    useEffect(() => {
        return () => {
            if (idRef.current !== null) {
                magerie.destroySharedValue(idRef.current)
                idRef.current = null
            }
        }
    }, [])

    const sharedValue = useRef<SharedValue<T>>({
        get value(): T {
            return magerie.getSharedValue(id) as T
        },
        set value(newValue: T | AnimatedAssignment) {
            if (isAnimatedAssignment(newValue)) {
                if (newValue.type === "spring") {
                    magerie.animateSharedValueSpring(id, newValue.toValue, newValue.config as SpringConfig)
                } else {
                    magerie.animateSharedValueTiming(id, newValue.toValue, newValue.config as TimingConfig)
                }
            } else {
                magerie.setSharedValue(id, newValue)
            }
        },
        id,
        cancelAnimation() {
            magerie.cancelSharedValueAnimation(id)
        },
        isAnimating() {
            return magerie.isSharedValueAnimating(id)
        },
    }).current

    return sharedValue
}

function isAnimatedAssignment(value: unknown): value is AnimatedAssignment {
    return (
        typeof value === "object" &&
        value !== null &&
        "__animatedValue" in value &&
        (value as AnimatedAssignment).__animatedValue === true
    )
}

export type { SpringConfig, TimingConfig } from "../magerie"
