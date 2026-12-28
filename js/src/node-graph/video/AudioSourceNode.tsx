// Displays cached params only; the bytes are embedded. No poster or Optimize:
// decode is cheap.

import React, { memo, useMemo } from "react"
import { assetIdFromRef } from "../../assets"
import { View, Text, Icon } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { useNodeShell, useResize } from "../hooks"
import { NodeTitlePill } from "../Node"
import { calculateNodeMinSize } from "../nodeFactory"
import { formatVideoTime } from "../../video"
import { fileName } from "../fileStem"
import { useDocumentOptional } from "../../context"
import type { AudioSourceParams } from "../../video"
import type { SharedTransform } from "../../styles"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE, type GraphNode, type NodeChromeHandlers } from "../types"
import { StaleDot } from "../NodeBadges"
import type { NodeBodyProps } from "../graphNodeSlotCtx"

export interface AudioSourceNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

export const AudioSourceNode = memo(function AudioSourceNode({
    node, getScale, isSelected, isDragging: isDraggingProp, isHidden,
    chrome,
    sharedTransform, renameTrigger,
}: AudioSourceNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const params = (node.params ?? {}) as unknown as AudioSourceParams
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )
    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu,
        isDragging: isDraggingProp,
    })
    const { isResizing, currentWidth: resizeWidth, currentHeight: resizeHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x, initialY: node.y, initialWidth: nodeWidth, initialHeight: nodeHeight, getScale,
        minWidth: minSize.width, minHeight: minSize.height,
        onResize: (_x, _y, width, height) => onResize?.(node.id, width, height),
        onResizeEnd: (_x, _y, width, height) => onResizeEnd?.(node.id, width, height),
    })
    const effectiveWidth = isResizing ? resizeWidth : nodeWidth
    const effectiveHeight = isResizing ? resizeHeight : nodeHeight

    // The file the embedded asset came from, recorded on embed.
    const assets = useDocumentOptional()?.handle?.document.assets
    const sourceName = useMemo(() => {
        const id = params.assetRef ? assetIdFromRef(params.assetRef) : null
        const original = id ? assets?.find(a => a.id === id)?.originalPath : undefined
        return original ? fileName(original) : "Audio"
    }, [params.assetRef, assets])

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: effectiveWidth, height: effectiveHeight }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute", top: 0, left: 0, width: effectiveWidth, height: effectiveHeight,
                    backgroundColor: colors.background,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                    alignItems: "center", justifyContent: "center", gap: 6,
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                <Icon name="ui-audio" size={26} color={colors.textSecondary} />
                <Text testID={`audio-source-name-${node.id}`} style={{ fontSize: typo.fontSizeSm, color: colors.text }} numberOfLines={1}>
                    {sourceName}
                </Text>
                {params.duration > 0 && (
                    <Text testID={`audio-source-duration-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                        {formatVideoTime(params.duration)}
                    </Text>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute", right: 0, bottom: 0,
                        width: RESIZE_HANDLE_SIZE, height: RESIZE_HANDLE_SIZE, backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}

            <View style={{ position: "absolute", left: 0, top: effectiveHeight, width: effectiveWidth, pointerEvents: "box-none" }}>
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

export function AudioSourceBody({ node, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <AudioSourceNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            chrome={chrome}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
