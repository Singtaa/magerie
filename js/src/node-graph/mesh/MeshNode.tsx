// The Mesh node's body (docs/design/3d-mesh.md section 8): the mesh shaded
// on a transparent background from the node's saved camera, filling the
// body; the title pill's primitive chip and its dropdown; the replace
// prompt; Take Input on a node its edits hold while its wired input moved
// on (8.4, #1449). The preview re-renders only when the mesh, the camera, the node's
// size, the board's settled raster scale or the material's pictures change
// (each time the node settles: a stroke repaints the albedo under the same
// id), so an idle board draws no 3D at all.

import React, { memo, useCallback, useEffect, useMemo, useState } from "react"
import { View, Image, Pressable, Icon, Keycap, stopUnlessContextClick } from "../../components"
import type { SelectOption } from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors, useNodeGraph } from "../../theme"
import type { MeshShape, MeshOrigin } from "../../magerie"
import type { MeshNodeParams } from "../../node-types"
import {
    MESH_PRIMITIVES, currentPrimitive, isMeshShape, meshForNode, meshInputWaiting, onMeshChange,
    replaceNeedsConfirm, replacePromptCopy,
} from "../../mesh"
import { useNodeShell, useResize } from "../hooks"
import { calculateNodeMinSize } from "../nodeFactory"
import { NodeTitlePill } from "../Node"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE } from "../types"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { useRasterScale } from "../rasterScale"
import { meshSlotTextureList, useNodeOutputTexture, useNodeOutputRevision, useNodeMeshSlotTextures, useNodeMeshGlowTextures } from "../../pipeline"
import type { PlaybackStore } from "../../pipeline"
import { replaceWithPrimitive, takeMeshInput } from "./meshHistory"
import { TakeInputChip } from "./TakeInputChip"
import type { NodePaintSignal } from "../hooks"
import type { Connection } from "../../graph-model"
import type { MeshViewLook } from "../../mesh"
import { albedoImageNode, meshLightNamed, onLivePose } from "../../mesh"
import { liveCanvasOf } from "../../canvas"
import { useMeshViewLook } from "../hooks/useMeshViewLook"
import { useMeshPicture } from "../hooks/useMeshPicture"
import { screenRectOf } from "../screenRect"

/** The preview's longest side in texture pixels: past it the body scales. */
const PREVIEW_MAX_PX = 2048
/** Up to this many pixels a side the preview box-filters a 2x render. */
const SUPERSAMPLE_MAX_PX = 1024

/** The chip's icon: the primitive's while the mesh is one, else a mesh. */
function chipIcon(origin: MeshOrigin | undefined): string {
    const shape = currentPrimitive(origin)
    return shape ? `ui-mesh-${shape}` : "ui-mesh"
}

const PRIMITIVE_OPTIONS: SelectOption[] = MESH_PRIMITIVES.map(p => ({ label: p.label, value: p.shape, icon: `ui-mesh-${p.shape}` }))

/** Where the preview finds the picture its material wears while a stroke
 *  paints it (docs/design/3d-hand-paint-workflow.md, item 1). */
interface LiveAlbedoSource {
    signal: NodePaintSignal
    getConnections: () => Connection[]
    typeOf: (nodeId: string) => string | undefined
}

/** The node's mesh drawn into a texture this body owns, at its size and in
 *  its look, and the mesh's origin (re-read on every change: undo restores
 *  it). While a stroke paints the Image node wired straight into the
 *  material's Albedo, each stroke frame draws that canvas's live output;
 *  the settled albedo takes over again when the node's output moves. */
