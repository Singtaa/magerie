// The layout subset of ViewStyle onto a TerminalElement (#561) or a
// SpreadsheetElement (#1088). Content props (sessionId, sheetId, fontSize,
// colours) are in hostConfig.ts applyProps; what they draw comes from the
// native session or workbook.

import type { Element } from "../../magerie"
import type { ViewStyle } from "./shared"
import {
    applyTransform,
    parseDimension,
    applyPositioning,
    applyFlexItemProps,
} from "./shared"

const previousTerminalStyles = new WeakMap<Element, ViewStyle>()

export function applyTerminalStyle(element: Element, style: ViewStyle): void {
    const prevStyle = previousTerminalStyles.get(element)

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

    applyFlexItemProps(element, style, prevStyle)
    applyPositioning(element, style, prevStyle)

    if (style.opacity !== prevStyle?.opacity) element.setOpacity(style.opacity ?? 1)

    applyTransform(element, style.transform, style.transformOrigin, prevStyle?.transform, prevStyle?.transformOrigin)

    if (style.pointerEvents !== prevStyle?.pointerEvents) {
        element.setPointerEvents(style.pointerEvents ?? "auto")
    }

    previousTerminalStyles.set(element, { ...style })
}
