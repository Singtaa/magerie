import { useCallback, useRef } from "react"
import { useDrag } from "./useDrag"
import type { NodeDragStart, SelectModifiers } from "../types"
import type { PointerEvent } from "../../styles"
import { isContextClick } from "../../components"
import { useNodeStatus } from "../nodeStatus"
import { pressTime } from "../../utils"
import type { UseNodeShellOptions, UseNodeShellResult } from "./types"

const STOOD_DOWN: UseNodeShellResult["bodyHandlers"] = Object.freeze({})

export function useNodeShell(options: UseNodeShellOptions): UseNodeShellResult {
    const nodeTestId = `node-${options.nodeId}`
    const wasMultiSelectKeyRef = useRef(false)
    // The Ctrl/Cmd deselect waits for click-end: no outline flicker on Ctrl+drag.
    const wasAlreadySelectedRef = useRef(false)
    // Pointer-down modifiers: Ctrl may be released before the up.
    const savedModifiersRef = useRef<SelectModifiers>({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })
    const onContextMenuRef = useRef(options.onContextMenu)
    onContextMenuRef.current = options.onContextMenu
    const onSelectRef = useRef(options.onSelect)
    onSelectRef.current = options.onSelect
    const isSelectedRef = useRef(options.isSelected)
    isSelectedRef.current = options.isSelected
    const shouldYieldOnPointerDownRef = useRef(options.shouldYieldOnPointerDown)
    shouldYieldOnPointerDownRef.current = options.shouldYieldOnPointerDown

    const { isDragging: isDraggingLocal, handlers: dragHandlers } = useDrag({
        captureTestId: options.captureTestId ?? nodeTestId,
        onDragStart: (e) => {
            const modifiers: SelectModifiers = {
                metaKey: e.metaKey,
                ctrlKey: e.ctrlKey,
                shiftKey: e.shiftKey,
                altKey: e.altKey,
            }
            const isMultiSelectKey = e.metaKey || e.ctrlKey
            wasMultiSelectKeyRef.current = isMultiSelectKey
            savedModifiersRef.current = modifiers
            wasAlreadySelectedRef.current = !!isSelectedRef.current
            // Ctrl/Cmd only adds here; the deselect waits for click-end.
            onSelectRef.current(options.nodeId, {
                ...modifiers,
                addOnly: isMultiSelectKey,
            })
            options.onDragStart?.(options.nodeId, {
                screenX: e.x,
                screenY: e.y,
                // Cmd (Mac) / Ctrl (Windows) + drag moves a layer's content;
                // Alt keeps the instance drag, so the two never combine.
                layerMove: isMultiSelectKey && !e.altKey,
            })
        },
        onDrag: ({ dx, dy }, e) => {
            // shiftKey rides the move: under capture the graph's onPointerMove
            // never fires, so a shared modifiers ref would be stale. Alt+Shift
            // is the instance drag's track-drop narrowing, not a snap.
            options.onMove(options.nodeId, dx, dy, e.shiftKey && !e.altKey, e.x, e.y, e.shiftKey)
        },
        onDragEnd: (e, { hasMoved, unseenUp }) => {
            if (!hasMoved && !unseenUp) {
                if (wasMultiSelectKeyRef.current && wasAlreadySelectedRef.current) {
                    onSelectRef.current(options.nodeId, savedModifiersRef.current)
                } else if (!wasMultiSelectKeyRef.current) {
                    options.onClickEnd?.(options.nodeId, pressTime(e))
                }
                // A fresh node: addOnly already added it.
            }
            options.onDragEnd?.(options.nodeId)
        },
        onCaptureLost: () => {
            options.onCaptureLost?.(options.nodeId)
        },
    })

    const isDragging = options.isDragging ?? isDraggingLocal
    const bodyStandsDown = useNodeStatus().paintActive

    // Right-click is intercepted before useDrag.
    const wrappedOnPointerDown = useCallback((e: PointerEvent) => {
        if (isContextClick(e)) {
            e.stopPropagation()
            onContextMenuRef.current?.(options.nodeId, { x: e.x, y: e.y })
            return
        }
        if (shouldYieldOnPointerDownRef.current?.(e)) {
            return
        }
        dragHandlers.onPointerDown(e)
    }, [dragHandlers.onPointerDown, options.nodeId])

    const handlers = {
        onPointerDown: wrappedOnPointerDown,
        onPointerMove: dragHandlers.onPointerMove,
        onPointerUp: dragHandlers.onPointerUp,
        onLostPointerCapture: dragHandlers.onLostPointerCapture,
    }
    return {
        isDragging,
        dragHandlers: handlers,
        bodyStandsDown,
        bodyHandlers: bodyStandsDown ? STOOD_DOWN : handlers,
        nodeTestId,
    }
}
