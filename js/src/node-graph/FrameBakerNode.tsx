// The Frame Baker's body: an ordered list of subgraph filters (alt-dragged
// on) + Bake. The App's useFrameBake runs the bake: each frame through the
// filter chain on the GPU, saved as an in-document PNG.

import React, { memo, useState, useRef } from "react"
import { View, Text, Pressable } from "../components"
import { useColors, useEffects, useNodeGraph, useTypography } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell } from "./hooks"
import { NodeTitlePill } from "./Node"
import { FRAME_BAKER_CHROME } from "./frameBakerChrome"
import type { FrameBakerParams } from "../node-types"
import type { SharedTransform } from "../styles"
import { NODE_WIDTH, type GraphNode, type NodeChromeHandlers } from "./types"
import { StaleDot } from "./NodeBadges"
import type { ChangePhase } from "../utils"
import { computeFilterBakeHash } from "../video"
import type { NodeBodyProps } from "./graphNodeSlotCtx"
import { signingPortId } from "../nodes"

export interface BakerFilterInfo {
    id: string
    label: string
    /** A dangling filter. */
    missing?: boolean
}

export interface FrameBakerNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
    /** Falls back to the raw id when absent. */
    filterInfos?: BakerFilterInfo[]
    /** Diverging from the baked hash = stale. */
    currentGraphHash?: string
    isFilterDropTarget?: boolean
    /** For box-select and the title-pill position. */
    onMeasuredHeight?: (nodeId: string, height: number) => void
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

