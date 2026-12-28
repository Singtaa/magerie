// One image-node stroke can invalidate many brush nodes (the MAL library doc
// wires one painted node into 15 via in-shape), and running every replay in
// one callback stalled pen-lift 330-360 ms. BrushNodes enqueue here and the
// queue drains ONE job (~20 ms) per frame. Jobs coalesce per node, latest
// wins, so a slider drag doesn't pile up stale replays.

import { registerSuiteGlobal } from "../../utils"

type RegenJob = () => void
/** Schedules `drain`; may return a cancel for it. */
type Scheduler = (drain: () => void) => (() => void) | void

const queue = new Map<string, RegenJob>()
let drainScheduled = false
// The scheduled drain's cancel: a queue emptied by cancelBrushRegen (the last
// node unmounted) takes its drain with it, so no timer outlives the nodes (#897).
let cancelDrain: (() => void) | null = null
// Bumped by a reset: a drain scheduled before it is a no-op when it fires, so
// it can neither run a later owner's jobs nor clear its drainScheduled.
let generation = 0

// setTimeout(0), not rAF: JSRuntime::TickTimers snapshots due timers BEFORE
// firing, so a 0 ms timer set inside a callback lands on the NEXT tick: one
// job per frame. And timers, unlike rAF, are pumped by magerie.advanceTime in
// the test harness.
const defaultScheduler: Scheduler = (drain) => {
    const timer = setTimeout(drain, 0)
    return () => clearTimeout(timer)
}
let scheduler: Scheduler = defaultScheduler

/** Replaces a pending job; runs on a later frame. */
export function enqueueBrushRegen(nodeId: string, job: RegenJob): void {
    queue.set(nodeId, job)
    if (!drainScheduled) {
        drainScheduled = true
        scheduleDrain()
    }
}

function scheduleDrain(): void {
    const scheduledIn = generation
    // Named for the #897 timer allowlist (keyed by the callback's name):
    // suite-globals-brush-regen leaves one pending on purpose.
    cancelDrain = scheduler(function drainBrushRegen() {
        cancelDrain = null
        if (scheduledIn === generation) drainOne()
    }) ?? null
}

function reset(): void {
    cancelDrain?.()
    cancelDrain = null
    queue.clear()
    drainScheduled = false
    generation++
}

/** On unmount, or a superseding sync regen. The last job's cancel takes
 *  the drain with it. */
export function cancelBrushRegen(nodeId: string): void {
    queue.delete(nodeId)
    if (queue.size === 0 && drainScheduled) reset()
}

/** Test inspection. */
export function _brushRegenQueueSizeForTests(): number {
    return queue.size
}

function drainOne(): void {
    const first = queue.entries().next()
    if (first.done) {
        drainScheduled = false
        return
    }
    const [nodeId, job] = first.value
    queue.delete(nodeId)
    try {
        job()
    } finally {
        if (queue.size > 0) {
            scheduleDrain()
        } else {
            drainScheduled = false
        }
    }
}

/** Returns a restore function. */
export function _setBrushRegenSchedulerForTests(fn: Scheduler): () => void {
    scheduler = fn
    return () => {
        scheduler = defaultScheduler
        reset()
    }
}

/** A job queued for the node, not run yet. */
export function hasBrushRegenPending(nodeId: string): boolean {
    return queue.has(nodeId)
}

export function _resetBrushRegenQueueForTests(): void {
    reset()
}

// A suite that ends with a regen queued (a Brush node mounted, then
// unmounted) leaves its drain timer pending: suites run back to back without
// a timer tick, and the next suite's first enqueue found drainScheduled set
// and scheduled nothing (brush-regen-queue after the brush preview files).
registerSuiteGlobal("brush regen queue", {
    capture: () => ({ jobs: [...queue.keys()], drainScheduled }),
    restore: () => reset(),
})
