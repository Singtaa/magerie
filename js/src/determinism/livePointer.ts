// Live-pointer catch-up's decisions (node-graph/hooks/paintLivePointer.ts)
// travel through here between the board and record/: the take records what
// catch-up decided, and a replay plays it back, since catch-up judges a live
// stroke against the physical pointer, which a take does not hold.

import type { LivePointerDecision } from "./types"

type Sink = (d: LivePointerDecision) => void
type Source = (stroke: string) => readonly LivePointerDecision[]

let sink: Sink | null = null
let source: Source | null = null

/** Record Mode: every decision catch-up makes goes to `fn` (the take). */
export function setLivePointerDecisionSink(fn: Sink | null): void {
    sink = fn
}

/** Record Mode replay: catch-up plays each stroke's decisions from `fn` in
 *  place of its own judgement, from the next stroke on. A stroke `fn` holds
 *  none for plays raw. Null: judge live. */
export function setLivePointerDecisionSource(fn: Source | null): void {
    source = fn
}

/** The sink in force, or null. */
export function livePointerDecisionSink(): Sink | null {
    return sink
}

/** The source in force, or null. */
export function livePointerDecisionSource(): Source | null {
    return source
}
