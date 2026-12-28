// Drag-to-reorder a Subgraph wrapper's I/O ports.
//
// State lives HERE, not in the ports section with the grab handle: a port is
// two elements (the label row in `<Node>`'s PortsSection, the CIRCLE a sibling
// from GraphNodeSlot / `portPosition.ts`), and both must read the same
// displacement.
//
// The preview is LOCAL, not interim paramChanges: handleParamChange skips
// `setNodes` for interim writes, so nothing would repaint. One non-interim
// paramChange lands at the end, which is also the single undo entry.
//
// The permutation is `movePortSlot` in `board/reconcile.ts`, beside the
// reconcile that preserves the order across subgraph commits.

import { useCallback, useMemo, useRef, useState } from "react"
import type { PointerEvent, KeyboardEvent } from "../../styles"
import type { GraphNode } from "../../graph-model"
import type { PortSlot } from "../../document"
import { movePortSlot, portSlotDirectionIndex } from "../../board"
import { PORT_ROW_HEIGHT } from "../../graph-model"
import type { Element } from "../../magerie"
import { localPointer, type ChangePhase } from "../../utils"
import type { PortReorderPreview, SubgraphPortReorder } from "./types"

/** px. Below it a press is a click, so focusing the handle for the keyboard
 *  path doesn't nudge the order. As ReorderableList's DRAG_THRESHOLD. */
const DRAG_THRESHOLD = 5

/** Null for any other node type. */
function slotsOf(node: GraphNode): PortSlot[] | null {
    if (node.type !== "subgraph") return null
    const slots = (node.params as { portSlots?: PortSlot[] } | undefined)?.portSlots
    return Array.isArray(slots) ? slots : null
}

/**
 * `commit` is called at most once per gesture, always non-interim.
 */
export function useSubgraphPortReorder(
    node: GraphNode,
    commit: ((nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void) | undefined,
): SubgraphPortReorder {
    const [preview, setPreview] = useState<PortReorderPreview | null>(null)

    // Handlers are installed once and read refs; closing over state goes
    // stale mid-gesture.
    const nodeRef = useRef(node)
    nodeRef.current = node
    const commitRef = useRef(commit)
    commitRef.current = commit
    const dragRef = useRef<{
        direction: PortSlot["direction"]
        nodeId: string
        fromIndex: number
        startScreenY: number
        startLocalY: number
        body: Element | undefined | null
        count: number
        passedThreshold: boolean
    } | null>(null)
    const previewRef = useRef<PortReorderPreview | null>(null)
    previewRef.current = preview

    const endDrag = useCallback(() => {
        const drag = dragRef.current
        const live = previewRef.current
        dragRef.current = null
        setPreview(null)
        if (!drag || !live) return
        if (live.toIndex === live.fromIndex) return
        const slots = slotsOf(nodeRef.current)
        if (!slots) return
        const next = movePortSlot(slots, drag.direction, live.fromIndex, live.toIndex)
        if (next === slots) return
        commitRef.current?.(nodeRef.current.id, "portSlots", next, "commit")
    }, [])

    const onHandlePointerDown = useCallback((
        direction: PortSlot["direction"],
        slotNodeId: string,
        e: PointerEvent,
    ) => {
        // Otherwise the node body's pointer-down would move the wrapper.
        e.stopPropagation()
        const slots = slotsOf(nodeRef.current)
        if (!slots) return
        const count = slots.filter(s => s.direction === direction).length
        if (count < 2) return
        const fromIndex = portSlotDirectionIndex(slots, direction, slotNodeId)
        if (fromIndex < 0) return
        const body = magerie.findElementByTestId(`node-${nodeRef.current.id}`)

        dragRef.current = {
            direction,
            nodeId: slotNodeId,
            fromIndex,
            startScreenY: e.y,
            startLocalY: body ? localPointer(e, body).y : e.y,
            body,
            count,
            passedThreshold: false,
        }
        // Synchronously in the handler, never in an effect.
        e.currentTarget?.setPointerCapture?.()
    }, [])

    const onPointerMove = useCallback((e: PointerEvent) => {
        const drag = dragRef.current
        if (!drag) return
        if (!drag.passedThreshold) {
            if (Math.abs(e.y - drag.startScreenY) < DRAG_THRESHOLD) return
            drag.passedThreshold = true
        }
        // Use the stationary card's coordinates, since the handle moves in the preview.
        const dy = (drag.body ? localPointer(e, drag.body).y : e.y) - drag.startLocalY
        // Half a row of travel flips the slot.
        const slotDelta = Math.round(dy / PORT_ROW_HEIGHT)
        const toIndex = Math.max(0, Math.min(drag.count - 1, drag.fromIndex + slotDelta))
        setPreview({
            direction: drag.direction,
            nodeId: drag.nodeId,
            fromIndex: drag.fromIndex,
            toIndex,
            offsetY: dy,
        })
    }, [])

    const onPointerUp = useCallback(() => { endDrag() }, [endDrag])

    const moveByKeyboard = useCallback((
        direction: PortSlot["direction"],
        slotNodeId: string,
        delta: number,
    ) => {
        const slots = slotsOf(nodeRef.current)
        if (!slots) return
        const from = portSlotDirectionIndex(slots, direction, slotNodeId)
        if (from < 0) return
        const next = movePortSlot(slots, direction, from, from + delta)
        // Same reference for a clamped or no-op move: no undo entry.
        if (next === slots) return
        commitRef.current?.(nodeRef.current.id, "portSlots", next, "commit")
    }, [])

    const displacementFor = useCallback((direction: PortSlot["direction"], index: number): number => {
        const live = previewRef.current
        if (!live || live.direction !== direction) return 0
        const { fromIndex, toIndex } = live
        if (index === fromIndex) return live.offsetY
        if (fromIndex < toIndex && index > fromIndex && index <= toIndex) return -PORT_ROW_HEIGHT
        if (fromIndex > toIndex && index < fromIndex && index >= toIndex) return PORT_ROW_HEIGHT
        return 0
    }, [])

    const getHandleProps = useCallback((
        direction: PortSlot["direction"],
        slotNodeId: string,
    ) => ({
        onPointerDown: (e: PointerEvent) => onHandlePointerDown(direction, slotNodeId, e),
        onPointerMove,
        onPointerUp,
        onKeyDown: (e: KeyboardEvent) => {
            if (e.key === "ArrowUp") moveByKeyboard(direction, slotNodeId, -1)
            else if (e.key === "ArrowDown") moveByKeyboard(direction, slotNodeId, 1)
        },
    }), [onHandlePointerDown, onPointerMove, onPointerUp, moveByKeyboard])

    // Every generic <Node> takes this as `portReorder`; a fresh literal per
    // render defeats its memo and re-renders every node card.
    return useMemo(() => ({
        preview,
        displacementFor,
        getHandleProps,
        moveByKeyboard,
        isDragging: !!preview,
    }), [preview, displacementFor, getHandleProps, moveByKeyboard])
}
