/**
 * Per-graph Action Bar slot state: an `ActionBarData` (10 sparse slots of
 * mixed kinds: nodeGroup / color / lasso / brush). The caller seeds `initial`
 * from the active graph's persisted bar (`DocumentWorkspace.actionBar` at the
 * root, the subgraph sidecar otherwise), persists `onChange`, and owns the
 * per-kind assign/recall logic, which needs graph internals. This hook only
 * stores slots.
 *
 * Re-seeds when the `initial` reference changes: pass a stable reference per
 * graph level.
 */

import { useState, useCallback, useEffect, useRef } from "react"
import type { ActionBarData, ActionBarSlot } from "../../action-bar"
import { ACTION_BAR_SLOT_COUNT, normalizeActionBar } from "../../action-bar"
import type { UseActionBarOptions, UseActionBarResult } from "./types"

export function useActionBar(options: UseActionBarOptions = {}): UseActionBarResult {
    const { initial, onChange } = options

    const [data, setData] = useState<ActionBarData>(() => normalizeActionBar(initial))

    // Mirror into a ref so setSlot/getSlot read the latest snapshot without a
    // state-updater callback (which must stay pure) and without stale closures
    // inside keybinding handlers.
    const dataRef = useRef(data)
    dataRef.current = data

    const initialRef = useRef(initial)
    useEffect(() => {
        if (initialRef.current === initial) return
        initialRef.current = initial
        const next = normalizeActionBar(initial)
        setData(next)
        dataRef.current = next
    }, [initial])

    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange

    const setSlot = useCallback((index: number, slot: ActionBarSlot | null) => {
        if (index < 0 || index >= ACTION_BAR_SLOT_COUNT) return
        const slots = dataRef.current.slots.slice()
        slots[index] = slot
        const next: ActionBarData = { slots }
        dataRef.current = next
        setData(next)
        onChangeRef.current?.(next)
    }, [])

    const getSlot = useCallback((index: number): ActionBarSlot | null => {
        if (index < 0 || index >= ACTION_BAR_SLOT_COUNT) return null
        return dataRef.current.slots[index] ?? null
    }, [])

    return { data, slots: data.slots, setSlot, getSlot }
}
