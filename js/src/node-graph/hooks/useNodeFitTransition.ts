// Animates a node fit (Alt+F, Alt+Shift+F). The fit commits at once (state,
// the one undoable resizeNodes action, the document); only the display eases.
// Each fitted slot renders at a live rect from the interaction store, set to
// the old rect BEFORE the commit so the fitted size never flashes. Per frame
// only the fitted slots and their wires re-render: no NodeGraph render, no
// pipeline run, no texture work.
//
// A transition yields at once to a pointer gesture, another fit, or a change
// to a committed rect (undo, an agent), showing every node committed.
//
// A Frame's Alt+Shift+F scales the frame AND its members (rendered outside
// the slot) uniformly about its centre: `scaleContent` hands the store the
// committed members' offset to the shown rect, exact because the plan scaled
// every member by one factor about one centre.

import { useCallback, useEffect, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import type { FrameContentOffset, NodeInteractionStore, NodeLiveRect } from "../interactionStore"
import { easeOutCubic, rectPathLength, transitionDurationMs, viewTransitionNow } from "../viewTransition"
import { startViewTransitionDiag } from "../viewTransitionDiag"
import type { NodeFitTrack, UseNodeFitTransitionOptions, UseNodeFitTransitionResult } from "./types"

type Track = NodeFitTrack

/** The committed members of a frame committed at `to`, shown as if the
 *  frame were at `shown` (same aspect: a uniform scale). */
function contentOffset(shown: NodeLiveRect, to: NodeLiveRect): FrameContentOffset {
    return { dx: shown.x - to.x, dy: shown.y - to.y, scale: shown.width / Math.max(1e-9, to.width), ox: to.x, oy: to.y }
}

function hasRect(n: GraphNode | undefined, r: NodeLiveRect): boolean {
    return !!n && n.x === r.x && n.y === r.y && (n.width ?? NODE_WIDTH) === r.width && (n.height ?? NODE_HEIGHT) === r.height
}

/** Under two frames is a jump. */
const MIN_ANIMATED_MS = 32

export function useNodeFitTransition(options: UseNodeFitTransitionOptions): UseNodeFitTransitionResult {
    const { latestNodesRef, nodeMapRef, dragLayerBumpRef, wireGestureNodeIdsRef, setWireGestureNodeIds, store } = options
    const enabledRef = useRef(options.enabled)
    enabledRef.current = options.enabled

    const runningRef = useRef<{ token: number; tracks: Track[] } | null>(null)
    const tokenRef = useRef(0)

    /** Keeps nodeMapRef (wires, hit tests) on the shown rect, written BEFORE
     *  the store notifies: on this LegacyRoot a notify outside a batch (every
     *  frame callback) renders the slot inside setLiveRect, so anything the
     *  slot reads must already hold the new rect. Port positions read the
     *  store's live rect itself (usePortPositions' liveRectOf), so the dots
     *  follow the body even where a NodeGraph render rebuilt nodeMapRef from
     *  the committed nodes (the fit's own commit does). */
    const showRect = useCallback((nodeId: string, rect: NodeLiveRect | null, content?: FrameContentOffset) => {
        const shown = rect ?? (() => {
            const n = latestNodesRef.current.find(m => m.id === nodeId)
            return n ? { x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT } : null
        })()
        const existing = nodeMapRef.current.get(nodeId)
        if (existing && shown) nodeMapRef.current.set(nodeId, { ...existing, ...shown })
        store.setLiveRect(nodeId, rect, content)
    }, [store, latestNodesRef, nodeMapRef])

    /** Every node back on its committed rect, wires included. */
    const finish = useCallback(() => {
        const run = runningRef.current
        if (!run) return
        runningRef.current = null
        for (const t of run.tracks) showRect(t.nodeId, null)
        dragLayerBumpRef.current?.()
        wireGestureNodeIdsRef.current = null
        setWireGestureNodeIds(null)
    }, [showRect, dragLayerBumpRef, wireGestureNodeIdsRef, setWireGestureNodeIds])

    const beginNodeFitTransition = useCallback((fits: ReadonlyArray<NodeFitTrack>) => {
        finish()
        const gestureActive = typeof magerie !== "undefined" && magerie.window?.isPointerCaptured?.() === true
        if (!enabledRef.current || gestureActive || typeof requestAnimationFrame !== "function") return
        let path = 0
        for (const f of fits) path = Math.max(path, rectPathLength(f.from, f.to))
        const durationMs = transitionDurationMs(path)
        if (fits.length === 0 || durationMs < MIN_ANIMATED_MS) return

        const token = ++tokenRef.current
        const tracks: Track[] = fits.map(f => ({ nodeId: f.nodeId, from: f.from, to: f.to, scaleContent: f.scaleContent }))
        runningRef.current = { token, tracks }
        // Shown at the old rects before the fit commits: no flash.
        for (const t of tracks) showRect(t.nodeId, t.from, t.scaleContent ? contentOffset(t.from, t.to) : undefined)
        const ids = new Set(tracks.map(t => t.nodeId))
        wireGestureNodeIdsRef.current = ids
        setWireGestureNodeIds(ids)

        const diag = startViewTransitionDiag("fit", durationMs)
        let start: number | null = null
        const step = (now: number) => {
            const run = runningRef.current
            if (!run || run.token !== token) {
                diag?.end("yielded")
                return
            }
            diag?.frameStart(now)
            // Yield to a gesture, or to any change of a committed rect.
            const gesture = typeof magerie !== "undefined" && magerie.window?.isPointerCaptured?.() === true
            const byId = new Map(latestNodesRef.current.map(n => [n.id, n]))
            if (gesture || !tracks.every(t => hasRect(byId.get(t.nodeId), t.to))) {
                finish()
                diag?.end("yielded")
                return
            }
            const t0 = viewTransitionNow(now)
            if (start === null) start = t0
            const u = (t0 - start) / durationMs
            if (u >= 1) {
                finish()
                diag?.end("landed")
                return
            }
            const e = easeOutCubic(u)
            for (const t of tracks) {
                const shown = {
                    x: t.from.x + (t.to.x - t.from.x) * e,
                    y: t.from.y + (t.to.y - t.from.y) * e,
                    width: t.from.width + (t.to.width - t.from.width) * e,
                    height: t.from.height + (t.to.height - t.from.height) * e,
                }
                showRect(t.nodeId, shown, t.scaleContent ? contentOffset(shown, t.to) : undefined)
            }
            dragLayerBumpRef.current?.()
            diag?.frameEnd()
            requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    }, [finish, showRect, latestNodesRef, dragLayerBumpRef, wireGestureNodeIdsRef, setWireGestureNodeIds])

    // A transition must not outlive the board.
    useEffect(() => () => { runningRef.current = null }, [])

    const isNodeFitTransitioning = useCallback(() => runningRef.current !== null, [])

    return { beginNodeFitTransition, isNodeFitTransitioning }
}
