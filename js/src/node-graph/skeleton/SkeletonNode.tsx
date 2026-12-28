// The Skeleton node's body (docs/design/3d-rigging-plan.md section 2,
// 3d-skeleton-mesh-ports.md section 4): its own mesh drawn from the
// editor's camera while it holds one and Mesh 1 is not wired, else the
// joints seen from the front as a stick figure in the kept pose, fitted to
// the body; and the joint count. Re-read only when the node's mesh changes.
// A wired Skeleton its edits hold, changed since: Take Input, as a Mesh
// node's (js/src/mesh/skeletonFed.ts).

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Path, Image } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import type { MeshJointInfo } from "../../magerie"
import type { SkeletonNodeParams } from "../../node-types"
import { skeletonForNode, skeletonMeshPort, onMeshChange, meshLightNamed, meshInputWaiting } from "../../mesh"
import { TakeInputChip, takeMeshInput } from "../mesh"
import { useNodeShell, useResize } from "../hooks"
import { useMeshViewLook } from "../hooks/useMeshViewLook"
import { useRasterScale } from "../rasterScale"
import { calculateNodeMinSize } from "../nodeFactory"
import { NodeTitlePill } from "../Node"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE } from "../types"
import type { NodeBodyProps } from "../graphNodeSlotCtx"

type Figure = { joints: MeshJointInfo[]; places: Array<readonly number[]>; faces: number; waiting: boolean; revision: number }

/** The node's joints and where they stand (the kept pose's places, else
 *  rest) and its own mesh's face count, re-read on every change to its
 *  engine mesh. */
function useJoints(nodeId: string): Figure {
    const revision = useRef(0)
    const read = (): Figure => {
        const id = magerie.mesh ? skeletonForNode(nodeId) : null
        const info = id !== null ? magerie.mesh!.info(id) : null
        const joints = info?.skeleton ?? []
        const posed = id !== null && joints.length > 0 ? magerie.mesh!.keptPose(id) : null
        const places = joints.map((j, i) => posed && posed.length >= (i + 1) * 16 ? [posed[i * 16 + 12], posed[i * 16 + 13], posed[i * 16 + 14]] : j.at)
        return { joints, places, faces: info?.faces ?? 0, waiting: meshInputWaiting(nodeId), revision: revision.current++ }
    }
    const [figure, setFigure] = useState<Figure>(read)
    useEffect(() => onMeshChange((changed) => {
        if (changed === nodeId || changed === "*") setFigure(read())
    }), [nodeId])
    return figure
}

/** The own mesh drawn into a texture this body owns, at its size, from the
 *  editor's camera, in the board's look for the node; null while there is
 *  nothing to draw. The previous texture goes after the commit that shows
 *  the next one. */
function useOwnMeshPicture(nodeId: string, show: boolean, revision: number, camera: SkeletonNodeParams["camera"], width: number, height: number): string | null {
    const look = useMeshViewLook(nodeId)
    const rasterScale = useRasterScale()
    const cameraKey = camera ? JSON.stringify(camera) : ""
    const [texture, setTexture] = useState<string | null>(null)
    // cameraKey stands for camera; revision for the mesh's content.
    useEffect(() => {
        const id = show && magerie.mesh ? skeletonForNode(nodeId) : null
        if (id === null) { setTexture(null); return }
        const factor = rasterScale * (magerie.getDevicePixelRatio?.() ?? 1)
        const w = Math.max(1, Math.round(width * factor)), h = Math.max(1, Math.round(height * factor))
        const light = meshLightNamed(look.light)
        const out = magerie.mesh!.render(id, {
            width: w, height: h, supersample: Math.max(w, h) <= 1024 ? 2 : 1, camera: camera ?? undefined,
            shading: look.shading, pixels: look.pixels, ...(light ? { light } : {}),
        })
        setTexture(out ? out.textureId : null)
    }, [nodeId, show, revision, cameraKey, width, height, rasterScale, look.shading, look.pixels, look.light])
    useEffect(() => {
        if (texture === null) return
        return () => { magerie.gpu?.releaseTexture(texture) }
    }, [texture])
    return texture
}

/** Bones and balls as one path each, the front view (X right, Y up) fitted
 *  into width x height with a margin. */
function stickFigure({ joints, places }: Figure, width: number, height: number): { bones: string; balls: string } {
    if (joints.length === 0) return { bones: "", balls: "" }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const at of places) {
        x0 = Math.min(x0, at[0]); x1 = Math.max(x1, at[0])
        y0 = Math.min(y0, at[1]); y1 = Math.max(y1, at[1])
    }
    const margin = 16
    const span = Math.max(x1 - x0, y1 - y0, 1e-6)
    const k = Math.min((width - 2 * margin) / Math.max(x1 - x0, 1e-6), (height - 2 * margin) / Math.max(y1 - y0, 1e-6), (Math.min(width, height) - 2 * margin) / span * 4)
    const cx = width / 2 - ((x0 + x1) / 2) * k, cy = height / 2 + ((y0 + y1) / 2) * k
    const px = (at: readonly number[]) => `${(cx + at[0] * k).toFixed(1)} ${(cy - at[1] * k).toFixed(1)}`
    const byName = new Map(joints.map((j, i) => [j.name, i]))
    let bones = "", balls = ""
    const r = 2
    joints.forEach((j, i) => {
        const parent = j.parent !== null ? byName.get(j.parent) : undefined
        if (parent !== undefined && !j.name.startsWith("socket.")) bones += `M ${px(places[parent])} L ${px(places[i])} `
        const x = cx + places[i][0] * k, y = cy - places[i][1] * k
        balls += `M ${(x - r).toFixed(1)} ${y.toFixed(1)} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0 `
    })
    return { bones, balls }
}

