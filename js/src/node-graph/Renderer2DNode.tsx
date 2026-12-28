// The live render boundary: shows the renderer2d input as an image and exposes
// it to the graph. The upstream JavaScript / Plot node owns code behaviour.

import React, { memo, useEffect, useMemo } from "react"
import { View, Image } from "../components"
import { useColors, useNodeGraph } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { NodeTitlePill } from "./Node"
import { calculateNodeMinSize } from "./nodeFactory"
import { useNodeOutputTexture, type PlaybackStore } from "../pipeline"
import type { SharedTransform } from "../styles"
import { StaleDot } from "./NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { NodeBodyProps } from "./graphNodeSlotCtx"

declare const magerie: {
    findElementByTestId: (testId: string) => { setTextureId: (id: string) => void } | null
}

export interface Renderer2DNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    playbackStore?: PlaybackStore
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

export const Renderer2DNode = memo(function Renderer2DNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    playbackStore,
    chrome,
    sharedTransform,
    renameTrigger,
}: Renderer2DNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    // React path: ticks only when not playing; the native binding below
    // handles playback.
    const pipelineTexture = useNodeOutputTexture(playbackStore, node.id)

    // During playback, mutate the Image element directly so React doesn't
    // churn per frame.
    useEffect(() => {
        if (!playbackStore) return
        let cachedEl: { setTextureId: (id: string) => void } | null = null
        return playbackStore.registerNativeBinding(`renderer2d-${node.id}`, (snapshot) => {
            const textureId = snapshot.nodeOutputTextures.get(node.id)
            if (!textureId) return
            if (!cachedEl) {
                cachedEl = magerie.findElementByTestId(`playback-image-${node.id}`)
            }
            if (cachedEl) cachedEl.setTextureId(textureId)
        })
    }, [playbackStore, node.id])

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
                    // Explicit dims, not flex:1: handleNodeResize sets them on
                    // this testID during a drag, and React never resets them
                    // (the JSX never "changes"), leaving stale dims after an
                    // Alt+F / Shift+Alt+F resize.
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
            >
                <Image
                    testID={`playback-image-${node.id}`}
                    textureId={pipelineTexture}
                    resizeMode="contain"
                    style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                    }}
                />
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
                />
            </View>
        </View>
    )
})

export function Renderer2DBody({ node, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <Renderer2DNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            chrome={chrome}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
