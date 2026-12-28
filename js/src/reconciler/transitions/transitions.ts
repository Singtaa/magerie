// CSS-like transitions for style property changes.

import type { Element, BoxElement, Color } from "../../magerie"
import type { TransitionValue, TransitionConfig, TransformOperation, TransformOrigin } from "../../styles"
import type { ParsedTransition } from "../types"
import { parseAngle, parseTransformOrigin } from "../enumResolvers"

export type { ParsedTransition }

// Constants

export const ANIMATABLE_STYLE_PROPS = new Set([
    "opacity",
    "backgroundColor",
    "borderColor",
    "borderRadius",
    "borderWidth",
    "blur",
    "backdropBlur",
    // Layout (Yoga) — number values only; auto/percent fall through to the
    // direct setter without animation. See src/core/animation/Animation.h
    // for the native enum these map to.
    "width",
    "height"
])

const warnedTransitionAllElements = new WeakSet<object>()

// Shared, so the no-transition hot path allocates no Map per applyViewStyle
// call. Callers only read it.
const EMPTY_TRANSITIONS: Map<string, ParsedTransition> = new Map()

// Parsing

/**
 * Parse a CSS-like transition string: "all 200ms ease-out" or "opacity 300ms"
 * @param element - Optional element reference for per-element "all" warnings
 */
export function parseTransitionString(value: string, element?: object): Map<string, ParsedTransition> {
    const result = new Map<string, ParsedTransition>()

    const parts = value.split(",").map(s => s.trim())

    for (const part of parts) {
        const tokens = part.split(/\s+/)
        if (tokens.length === 0) continue

        let property = "all"
        let duration = 200
        let easing = "easeOut"
        let delay = 0

        for (const token of tokens) {
            if (token.endsWith("ms")) {
                const num = parseFloat(token)
                if (!isNaN(num)) {
                    if (duration === 200) {
                        duration = num
                    } else {
                        delay = num
                    }
                }
            } else if (token.endsWith("s") && !token.includes("ease")) {
                const num = parseFloat(token) * 1000
                if (!isNaN(num)) {
                    if (duration === 200) {
                        duration = num
                    } else {
                        delay = num
                    }
                }
            } else if (["linear", "ease", "ease-in", "ease-out", "ease-in-out",
                        "easeIn", "easeOut", "easeInOut",
                        "easeInQuad", "easeOutQuad", "easeInOutQuad",
                        "easeInCubic", "easeOutCubic", "easeInOutCubic"].includes(token)) {
                easing = token.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
            } else if (!token.match(/^\d/)) {
                property = token
            }
        }

        const config: ParsedTransition = {
            duration,
            easing,
            delay,
            type: "timing"
        }

        if (property === "all") {
            if (element !== undefined && !warnedTransitionAllElements.has(element)) {
                warnedTransitionAllElements.add(element)
                console.warn(
                    "[Magerie] Using \"transition: all\" can cause stuttering during " +
                    "continuous gestures (zoom, pan, drag) because size/position changes fight " +
                    "with animations. Consider specifying only the properties you need to animate, " +
                    "e.g., \"backgroundColor 100ms ease-out, borderColor 100ms ease-out\""
                )
            }
            for (const prop of ANIMATABLE_STYLE_PROPS) {
                result.set(prop, config)
            }
            result.set("transform", config)
        } else {
            result.set(property, config)
        }
    }

    return result
}

/**
 * Parse transition value (string, number, 'spring', or object)
 * @param element - Optional element reference for per-element "all" warnings
 */
export function parseTransition(value: TransitionValue | undefined, element?: object): Map<string, ParsedTransition> {
    if (value === undefined) {
        return EMPTY_TRANSITIONS
    }

    if (typeof value === "string") {
        if (value === "spring") {
            const springConfig: ParsedTransition = {
                duration: 0,
                easing: "linear",
                delay: 0,
                type: "spring",
                stiffness: 180,
                damping: 12
            }
            const result = new Map<string, ParsedTransition>()
            for (const prop of ANIMATABLE_STYLE_PROPS) {
                result.set(prop, springConfig)
            }
            result.set("transform", springConfig)
            return result
        }
        return parseTransitionString(value, element)
    }

    if (typeof value === "number") {
        const config: ParsedTransition = {
            duration: value,
            easing: "easeOut",
            delay: 0,
            type: "timing"
        }
        const result = new Map<string, ParsedTransition>()
        for (const prop of ANIMATABLE_STYLE_PROPS) {
            result.set(prop, config)
        }
        result.set("transform", config)
        return result
    }

    // Object format: { opacity: 200, transform: { duration: 300, easing: 'easeOut' } }
    const result = new Map<string, ParsedTransition>()
    for (const [prop, propValue] of Object.entries(value)) {
        if (typeof propValue === "number") {
            result.set(prop, {
                duration: propValue,
                easing: "easeOut",
                delay: 0,
                type: "timing"
            })
        } else if (propValue === "spring") {
            result.set(prop, {
                duration: 0,
                easing: "linear",
                delay: 0,
                type: "spring",
                stiffness: 180,
                damping: 12
            })
        } else if (typeof propValue === "object") {
            const config = propValue as TransitionConfig
            result.set(prop, {
                duration: config.duration ?? 200,
                easing: config.easing ?? "easeOut",
                delay: config.delay ?? 0,
                type: config.type ?? "timing",
                stiffness: config.stiffness,
                damping: config.damping
            })
        }
    }
    return result
}

// Animation Helpers

/**
 * Animate a numeric property or set it directly
 */
