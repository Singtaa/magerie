// The Chart node's body: the picture alone, at any size, with its settings
// behind a gear on the title pill (CodeSettingsPanel.tsx), as a Shader's are.

import { memo, useCallback, useMemo, useState } from "react"
import { View, Image, BodyText } from "../components"
import { useColors, useNodeGraph, useSpacing, useTypography } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { NodeTitlePill, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./Node"
import { CodeSettingsBadge, CodeSettingsPanel } from "./CodeSettingsPanel"
import { NodeParameters } from "./controls"
import { chartColorsShown, chartRowsShown } from "../nodes"
import type { NodeParametersProps } from "./controls"
import { calculateNodeMinSize } from "./nodeFactory"
import { useNodeOutputTexture, type PlaybackStore } from "../pipeline"
import type { SharedTransform } from "../styles"
import type { ChangePhase } from "../utils"
import { ExportBadge, StaleDot } from "./NodeBadges"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE, type GraphNode, type NodeChromeHandlers } from "./types"
import type { GraphNodeSlotCtx, NodeBodyProps, SlotFacts } from "./graphNodeSlotCtx"

const SETTINGS_WIDTH = 280

interface ChartNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    /** A table is wired in. */
    hasInput: boolean
    playbackStore?: PlaybackStore
    getNodeInstanceState?: GraphNodeSlotCtx["getNodeInstanceState"]
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    renameTrigger?: number
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void
    onOpenDropdown?: GraphNodeSlotCtx["openDropdown"]
    onToggleExport?: (nodeId: string) => void
    exportClassification?: SlotFacts["exportClassification"]
}

const ChartNode = memo(function ChartNode({
    node, getScale, isSelected, isDragging, isHidden, hasInput, playbackStore, getNodeInstanceState, chrome, sharedTransform, renameTrigger,
    onParamChange, onOpenDropdown, onToggleExport, exportClassification,
}: ChartNodeProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const sp = useSpacing()
    const typo = useTypography()
    const [settingsOpen, setSettingsOpen] = useState(false)
    const toggleSettings = useCallback(() => setSettingsOpen(v => !v), [])

    // While a colour is dragged each new picture goes straight to the Image,
    // with no render (js/src/live).
    const imageTestID = `chart-image-${node.id}`
    const writeTexture = useCallback((next: string | undefined): boolean => {
        const el = next ? magerie.findElementByTestId?.(imageTestID) as { setTextureId: (id: string) => void } | undefined : undefined
        if (!next || !el) return false
        el.setTextureId(next)
        return true
    }, [imageTestID])
    const texture = useNodeOutputTexture(playbackStore, node.id, writeTexture)

    // A colour row for each series or part drawn, and no more.
    const colorsShown = settingsOpen ? chartColorsShown(key => getNodeInstanceState?.(node.id, key), texture) : 0
    const rowsShown = useMemo(() => chartRowsShown(colorsShown), [colorsShown])

    const params = node.params as Record<string, unknown> | undefined
    const minSize = useMemo(() => calculateNodeMinSize(node.type, params), [node.type, params])
    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, isDragging,
    })
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    const { isResizing, currentWidth, currentHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x, initialY: node.y, initialWidth: nodeWidth, initialHeight: nodeHeight,
        getScale, minWidth: minSize.width, minHeight: minSize.height,
        onResize: (_x, _y, width, height) => { onResize?.(node.id, width, height) },
        onResizeEnd: (_x, _y, width, height) => { onResizeEnd?.(node.id, width, height) },
    })
    const width = isResizing ? currentWidth : nodeWidth
    const height = isResizing ? currentHeight : nodeHeight

    const handleParam = useCallback((key: string, value: unknown, phase?: ChangePhase) => {
        onParamChange?.(node.id, key, value, phase)
    }, [node.id, onParamChange])
    const handleDropdown = useCallback<NonNullable<NodeParametersProps["onOpenDropdown"]>>((...args) => {
        onOpenDropdown?.(node.id, ...args)
    }, [node.id, onOpenDropdown])

    return (
        <View style={{ position: "absolute", left: node.x, top: node.y, width, height }} sharedTransform={sharedTransform}>
            <View
                testID={nodeTestId}
                style={{
                    // Explicit size, not flex: a resize sets it natively mid-drag.
                    position: "absolute", top: 0, left: 0, width, height,
                    backgroundColor: colors.background,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                    alignItems: "center",
                    justifyContent: "center",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
                onLostPointerCapture={bodyHandlers.onLostPointerCapture}
            >
                {texture ? (
                    <Image
                        testID={imageTestID}
                        textureId={texture}
                        resizeMode="contain"
                        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
                    />
                ) : (
                    <View style={{ pointerEvents: "none" }}><BodyText
                        testID={`chart-hint-${node.id}`}
                        style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm, textAlign: "center", paddingLeft: sp.md, paddingRight: sp.md }}
                    >
                        {hasInput ? "No numbers to draw yet" : "Wire a Spreadsheet's Table in"}
                    </BodyText></View>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            <View style={{ position: "absolute", left: 0, top: height, width, pointerEvents: "box-none" }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                    trailingContent={
                        <>
                            {onParamChange ? (
                                <CodeSettingsBadge nodeId={node.id} nodeType={node.type} open={settingsOpen} onToggle={toggleSettings} description="Kind, title, range and colors" />
                            ) : null}
                            {onToggleExport ? (
                                <ExportBadge nodeId={node.id} exported={!!node.exported} onToggleExport={onToggleExport} classification={exportClassification} />
                            ) : null}
                        </>
                    }
                />
            </View>

            {settingsOpen && onParamChange ? (
                <CodeSettingsPanel
                    nodeId={node.id}
                    nodeType={node.type}
                    top={height + PILL_BELOW_GAP + NODE_TITLE_PILL_HEIGHT + sp.sm}
                    width={SETTINGS_WIDTH}
                >
                    <NodeParameters
                        nodeId={node.id}
                        nodeType={node.type}
                        params={params ?? {}}
                        flushTop
                        visibleParamKeys={rowsShown}
                        onChange={handleParam}
                        onOpenDropdown={onOpenDropdown ? handleDropdown : undefined}
                    />
                </CodeSettingsPanel>
            ) : null}

            {isSelected && onResize ? (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{ position: "absolute", right: 0, bottom: 0, width: RESIZE_HANDLE_SIZE, height: RESIZE_HANDLE_SIZE, backgroundColor: colors.nodeSelected }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            ) : null}
        </View>
    )
})

export function ChartBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <ChartNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            hasInput={facts.hasInput}
            playbackStore={ctx.playbackStore}
            getNodeInstanceState={ctx.getNodeInstanceState}
            chrome={chrome}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
            onParamChange={ctx.onParamChange}
            onOpenDropdown={ctx.openDropdown}
            onToggleExport={ctx.onToggleExport}
            exportClassification={facts.exportClassification}
        />
    )
}
