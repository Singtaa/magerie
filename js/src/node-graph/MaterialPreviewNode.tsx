// Flat 2D lit preview of an upstream Material. Shift+Alt+drag on the viewport
// moves the light (lightAngle / lightElevation params, in degrees); a plain
// press falls through to useNodeShell, so the node moves and selects normally.

import { memo, useCallback, useMemo, useRef, useState } from "react"
import { View, Image } from "../components"
import { useColors, useNodeGraph, useSpacing } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { NodeTitlePill, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./Node"
import {
    MaterialLightBadge, MaterialLightPanel, clampElevation, toDegrees, toRadians,
    DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, DEFAULT_LIGHT_STRENGTH, DEFAULT_AMBIENT,
} from "./MaterialLightPanel"
import { calculateNodeMinSize } from "./nodeFactory"
import { useNodeOutputTexture, type PlaybackStore } from "../pipeline"
import type { SharedTransform, PointerEvent } from "../styles"
import type { MaterialPreviewParams } from "../node-types"
import { StaleDot } from "./NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { ChangePhase } from "../utils"
import type { NodeBodyProps } from "./graphNodeSlotCtx"

// Radians per pixel (~0.6°/px). The drag works in radians, as the dome
// does, and writes degrees.
const LIGHT_SENSITIVITY = 0.01

// Elevation shares the light dome's [0, pi/2] (MaterialLightPanel).

export interface MaterialPreviewNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    playbackStore?: PlaybackStore
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    renameTrigger?: number
    /** handleParamChange's shape (one key per call); called twice per move. */
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void
    /** The light panel's Reset presses the resetLight button with it. */
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
}

interface LightDragState {
    active: boolean
    startX: number
    startY: number
    startAngle: number
    startElevation: number
    /** The commit reads THIS, not node.params: interim writes never reach the
     *  prop, so it is still pre-drag at pointer-up. */
    liveAngle: number
    liveElevation: number
}

/** The saved light in radians, defaults filled (the params are degrees). */
function lightOf(params: Partial<MaterialPreviewParams> | undefined) {
    return {
        angle: typeof params?.lightAngle === "number" ? toRadians(params.lightAngle) : DEFAULT_LIGHT_ANGLE,
        elevation: clampElevation(typeof params?.lightElevation === "number" ? toRadians(params.lightElevation) : DEFAULT_LIGHT_ELEVATION),
        strength: params?.lightStrength ?? DEFAULT_LIGHT_STRENGTH,
        ambient: params?.ambient ?? DEFAULT_AMBIENT,
    }
}

const wrapDegrees = (rad: number) => (toDegrees(rad) % 360 + 360) % 360

