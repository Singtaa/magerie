// PathStyle onto a PathElement.

import type { PathElement } from "../../magerie"
import type { PathStyle } from "./shared"
import { resolveColor } from "../../styles"
import {
    resolveStrokeCap,
    resolveStrokeJoin,
    resolveFillRule,
} from "../enumResolvers"
import {
    parseDimension,
    applyTransform,
    previousPathStyles,
    applyPositioning,
} from "./shared"

// Path Style

/** Apply PathStyle to a PathElement */
export function applyPathStyle(element: PathElement, style: PathStyle): void {
    const prevStyle = previousPathStyles.get(element)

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

    if (style.opacity !== prevStyle?.opacity) element.setOpacity(style.opacity ?? 1)

    // Stroke styling
    if (style.stroke !== prevStyle?.stroke) {
        const strokeColor = resolveColor(style.stroke)
        element.setStroke(strokeColor ?? magerie.Color.fromRGBA(0, 0, 0, 0))
    }
    if (style.strokeWidth !== prevStyle?.strokeWidth) element.setStrokeWidth(style.strokeWidth ?? 0)
    if (style.strokeScreenSpace !== prevStyle?.strokeScreenSpace) element.setStrokeScreenSpace(style.strokeScreenSpace ?? false)
    if (style.strokeCap !== prevStyle?.strokeCap) {
        const strokeCap = resolveStrokeCap(style.strokeCap)
        if (strokeCap !== undefined) element.setStrokeCap(strokeCap)
    }
    if (style.strokeJoin !== prevStyle?.strokeJoin) {
        const strokeJoin = resolveStrokeJoin(style.strokeJoin)
        if (strokeJoin !== undefined) element.setStrokeJoin(strokeJoin)
    }
    if (style.strokeMiterLimit !== prevStyle?.strokeMiterLimit && style.strokeMiterLimit !== undefined) {
        element.setStrokeMiterLimit(style.strokeMiterLimit)
    }

    // Dash pattern contents compare shallowly, so a fresh array each render
    // makes no native call unless the contents or the offset changed.
    const prevPattern = prevStyle?.strokeDasharray
    const nextPattern = style.strokeDasharray
    const patternChanged =
        (prevPattern?.length ?? 0) !== (nextPattern?.length ?? 0) ||
        (nextPattern?.some((v, i) => v !== prevPattern?.[i]) ?? false)
    const offsetChanged = style.strokeDashoffset !== prevStyle?.strokeDashoffset
    if (patternChanged || offsetChanged) {
        if (nextPattern && nextPattern.length > 0) {
            element.setStrokeDash(nextPattern, style.strokeDashoffset ?? 0)
        } else if ((prevPattern?.length ?? 0) > 0) {
            element.clearStrokeDash()
        }
    }

    // Fill styling
    if (style.fill !== prevStyle?.fill) {
        const fillColor = resolveColor(style.fill)
        element.setFill(fillColor ?? magerie.Color.fromRGBA(0, 0, 0, 0))
    }
    if (style.fillRule !== prevStyle?.fillRule) {
        const fillRule = resolveFillRule(style.fillRule)
        if (fillRule !== undefined) element.setFillRule(fillRule)
    }

    // Pointer events mode - "none" makes element transparent to hit testing
    if (style.pointerEvents !== prevStyle?.pointerEvents) {
        element.setPointerEvents(style.pointerEvents ?? "auto")
    }

    // Hit testing
    if (style.hitSlop !== prevStyle?.hitSlop) element.setHitSlop(style.hitSlop ?? 0)

    if (style.cursor !== prevStyle?.cursor) element.setCursor(style.cursor ?? "")

    applyTransform(element, style.transform, style.transformOrigin, prevStyle?.transform, prevStyle?.transformOrigin)

    // Store current style for next update's change detection
    previousPathStyles.set(element, { ...style })
}
