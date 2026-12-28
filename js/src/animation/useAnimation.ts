import { useMemo } from "react"
import type { ViewStyle, TransformOperation } from "../styles"
import type { AnimatableValues, UseAnimationConfig } from "./types"
import { springs } from "./springs"

export type { AnimatableValues, UseAnimationConfig }

/** Returns the values as a style whose `transition` animates them on change. */
export function useAnimation(
    values: AnimatableValues,
    config?: UseAnimationConfig
): ViewStyle {
    const style = useMemo(() => {
        const result: ViewStyle = {}

        if (values.opacity !== undefined) {
            result.opacity = values.opacity
        }

        const transforms: TransformOperation[] = []
        if (values.translateX !== undefined) {
            transforms.push({ translateX: values.translateX })
        }
        if (values.translateY !== undefined) {
            transforms.push({ translateY: values.translateY })
        }
        if (values.scale !== undefined) {
            transforms.push({ scale: values.scale })
        }
        if (values.scaleX !== undefined) {
            transforms.push({ scaleX: values.scaleX })
        }
        if (values.scaleY !== undefined) {
            transforms.push({ scaleY: values.scaleY })
        }
        if (values.rotation !== undefined) {
            transforms.push({ rotate: `${values.rotation}deg` })
        }
        if (transforms.length > 0) {
            result.transform = transforms
        }

        if (values.backgroundColor !== undefined) {
            result.backgroundColor = values.backgroundColor
        }
        if (values.borderColor !== undefined) {
            result.borderColor = values.borderColor
        }
        if (values.borderRadius !== undefined) {
            result.borderRadius = values.borderRadius
        }
        if (values.borderWidth !== undefined) {
            result.borderWidth = values.borderWidth
        }

        if (config?.type === 'spring' || (!config?.type && !config?.duration)) {
            const springConfig = config?.preset
                ? springs[config.preset]
                : {
                    stiffness: config?.stiffness ?? springs.default.stiffness,
                    damping: config?.damping ?? springs.default.damping,
                }

            result.transition = {
                opacity: { type: 'spring', ...springConfig },
                transform: { type: 'spring', ...springConfig },
                backgroundColor: { type: 'spring', ...springConfig },
                borderColor: { type: 'spring', ...springConfig },
                borderRadius: { type: 'spring', ...springConfig },
                borderWidth: { type: 'spring', ...springConfig },
            }
        } else {
            const duration = config?.duration ?? 200
            const easing = config?.easing ?? 'easeOut'
            const delay = config?.delay ?? 0

            result.transition = {
                opacity: { duration, easing, delay, type: 'timing' },
                transform: { duration, easing, delay, type: 'timing' },
                backgroundColor: { duration, easing, delay, type: 'timing' },
                borderColor: { duration, easing, delay, type: 'timing' },
                borderRadius: { duration, easing, delay, type: 'timing' },
                borderWidth: { duration, easing, delay, type: 'timing' },
            }
        }

        return result
    }, [
        values.opacity,
        values.translateX,
        values.translateY,
        values.scale,
        values.scaleX,
        values.scaleY,
        values.rotation,
        values.backgroundColor,
        values.borderColor,
        values.borderRadius,
        values.borderWidth,
        config?.type,
        config?.stiffness,
        config?.damping,
        config?.mass,
        config?.preset,
        config?.duration,
        config?.delay,
        config?.easing,
    ])

    return style
}

export function useSpringAnimation(
    values: AnimatableValues,
    config?: Omit<UseAnimationConfig, 'type' | 'duration' | 'delay' | 'easing'>
): ViewStyle {
    return useAnimation(values, { ...config, type: 'spring' })
}

export function useTimingAnimation(
    values: AnimatableValues,
    config?: Omit<UseAnimationConfig, 'type' | 'stiffness' | 'damping' | 'mass' | 'preset'>
): ViewStyle {
    return useAnimation(values, { ...config, type: 'timing' })
}