export function animateOrSet(
    element: Element,
    property: string,
    newValue: number,
    oldValue: number | undefined,
    transitionConfig: ParsedTransition | undefined
): void {
    if (transitionConfig && oldValue !== undefined && oldValue !== newValue) {
        if (transitionConfig.type === "spring") {
            magerie.animateSpring(element, property, newValue, {
                stiffness: transitionConfig.stiffness,
                damping: transitionConfig.damping
            })
        } else {
            magerie.animateTiming(element, property, newValue, {
                duration: transitionConfig.duration,
                delay: transitionConfig.delay,
                easing: transitionConfig.easing
            })
        }
    } else {
        switch (property) {
            case "opacity":
                element.setOpacity(newValue)
                break
            case "cornerRadius":
                (element as BoxElement).setCornerRadius(newValue)
                break
            case "borderWidth":
                (element as BoxElement).setBorderWidth(newValue)
                break
            case "blurRadius":
                (element as BoxElement).setBlurRadius(newValue)
                break
            case "backdropBlurRadius":
                (element as BoxElement).setBackdropBlurRadius(newValue)
                break
            case "width":
                element.setWidth(newValue)
                break
            case "height":
                element.setHeight(newValue)
                break
        }
    }
}

/**
 * Animate color components or set directly
 */
export function animateColorOrSet(
    element: BoxElement,
    colorType: "backgroundColor" | "borderColor",
    newColor: Color | undefined,
    oldColor: Color | undefined,
    transitionConfig: ParsedTransition | undefined
): void {
    // If newColor is undefined, reset to transparent (only for backgroundColor)
    if (!newColor) {
        if (oldColor && colorType === "backgroundColor") {
            element.setBackgroundColor(magerie.Color.fromRGBA(0, 0, 0, 0))
        }
        return
    }

    const rProp = colorType + "R"
    const gProp = colorType + "G"
    const bProp = colorType + "B"
    const aProp = colorType + "A"

    if (transitionConfig && oldColor) {
        const animateComponent = (prop: string, oldVal: number, newVal: number) => {
            if (oldVal !== newVal) {
                if (transitionConfig.type === "spring") {
                    magerie.animateSpring(element, prop, newVal, {
                        stiffness: transitionConfig.stiffness,
                        damping: transitionConfig.damping
                    })
                } else {
                    magerie.animateTiming(element, prop, newVal, {
                        duration: transitionConfig.duration,
                        delay: transitionConfig.delay,
                        easing: transitionConfig.easing
                    })
                }
            }
        }
        animateComponent(rProp, oldColor.r, newColor.r)
        animateComponent(gProp, oldColor.g, newColor.g)
        animateComponent(bProp, oldColor.b, newColor.b)
        animateComponent(aProp, oldColor.a, newColor.a)
    } else {
        if (colorType === "backgroundColor") {
            element.setBackgroundColor(newColor)
        } else {
            element.setBorderColor(newColor)
        }
    }
}

/**
 * Animate transform properties or set directly
 */
export function animateTransformOrSet(
    element: Element,
    newTransform: TransformOperation[] | undefined,
    oldTransform: TransformOperation[] | undefined,
    origin: TransformOrigin | undefined,
    transitionConfig: ParsedTransition | undefined
): void {
    const extractTransformValues = (transform: TransformOperation[] | undefined) => {
        let tx = 0, ty = 0, sx = 1, sy = 1, rot = 0, skX = 0, skY = 0
        if (transform) {
            for (const op of transform) {
                if ("translateX" in op) tx = op.translateX
                else if ("translateY" in op) ty = op.translateY
                else if ("scale" in op) { sx = op.scale; sy = op.scale }
                else if ("scaleX" in op) sx = op.scaleX
                else if ("scaleY" in op) sy = op.scaleY
                else if ("rotate" in op) rot = parseAngle(op.rotate)
                else if ("rotateZ" in op) rot = parseAngle(op.rotateZ)
                else if ("skewX" in op) skX = parseAngle(op.skewX)
                else if ("skewY" in op) skY = parseAngle(op.skewY)
            }
        }
        return { tx, ty, sx, sy, rot, skX, skY }
    }

    const newVals = extractTransformValues(newTransform)
    const oldVals = extractTransformValues(oldTransform)
    const [ox, oy] = parseTransformOrigin(origin)

    if (transitionConfig && oldTransform) {
        const animateIfChanged = (prop: string, oldVal: number, newVal: number) => {
            if (oldVal !== newVal) {
                if (transitionConfig.type === "spring") {
                    magerie.animateSpring(element, prop, newVal, {
                        stiffness: transitionConfig.stiffness,
                        damping: transitionConfig.damping
                    })
                } else {
                    magerie.animateTiming(element, prop, newVal, {
                        duration: transitionConfig.duration,
                        delay: transitionConfig.delay,
                        easing: transitionConfig.easing
                    })
                }
            }
        }
        animateIfChanged("translateX", oldVals.tx, newVals.tx)
        animateIfChanged("translateY", oldVals.ty, newVals.ty)
        animateIfChanged("scaleX", oldVals.sx, newVals.sx)
        animateIfChanged("scaleY", oldVals.sy, newVals.sy)
        animateIfChanged("rotation", oldVals.rot, newVals.rot)
        animateIfChanged("skewX", oldVals.skX, newVals.skX)
        animateIfChanged("skewY", oldVals.skY, newVals.skY)
    } else {
        if (oldTransform === undefined ||
            oldVals.tx !== newVals.tx ||
            oldVals.ty !== newVals.ty ||
            oldVals.sx !== newVals.sx ||
            oldVals.sy !== newVals.sy ||
            oldVals.rot !== newVals.rot ||
            oldVals.skX !== newVals.skX ||
            oldVals.skY !== newVals.skY) {
            element.setTransform(
                newVals.tx, newVals.ty,
                newVals.sx, newVals.sy,
                newVals.rot,
                newVals.skX, newVals.skY,
                ox, oy
            )
        }
    }
}
