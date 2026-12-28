// The Scene node's body (docs/design/3d-scene-node.md 4.1 and 12, phase 1):
// the scene drawn on a transparent background from the node's saved camera,
// filling the body, through the scene's own kept GPU view (one instanced
// draw a source, cells culled). It re-renders only when the scene, the
// camera, the node's size or the board's settled raster scale change, so an
// idle board draws no 3D. After a .glb drop the title pill carries the
// drop's note: "Opened as a Scene" and the way back, "Open as one Mesh".
// While a drop's import runs on its worker the body shows its progress and
// a Cancel; a file that did not open says why there.

import React, { memo, useEffect, useMemo, useState } from "react"
import { View, Image, Pressable, Text, Button, stopUnlessContextClick } from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors, useNodeGraph, useSpacing, useTypography } from "../../theme"
import type { SceneNodeParams } from "../../node-types"
import { sceneForNode, onSceneChange, sceneImportState, cancelSceneImport } from "../../scene"
import type { SceneImportState } from "../../scene"
import type { SceneImportProgress } from "../../magerie"
import { useNodeShell, useResize } from "../hooks"
import { calculateNodeMinSize } from "../nodeFactory"
import { NodeTitlePill } from "../Node"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE } from "../types"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { useRasterScale } from "../rasterScale"
import { sceneDropNote, clearSceneDropNote, onSceneDropNote } from "./sceneDropNote"

/** The preview's longest side in texture pixels: past it the body scales. */
const PREVIEW_MAX_PX = 2048
/** Up to this many pixels a side the preview box-filters a 2x render. */
const SUPERSAMPLE_MAX_PX = 1024

/** The node's scene drawn into a texture this body owns, at its size. */
function useScenePreview(nodeId: string, camera: SceneNodeParams["camera"], width: number, height: number): string | null {
    const sceneId = useMemo(() => sceneForNode(nodeId), [nodeId])
    const [revision, setRevision] = useState(0)
    useEffect(() => onSceneChange(changed => {
        if (changed === nodeId || changed === "*") setRevision(r => r + 1)
    }), [nodeId])
    const rasterScale = useRasterScale()
    const cameraKey = camera ? JSON.stringify(camera) : ""
    const [texture, setTexture] = useState<string | null>(null)

    useEffect(() => {
        if (sceneId === null || !magerie.scene) return
        if ((magerie.scene.info(sceneId)?.objects ?? 0) === 0) {
            setTexture(null)
            return
        }
        const factor = rasterScale * (magerie.getDevicePixelRatio?.() ?? 1)
        const scale = Math.min(1, PREVIEW_MAX_PX / Math.max(width * factor, height * factor))
        const w = Math.max(1, Math.round(width * factor * scale))
        const h = Math.max(1, Math.round(height * factor * scale))
        const supersample = Math.max(w, h) <= SUPERSAMPLE_MAX_PX ? 2 : 1
        const out = magerie.scene.render(sceneId, { width: w, height: h, supersample, camera: camera ?? undefined })
        setTexture(out ? out.textureId : null)
    // cameraKey stands for camera; revision for the scene's content and eyes.
    }, [sceneId, revision, width, height, rasterScale, cameraKey])

    useEffect(() => {
        if (texture === null) return
        return () => { magerie.gpu?.releaseTexture(texture) }
    }, [texture])
    return texture
}

/** How often a running import's progress is read. */
const IMPORT_POLL_MS = 100

/** The node's import while it runs or after it failed, re-read on each change. */
function useImportState(nodeId: string): SceneImportState | undefined {
    const [, bump] = useState(0)
    useEffect(() => onSceneChange(changed => {
        if (changed === nodeId || changed === "*") bump(n => n + 1)
    }), [nodeId])
    return sceneImportState(nodeId)
}

function useImportProgress(state: SceneImportState | undefined): SceneImportProgress | null {
    const number = state?.kind === "running" ? state.number : 0
    const [progress, setProgress] = useState<SceneImportProgress | null>(null)
    useEffect(() => {
        if (number === 0 || !magerie.scene) return
        setProgress(magerie.scene.importProgress(number))
        const timer = setInterval(() => setProgress(magerie.scene!.importProgress(number)), IMPORT_POLL_MS)
        return () => clearInterval(timer)
    }, [number])
    return number === 0 ? null : progress
}

/** The import's line: what it is doing and how far, or how it ended. */
function sceneImportLine(state: SceneImportState, progress: SceneImportProgress | null): string {
    if (state.kind === "cancelled") return "Import cancelled."
    if (state.kind === "failed") return `Not opened: ${state.error}`
    if (!progress || progress.total === 0) return "Opening..."
    return `${progress.phase === "reading" ? "Reading meshes" : "Building the view"}: ${progress.done} of ${progress.total}`
}

