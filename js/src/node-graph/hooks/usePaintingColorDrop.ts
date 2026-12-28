// Color Drop entries for usePainting. `getColorDropTarget` locates the active
// layer's texture + dims for the drag hook and the headless MCP fill;
// `commitColorDropFill` swaps in the fill and appends the undo Action.

import { useCallback } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode } from "../types"
import type { Layer } from "../../nodes"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { getActiveLayer } from "./usePainting"
import type { Action, ActionKind, ActionLog } from "../../actions"
import type { NativeSessionEntry } from "./usePainting"
import type { ActiveStrokes } from "./activeStrokes"

export interface UsePaintingColorDropOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    ensureNativeSessionRef: MutableRefObject<(nodeId: string, texW: number, texH: number, layerKey: string) => NativeSessionEntry | undefined>
    setActiveLayerTexture: (nodeId: string, newTextureId: string, opts?: { markMutation?: boolean; history?: boolean }) => void
    buildPaintAction: (rawNodeId: string, keys: ReadonlyArray<string>, label: string, kind: ActionKind, nativeSteps?: number) => Action
    actionLog: ActionLog
    activeStrokes: ActiveStrokes
}

export interface UsePaintingColorDropResult {
    getColorDropTarget: (nodeId: string) => {
        layerTextureId: string
        layerId: string | null
        canvasW: number
        canvasH: number
        alphaLock: boolean
    } | null
    commitColorDropFill: (nodeId: string, finalTextureId: string) => void
}

export function usePaintingColorDrop(options: UsePaintingColorDropOptions): UsePaintingColorDropResult {
    const {
        latestNodesRef, ensureNativeSessionRef, setActiveLayerTexture,
        buildPaintAction, actionLog, activeStrokes,
    } = options

    // The textureId is borrowed from the native session: never release it.
    const getColorDropTarget = useCallback((nodeId: string): {
        layerTextureId: string
        layerId: string | null
        canvasW: number
        canvasH: number
        alphaLock: boolean
    } | null => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "image") return null
        if (node.instanceOf) return null

        const layerInfo = getActiveLayer(node)
        const layerId = layerInfo?.layerId ?? null
        let alphaLock = false
        if (layerInfo) {
            const activeLayer = layerInfo.layers.find((l: Layer) => l.id === layerInfo.layerId)
            if (activeLayer?.locked) return null
            alphaLock = activeLayer?.alphaLock ?? false
        }

        const params = (node.params ?? {}) as Record<string, unknown>
        const canvasW = (params.canvasWidth as number) ?? (node.width ?? NODE_WIDTH)
        const canvasH = (params.canvasHeight as number) ?? (node.height ?? NODE_HEIGHT)
        const entry = ensureNativeSessionRef.current(nodeId, canvasW, canvasH, layerId ?? "")
        if (!entry) return null

        const nativeLayerId = entry.layerMap.get(layerId ?? "") ?? entry.layerMap.get("")
        if (!nativeLayerId) return null
        const layerTextureId = entry.session.layerTextureId(nativeLayerId)
        if (!layerTextureId || !magerie.gpu?.hasTexture(layerTextureId)) return null

        const handle = magerie.canvas?.get(entry.session.canvasId) ?? null
        const w = handle?.width ?? canvasW
        const h = handle?.height ?? canvasH
        return { layerTextureId, layerId, canvasW: w, canvasH: h, alphaLock }
    }, [latestNodesRef])

    // A paint Action, so Cmd+Z walks the native session's undo entry.
    const commitColorDropFill = useCallback((nodeId: string, finalTextureId: string) => {
        // As handleImageAction: committing mid-stroke would interleave undo
        // entries with the stroke's, and one Cmd+Z would no longer recover.
        if (activeStrokes.hasNode(nodeId)) return

        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        const layerInfo = getActiveLayer(node)
        const layerId = layerInfo?.layerId ?? null
        if (layerInfo) {
            const activeLayer = layerInfo.layers.find((l: Layer) => l.id === layerInfo.layerId)
            if (activeLayer?.locked) return
        }

        // Pushes the native undo entry that buildPaintAction's apply/revert
        // walk.
        setActiveLayerTexture(nodeId, finalTextureId)

        const key = `${nodeId}:${layerId ?? ""}`
        const action = buildPaintAction(nodeId, [key], "Color Drop", "color-drop")
        actionLog.append(action)
    }, [latestNodesRef, setActiveLayerTexture, buildPaintAction, actionLog, activeStrokes])


    return { getColorDropTarget, commitColorDropFill }
}
