// ImageStyle onto an ImageElement.

import type { ImageElement } from "../../magerie"
import type { ImageStyle } from "./shared"
import { resolveColor } from "../../styles"
import {
    parseDimension,
    applyTransform,
    previousImageStyles,
    applyEdgeProperty,
    applyPositioning,
} from "./shared"

// Image Style

/** Apply ImageStyle to an ImageElement */
export function applyImageStyle(element: ImageElement, style: ImageStyle): void {
    const prevStyle = previousImageStyles.get(element)

    // Dimensions (supports percentages)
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

    // Position (supports percentages)
    applyPositioning(element, style, prevStyle)

    applyEdgeProperty(element, style, prevStyle, "margin", element.setMargin)

    if (style.opacity !== prevStyle?.opacity) element.setOpacity(style.opacity ?? 1)

    // Image-specific styles
    if (style.tintColor !== prevStyle?.tintColor) {
        const tintColor = resolveColor(style.tintColor)
        element.setTintColor(tintColor ?? magerie.Color.fromRGBA(255, 255, 255, 255))
    }
    if (style.luminanceAsAlpha !== prevStyle?.luminanceAsAlpha) {
        element.setLuminanceAsAlpha(style.luminanceAsAlpha ? 1 : 0)
    }
    if (style.borderRadius !== prevStyle?.borderRadius) {
        element.setCornerRadius(style.borderRadius ?? 0)
    }
    if (style.imageRendering !== prevStyle?.imageRendering) {
        // 0 = default (bilinear), 1 = pixelated (TextureFilter enum).
        element.setImageFilter(style.imageRendering === "pixelated" ? 1 : 0)
    }

    // Pointer events mode - "none" makes element transparent to hit testing
    if (style.pointerEvents !== prevStyle?.pointerEvents) {
        element.setPointerEvents(style.pointerEvents ?? "auto")
    }

    if (style.cursor !== prevStyle?.cursor) element.setCursor(style.cursor ?? "")

    applyTransform(element, style.transform, style.transformOrigin, prevStyle?.transform, prevStyle?.transformOrigin)

    // Store current style for next update's change detection
    previousImageStyles.set(element, { ...style })
}
