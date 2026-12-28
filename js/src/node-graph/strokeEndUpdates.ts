// A stroke end's React updates, deferred past the pen-up (so its last dabs
// present first) and run as ONE batch. One 0 ms timer each was one render
// each, a LegacyRoot renders a setState outside input on its own, 17-30 +
// 8-11 ms on Windows at every lift (try/931). Left in it: onPaintStroke and
// the painted nodes' paint signal (#784), which renders their slots only.
// The board that painted runs what is still owed when it unmounts
// (flushStrokeEndUpdates): onPaintStroke bumps the paint version that marks
// the document dirty, so it must not be dropped, nor fire later inside
// whatever runs next (#897). So does an agent's read of a node's output
// (mcp bringUpToDate), or it answers with the picture from before the stroke.

import { batchedUpdates } from "../reconciler"

const pending: Array<() => void> = []
let timer: ReturnType<typeof setTimeout> | null = null

export function deferStrokeEndUpdate(update: () => void): void {
    pending.push(update)
    if (timer === null) timer = setTimeout(runStrokeEndUpdates, 0)
}

/** Run the deferred updates now, once, with their timer gone (a painting
 *  board's unmount, an agent's read). Nothing pending: a no-op. */
export function flushStrokeEndUpdates(): void {
    if (timer === null) return
    clearTimeout(timer)
    runStrokeEndUpdates()
}

function runStrokeEndUpdates(): void {
    timer = null
    const updates = pending.splice(0)
    let failure: unknown = null
    batchedUpdates(() => {
        for (const update of updates) {
            try { update() } catch (e) { failure ??= e }
        }
    })
    if (failure !== null) throw failure
}
