// The points lasso's loop rule (docs/frame-points-lasso-design.md). Pure.

import type { VectorAnchor } from "../../graph-model"

/** The indices of the anchors inside `loop`, closed back to its start, by
 *  the even-odd rule: a loop that crosses itself holds each lobe, not the
 *  twist. Under three points there is no loop. Same space as the anchors. */
export function pointsInLoop(anchors: readonly VectorAnchor[], loop: readonly { x: number; y: number }[]): number[] {
    if (loop.length < 3) return []
    return anchors.flatMap((a, i) => (inLoop(a.x, a.y, loop) ? [i] : []))
}

/** A ray to the right crosses the loop an odd number of times. */
function inLoop(x: number, y: number, loop: readonly { x: number; y: number }[]): boolean {
    let inside = false
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i], b = loop[j]
        if ((a.y > y) !== (b.y > y) && x < a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside
    }
    return inside
}
