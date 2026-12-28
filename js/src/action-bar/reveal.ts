// When the bar is up (docs/design/action-bar-2.md, "Shows and hides"):
// hidden, it sits below the window's edge. It rises when the pointer dwells
// in the reveal zone at the bottom, stays up while the pointer is over it or
// its margin (or something holds it), and falls a moment after.

import type { ActionBarPointer } from "./types"

/** The numbers of the design, in pt and ms. */
export const REVEAL = {
    /** The reveal zone: the bottom of the window, this tall. */
    zone: 24,
    /** ...or only the window's very edge, under a timeline docked at the
     *  bottom: a rest on its last row's keys never raises the bar over the
     *  row in hand. */
    edgeZone: 6,
    /** ...across the bar's width and this far either side. */
    zoneSide: 120,
    /** The pointer stays in the zone this long before the bar rises. */
    dwellMs: 120,
    riseMs: 160,
    /** Once up, the bar's own rect grown by this holds it. */
    holdMargin: 48,
    /** It falls this long after the pointer leaves... */
    fallDelayMs: 400,
    /** ...over this long. */
    fallMs: 200,
    /** A recall raises it this long, the slot flashing. */
    peekMs: 900,
    /** A bind holds it up this long, so the new slot is seen. */
    pulseMs: 800,
} as const

/** The bar's rect when up, in screen points. */
export interface BarRect { x: number; y: number; width: number; height: number }

/** Where the bar sits when up. The container holds its place (a translate
 *  moves the pill, not the container), so a hidden bar answers too. Null
 *  before layout. */
export function barRect(id = "action-bar"): BarRect | null {
    const box = magerie.findElementByTestId(`${id}-container`)?.getScreenRect()
    const bar = magerie.findElementByTestId(id)?.getScreenRect()
    if (!box || !bar) return null
    return { x: bar.x, y: box.y, width: bar.width, height: box.height }
}

/** The pointer in the reveal zone: the bottom `zone` pt of the window under
 *  the bar, across its width and REVEAL.zoneSide either side. */
export function inRevealZone(p: ActionBarPointer, r: BarRect | null, zone: number = REVEAL.zone): boolean {
    if (!p || !r) return false
    return p.y >= r.y + r.height - zone && p.x >= r.x - REVEAL.zoneSide && p.x <= r.x + r.width + REVEAL.zoneSide
}

/** The pointer over the bar or its margin; below it is the window's edge. */
export function inHoldZone(p: ActionBarPointer, r: BarRect | null): boolean {
    if (!p || !r) return false
    const m = REVEAL.holdMargin
    return p.x >= r.x - m && p.x <= r.x + r.width + m && p.y >= r.y - m
}
