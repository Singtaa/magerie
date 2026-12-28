// Break-away: a line catches at the full tolerance on the way in; once the
// pointer has passed through it, it lets go after a third of that, and stays
// off until the pointer has moved a full tolerance on.

import type { Axis, AxisLine } from "./types"

const BREAK_FRACTION = 1 / 3

export class BreakAway {
    private held: { x?: { value: number; side: number }; y?: { value: number; side: number } } = {}
    private off: { x?: { value: number; ref: number }; y?: { value: number; ref: number } } = {}

    /** Lines each axis skips now. */
    ignore(): { x?: number[]; y?: number[] } {
        return { x: this.off.x && [this.off.x.value], y: this.off.y && [this.off.y.value] }
    }

    /** After a snap. `ref`: any raw (unsnapped) coordinate of the gesture.
     *  True when ignore() changed: snap again with it. */
    update(lines: { x?: AxisLine; y?: AxisLine }, tol: number, ref: { x: number; y: number }): boolean {
        let changed = false
        for (const a of ["x", "y"] as Axis[]) {
            const off = this.off[a]
            if (off && Math.abs(ref[a] - off.ref) > tol) {
                this.off[a] = undefined
                changed = true
            }
            const l = lines[a]
            const h = this.held[a]
            if (!l) { this.held[a] = undefined; continue }
            const side = Math.sign(-l.d)
            if (!h || Math.abs(h.value - l.value) > 1e-3) {
                this.held[a] = { value: l.value, side }
            } else if (h.side === 0) {
                h.side = side
            } else if (side === -h.side && Math.abs(l.d) > tol * BREAK_FRACTION) {
                this.off[a] = { value: l.value, ref: ref[a] }
                this.held[a] = undefined
                changed = true
            }
        }
        return changed
    }
}