export const MaterialPreviewNode = memo(function MaterialPreviewNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    playbackStore,
    chrome,
    sharedTransform,
    renameTrigger,
    onParamChange,
    onButtonPress,
}: MaterialPreviewNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const sp = useSpacing()
    const [lightPanelOpen, setLightPanelOpen] = useState(false)
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    // During a gesture each flush sets the Image's texture natively, and React
    // takes the last one when it ends (js/src/live/, #1321: the render per
    // flush was about 220 allocations a move on a drag upstream).
    const imageTestID = `material-preview-image-${node.id}`
    const writeTexture = useCallback((next: string | undefined): boolean => {
        if (!next) return false
        const el = magerie.findElementByTestId?.(imageTestID) as { setTextureId: (id: string) => void } | undefined
        if (!el) return false
        el.setTextureId(next)
        return true
    }, [imageTestID])
    const pipelineTexture = useNodeOutputTexture(playbackStore, node.id, writeTexture)

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )

    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
    })

    const { isResizing, currentWidth: resizeWidth, currentHeight: resizeHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (_x, _y, width, height) => {
            onResize?.(node.id, width, height)
        },
        onResizeEnd: (_x, _y, width, height) => {
            onResizeEnd?.(node.id, width, height)
        },
    })

    const effectiveWidth = isResizing ? resizeWidth : nodeWidth
    const effectiveHeight = isResizing ? resizeHeight : nodeHeight

    // A ref: handlers run outside render, and a drag must not re-render.
    const lightDragRef = useRef<LightDragState | null>(null)

    const light = lightOf(node.params as Partial<MaterialPreviewParams> | undefined)

    const handleViewportPointerDown = (e: PointerEvent) => {
        if (!(e.altKey && e.shiftKey)) return  // not a light drag; let it bubble.
        e.stopPropagation()
        e.currentTarget?.setPointerCapture?.()
        const a0 = light.angle
        const e0 = light.elevation
        lightDragRef.current = {
            active: true,
            startX: e.x,
            startY: e.y,
            startAngle: a0,
            startElevation: e0,
            liveAngle: a0,
            liveElevation: e0,
        }
    }

    const handleViewportPointerMove = (e: PointerEvent) => {
        const o = lightDragRef.current
        if (!o || !o.active) return
        const dx = e.x - o.startX
        const dy = e.y - o.startY
        // Drag right sweeps the light clockwise; drag down tilts it toward
        // grazing.
        const angle = o.startAngle - dx * LIGHT_SENSITIVITY
        const elevation = clampElevation(o.startElevation - dy * LIGHT_SENSITIVITY)
        o.liveAngle = angle
        o.liveElevation = elevation
        // Interim per move; the up commits once, so undo restores pre-drag.
        onParamChange?.(node.id, "lightAngle", wrapDegrees(angle), "live")
        onParamChange?.(node.id, "lightElevation", toDegrees(elevation), "live")
    }

    const handleViewportPointerUp = (_e: PointerEvent) => {
        const o = lightDragRef.current
        if (o && o.active) {
            // One undo step, from the ref's live values (see liveAngle).
            onParamChange?.(node.id, "lightAngle", wrapDegrees(o.liveAngle), "commit")
            onParamChange?.(node.id, "lightElevation", toDegrees(o.liveElevation), "commit")
        }
        lightDragRef.current = null
    }

    const handleToggleLightPanel = useCallback(() => setLightPanelOpen(v => !v), [])

    // Wide enough for the 132px dome plus padding and the two readouts.
    const panelWidth = Math.max(180, Math.min(effectiveWidth, 220))

    return (
        <View
            style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: effectiveWidth,
                height: effectiveHeight,
            }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    // Explicit dims, not flex:1: handleNodeResize sets them natively
                    // mid-drag, and with flex:1 React never re-issues them, leaving the body
                    // stuck at the dragged size.
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: effectiveWidth,
                    height: effectiveHeight,
                    backgroundColor: colors.background,
                    borderRadius: 0,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
                onLostPointerCapture={bodyHandlers.onLostPointerCapture}
            >
                {/* Inner viewport: intercepts shift+alt+pointer-down for
                    the light drag. Other pointer-downs fall through (no
                    stopPropagation) to the outer body's drag handlers. */}
                <View
                    testID={`material-preview-viewport-${node.id}`}
                    style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                    }}
                    onPointerDown={handleViewportPointerDown}
                    onPointerMove={handleViewportPointerMove}
                    onPointerUp={handleViewportPointerUp}
                    onLostPointerCapture={handleViewportPointerUp}
                >
                    <Image
                        testID={imageTestID}
                        textureId={pipelineTexture}
                        resizeMode="contain"
                        style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            // Pointer events go to the parent viewport View
                            // so shift+alt+drag is reliably intercepted.
                            pointerEvents: "none",
                        }}
                    />
                </View>
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: 0,
                        bottom: 0,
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

            <View style={{
                position: "absolute",
                left: 0,
                top: effectiveHeight,
                width: effectiveWidth,
                pointerEvents: "box-none",
            }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                    trailingContent={onParamChange ? (
                        <MaterialLightBadge
                            nodeId={node.id}
                            open={lightPanelOpen}
                            onToggle={handleToggleLightPanel}
                        />
                    ) : undefined}
                />
            </View>

            {lightPanelOpen && onParamChange && (
                <MaterialLightPanel
                    nodeId={node.id}
                    left={Math.max(0, (effectiveWidth - panelWidth) / 2)}
                    top={effectiveHeight + PILL_BELOW_GAP + NODE_TITLE_PILL_HEIGHT + sp.sm}
                    width={panelWidth}
                    angle={light.angle}
                    elevation={light.elevation}
                    strength={light.strength}
                    ambient={light.ambient}
                    onParamChange={onParamChange}
                    onReset={() => onButtonPress?.(node.id, node.type, "resetLight")}
                />
            )}
        </View>
    )
})

export function MaterialPreviewBody({ node, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <MaterialPreviewNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            onButtonPress={ctx.onButtonPress}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
