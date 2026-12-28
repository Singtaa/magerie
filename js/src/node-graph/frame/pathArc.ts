// An ellipse path with a new arc (vector/arc.ts): its anchors made again
// from the ellipse read back out of them. A turned path turns about its
// anchors' box centre, and a new arc moves that centre, so the new anchors
// shift by (I - R)(c0 - c1) and the ellipse draws where it did.

import type { VectorPath, EllipseArc } from "../../graph-model"
import { arcAnchors, fitEllipseFrame } from "../../vector"
import { anchorBoxCentre } from "../../pipeline-core"

/** The path with `patch` over its arc, or null when it has no arc or its
 *  anchors miss that arc (a point edit, a shear). */
export function pathWithArc(p: VectorPath, patch: Partial<EllipseArc>): VectorPath | null {
    if (!p.arc) return null
    const frame = fitEllipseFrame(p.anchors, p.arc)
    if (!frame) return null
    const arc = { ...p.arc, ...patch }
    const made = arcAnchors(frame, arc)
    let anchors = made.anchors
    if (p.rotation) {
        const c0 = anchorBoxCentre(p.anchors), c1 = anchorBoxCentre(anchors)
        const cos = Math.cos(p.rotation), sin = Math.sin(p.rotation)
        const dx = c0.x - c1.x, dy = c0.y - c1.y
        const sx = dx - (cos * dx - sin * dy), sy = dy - (sin * dx + cos * dy)
        anchors = anchors.map(a => ({ ...a, x: a.x + sx, y: a.y + sy }))
    }
    return { ...p, anchors, closed: made.closed, arc }
}
