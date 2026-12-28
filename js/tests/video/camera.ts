// Camera solving for demo videos. Keys frame BOUNDS resolved from the shot's
// authored layout, never live node state and never raw coordinates: a key must
// be able to frame a node's slot before that node exists, or the camera settles
// and then the node pops in off-centre.

import type { BBox, Ease, Shot } from "./types"

/** Composition aspect. The camera box is expanded to match it so the fit is
 *  exact in both axes: without this a tall narrow subject (a node showing its
 *  full parameter stack) fits on height and leaves the frame two-thirds empty,
 *  and the amount of slack changes shot to shot. */
const COMP_ASPECT = 1280 / 720

/** Grow a box to the target aspect, keeping its centre. Only ever expands, so
 *  the subject stays fully inside. */
function toAspect(b: BBox, aspect: number): BBox {
    const w = b.maxX - b.minX, h = b.maxY - b.minY
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2
    const [outW, outH] = w / h < aspect ? [h * aspect, h] : [w, w / aspect]
    return {
        minX: cx - outW / 2, maxX: cx + outW / 2,
        minY: cy - outH / 2, maxY: cy + outH / 2,
    }
}

export function boundsOf(shot: Shot, ids: string[], pad: number): BBox {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const id of ids) {
        const l = shot.layout[id]
        if (!l) continue
        minX = Math.min(minX, l.x); minY = Math.min(minY, l.y)
        maxX = Math.max(maxX, l.x + l.w); maxY = Math.max(maxY, l.y + l.h)
    }
    const w = maxX - minX, h = maxY - minY
    return toAspect({
        minX: minX - w * pad, minY: minY - h * pad,
        maxX: maxX + w * pad, maxY: maxY + h * pad,
    }, COMP_ASPECT)
}

export function applyEase(kind: Ease | undefined, u: number): number {
    const t = Math.max(0, Math.min(1, u))
    switch (kind) {
        case "inOut": return t * t * (3 - 2 * t)          // smoothstep
        case "out":   return 1 - (1 - t) * (1 - t)        // quadratic
        // Cursor motion. Human pointing is ballistic then corrective: it leaves
        // fast and spends most of the time settling onto the target. A cubic
        // ease-out is the closest single-phase fit, and it reads as a flick
        // rather than a UI tween. Smoothstep is wrong here: its slow start
        // makes a deliberate reach look sluggish.
        case "outCubic": return 1 - Math.pow(1 - t, 3)
        default:      return t
    }
}

export function lerpBox(a: BBox, b: BBox, u: number): BBox {
    const m = (p: number, q: number) => p + (q - p) * u
    return {
        minX: m(a.minX, b.minX), minY: m(a.minY, b.minY),
        maxX: m(a.maxX, b.maxX), maxY: m(a.maxY, b.maxY),
    }
}

/** The framed box at time t: the settled box of the last-started key, eased
 *  toward it from the previous key's box while the move is in flight. */
export function cameraBoxAt(shot: Shot, t: number): BBox {
    let idx = 0
    for (let i = 0; i < shot.camera.length; i++) {
        if (t >= shot.camera[i].at) idx = i
    }
    const key = shot.camera[idx]
    const target = boundsOf(shot, key.frame, key.pad)
    if (idx === 0 || key.dur <= 0 || t >= key.at + key.dur) return target
    const prev = shot.camera[idx - 1]
    const from = boundsOf(shot, prev.frame, prev.pad)
    return lerpBox(from, target, applyEase(key.ease, (t - key.at) / key.dur))
}
