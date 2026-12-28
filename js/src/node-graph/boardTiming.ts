// The board's own timing lines, the way [Startup] Timing reports the launch.
// Native's half of each (layout, the frame's render) is in the [UPDATE-SPIKE]
// / [RENDER-SPIKE] lines that follow under MAGERIE_UPDATE_SPIKE_US;
// scripts/bench-app.mjs --board reads both.
//
//   [Board] mounted <n> nodes: <ms> ms (render + commit)
//     A large board's mount (#917), always: from NodeGraph's first body call
//     to its mount layout effect. Boards of BOARD_TIMING_MIN_NODES or more
//     only: below it the open never hitched, and the suite mounts thousands
//     of small boards.
//   [Board] hydrated <n> nodes: <ms> ms over <f> frames
//     A skeleton mount's end (#917, hooks/useSkeletonMount.ts).
//   [Board] commit <action>: <ms> ms (NodeGraph renders <k>, slot renders <s>)
//     One committed board action through the app's history (#960), with
//     MAGERIE_UPDATE_SPIKE_US set only: the history apply and the renders it
//     causes, and what rendered. The apply runs under flushSync then: an
//     input event or an agent request is one React batch (reconciler
//     README), which would otherwise render after the line, outside it.

import { getNodeGraphRenderCount } from "./NodeGraphDebugState"
import { flushSync } from "../reconciler"

const BOARD_TIMING_MIN_NODES = 50

export function logBoardMounted(nodeCount: number, ms: number): void {
    if (nodeCount < BOARD_TIMING_MIN_NODES) return
    console.log(`[Board] mounted ${nodeCount} nodes: ${ms} ms (render + commit)`)
}

/** `[Board] hydrated <n> nodes: <ms> ms over <f> frames`: a skeleton mount
 *  (#917) from NodeGraph's first body call to the last batch's commit. */
export function logBoardHydrated(nodeCount: number, ms: number, frames: number, batches = ""): void {
    console.log(`[Board] hydrated ${nodeCount} nodes: ${ms} ms over ${frames} frames${batches ? ` (${batches})` : ""}`)
}

let slotRenders = 0
/** GraphNodeSlot's body calls it once per render. */
export function countSlotRender(): void {
    slotRenders++
}

let commitTimingOn: boolean | null = null
function commitTiming(): boolean {
    if (commitTimingOn === null) commitTimingOn = !!magerie.getenv?.("MAGERIE_UPDATE_SPIKE_US")
    return commitTimingOn
}

/** Runs `apply`; with the spike logs on, prints the commit's line. */
export function timeBoardCommit<T>(action: string, apply: () => T): T {
    if (!commitTiming()) return apply()
    const t0 = Date.now(), boards = getNodeGraphRenderCount(), slots = slotRenders
    const result = flushSync(apply) as T
    console.log(`[Board] commit ${action}: ${Date.now() - t0} ms (NodeGraph renders ${getNodeGraphRenderCount() - boards}, slot renders ${slotRenders - slots})`)
    return result
}
