// A plain-text pad with a single output port: no directives, no highlighting.

import React, { memo, useCallback, useEffect, useMemo, useRef } from "react"
import { View } from "../components"
import { CodeEditor } from "../editor"
import { useColors, useNodeGraph } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { NodeTitlePill } from "./Node"
import { ExportBadge, StaleDot } from "./NodeBadges"
import { calculateNodeMinSize } from "./nodeFactory"
import type { SharedTransform, PointerEvent } from "../styles"

const COMMIT_DEBOUNCE_MS = 500

import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { ChangePhase } from "../utils"
import type { NodeBodyProps } from "./graphNodeSlotCtx"

export interface TextNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void
    codeFontSize?: number
    sharedTransform?: SharedTransform
    onToggleExport?: (nodeId: string) => void
    exportClassification?: "input" | "output" | "ignored"
    /** F2. */
    renameTrigger?: number
}

export const TextNode = memo(function TextNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    chrome,
    onParamChange,
    codeFontSize = 14,
    sharedTransform,
    onToggleExport,
    exportClassification,
    renameTrigger,
}: TextNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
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

    const params = node.params as { text?: string } | undefined
    const text = params?.text ?? ""

    // The debounced commit reads keystrokes from here: the prop lags while
    // interim writes skip graph state.
    const textRef = useRef(text)
    useEffect(() => {
        textRef.current = text
    }, [text])

    const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scheduleCommit = useCallback(() => {
        if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
        commitTimerRef.current = setTimeout(() => {
            commitTimerRef.current = null
            onParamChange?.(node.id, "text", textRef.current, "commit")
        }, COMMIT_DEBOUNCE_MS)
    }, [node.id, onParamChange])

    useEffect(() => {
        return () => {
            if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
        }
    }, [])

    const handleChangeText = useCallback((newText: string) => {
        textRef.current = newText
        scheduleCommit()
    }, [scheduleCommit])

    const handleBlur = useCallback(() => {
        if (commitTimerRef.current) {
            clearTimeout(commitTimerRef.current)
            commitTimerRef.current = null
        }
        onParamChange?.(node.id, "text", textRef.current, "commit")
    }, [node.id, onParamChange])

    const editorTestId = `text-editor-${node.id}`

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
                    // this testID during a drag, and with flex they'd outlive
                    // the drag, leaving the body stuck at the dragged size after
                    // a programmatic resize.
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
                <View
                    style={{
                        flex: 1,
                        pointerEvents: isSelected ? "auto" : "none",
                    }}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                >
                    <CodeEditor
                        testID={editorTestId}
                        value={text}
                        onChangeText={handleChangeText}
                        onBlur={handleBlur}
                        language="plain"
                        showLineNumbers={false}
                        fontSize={codeFontSize}
                        color={colors.text}
                        backgroundColor={colors.background}
                        style={{
                            flex: 1,
                            flexShrink: 1,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                            borderRadius: 0,
                            focusedBorderColor: "transparent",
                        }}
                    />
                </View>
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
                    trailingContent={
                        onToggleExport ? (
                            <ExportBadge
                                nodeId={node.id}
                                exported={!!node.exported}
                                onToggleExport={onToggleExport}
                                classification={exportClassification}
                            />
                        ) : null
                    }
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

export function TextBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <TextNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            codeFontSize={ctx.codeFontSize}
            sharedTransform={sharedTransform}
            onToggleExport={ctx.onToggleExport}
            exportClassification={facts.exportClassification}
            renameTrigger={renameTrigger}
        />
    )
}
