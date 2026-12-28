// Skeleton-first mount (#917): a board of SKELETON_MIN_NODES or more mounts
// every slot as a placeholder, so the open's first frame paints the board's
// shape at once, then hydrates the slots a batch per frame, top row first.
// Each batch renders its own slots (boardSlots.ts) and never NodeGraph.
//
// The batch is sized by time, not count. Each batch's frame lays out and
// redraws the whole board (about 140 ms at 308 real nodes), so small batches
// on a large board spend more time drawing frames than mounting nodes: 24
// batches of 40 ms took 3.8 s to make 308 nodes real, where one whole mount
// painted them in 1.5 s. So a batch's JS is at least DRAW_SHARE times what the
// frame before it spent outside the batch (layout, render, the wait for the
// next frame), keeping drawing at a quarter of the hydration, and at most
// MAX_BATCH_MS, so a frame still lands every so often. Sized so, the 308-node
// board paints its placeholders at 114 ms and every node at 1.8 s in 3 or 4
// batches, where the whole mount painted at 1.6 s (bench-app --board, #917).
// Hydrating the whole rest in the second batch would paint every node about
// a placeholder frame after the whole mount, giving up the progress.
//
// Only the mount: a graph handed down later (an edit, undo, an agent's
// nodes) renders whole, as before. A board switch remounts NodeGraph, so a
// newly opened document gets its own skeleton.

import { useLayoutEffect, useMemo, useRef } from "react"
import { batchedUpdates } from "../../reconciler"
import { createBoardSlots, type BoardSlots } from "../boardSlots"
import { logBoardHydrated } from "../boardTiming"
import type { GraphNode } from "../types"

export const SKELETON_MIN_NODES = 50
const MIN_BATCH_MS = 40
const MAX_BATCH_MS = 400
const DRAW_SHARE = 4
const FIRST_BATCH = 16

/** Every board's slot store while mounted: the test harness drains them. */
const liveBoards = new Set<BoardSlots>()

/** Test seam: hydrate every placeholder on every mounted board now. */
export function _hydrateBoardsForTests(): void {
    for (const slots of liveBoards) slots.hydrateAll()
}

/** Reading order: rows top to bottom, each left to right. */
function hydrationOrder(nodes: readonly GraphNode[]): string[] {
    return [...nodes].sort((a, b) => (a.y - b.y) || (a.x - b.x)).map(n => n.id)
}

/** The board's slot store, with a skeleton mount begun when the first
 *  graph is large enough and `enabled`. `mountStartedAt`: NodeGraph's first
 *  body call, for the [Board] hydrated line. */
export function useSkeletonMount(nodes: readonly GraphNode[], enabled: boolean, mountStartedAt: () => number): BoardSlots {
    const startNodes = useRef(nodes)
    const slots = useMemo(() => {
        const s = createBoardSlots()
        // Before the first render's slots read it: they mount as placeholders.
        if (enabled && startNodes.current.length >= SKELETON_MIN_NODES) s.beginSkeleton(hydrationOrder(startNodes.current))
        return s
    }, [])  // eslint-disable-line react-hooks/exhaustive-deps -- once per mount

    useLayoutEffect(() => {
        liveBoards.add(slots)
        if (slots.pending().length === 0) return () => { liveBoards.delete(slots) }
        let timer: ReturnType<typeof setTimeout> | null = null
        let frames = 0
        let done = 0
        let spent = 0
        let lastEnd = 0
        let left = slots.pending().length
        const log: string[] = []
        const tick = () => {
            timer = null
            const t0 = Date.now()
            // Sized from the frame since the last batch (its layout, render
            // and wait), and from what a node has cost so far. A remainder
            // under half a batch joins it rather than paying a frame alone.
            let batch = FIRST_BATCH
            if (done > 0) {
                const perNode = Math.max(0.25, spent / done)
                const budget = Math.min(MAX_BATCH_MS, Math.max(MIN_BATCH_MS, DRAW_SHARE * (t0 - lastEnd)))
                batch = Math.max(1, Math.floor(budget / perNode))
            }
            if (left - batch < batch / 2) batch = left
            const before = left
            batchedUpdates(() => { left = slots.hydrateNext(batch) })
            frames++
            const prevEnd = lastEnd
            lastEnd = Date.now()
            done += before - left
            spent += lastEnd - t0
            log.push(`${before - left}n ${lastEnd - t0}ms${done > before - left ? ` after ${t0 - prevEnd}` : ""}`)
            if (left > 0) timer = setTimeout(tick, 0)
            else logBoardHydrated(startNodes.current.length, Date.now() - mountStartedAt(), frames, log.join(", "))
        }
        // setTimeout(0): each batch lands in its own frame (the timers phase
        // runs before layout and render), so the placeholders paint first.
        timer = setTimeout(tick, 0)
        return () => {
            if (timer !== null) clearTimeout(timer)
            liveBoards.delete(slots)
        }
    }, [slots])  // eslint-disable-line react-hooks/exhaustive-deps -- once per mount

    return slots
}
