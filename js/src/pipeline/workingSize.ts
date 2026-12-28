// The graph's Working Size: one switch that makes every picture on the board
// at a share of its size, so a 4k board drags live at 1k. The scale lives in
// the native Pipeline (SetWorkingScale): every resolved output size is
// multiplied by it before a node runs, so a generator draws at
// `context.outputSize` and a filter follows its input with no code of its
// own. Dials are shares of the picture, not pixels, so Half looks like Full,
// only softer.
//
// What leaves the board (an export, a picture written to a file) renders at
// Full: wrap the read in `atFullSize`.

import type { UpToDateSource, WorkingScale } from "./types"

/** Full, Half, Quarter, Eighth. */
export const WORKING_SCALES: readonly WorkingScale[] = [1, 0.5, 0.25, 0.125]

export const WORKING_SCALE_LABELS: Readonly<Record<WorkingScale, string>> = {
    1: "Full",
    0.5: "Half",
    0.25: "Quarter",
    0.125: "Eighth",
}

/** A saved or scripted value: one of WORKING_SCALES, anything else Full. */
export function parseWorkingScale(raw: unknown): WorkingScale {
    return WORKING_SCALES.find(s => s === raw) ?? 1
}

/** Runs `read` with the graph at Full, then puts the Working Size back: the
 *  pass `read` runs (bringUpToDate) makes Full-size pictures, and the board
 *  goes back to its own size after. At Full already, just runs `read`. */
export function atFullSize<T>(pipeline: UpToDateSource, read: () => T): T {
    const scale = pipeline.getWorkingScale?.() ?? 1
    if (scale === 1 || !pipeline.setWorkingScale) return read()
    pipeline.setWorkingScale(1)
    try {
        return read()
    } finally {
        pipeline.setWorkingScale(scale)
    }
}
