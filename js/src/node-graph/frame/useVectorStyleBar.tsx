// The raster-action half of the vector style bar: the Stamp / Bake target, the
// Stamp pressure editor and the stamp. Style editing is graph state in
// NodeGraph; this keeps the brush / Color Drop imports out of it.

import React, { useCallback, useMemo, useState } from "react"
import { BrushCurveEditor } from "../controls"
import type { CurvePoint, BrushSettingsSource } from "../../brush"
import { stampPathStroke, resolveStampTargetNode, resolveBakeTargetNode } from "../stampPathStroke"
import { parseFill } from "../../vector"
import { restDrawnAnchors } from "../../pipeline-core"
import { generateGuid, paintToSolid } from "../../graph-model"
import type { VectorPath } from "../../graph-model"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import type { UsePaintingResult } from "../hooks/types"

// x = position along the stroke (0..1), y = pen pressure: tapers over the
// first and last quarter, so it reads as a brushstroke, not a sausage.
export const DEFAULT_STAMP_PRESSURE_CURVE: CurvePoint[] = [
    { x: 0, y: 0 }, { x: 0.25, y: 1 }, { x: 0.75, y: 1 }, { x: 1, y: 0 },
]

export interface UseVectorStyleBarOptions {
    /** Raster actions need exactly one. */
    selectedVectorPathIds: Set<string>
    vectorPaths: VectorPath[]
    nodes: GraphNode[]
    connections: Connection[]
    /** Read when the user stamps. */
    brushSettings: BrushSettingsSource
    getColorDropTarget: UsePaintingResult["getColorDropTarget"]
    commitColorDropFill: UsePaintingResult["commitColorDropFill"]
    emitAction: (action: NodeGraphAction) => void
}

export interface UseVectorStyleBarResult {
    /** False with no fill or no image node under the path. */
    canBake: boolean
    /** In a frame, inside a group. */
    canUseAsMask: boolean
    onUseAsMask: () => void
    stampTargetLabel: string | null
    renderStampCurve: () => React.ReactNode
    onStamp: () => void
}

export function useVectorStyleBar({
    selectedVectorPathIds,
    vectorPaths,
    nodes,
    connections,
    brushSettings,
    getColorDropTarget,
    commitColorDropFill,
    emitAction,
}: UseVectorStyleBarOptions): UseVectorStyleBarResult {
    const [pressureCurve, setPressureCurve] = useState<CurvePoint[]>(DEFAULT_STAMP_PRESSURE_CURVE)

    // SINGLE-path: a multi-selection has no target rather than a guess. A
    // selected id can briefly outlive its path during undo / delete.
    const target = useMemo(() => {
        if (selectedVectorPathIds.size !== 1) return null
        const onlyId = selectedVectorPathIds.values().next().value
        const stored = vectorPaths.find(p => p.id === onlyId)
        if (!stored) return null
        // Stamp and bake work on where it draws: its turn baked in.
        const path: VectorPath = stored.rotation ? { ...stored, anchors: restDrawnAnchors(stored), rotation: undefined } : stored
        // Stamp needs a paintable node; bake's Color Drop seam also takes an
        // upstream-driven one.
        const stampTarget = resolveStampTargetNode(path, nodes, connections)
        const canBake = parseFill(paintToSolid(path.style.fill)) !== null && resolveBakeTargetNode(path, nodes) !== null
        // A mask belongs to a GROUP: a top-level member has nothing to mask.
        const maskGroupId = path.frameId && path.parentId ? path.parentId : null
        return { path, stampTarget, canBake, maskGroupId }
    }, [selectedVectorPathIds, vectorPaths, nodes, connections])

    const renderStampCurve = useCallback(() => (
        <BrushCurveEditor
            testID="stamp-pressure-curve"
            label="Pressure · start → end"
            value={pressureCurve}
            maxPoints={6}
            height={110}
            onChange={setPressureCurve}
        />
    ), [pressureCurve])

    // The same seam the vector fill-bake uses.
    const onStamp = useCallback(() => {
        if (!target?.stampTarget) return
        const ct = getColorDropTarget(target.stampTarget.id)
        if (!ct) return
        const res = stampPathStroke({
            path: target.path,
            brushSettings: brushSettings.get(),
            pressureCurve,
            node: target.stampTarget,
            canvasW: ct.canvasW,
            canvasH: ct.canvasH,
            baseLayerTextureId: ct.layerTextureId,
            alphaLock: ct.alphaLock,
        })
        if (!res) return
        commitColorDropFill(target.stampTarget.id, res.finalTextureId)
        res.release()
    }, [target, brushSettings, pressureCurve, getColorDropTarget, commitColorDropFill])

    const onUseAsMask = useCallback(() => {
        if (!target?.maskGroupId) return
        emitAction({ type: "convertPathToMask", pathId: target.path.id, groupId: target.maskGroupId, maskId: generateGuid(), mode: "add" })
    }, [target, emitAction])

    return {
        canUseAsMask: target?.maskGroupId !== null && target?.maskGroupId !== undefined,
        onUseAsMask,
        canBake: target?.canBake ?? false,
        stampTargetLabel: target?.stampTarget ? (target.stampTarget.label || target.stampTarget.id) : null,
        renderStampCurve,
        onStamp,
    }
}