export const SkeletonBody = memo(function SkeletonBody({ node, facts, ctx, isSelected, soleSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, isDragging,
    })
    const minSize = useMemo(() => calculateNodeMinSize(node.type), [node.type])
    const { isResizing, currentWidth, currentHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale: ctx.getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (_x, _y, width, height) => onResize?.(node.id, width, height),
        onResizeEnd: (_x, _y, width, height) => onResizeEnd?.(node.id, width, height),
    })
    const width = isResizing ? currentWidth : nodeWidth
    const height = isResizing ? currentHeight : nodeHeight
    const inset = ng.nodeBorderWidthSelected
    const shown = useJoints(node.id)
    const joints = shown.joints
    const figure = useMemo(() => stickFigure(shown, width - 2 * inset, height - 2 * inset), [shown, width, height, inset])
    // A wired Mesh 1 stands in for the own mesh: it leaves the body too.
    const mesh1 = skeletonMeshPort(1)
    const replaced = facts.connectedPorts.has(mesh1) || facts.connectedPorts.has(`${node.id}-${mesh1}`)
    const showMesh = shown.faces > 0 && !replaced
    const camera = (node.params as Partial<SkeletonNodeParams> | undefined)?.camera
    const picture = useOwnMeshPicture(node.id, showMesh, shown.revision, camera, width - 2 * inset, height - 2 * inset)
    // A mesh with no joints yet says nothing: the picture is the body.
    const takeInput = useCallback(() => { takeMeshInput(ctx.actionLog, node.id) }, [ctx.actionLog, node.id])
    const count = joints.length > 0 ? `${joints.length} ${joints.length === 1 ? "joint" : "joints"}` : showMesh ? "" : "No joints. Double-click to add."

    return (
        <View style={{ position: "absolute", left: node.x, top: node.y, width, height }} sharedTransform={sharedTransform}>
            <View
                testID={nodeTestId}
                style={{
                    // Explicit dims: handleNodeResize sets them on this testID mid-drag.
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width,
                    height,
                    backgroundColor: colors.background,
                    borderWidth: isSelected ? ng.nodeBorderWidthSelected : (isHidden ? 1 : ng.nodeBorderWidth),
                    borderColor: isSelected ? colors.nodeSelected : (isHidden ? colors.textSecondary : colors.nodeBorder),
                    borderStyle: isHidden && !isSelected ? "dashed" : undefined,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    // The border never insets children (#485).
                    padding: inset,
                    overflow: "hidden",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                {/* The figure's box: the Skeleton editor grows from it and shrinks back into it. */}
                <View testID={`skeleton-preview-${node.id}`} style={{ position: "absolute", left: inset, top: inset, width: width - 2 * inset, height: height - 2 * inset, pointerEvents: "none" }}>
                    {showMesh && picture !== null && (
                        <Image testID={`skeleton-mesh-${node.id}`} textureId={picture} resizeMode="stretch" style={{ width: width - 2 * inset, height: height - 2 * inset }} />
                    )}
                    {!showMesh && joints.length > 0 && (<>
                        <Path testID={`skeleton-bones-${node.id}`} d={figure.bones} style={{ position: "absolute", width: width - 2 * inset, height: height - 2 * inset, stroke: colors.textSecondary, strokeWidth: 1.5, strokeCap: "round" }} />
                        <Path testID={`skeleton-balls-${node.id}`} d={figure.balls} style={{ position: "absolute", width: width - 2 * inset, height: height - 2 * inset, fill: colors.text }} />
                    </>)}
                </View>
                {count !== "" && (
                    <View style={{ position: "absolute", left: 0, right: 0, bottom: 10, alignItems: "center", pointerEvents: "none" }}>
                        <Text testID={`skeleton-count-${node.id}`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm }}>{count}</Text>
                    </View>
                )}
                {shown.waiting && <TakeInputChip nodeId={node.id} holds="skeleton" onTake={takeInput} />}
            </View>

            {soleSelected && (
                <View style={{ position: "absolute", left: 0, top: height, width, pointerEvents: "box-none" }}>
                    <NodeTitlePill
                        nodeId={node.id}
                        nodeType={node.type}
                        label={node.label}
                        dragHandlers={dragHandlers}
                        onRename={onRename}
                        editTrigger={renameTrigger}
                        onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                    />
                </View>
            )}

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: ng.nodeBorderWidthSelected,
                        bottom: ng.nodeBorderWidthSelected,
                        width: RESIZE_HANDLE_SIZE,
                        height: RESIZE_HANDLE_SIZE,
                        backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}
        </View>
    )
})
