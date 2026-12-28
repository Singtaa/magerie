// The actions need the settings store (the saved default), usePainting's
// recorded-stroke map (it OUTRANKS params in the regen, so a replacement must
// write there or the next regen restores the old stroke) and the param
// dispatch, which is why this sits above brushPreviewMenu.ts.
//
// Two entry points: in pointer mode BrushNode's preview View sees the
// right-click; in brush mode the node body is `pointerEvents: none`, so the
// graph handler hit-tests the preview rects instead.

import { useCallback, useEffect } from "react"
import { useSettingsOptional } from "../../settings"
import type { MutableRefObject } from "react"
import type { GraphNode, ContextMenuItem } from "../types"
import { brushPreviewMenuItems } from "./brushPreviewMenu"
import { setRecordedBrushPath, clearRecordedBrushPath, setUserDefaultPreviewStroke } from "../brushAutoPreview"
import type { ChangePhase } from "../../utils"
import type { PreviewStrokeValue } from "./types"

type RecordedStroke = {
    points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>
    sizeRatio: number
    aspect: number
    opacity: number
    strokeId: string
}

export interface UseBrushPreviewMenuArgs {
    latestNodesRef: MutableRefObject<GraphNode[]>
    onOpenContextMenuRef: MutableRefObject<((items: ContextMenuItem[], position: { x: number; y: number }) => void) | undefined>
    getRecordedStroke: (nodeId: string) => RecordedStroke | undefined
    setRecordedStroke: (nodeId: string, stroke: RecordedStroke | undefined) => void
    clearBrushPreview: (nodeId: string) => void
    handleParamChange: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void
}

export interface UseBrushPreviewMenuResult {
    /** Pointer mode. */
    openForNode: (nodeId: string, position: { x: number; y: number }) => void
    /** Brush mode: consulted before the selection / background menus. */
    buildForPoint: (pos: { x: number; y: number }) => ContextMenuItem[] | null
}

export function useBrushPreviewMenu(args: UseBrushPreviewMenuArgs): UseBrushPreviewMenuResult {
    const {
        latestNodesRef, onOpenContextMenuRef,
        getRecordedStroke, setRecordedStroke, clearBrushPreview, handleParamChange,
    } = args
    const settingsCtx = useSettingsOptional()
    const defaultStroke = settingsCtx?.settings?.defaultBrushPreviewStroke
    const saveDefaultStroke = useCallback((stroke: PreviewStrokeValue | undefined) => {
        settingsCtx?.updateSettings?.({ defaultBrushPreviewStroke: stroke })
    }, [settingsCtx])

    // nodeFactory runs outside React.
    useEffect(() => { setUserDefaultPreviewStroke(defaultStroke) }, [defaultStroke])

    const buildForNode = useCallback((nodeId: string): ContextMenuItem[] | null => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "brush") return null
        // What the preview SHOWS, by the regen's precedence: a just-painted
        // stroke lands in the live recording before the param.
        const live = getRecordedStroke(nodeId)
        const currentStroke: PreviewStrokeValue | undefined = live && live.points.length >= 2
            ? live
            : (node.params as { previewStroke?: PreviewStrokeValue } | undefined)?.previewStroke

        const applyStroke = (stroke: PreviewStrokeValue | undefined) => {
            // The preview prefers a live session's composite, which would
            // hide the regenerated stroke.
            clearBrushPreview(nodeId)
            if (stroke && stroke.points.length >= 2) {
                setRecordedStroke(nodeId, {
                    points: stroke.points,
                    sizeRatio: stroke.sizeRatio,
                    aspect: stroke.aspect,
                    opacity: stroke.opacity,
                    strokeId: stroke.strokeId ?? `default-${nodeId}`,
                })
                setRecordedBrushPath(nodeId, stroke.points, stroke.aspect, stroke.sizeRatio, stroke.opacity, stroke.strokeId)
            } else {
                setRecordedStroke(nodeId, undefined)
                clearRecordedBrushPath(nodeId)
            }
            // Quiet content write: saved and replayed, no undo entry.
            handleParamChange(nodeId, "previewStroke", stroke, "commit", true, true)
        }

        return brushPreviewMenuItems({ currentStroke, defaultStroke, applyStroke, saveDefault: saveDefaultStroke })
    }, [latestNodesRef, defaultStroke, saveDefaultStroke, getRecordedStroke, setRecordedStroke, clearBrushPreview, handleParamChange])

    const buildForPoint = useCallback((pos: { x: number; y: number }): ContextMenuItem[] | null => {
        // BACKWARDS: later nodes paint on top, so the last match is the one
        // under the cursor.
        const nodes = latestNodesRef.current
        for (let i = nodes.length - 1; i >= 0; i--) {
            const node = nodes[i]
            if (node.type !== "brush") continue
            const rect = magerie.findElementByTestId(`playback-image-${node.id}`)?.getScreenRect?.()
            if (!rect || rect.width <= 0 || rect.height <= 0) continue
            if (pos.x < rect.x || pos.x > rect.x + rect.width) continue
            if (pos.y < rect.y || pos.y > rect.y + rect.height) continue
            return buildForNode(node.id)
        }
        return null
    }, [latestNodesRef, buildForNode])

    const openForNode = useCallback((nodeId: string, position: { x: number; y: number }) => {
        const items = buildForNode(nodeId)
        if (items) onOpenContextMenuRef.current?.(items, position)
    }, [buildForNode, onOpenContextMenuRef])

    return { openForNode, buildForPoint }
}
