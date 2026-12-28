// Gestures on a Path (#922 L1). A Path's layout rect is not its geometry, so
// click(id) and drag(id) aim at the wrong place. These aim at a point of the
// path's own shape that hit-testing gives to the path, under every ancestor
// transform (board pan and zoom, a rotated parent).
//
// getPathBounds reports the path data's bounds in the element's local space,
// the one convertPointFromScreen returns and PathElement hit-tests in, not on
// screen. The screen point comes from the element's own transform, read back
// through convertPointFromScreen at three points and inverted.

import { getElement, getPathBounds, flushAll } from "./utils"
import { gesture, FRAME_MS } from "./gesture"

type Point = { x: number; y: number }

/** Path-local to screen: the inverse of convertPointFromScreen's affine. */
function localToScreen(testId: string): (p: Point) => Point {
    const el = getElement(testId) as { convertPointFromScreen(x: number, y: number): Point }
    const span = 100
    const o = el.convertPointFromScreen(0, 0)
    const ex = el.convertPointFromScreen(span, 0)
    const ey = el.convertPointFromScreen(0, span)
    const a = (ex.x - o.x) / span, b = (ex.y - o.y) / span
    const c = (ey.x - o.x) / span, d = (ey.y - o.y) / span
    const det = a * d - b * c
    if (Math.abs(det) < 1e-9) throw new Error(`pathScreenPoint("${testId}"): its transform is degenerate (scale 0?)`)
    return p => {
        const lx = p.x - o.x, ly = p.y - o.y
        return { x: (d * lx - c * ly) / det, y: (a * ly - b * lx) / det }
    }
}

/** A screen point where a press reaches the Path: the bounds centre when the
 *  shape covers it, else the nearest of a grid over the bounds (an open
 *  stroke, a ring). Throws naming what is on top when no point of the bounds
 *  reaches the path. */
export function pathScreenPoint(testId: string): Point {
    const bounds = getPathBounds(testId)
    if (!bounds) {
        getElement(testId)
        throw new Error(`pathScreenPoint("${testId}"): not a Path (getPathBounds has no bounds for it)`)
    }
    const toScreen = localToScreen(testId)
    const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    // The bounds are the painted ones: the geometry grown by half the stroke
    // and a 1 px fringe (PathElement::GetPathBounds), so a stroke along an
    // edge takes presses from 1 to its width + 1 px inside; the lines 1.5 and
    // 3 px in reach it.
    const lines = (start: number, size: number): number[] => {
        const at = Array.from({ length: 15 }, (_, i) => start + size * i / 14)
        for (const inset of [1.5, 3]) if (size > 2 * inset) at.push(start + inset, start + size - inset)
        return at
    }
    const candidates: Point[] = [centre]
    for (const x of lines(bounds.x, bounds.width)) {
        for (const y of lines(bounds.y, bounds.height)) candidates.push({ x, y })
    }
    const dist = (p: Point) => (p.x - centre.x) ** 2 + (p.y - centre.y) ** 2
    candidates.sort((p, q) => dist(p) - dist(q))
    for (const local of candidates) {
        const s = toScreen(local)
        if (magerie.hitTestPath(s.x, s.y).includes(testId)) return s
    }
    const s = toScreen(centre)
    const top = magerie.hitTestAt(s.x, s.y)
    throw new Error(`pathScreenPoint("${testId}"): no point of its bounds reaches it; at its centre ` +
        `(${Math.round(s.x)},${Math.round(s.y)}) a press lands on ${top ? `"${top}"` : "nothing named"}`)
}

/** Click a Path where a press reaches it; the screen point. Auto-flushes. */
export function clickPath(testId: string, options?: { button?: number; modifiers?: number }): Point {
    const p = pathScreenPoint(testId)
    magerie.injectClick(p.x, p.y, options)
    flushAll()
    return p
}

/** Drag a Path by screen deltas from a point where a press reaches it, a
 *  frame between samples as drag() does; the start point. */
export function dragPath(
    testId: string,
    deltaX: number,
    deltaY: number,
    options?: { steps?: number; button?: number; modifiers?: number; frameMs?: number | null },
): Point {
    const p = pathScreenPoint(testId)
    const steps = options?.steps !== undefined && options.steps > 0 ? options.steps : 10
    gesture({ button: options?.button, modifiers: options?.modifiers, frameMs: options?.frameMs === undefined ? FRAME_MS : options.frameMs })
        .down(p.x, p.y).moveTo(p.x + deltaX, p.y + deltaY, { steps }).up().run()
    return p
}
