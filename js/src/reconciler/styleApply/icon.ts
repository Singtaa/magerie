// The layout subset of ViewStyle onto an IconElement.

import type { Element } from "../../magerie"
import type { ViewStyle } from "./shared"
import {
    applyTransform,
    previousIconStyles,
    applyEdgeProperty,
    applyPositioning,
    applyFlexItemProps,
} from "./shared"

// Icon Style (layout-only — icons use setSize for dimensions)

/** Apply layout-related ViewStyle properties to an IconElement (base Element methods only) */
export function applyIconStyle(element: Element, style: ViewStyle): void {
    const prevStyle = previousIconStyles.get(element)

    applyEdgeProperty(element, style, prevStyle, "margin", element.setMargin)

    applyPositioning(element, style, prevStyle)

    applyFlexItemProps(element, style, prevStyle)

    if (style.opacity !== prevStyle?.opacity) element.setOpacity(style.opacity ?? 1)

    applyTransform(element, style.transform, style.transformOrigin, prevStyle?.transform, prevStyle?.transformOrigin)

    if (style.hitSlop !== prevStyle?.hitSlop) element.setHitSlop(style.hitSlop ?? 0)

    if (style.pointerEvents !== prevStyle?.pointerEvents) {
        element.setPointerEvents(style.pointerEvents ?? "auto")
    }

    if (style.cursor !== prevStyle?.cursor) element.setCursor(style.cursor ?? "")

    // Store current style for next update's change detection
    previousIconStyles.set(element, { ...style })
}
