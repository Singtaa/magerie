import type { LocalPointerElement, LocalPointerEvent } from "./types"
// Pointer position in an element's own LAYOUT coordinates.
//
// `containerX` / `containerY` are SCREEN points measured from the handler's
// screen rect (native Element.cpp: `event.x - screenRect.x`). They equal
// layout px only while nothing above the element is scaled. Node UI sits on
// the board, which the board zoom scales, so a handler there that compares
// containerX/Y with a layout size (a row height, px per second, a handle
// radius, a body width) hits the wrong spot at any zoom but 100%: a Contents
// row click picked the row above, a ruler click landed at half the time.
//
// localPointer maps the pointer through the element's full world transform
// (board zoom, rotation, ancestor scroll: native ConvertPointFromScreen)
// instead. With no element it uses the handler (`currentTarget`), which stays
// the capturing element for captured moves. A delta-only gesture can keep
// using `e.x` deltas divided by the board scale; anything that reads a
// POSITION against layout geometry should come through here.

export function localPointer(
    e: LocalPointerEvent,
    element?: LocalPointerElement | null,
): { x: number; y: number } {
    const el = element ?? (e as { currentTarget?: LocalPointerElement }).currentTarget
    return el?.convertPointFromScreen?.(e.x, e.y) ?? { x: e.containerX, y: e.containerY }
}
