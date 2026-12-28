// The selected points of the path whose points are open
// (docs/frame-multi-point-design.md). Anchors have no ids, so a selection is
// indices, valid only while the path keeps its id and its anchor count: an
// undo or a redo that changes the count drops it. Board state: not saved,
// not undoable.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import type { VectorPath } from "../../graph-model"

const NONE: ReadonlySet<number> = new Set()

export interface PointSelection {
    /** The selected indices into the path's anchors as they are now. */
    selected: ReadonlySet<number>
    /** The same for handlers, set at once by `set` and `clear`, so a press
     *  that selects sees its own selection before the next render. */
    selectedRef: MutableRefObject<ReadonlySet<number>>
    /** Replaces the selection. `count`: the anchor count it is for, when an
     *  edit in flight changes it (an insert names the count after it). */
    set: (indices: Iterable<number>, count?: number) => void
    clear: () => void
}

export function usePointSelection(path: VectorPath | null): PointSelection {
    const [state, setState] = useState<{ pathId: string; count: number; indices: ReadonlySet<number> } | null>(null)
    const pathId = path?.id ?? null
    useEffect(() => {
        setState(null)
    }, [pathId])
    const selected = state && path && state.pathId === path.id && state.count === path.anchors.length ? state.indices : NONE
    const selectedRef = useRef(selected)
    selectedRef.current = selected
    const pathRef = useRef(path)
    pathRef.current = path
    const set = useCallback((indices: Iterable<number>, count?: number) => {
        const p = pathRef.current
        if (!p) return
        const next: ReadonlySet<number> = new Set(indices)
        const n = count ?? p.anchors.length
        setState(next.size === 0 ? null : { pathId: p.id, count: n, indices: next })
        if (n === p.anchors.length) selectedRef.current = next
    }, [])
    const clear = useCallback(() => {
        setState(null)
        selectedRef.current = NONE
    }, [])
    return useMemo(() => ({ selected, selectedRef, set, clear }), [selected, set, clear])
}
