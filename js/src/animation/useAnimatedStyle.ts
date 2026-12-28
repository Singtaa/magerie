/**
 * While a dependency animates, this hook polls at ~60 Hz and commits React
 * every tick. Fine for discrete UI animations (press scale, hover fade); wrong
 * for gestures, many elements, or a hot render tree. There, bind
 * `sharedTransform={{ translateX: sv.id }}` on the native element: native
 * animates the transform with no React commit at all.
 */

import { useState, useEffect, useRef, useCallback } from "react"
import type { ViewStyle, TransformOperation } from "../styles"
import type { SharedValue, AnimatedStyleFunction, UseAnimatedStyleConfig } from "./types"
import { hexToRgb } from "../utils"

export type { AnimatedStyleFunction, UseAnimatedStyleConfig }

export function useAnimatedStyle(
    styleFn: AnimatedStyleFunction,
    config?: UseAnimatedStyleConfig
): ViewStyle {
    const [, forceUpdate] = useState(0)
    const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const isPollingRef = useRef(false)

    const styleFnRef = useRef(styleFn)
    styleFnRef.current = styleFn

    // setTimeout, not RAF: this paces React re-renders, which are deliberately
    // decoupled from native paints.
    const startPolling = useCallback(() => {
        if (isPollingRef.current) return

        isPollingRef.current = true

        const poll = () => {
            const stillAnimating = config?.dependencies
                ? config.dependencies.some((dep) => dep.isAnimating())
                : false

            forceUpdate((n) => n + 1)

            if (stillAnimating) {
                timeoutRef.current = setTimeout(poll, 16)
            } else {
                isPollingRef.current = false
                timeoutRef.current = null
            }
        }

        timeoutRef.current = setTimeout(poll, 16)
    }, [config?.dependencies])

    useEffect(() => {
        if (!config?.dependencies || config.dependencies.length === 0) {
            return
        }

        let checkInterval: ReturnType<typeof setInterval> | null = null

        const checkForAnimations = () => {
            const animating = config.dependencies!.some((dep) => dep.isAnimating())
            if (animating && !isPollingRef.current) {
                startPolling()
            }
        }

        // Watching for a start, not painting: RAF would render while idle.
        checkInterval = setInterval(checkForAnimations, 100)

        return () => {
            if (checkInterval) {
                clearInterval(checkInterval)
            }
            if (timeoutRef.current !== null) {
                clearTimeout(timeoutRef.current)
                timeoutRef.current = null
            }
            isPollingRef.current = false
        }
    }, [config?.dependencies, startPolling])

    return styleFnRef.current()
}

/** inputRange must increase monotonically. */
export function interpolate(
    value: number,
    inputRange: readonly number[],
    outputRange: readonly number[],
    extrapolation: "extend" | "clamp" | "identity" = "extend"
): number {
    if (inputRange.length !== outputRange.length) {
        throw new Error("inputRange and outputRange must have the same length")
    }
    if (inputRange.length < 2) {
        throw new Error("inputRange must have at least 2 values")
    }

    if (value <= inputRange[0]) {
        if (extrapolation === "clamp") {
            return outputRange[0]
        } else if (extrapolation === "identity") {
            return value
        }
        const slope = (outputRange[1] - outputRange[0]) / (inputRange[1] - inputRange[0])
        return outputRange[0] + slope * (value - inputRange[0])
    }

    if (value >= inputRange[inputRange.length - 1]) {
        if (extrapolation === "clamp") {
            return outputRange[outputRange.length - 1]
        } else if (extrapolation === "identity") {
            return value
        }
        const lastIdx = inputRange.length - 1
        const slope =
            (outputRange[lastIdx] - outputRange[lastIdx - 1]) /
            (inputRange[lastIdx] - inputRange[lastIdx - 1])
        return outputRange[lastIdx] + slope * (value - inputRange[lastIdx])
    }

    let i = 1
    while (i < inputRange.length && inputRange[i] < value) {
        i++
    }

    const t = (value - inputRange[i - 1]) / (inputRange[i] - inputRange[i - 1])
    return outputRange[i - 1] + t * (outputRange[i] - outputRange[i - 1])
}

/** Hex colours (#rgb or #rrggbb), clamped at the ends. */
export function interpolateColor(
    value: number,
    inputRange: readonly number[],
    outputColors: readonly string[]
): string {
    if (inputRange.length !== outputColors.length) {
        throw new Error("inputRange and outputColors must have the same length")
    }

    const rgb = outputColors.map(c => hexToRgb(c))
    const byte = (v: number) => Math.round(v * 255)
    const r = interpolate(value, inputRange, rgb.map(c => byte(c.r)), "clamp")
    const g = interpolate(value, inputRange, rgb.map(c => byte(c.g)), "clamp")
    const b = interpolate(value, inputRange, rgb.map(c => byte(c.b)), "clamp")

    return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function toHex(n: number): string {
    const hex = Math.round(Math.max(0, Math.min(255, n))).toString(16)
    return hex.length === 1 ? "0" + hex : hex
}

