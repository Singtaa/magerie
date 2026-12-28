// Renders `in-text` from an upstream Text node as markdown. Render-only: no
// editor, params or output.

import React, { memo, useMemo } from "react"
import { View, ScrollView, Text } from "../components"
import { useColors, useNodeGraph } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { calculateNodeMinSize } from "./nodeFactory"
import { NodeTitlePill } from "./Node"
import type { SharedTransform, PointerEvent } from "../styles"
import { MarkdownRenderer } from "../components"
import { StaleDot } from "./NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { NodeBodyProps } from "./graphNodeSlotCtx"

export interface MarkdownNodeProps {
    node: GraphNode
    /** null: unwired, shows the "Connect a Text node" hint. "": wired but
     *  empty, blank without the hint. */
    inputText: string | null
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    /** F2; see EditableLabel.editTrigger. */
    renameTrigger?: number
}

export const MarkdownNode = memo(function MarkdownNode({
    node,
    inputText,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    chrome,
    sharedTransform,
    renameTrigger,
}: MarkdownNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd,
        onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type),
        [node.type]
    )

    const { isDragging, dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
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

    const isWired = inputText !== null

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
                    // Explicit dims, not flex:1: handleNodeResize sets them
                    // natively mid-drag, and only React-owned dims get reset
                    // after, or the body sticks at the dragged size.
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: effectiveWidth,
                    height: effectiveHeight,
                    backgroundColor: colors.nodeBackground,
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
                {isWired ? (
                    <ScrollView
                        style={{
                            flex: 1,
                            overflow: "hidden",
                            pointerEvents: isSelected ? "auto" : "none",
                        }}
                        scrollEnabled={isSelected}
                    >
                        <View style={{ padding: 16 }}>
                            <MarkdownRenderer
                                markdown={inputText ?? ""}
                                fontSize={15}
                                testID={`markdown-display-${node.id}`}
                            />
                        </View>
                    </ScrollView>
                ) : (
                    <View
                        style={{
                            flex: 1,
                            alignItems: "center",
                            justifyContent: "center",
                            padding: 16,
                        }}
                    >
                        <Text
                            testID={`markdown-empty-${node.id}`}
                            style={{
                                color: colors.textSecondary,
                                fontSize: 13,
                            }}
                        >
                            Connect a Text node
                        </Text>
                    </View>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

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
        </View>
    )
})

export function MarkdownBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <MarkdownNode
            node={node}
            inputText={facts.upstreamText}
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
