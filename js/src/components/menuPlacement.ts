// Where a right-click menu and its submenus open (ContextMenu.tsx): never
// cut off by the window's edge. A menu opens down-right of the click by
// default (up-right with placement "above"), flips up or left when it would
// cross an edge, and is clamped inside the window when neither side holds
// it; a menu taller than the window gets the window's height and scrolls.
// A submenu opens beside its row, on the parent's other side when it would
// cross the right edge, and follows the same clamp and height rule.
// All in the menu layer's own space: the window is (0, 0, width, height).

/** Kept between a menu and the window's edge. */
const MENU_EDGE = 4

interface Size { width: number; height: number }

interface MenuPlace {
    x: number
    y: number
    /** Set when the menu is taller than the window: its height, and it scrolls. */
    height?: number
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(v, hi))
}

/** Along one axis: `first` if the span fits there, else `second`, else clamped. */
function fit(first: number, second: number, span: number, room: number): number {
    const lo = MENU_EDGE, hi = room - MENU_EDGE - span
    if (first >= lo && first <= hi) return first
    if (second >= lo && second <= hi) return second
    return clamp(first, lo, Math.max(lo, hi))
}

function capped(size: Size, window: Size): { width: number; height: number; scrolls: boolean } {
    const room = Math.max(0, window.height - 2 * MENU_EDGE)
    return { width: size.width, height: Math.min(size.height, room), scrolls: size.height > room }
}

/** A menu opened at `at`, of its natural `size`, inside `window`. */
export function placeMenu(at: { x: number; y: number }, size: Size, window: Size, placement: "below" | "above" = "below"): MenuPlace {
    const s = capped(size, window)
    const x = fit(at.x, at.x - s.width, s.width, window.width)
    const y = placement === "above"
        ? fit(at.y - s.height, at.y, s.height, window.height)
        : fit(at.y, at.y - s.height, s.height, window.height)
    return s.scrolls ? { x, y, height: s.height } : { x, y }
}

/** A submenu beside its parent menu (`parent`, a rect), level with `top`. */
export function placeSubmenu(parent: { x: number; y: number; width: number; height: number }, top: number, size: Size, window: Size, overlap = 4): MenuPlace {
    const s = capped(size, window)
    const x = fit(parent.x + parent.width - overlap, parent.x - s.width + overlap, s.width, window.width)
    const y = clamp(top, MENU_EDGE, Math.max(MENU_EDGE, window.height - MENU_EDGE - s.height))
    return s.scrolls ? { x, y, height: s.height } : { x, y }
}

/** A card asked for at `at` (its top-left), moved the least to sit inside
 *  `window`: a Popover opened at a point (Popover.tsx). */
export function keepInWindow(at: { x: number; y: number }, size: Size, window: Size): { x: number; y: number } {
    return {
        x: clamp(at.x, MENU_EDGE, Math.max(MENU_EDGE, window.width - MENU_EDGE - size.width)),
        y: clamp(at.y, MENU_EDGE, Math.max(MENU_EDGE, window.height - MENU_EDGE - size.height)),
    }
}

/** A list under its trigger (`anchor`, a rect), or over it when under would
 *  cross the window's bottom; kept inside across (Select.tsx). */
export function placeUnder(anchor: { x: number; y: number; width: number; height: number }, gap: number, size: Size, window: Size): { x: number; y: number } {
    return {
        x: fit(anchor.x, anchor.x + anchor.width - size.width, size.width, window.width),
        y: fit(anchor.y + anchor.height + gap, anchor.y - gap - size.height, size.height, window.height),
    }
}
