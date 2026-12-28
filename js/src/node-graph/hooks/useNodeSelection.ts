/**
 * Selection LOGIC; the state lives in a NodeInteractionStore.
 *   - Standalone (no `store`): a private store the caller subscribes to.
 *   - Store-backed: writes to the shared store without subscribing; per-node
 *     subscribers re-render, never the caller. `selectedNodeIds` is then the
 *     store's LIVE set: right at event time, not render-reactive.
 */

import { useCallback, useRef, useSyncExternalStore } from "react"
import type { SelectModifiers } from "../types"
import type { Command, CommandResult, ExecuteOptions } from "../../commands"
import { createSelectionCommand, type SelectionContext } from "../commands"
import { NodeInteractionStore } from "../interactionStore"
import type { UseNodeSelectionOptions, UseNodeSelectionResult } from "./types"

const NOOP_SUBSCRIBE = () => () => {}
const EMPTY_SNAPSHOT: ReadonlySet<string> = new Set<string>()
const EMPTY_GET_SNAPSHOT = () => EMPTY_SNAPSHOT

export function useNodeSelection(options: UseNodeSelectionOptions = {}): UseNodeSelectionResult {
    const { onSelectionChange, execute, store: externalStore } = options

    const privateStoreRef = useRef<NodeInteractionStore | null>(null)
    if (!externalStore && !privateStoreRef.current) {
        privateStoreRef.current = new NodeInteractionStore()
    }
    const store = externalStore ?? privateStoreRef.current!

    // Store mode wires a no-op subscription, keeping hook order unconditional.
    const reactive = !externalStore
    const reactiveSelection = useSyncExternalStore(
        reactive ? cb => store.subscribeSelection(cb) : NOOP_SUBSCRIBE,
        reactive ? () => store.getSelection() : EMPTY_GET_SNAPSHOT,
    )

    const storeRef = useRef(store)
    storeRef.current = store
    const onSelectionChangeRef = useRef(onSelectionChange)
    onSelectionChangeRef.current = onSelectionChange

    const setSelectedNodeIds = useCallback(
        (ids: Set<string>) => {
            storeRef.current.setSelection(ids)
            onSelectionChangeRef.current?.(ids)
        },
        []
    )

    // Reads the store, so the callback stays stable and a new selection
    // doesn't hand every Node a new onSelect.
    const applySelectionChange = useCallback(
        (newSelection: Set<string>) => {
            const current = storeRef.current.getSelection()
            if (setsEqual(current, newSelection)) {
                return
            }

            if (execute) {
                const cmd = createSelectionCommand(new Set(current), newSelection)
                execute(cmd, { tryMerge: true })
            } else {
                setSelectedNodeIds(newSelection)
            }
        },
        [execute, setSelectedNodeIds]
    )

    const handleNodeSelect = useCallback(
        (nodeId: string, modifiers: SelectModifiers) => {
            const { metaKey, ctrlKey, addOnly } = modifiers
            const isMultiSelectKey = metaKey || ctrlKey
            const current = storeRef.current.getSelection()

            let newSelection: Set<string>

            if (addOnly) {
                // Drag start: ensure it's selected, never toggle or clear.
                if (current.has(nodeId)) {
                    return
                }
                newSelection = new Set(current)
                newSelection.add(nodeId)
            } else if (isMultiSelectKey) {
                newSelection = new Set(current)
                if (newSelection.has(nodeId)) {
                    newSelection.delete(nodeId)
                } else {
                    newSelection.add(nodeId)
                }
            } else {
                // Keep the selection, so a multi-drag works.
                if (current.has(nodeId)) {
                    return
                }
                newSelection = new Set([nodeId])
            }

            applySelectionChange(newSelection)
        },
        [applySelectionChange]
    )

    const handleNodeClickEnd = useCallback(
        (nodeId: string) => {
            const current = storeRef.current.getSelection()
            if (current.has(nodeId) && current.size > 1) {
                applySelectionChange(new Set([nodeId]))
            }
        },
        [applySelectionChange]
    )

    const clearSelection = useCallback(() => {
        if (storeRef.current.getSelection().size === 0) return
        applySelectionChange(new Set())
    }, [applySelectionChange])

    const selectNodes = useCallback(
        (nodeIds: string[]) => {
            applySelectionChange(new Set(nodeIds))
        },
        [applySelectionChange]
    )

    const selectAll = useCallback(
        (allNodeIds: string[]) => {
            applySelectionChange(new Set(allNodeIds))
        },
        [applySelectionChange]
    )

    // Reads the store: a stable identity.
    const isSelected = useCallback(
        (nodeId: string) => storeRef.current.isSelected(nodeId),
        []
    )

    return {
        selectedNodeIds: reactive ? reactiveSelection : store.getSelection(),
        handleNodeSelect,
        handleNodeClickEnd,
        clearSelection,
        selectNodes,
        selectAll,
        isSelected,
        setSelectedNodeIds,
    }
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    if (a.size !== b.size) return false
    for (const item of a) {
        if (!b.has(item)) return false
    }
    return true
}