function useMeshPreview(nodeId: string, camera: MeshNodeParams["camera"], width: number, height: number, store: PlaybackStore | undefined, look: MeshViewLook, live: LiveAlbedoSource | undefined): { texture: string | null; origin: MeshOrigin | undefined; waiting: boolean } {
    const meshId = useMemo(() => meshForNode(nodeId), [nodeId])
    const [revision, setRevision] = useState(0)
    // A wait is heard as a change of the node's mesh (followMeshInput).
    const [waiting, setWaiting] = useState(() => meshInputWaiting(nodeId))
    useEffect(() => onMeshChange(changed => {
        if (changed !== nodeId && changed !== "*") return
        setRevision(r => r + 1)
        setWaiting(meshInputWaiting(nodeId))
    }), [nodeId])
    const rasterScale = useRasterScale()
    const cameraKey = camera ? JSON.stringify(camera) : ""
    // The albedo of the material wired in: the node's own output carries it.
    const albedo = useNodeOutputTexture(store, nodeId)
    const albedoRevision = useNodeOutputRevision(store, nodeId)
    const slots = useNodeMeshSlotTextures(store, nodeId)
    const glows = useNodeMeshGlowTextures(store, nodeId)

    const { texture, draw } = useMeshPicture(`mesh-preview-${nodeId}`, nodeId, store, (livePicture) => {
        if (meshId === null || !magerie.mesh) return null
        // Read here, not from the hooks above: during playback theirs are old.
        const now = store?.getSnapshot()
        const picture = livePicture ?? now?.nodeOutputTextures.get(nodeId)
        const slotPictures = meshSlotTextureList(now?.nodeMeshSlotTextures.get(nodeId))
        const slotGlows = meshSlotTextureList(now?.nodeMeshGlowTextures.get(nodeId))
        const light = meshLightNamed(look.light)
        // The raster scale is in points; the screen draws device pixels.
        const factor = rasterScale * (magerie.getDevicePixelRatio?.() ?? 1)
        const scale = Math.min(1, PREVIEW_MAX_PX / Math.max(width * factor, height * factor))
        const w = Math.max(1, Math.round(width * factor * scale))
        const h = Math.max(1, Math.round(height * factor * scale))
        const supersample = Math.max(w, h) <= SUPERSAMPLE_MAX_PX ? 2 : 1
        const out = magerie.mesh.render(meshId, {
            width: w, height: h, supersample, camera: camera ?? undefined, shading: look.shading, pixels: look.pixels, ...(picture ? { albedo: picture } : {}),
            ...(light ? { light } : {}),
            ...(slotPictures.some(s => s) ? { slots: Array.from(slotPictures, s => s ?? null) } : {}),
            ...(slotGlows.some(g => g) ? { glows: Array.from(slotGlows, g => g ?? null) } : {}),
        })
        return out ? out.textureId : null
    })
    // cameraKey stands for camera; albedoRevision for the pictures' pixels; slots and glows are memoised by their ids.
    useEffect(() => { draw() }, [draw, meshId, revision, width, height, rasterScale, cameraKey, albedo, albedoRevision, look.shading, look.pixels, look.light, slots, glows])
    // The skeleton it wears posed live: draw again, no render of the node.
    useEffect(() => onLivePose(skeleton => {
        if (meshId !== null && magerie.mesh?.wornFrom(meshId) === skeleton) draw()
    }), [draw, meshId])

    // The live picture: the canvas's revision when the albedo settled is
    // where "live" starts (each settle re-runs this, so it re-reads it).
    const { signal, getConnections, typeOf } = live ?? {}
    useEffect(() => {
        if (!signal || !getConnections || !typeOf || meshId === null) return
        const canvasNow = () => {
            const image = albedoImageNode(nodeId, typeOf, getConnections())
            const canvasId = image ? liveCanvasOf(image) : null
            return image && canvasId ? { image, canvas: magerie.canvas?.get(canvasId) ?? null, canvasId } : null
        }
        const settled = canvasNow()
        const base = { canvasId: settled?.canvasId ?? null, revision: settled?.canvas?.liveRevision() ?? -1 }
        let drawn = base.revision
        return signal.subscribePainted(painted => {
            const now = canvasNow()
            if (!now || now.image !== painted || !now.canvas) return
            const rev = now.canvas.liveRevision()
            if (rev === drawn || (now.canvasId === base.canvasId && rev === base.revision)) return
            drawn = rev
            draw(now.canvas.outputTextureId())
        })
    }, [draw, signal, getConnections, typeOf, meshId, nodeId, albedoRevision])

    // revision stands for the mesh's content.
    const origin = useMemo(() => (meshId !== null ? magerie.mesh?.info(meshId)?.origin : undefined), [meshId, revision])
    return { texture, origin, waiting }
}