const ImportStatus = memo(function ImportStatus({ nodeId, state, width }: { nodeId: string; state: SceneImportState; width: number }) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const progress = useImportProgress(state)
    const running = state.kind === "running"
    // Reading is the first half of the bar, building the second.
    const fraction = progress && progress.total > 0 ? (progress.phase === "reading" ? 0 : 0.5) + 0.5 * Math.min(1, progress.done / progress.total) : 0
    const barWidth = Math.max(0, Math.min(240, width - 2 * sp.lg))
    return (
        <View testID={`scene-import-${nodeId}`} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: sp.sm }}>
            <Text testID={`scene-import-line-${nodeId}`} style={{ fontSize: typo.fontSizeBase, color: running ? colors.text : colors.textSecondary }}>
                {sceneImportLine(state, progress)}
            </Text>
            {running && (
                <View testID={`scene-import-bar-${nodeId}`} style={{ width: barWidth, height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: "hidden" }}>
                    {fraction > 0 && <View testID={`scene-import-bar-fill-${nodeId}`} style={{ width: Math.max(1, barWidth * fraction), height: 4, backgroundColor: colors.accent }} />}
                </View>
            )}
            {running && state.cancelable && (
                <View onPointerDown={stopUnlessContextClick}>
                    <Button testID={`scene-import-cancel-${nodeId}`} label="Cancel" variant="outline" size="sm" onPress={() => { cancelSceneImport(nodeId) }} />
                </View>
            )}
        </View>
    )
})

/** The drop's note while it stands: re-read when a note comes or goes. */
function useDropNote(nodeId: string): (() => void) | undefined {
    const [, bump] = useState(0)
    useEffect(() => onSceneDropNote(() => bump(n => n + 1)), [])
    // A change to the scene (an eye) ends the note: the scene differs from the file now.
    useEffect(() => onSceneChange(changed => {
        if (changed === nodeId) clearSceneDropNote(nodeId)
    }), [nodeId])
    return sceneDropNote(nodeId)
}

const OpenAsMesh = memo(function OpenAsMesh({ nodeId, onOpen }: { nodeId: string; onOpen: () => void }) {
    const colors = useColors()
    const typo = useTypography()
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 4 }}>
            <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>Opened as a Scene.</Text>
            <Tooltip title="Open as one Mesh" description="One object with parts, as a Mesh node" testID={`scene-open-as-mesh-tip-${nodeId}`}>
                <Pressable
                    testID={`scene-open-as-mesh-${nodeId}`}
                    onPointerDown={stopUnlessContextClick}
                    onPress={() => {
                        clearSceneDropNote(nodeId)
                        onOpen()
                    }}
                    style={({ hovered }) => ({
                        height: 22, paddingHorizontal: 4, borderRadius: 4, justifyContent: "center",
                        backgroundColor: hovered ? colors.surfaceHover : "transparent",
                    })}
                >
                    <Text style={{ fontSize: typo.fontSizeSm, color: colors.accent }}>Open as one Mesh</Text>
                </Pressable>
            </Tooltip>
        </View>
    )
})

export const SceneBody = memo(function SceneBody({ node, ctx, isSelected, soleSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const params = (node.params ?? {}) as Partial<SceneNodeParams>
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
    const texture = useScenePreview(node.id, params.camera, width - 2 * inset, height - 2 * inset)
    const openAsMesh = useDropNote(node.id)
    const importState = useImportState(node.id)

    return (
        <View style={{ position: "absolute", left: node.x, top: node.y, width, height }} sharedTransform={sharedTransform}>
            <View
                testID={nodeTestId}
                style={{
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
                        testID={`scene-preview-${node.id}`}
                        textureId={texture}
                        resizeMode="stretch"
                        style={{ width: width - 2 * inset, height: height - 2 * inset, pointerEvents: "none" }}
                    />
                )}
                {importState && <ImportStatus nodeId={node.id} state={importState} width={width - 2 * inset} />}
            </View>

            {(soleSelected || openAsMesh) && (
                <View style={{ position: "absolute", left: 0, top: height, width, pointerEvents: "box-none" }}>
                    <NodeTitlePill
                        nodeId={node.id}
                        nodeType={node.type}
                        label={node.label}
                        dragHandlers={dragHandlers}
                        onRename={onRename}
                        editTrigger={renameTrigger}
                        onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                        trailingContent={openAsMesh ? <OpenAsMesh nodeId={node.id} onOpen={openAsMesh} /> : undefined}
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
