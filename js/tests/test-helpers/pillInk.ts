// pillInk — where a pill's label ink sits inside its box, in DEVICE pixels.
//
// Used by the keycap ink tests. magerie.readPixel takes whole logical points,
// so at 2x it sees one device pixel in four: the field bug ("⌘1" with 11
// device px above the glyphs and 2 below) measured "balanced" through it.
// This reads magerie.readDevicePixel instead.
//
// Ink = pixels that differ from the pill's own background, sampled inside
// the box at its left padding, so it works on real theme colors. Rows
// scanned are the box's interior minus one logical point top and bottom (a
// 1 pt border is devicePixelRatio rows), over the middle 20% of the width:
// where the label is, and where a round pill's curve still covers the top
// and bottom interior rows.

import { getElement } from "../framework"

export interface PillInk {
    box: { x: number; y: number; width: number; height: number }
    /** Device-pixel rows of the first and last ink row. */
    top: number
    bottom: number
    /** Device pixels of room above / below the ink, inside the scanned band. */
    above: number
    below: number
    /** Device pixels per logical point. */
    d: number
}

type Px = { r: number; g: number; b: number }

/** More than this summed channel difference from the background is ink. */
export function differsFrom(bg: Px) {
    return (p: Px) => Math.abs(p.r - bg.r) + Math.abs(p.g - bg.g) + Math.abs(p.b - bg.b) > 90
}

/** Measure the label ink of the pill with testID `boxId`. */
export function pillInk(boxId: string): PillInk | { error: string } {
    const el = getElement(boxId)
    if (!el) return { error: `${boxId} not found` }
    const box = el.getScreenRect()
    const d = magerie.getDevicePixelRatio()
    const x0 = Math.ceil((box.x + box.width * 0.4) * d)
    const x1 = Math.floor((box.x + box.width * 0.6) * d)
    const y0 = Math.ceil(box.y * d) + d
    const y1 = Math.floor((box.y + box.height) * d) - 1 - d
    const bg = magerie.readDevicePixel(Math.ceil((box.x + 2) * d), Math.round((box.y + box.height / 2) * d))
    if (!bg) return { error: `${boxId}: no framebuffer pixel` }
    const isInk = differsFrom(bg)
    let top = -1
    let bottom = -1
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const p = magerie.readDevicePixel(x, y)
            if (p && isInk(p)) {
                if (top < 0) top = y
                bottom = y
                break
            }
        }
    }
    if (top < 0) return { error: `${boxId}: no ink inside the box` }
    return { box, top, bottom, above: top - y0, below: y1 - bottom, d }
}

/** Room above and below may differ by 1.5 device px per point: a 0.75 pt
 *  center offset, which covers the ⌘ glyph's own shape and the baseline's
 *  device-pixel snap. The field bug was 9 device px at 2x. */
export function isBalanced(m: PillInk): boolean {
    return Math.abs(m.above - m.below) <= 1.5 * m.d
}