const MeshPrimitiveChip = memo(function MeshPrimitiveChip({
    nodeId, origin, onOpen,
}: { nodeId: string; origin: MeshOrigin | undefined; onOpen: (rect: { x: number; y: number; width: number; height: number }) => void }) {
    const colors = useColors()
    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Tooltip title="Primitive" description="Replace the mesh with a primitive" testID={`mesh-primitive-chip-tip-${nodeId}`}>
                <Pressable
                    testID={`mesh-primitive-chip-${nodeId}`}
                    onPointerDown={stopUnlessContextClick}
                    onPress={() => onOpen(screenRectOf(`mesh-primitive-chip-${nodeId}`))}
                    style={({ hovered }) => ({
                        height: 22, paddingHorizontal: 4, borderRadius: 4, gap: 2,
                        flexDirection: "row", alignItems: "center",
                        backgroundColor: hovered ? colors.surfaceHover : "transparent",
                    })}
                >
                    <Icon testID={`mesh-primitive-chip-icon-${nodeId}`} name={chipIcon(origin)} size={14} color={colors.textSecondary} />
                    <Icon name="ui-chevron-down" size={10} color={colors.textSecondary} />
                </Pressable>
            </Tooltip>
        </View>
    )
})

export const MeshBody = memo(function MeshBody({ node, ctx, isSelected, soleSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const params = (node.params ?? {}) as Partial<MeshNodeParams>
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
    const look = useMeshViewLook(node.id)
    const { paintSignal, getConnections, getNodeMap } = ctx
    const live = useMemo<LiveAlbedoSource>(() => ({ signal: paintSignal, getConnections, typeOf: id => getNodeMap().get(id)?.type }), [paintSignal, getConnections, getNodeMap])
    const { texture, origin, waiting } = useMeshPreview(node.id, params.camera, width - 2 * inset, height - 2 * inset, ctx.playbackStore, look, live)
    const takeInput = useCallback(() => { takeMeshInput(ctx.actionLog, node.id) }, [ctx.actionLog, node.id])

    // The rule (8.3): an empty mesh or a primitive is replaced at once;
    // edited work asks first, and Enter never confirms.
    const pick = useCallback((value: string) => {
        if (!isMeshShape(value)) return
        const shape: MeshShape = value
        const replace = () => { replaceWithPrimitive(ctx.actionLog, node.id, shape) }
        if (!replaceNeedsConfirm(origin)) {
            replace()
            return
        }
        ctx.confirm({ ...replacePromptCopy(node.label || "Mesh", shape), destructive: true, enterConfirms: false, onConfirm: replace })
    }, [ctx, node.id, node.label, origin])
    const openPrimitives = useCallback((r: { x: number; y: number; width: number; height: number }) => {
        ctx.openDropdown(node.id, "_meshPrimitive", { x: r.x, y: r.y + r.height + 2 }, 160, PRIMITIVE_OPTIONS,
            currentPrimitive(origin) ?? "", undefined, pick)
    }, [ctx, node.id, origin, pick])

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
                {texture !== null && (
                    <Image
                        testID={`mesh-preview-${node.id}`}
                        textureId={texture}
                        resizeMode="stretch"
                        style={{ width: width - 2 * inset, height: height - 2 * inset, pointerEvents: "none" }}
                    />
                )}
                {waiting && <TakeInputChip nodeId={node.id} holds="mesh" onTake={takeInput} />}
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
                        trailingContent={<MeshPrimitiveChip nodeId={node.id} origin={origin} onOpen={openPrimitives} />}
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
