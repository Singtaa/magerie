// The layout subset of ViewStyle onto a GridElement. Grid props
// (baseSpacing, majorColor and so on) are in hostConfig.ts applyProps.

import type { Element } from "../../magerie"
import type { ViewStyle } from "./shared"
import {
    applyTransform,
    previousGridStyles,
    parseDimension,
    applyPositioning,
} from "./shared"

export function applyGridStyle(element: Element, style: ViewStyle): void {
    const prevStyle = previousGridStyles.get(element)

    // Dimensions
    if (style.width !== prevStyle?.width && style.width !== undefined) {
        const { value, isPercent } = parseDimension(style.width)
        if (isPercent) element.setWidthPercent(value)
        else element.setWidth(value)
    }
    if (style.height !== prevStyle?.height && style.height !== undefined) {
        const { value, isPercent } = parseDimension(style.height)
        if (isPercent) element.setHeightPercent(value)
        else element.setHeight(value)
    }

    applyPositioning(element, style, prevStyle)

    if (style.opacity !== prevStyle?.opacity) element.setOpacity(style.opacity ?? 1)

    applyTransform(element, style.transform, style.transformOrigin, prevStyle?.transform, prevStyle?.transformOrigin)

    if (style.pointerEvents !== prevStyle?.pointerEvents) {
        element.setPointerEvents(style.pointerEvents ?? "auto")
    }

    previousGridStyles.set(element, { ...style })
}
