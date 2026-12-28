// nodePaintSignal — "this node's paint session began or committed", per node.
//
// Per node, not a board-wide `paintOverlayVersion` bump (slotCtx: every slot
// re-renders), at a session's begin (end of beginStroke, and flushPaintDisplay
// on the first move) and its commit (#784 option 2,
// docs/pen-down-render-design.md). Readers, the painted slot only:
// - a brush node's preview: `isStrokeInProgress` (the single-layer canvas
//   keeps its composite id across begin/commit)
// - a node's first paint: binds its new session's composite
// - an image node under playback with a layer filter: the composite once its
//   session is active
// - at the commit: the slot's composite, the open Layers popover's thumbnails
//
// `painted` is its own channel, once a stroke frame: a Mesh node's preview
// redraws the picture its material wears as the stroke is made.

import { useCallback, useSyncExternalStore } from "react"
import type { NodePaintSignal } from "./types"

export function createNodePaintSignal(): NodePaintSignal {
    const revisions = new Map<string, number>()
    const listeners = new Map<string, Set<() => void>>()
    const begun = new Set<string>()
    const allListeners = new Set<() => void>()
    const paintedListeners = new Set<(nodeId: string) => void>()
    let allRevision = 0
    const notify = (nodeId: string) => {
        revisions.set(nodeId, (revisions.get(nodeId) ?? 0) + 1)
        allRevision++
        const set = listeners.get(nodeId)
        if (set) for (const listener of [...set]) listener()
        for (const listener of [...allListeners]) listener()
    }
    return {
        notify,
        markBegun: (nodeId: string) => { begun.add(nodeId) },
        flush: () => {
            if (begun.size === 0) return
            const ids = [...begun]
            begun.clear()
            for (const id of ids) notify(id)
        },
        revision: (nodeId: string) => revisions.get(nodeId) ?? 0,
        revisionAll: () => allRevision,
        subscribeAll: (listener: () => void) => {
            allListeners.add(listener)
            return () => { allListeners.delete(listener) }
        },
        painted: (nodeId: string) => {
            for (const listener of [...paintedListeners]) listener(nodeId)
        },
        subscribePainted: (listener: (nodeId: string) => void) => {
            paintedListeners.add(listener)
            return () => { paintedListeners.delete(listener) }
        },
        subscribe: (nodeId: string, listener: () => void) => {
            let set = listeners.get(nodeId)
            if (!set) { set = new Set(); listeners.set(nodeId, set) }
            set.add(listener)
            return () => {
                set!.delete(listener)
                if (set!.size === 0) listeners.delete(nodeId)
            }
        },
    }
}

const noSubscribe = () => () => {}
const noRevision = () => 0

/** Re-renders the caller on any node's signal while `enabled`: for a node that
 *  reads another node's paint (a timelapse of its source). No signal (a node
 *  mounted off the board): nothing to follow. */
export function useAnyPaintSignal(signal: NodePaintSignal | undefined, enabled: boolean): number {
    const on = enabled && !!signal
    return useSyncExternalStore(on ? signal!.subscribeAll : noSubscribe, on ? signal!.revisionAll : noRevision)
}

/** Re-renders the caller when `nodeId`'s paint signal fires; returns the
 *  revision (a memo-breaking value for a child that needs one). */
export function useNodePaintSignal(signal: NodePaintSignal, nodeId: string): number {
    const subscribe = useCallback((listener: () => void) => signal.subscribe(nodeId, listener), [signal, nodeId])
    const get = useCallback(() => signal.revision(nodeId), [signal, nodeId])
    return useSyncExternalStore(subscribe, get)
}
