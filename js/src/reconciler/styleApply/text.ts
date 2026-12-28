// TextStyle onto a TextElement.

import type { TextElement } from "../../magerie"
import type { TextStyle } from "./shared"
import { resolveColor } from "../../styles"
import {
    resolveFontWeight,
    resolveFontStyle,
    resolveTextDecoration,
} from "../enumResolvers"
import {
    applyTransform,
    previousTextStyles,
    applyEdgeProperty,
    applyPositioning,
    applyFlexItemProps,
} from "./shared"

// Text Style

/** Apply TextStyle to a TextElement */
export function applyTextStyle(element: TextElement, style: TextStyle): void {
    const prevStyle = previousTextStyles.get(element)

    // Dimensions
    if (style.width !== prevStyle?.width && typeof style.width === "number") element.setWidth(style.width)
    if (style.height !== prevStyle?.height && typeof style.height === "number") element.setHeight(style.height)
    if (style.minWidth !== prevStyle?.minWidth && typeof style.minWidth === "number") element.setMinWidth(style.minWidth)

    applyEdgeProperty(element, style, prevStyle, "padding", element.setPadding)

    applyEdgeProperty(element, style, prevStyle, "margin", element.setMargin)

    // Position (absolute positioning, supports percentages)
    applyPositioning(element, style, prevStyle)

    // Flex item (not animatable)
    applyFlexItemProps(element, style, prevStyle)

    if (style.opacity !== prevStyle?.opacity) element.setOpacity(style.opacity ?? 1)

    // Text-specific styles
    if (style.color !== prevStyle?.color) {
        const textColor = resolveColor(style.color)
        element.setTextColor(textColor ?? magerie.Color.fromRGBA(0, 0, 0, 255))
    }
    if (style.fontFamily !== prevStyle?.fontFamily) {
        // "" when removed, so a conditional fontFamily doesn't stick: an empty
        // family falls back to the default system font, the native default.
        element.setFontFamily(style.fontFamily ?? "")
    }
    if (style.fontSize !== prevStyle?.fontSize) element.setFontSize(style.fontSize ?? 0)
    if (style.fontWeight !== prevStyle?.fontWeight) {
        const fontWeight = resolveFontWeight(style.fontWeight)
        element.setFontWeight(fontWeight ?? magerie.FontWeight.Regular)
    }
    if (style.fontStyle !== prevStyle?.fontStyle) {
        const fontStyle = resolveFontStyle(style.fontStyle)
        if (fontStyle !== undefined) element.setFontStyle(fontStyle)
    }
    if (style.letterSpacing !== prevStyle?.letterSpacing) {
        // 0 when removed, so a conditional letterSpacing resets.
        element.setLetterSpacing(style.letterSpacing ?? 0)
    }
    if (style.lineHeight !== prevStyle?.lineHeight) {
        // 0 ("auto") when removed, so a conditional lineHeight resets.
        element.setLineHeight(style.lineHeight ?? 0)
    }
    if (style.textDecorationLine !== prevStyle?.textDecorationLine) {
        // resolveTextDecoration(undefined) is undefined, but going from
        // "underline" to undefined (`[base, hovered ? {textDecorationLine} :
        // null]`) must clear the native field or it sticks: 0 ("none").
        const textDecoration = resolveTextDecoration(style.textDecorationLine) ?? 0
        element.setTextDecoration(textDecoration)
    }

    // Text truncation
    if (style.numberOfLines !== prevStyle?.numberOfLines) {
        // 0 ("unlimited") when removed, so a conditional cap resets.
        element.setNumberOfLines(style.numberOfLines ?? 0)
    }
    if (style.textOverflow !== prevStyle?.textOverflow) {
        // "clip", the native default, when removed. setTextOverflow treats only
        // "ellipsis" specially; any other string is Clip.
        element.setTextOverflow(style.textOverflow ?? "clip")
    }
    if (style.textBoxTrim !== prevStyle?.textBoxTrim) {
        // The native default is cap trim, so removal restores "cap" rather
        // than leaving a "none" stuck on.
        element.setTextBoxTrim((style.textBoxTrim ?? "cap") === "cap")
    }
    if (style.textAlign !== prevStyle?.textAlign) {
        // "left" when removed, so a conditional textAlign resets.
        element.setTextAlign(style.textAlign ?? "left")
    }

    if (style.textShadow !== prevStyle?.textShadow) {
        if (style.textShadow !== undefined) {
            const shadow = style.textShadow
            const shadowColor = resolveColor(shadow.color ?? "#000000")
            if (shadowColor) {
                element.setTextShadow(
                    shadow.offsetX,
                    shadow.offsetY,
                    shadow.blurRadius ?? 0,
                    shadowColor
                )
            }
        } else {
            element.clearTextShadow()
        }
    }

    if (style.cursor !== prevStyle?.cursor) {
        element.setCursor(style.cursor ?? "")
    }

    applyTransform(element, style.transform, style.transformOrigin, prevStyle?.transform, prevStyle?.transformOrigin)

    // Store current style for next update's change detection
    previousTextStyles.set(element, { ...style })
}