const FrameBakerNode = memo(function FrameBakerNode({
    node, isSelected, isDragging: isDraggingProp, isHidden,
    chrome,
    onButtonPress, onParamChange, filterInfos, currentGraphHash, isFilterDropTarget, onMeasuredHeight, sharedTransform, renameTrigger,
}: FrameBakerNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onHover, onHoverEnd,
        onRename,
    } = chrome
    const colors = useColors()
    const fx = useEffects()
    const ng = useNodeGraph()
    const typo = useTypography()
    const c = FRAME_BAKER_CHROME
    const tid = "frame-baker"
    const params = (node.params ?? {}) as Partial<FrameBakerParams>
    const filters = Array.isArray(params.filters) ? params.filters : []
    const effectiveWidth = node.width ?? NODE_WIDTH
    // FIXED height, as in VideoRenderNode: frameBakerHeight's value, kept in sync
    // by both handleParamChange and the managed-graph reducer. The engine doesn't
    // size position:absolute elements to content, so an auto-height body
    // collapses.
    const effectiveHeight = node.height ?? 190
    const lastMeasuredRef = useRef(0)
    const handleBodyLayout = (e: { width: number; height: number }) => {
        if (Math.abs(e.height - lastMeasuredRef.current) > 0.5) {
            lastMeasuredRef.current = e.height
            onMeasuredHeight?.(node.id, e.height)   // for box-select accuracy only
        }
    }

    const baked = Array.isArray(params.resultRefs) && params.resultRefs.length > 0
    // The full bake signature (feed + filter-chain INTERIOR), so a filter's
    // internal edit flips stale too. Matches what useFrameBake persists.
    const currentBakeHash = currentGraphHash ?? ""
    const stale = baked && currentBakeHash !== (params.bakeGraphHash ?? "")

    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu,
        isDragging: isDraggingProp,
    })

    const labelFor = (fid: string): BakerFilterInfo =>
        filterInfos?.find(f => f.id === fid) ?? { id: fid, label: fid }
    const setFilters = (next: string[]) => onParamChange?.(node.id, "filters", next, "commit")
    const removeFilter = (i: number) => setFilters(filters.filter((_, idx) => idx !== i))
    const moveFilter = (i: number, dir: -1 | 1) => {
        const j = i + dir
        if (j < 0 || j >= filters.length) return
        const next = filters.slice()
        ;[next[i], next[j]] = [next[j], next[i]]
        setFilters(next)
    }
    const onBakePress = () => onButtonPress?.(node.id, node.type, "bakeButton")

    // Bake doubles as a drag handle: it runs the body's gesture (useNodeShell,
    // captured on the button), so drag, right-click and Ctrl/Cmd click act as
    // on the body; only a plain click bakes. Static areas carry no
    // stopPropagation, so they drag via the body too.
    const [bakeHover, setBakeHover] = useState(false)
    const bakeDrag = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onContextMenu,
        onClickEnd: (id, at) => { onClickEnd?.(id, at); onBakePress() },
        isDragging: isDraggingProp,
        captureTestId: `${tid}-button-${node.id}`,
    })

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: effectiveWidth, height: effectiveHeight }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                onLayout={handleBodyLayout}
                style={{
                    position: "absolute", top: 0, left: 0, width: effectiveWidth, height: effectiveHeight,
                    backgroundColor: colors.nodeBackground,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden, highlight: isFilterDropTarget ? colors.accent : undefined }),
                    borderRadius: ng.nodeBorderRadius,
                    boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                    flexDirection: "column", paddingHorizontal: 12, paddingTop: c.padTop, paddingBottom: c.padBottom, gap: c.gap,
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                {/* Filters section. No stopPropagation on the container: the label,
                    the empty drop zone, and each row's label are STATIC, so a
                    pointer-down there bubbles to the body and drags the node. Only
                    the interactive per-row buttons below stop propagation. */}
                <View style={{ gap: c.filterRowGap }}>
                    <Text testID={`${tid}-filters-label-${node.id}`} style={{ height: c.filtersLabelHeight, fontSize: typo.fontSizeXs, color: colors.textSecondary, fontWeight: "semibold" }}>
                        {filters.length > 0 ? `Filters (${filters.length})` : "Filters"}
                    </Text>
                    {filters.length === 0 ? (
                        // A distinct `key` from the list branch: reusing this View
                        // at 0 -> 1 filters skips the re-measure when the explicit
                        // height drops, collapsing the list.
                        <View
                            key="baker-filters-empty"
                            testID={`${tid}-filters-empty-${node.id}`}
                            style={{ height: c.emptyStateHeight, borderRadius: 6, borderWidth: 1, borderColor: colors.nodeBorder, borderStyle: "dashed", alignItems: "center", justifyContent: "center", paddingHorizontal: 8 }}
                        >
                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, textAlign: "center" }} numberOfLines={2}>Alt-drag filter nodes here</Text>
                        </View>
                    ) : (
                        <View key="baker-filters-list" style={{ gap: c.filterRowGap }}>
                            {filters.map((fid, i) => {
                                const info = labelFor(fid)
                                return (
                                    <View
                                        key={`${fid}-${i}`}
                                        testID={`${tid}-filter-row-${node.id}-${i}`}
                                        style={{ flexDirection: "row", alignItems: "center", height: c.filterRowHeight, gap: 4, paddingHorizontal: 6, borderRadius: 4, backgroundColor: colors.surface }}
                                    >
                                        <Text testID={`${tid}-filter-label-${node.id}-${i}`} numberOfLines={1} style={{ flex: 1, fontSize: typo.fontSizeXs, color: info.missing ? colors.warning : colors.text }}>
                                            {info.missing ? `${info.label} (missing)` : info.label}
                                        </Text>
                                        <Pressable testID={`${tid}-filter-up-${node.id}-${i}`} onPress={() => moveFilter(i, -1)} onPointerDown={(e) => e.stopPropagation()} style={({ hovered }) => ({ width: 16, height: 16, borderRadius: 3, alignItems: "center", justifyContent: "center", opacity: i === 0 ? 0.3 : 1, backgroundColor: hovered && i !== 0 ? colors.surfaceHover : "transparent" })}>
                                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>↑</Text>
                                        </Pressable>
                                        <Pressable testID={`${tid}-filter-down-${node.id}-${i}`} onPress={() => moveFilter(i, 1)} onPointerDown={(e) => e.stopPropagation()} style={({ hovered }) => ({ width: 16, height: 16, borderRadius: 3, alignItems: "center", justifyContent: "center", opacity: i === filters.length - 1 ? 0.3 : 1, backgroundColor: hovered && i !== filters.length - 1 ? colors.surfaceHover : "transparent" })}>
                                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>↓</Text>
                                        </Pressable>
                                        <Pressable testID={`${tid}-filter-remove-${node.id}-${i}`} onPress={() => removeFilter(i)} onPointerDown={(e) => e.stopPropagation()} style={({ hovered }) => ({ width: 16, height: 16, borderRadius: 3, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? colors.surfaceHover : "transparent" })}>
                                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>✕</Text>
                                        </Pressable>
                                    </View>
                                )
                            })}
                        </View>
                    )}
                </View>

                {/* Bake button - also a drag handle (tap bakes, drag moves the node). */}
                <View
                    testID={`${tid}-button-${node.id}`}
                    onPointerDown={(e) => { e.stopPropagation(); bakeDrag.dragHandlers.onPointerDown(e) }}
                    onPointerMove={bakeDrag.dragHandlers.onPointerMove}
                    onPointerUp={bakeDrag.dragHandlers.onPointerUp}
                    onLostPointerCapture={bakeDrag.dragHandlers.onLostPointerCapture}
                    onPointerEnter={() => setBakeHover(true)}
                    onPointerLeave={() => setBakeHover(false)}
                    style={{
                        height: c.buttonHeight, alignSelf: "stretch", alignItems: "center", justifyContent: "center",
                        borderRadius: 6,
                        backgroundColor: bakeHover ? colors.accentFillHover : colors.accentFill,
                    }}
                >
                    <Text testID={`${tid}-button-label-${node.id}`} style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "semibold", ...fx.onAccentTextShadow }}>{baked ? "Re-bake" : "Bake"}</Text>
                </View>

                <StaleDot testID={`${tid}-stale-dot-${node.id}`} clearedBy={stale ? "bake" : undefined} />
            </View>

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

export function FrameBakerBody({ node, facts, ctx, connections, nodeMap, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const filters = (node.params?.filters as string[] | undefined) ?? []
    return (
        <FrameBakerNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            filterInfos={filters.map(fid => {
                const fn = nodeMap.get(fid)
                return { id: fid, label: fn?.label || fn?.type || fid, missing: !fn }
            })}
            currentGraphHash={computeFilterBakeHash(node.id, [...nodeMap.values()], connections, filters, signingPortId)}
            isFilterDropTarget={facts.filterDropTarget?.nodeId === node.id}
            onMeasuredHeight={ctx.onMeasuredHeight}
            chrome={chrome}
            onButtonPress={ctx.onButtonPress}
            onParamChange={ctx.onParamChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
