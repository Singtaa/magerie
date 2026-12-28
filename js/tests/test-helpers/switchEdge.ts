// switchEdge — how well an OFF Switch's pill shows against what it sits on,
// in DEVICE pixels (magerie.readDevicePixel; see pillInk.ts for why not
// readPixel).
//
// WCAG 1.4.11 asks 3:1 of the boundary that identifies a control. The pill's
// boundary is its outermost ring: sampled on the straight top edge, half a
// point inside the box (on the border when there is one, the fill when not),
// against the ground one and a half points above it. The column is the
// middle of the straight run, where the knob never reaches the edge.

import { getElement } from "../framework"

type Px = { r: number; g: number; b: number }

export interface SwitchEdge {
    /** WCAG contrast ratio, edge against ground. */
    ratio: number
    edge: Px
    ground: Px
}

function luminance(p: Px): number {
    const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
    return 0.2126 * lin(p.r) + 0.7152 * lin(p.g) + 0.0722 * lin(p.b)
}

export function contrastRatio(a: Px, b: Px): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
}

/** Measure the switch pill with testID `pillId` (38 x 22, off). */
export function switchEdge(pillId: string): SwitchEdge | { error: string } {
    const el = getElement(pillId)
    if (!el) return { error: `${pillId} not found` }
    const box = el.getScreenRect()
    if (Math.round(box.width) !== 38 || Math.round(box.height) !== 22) {
        return { error: `${pillId} is ${box.width} x ${box.height}, not the 38 x 22 pill` }
    }
    return boxEdge(pillId)
}

/** The same of any box with a straight top edge: a key cap, a chip. */
export function boxEdge(id: string): SwitchEdge | { error: string } {
    const el = getElement(id)
    if (!el) return { error: `${id} not found` }
    const box = el.getScreenRect()
    magerie.forceRender()
    const d = magerie.getDevicePixelRatio()
    const x = Math.floor((box.x + box.width / 2) * d)
    const edge = magerie.readDevicePixel(x, Math.floor((box.y + 0.5) * d))
    const ground = magerie.readDevicePixel(x, Math.floor((box.y - 1.5) * d))
    if (!edge || !ground) return { error: `${id}: no framebuffer pixel` }
    return { ratio: contrastRatio(edge, ground), edge, ground }
}
