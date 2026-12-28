// Toggled by the control bar's Layers button: a bar (blend mode, opacity, new,
// delete) over the layer rows.

import React, { memo, useCallback, useMemo, useState } from "react"
import { View, Text, Pressable, Icon, Slider, ReorderableList } from "../components"
import { useColors, useTypography, useNodeGraph } from "../theme"
import { LayerRow, LAYER_ROW_HEIGHT } from "./LayerRow"
import type { Layer, LayerBlendMode, LayerAction } from "../nodes"
import { MAX_LAYERS } from "../nodes"
import type { PointerEvent } from "../styles"
import type { ChangePhase } from "../utils"

export interface LayersPopoverProps {
    /** Bottom to top. */
    layers: Layer[]
    activeLayerId: string | undefined
    /** For thumbnails. */
    getLayerTextureId?: (layerId: string) => string | undefined
    onAction: (action: LayerAction) => void
    onRowContextMenu?: (layerId: string, position: { x: number; y: number }) => void
    /** Hovered as a filter drop target during alt+drag. */
    filterDropTarget?: string | null
    /** Layers whose filter names no node on this level (#1062). */
    missingFilterLayerIds?: ReadonlySet<string>
    /** Besides `layers-popover`: targets one popover when several are open
     *  (a thumbnail dropped over its source popover cancels). */
    popoverTestId?: string
    /** Forwarded to the source LayerRow. */
    onThumbnailDragOut?: (
        phase: "begin" | "move" | "end" | "cancel",
        layerId: string,
        screenX: number,
        screenY: number,
    ) => void
    /** Opens the blend list in the board's dropdown overlay, which tracks
     *  pan and zoom, stays inside the board and closes on Escape. */
    onOpenDropdown?: (
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        onSelect: (value: string) => void,
    ) => void
}

const POPOVER_WIDTH = 340
const MAX_VISIBLE_LAYERS = 8
const BAR_HEIGHT = 42
const ROW_GAP = 2
const BAR_GAP = 4
const BLEND_MODES: Array<{ label: string; value: LayerBlendMode }> = [
    { label: "Normal", value: "normal" },
    { label: "Multiply", value: "multiply" },
    { label: "Screen", value: "screen" },
    { label: "Overlay", value: "overlay" },
    { label: "Soft Light", value: "softLight" },
    { label: "Hard Light", value: "hardLight" },
    { label: "Add", value: "add" },
    { label: "Darken", value: "darken" },
    { label: "Lighten", value: "lighten" },
    { label: "Color Dodge", value: "colorDodge" },
    { label: "Color Burn", value: "colorBurn" },
    { label: "Linear Burn", value: "linearBurn" },
    { label: "Vivid Light", value: "vividLight" },
    { label: "Linear Light", value: "linearLight" },
    { label: "Pin Light", value: "pinLight" },
    { label: "Difference", value: "difference" },
    { label: "Exclusion", value: "exclusion" },
    { label: "Subtract", value: "subtract" },
    { label: "Hue", value: "hue" },
    { label: "Saturation", value: "saturation" },
    { label: "Color", value: "color" },
    { label: "Luminosity", value: "luminosity" },
]

export const LayersPopover = memo(function LayersPopover({
    layers,
    activeLayerId,
    getLayerTextureId,
    onAction,
    onRowContextMenu,
    filterDropTarget,
    missingFilterLayerIds,
    popoverTestId,
    onThumbnailDragOut,
    onOpenDropdown,
}: LayersPopoverProps) {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()

    // Stored bottom-to-top, shown top-first.
    const displayLayers = useMemo(() => [...layers].reverse(), [layers])

    const activeLayer = layers.find(l => l.id === activeLayerId)
    const blendMode = activeLayer?.blendMode ?? "normal"

    // Every item, the last too, has ROW_GAP as paddingBottom.
    const itemSlotHeight = LAYER_ROW_HEIGHT + ROW_GAP
    const rowsWithGaps = displayLayers.length * itemSlotHeight
    const maxRowsHeight = MAX_VISIBLE_LAYERS * itemSlotHeight
    const listHeight = Math.min(rowsWithGaps, maxRowsHeight)

    const handleSelect = useCallback((layerId: string) => {
        onAction({ type: "select", layerId })
    }, [onAction])

    const handleToggleVisible = useCallback((layerId: string) => {
        onAction({ type: "toggleVisible", layerId })
    }, [onAction])

    const handleToggleLocked = useCallback((layerId: string) => {
        onAction({ type: "toggleLocked", layerId })
    }, [onAction])

    const handleToggleAlphaLock = useCallback((layerId: string) => {
        onAction({ type: "toggleAlphaLock", layerId })
    }, [onAction])

    const handleToggleClippingMask = useCallback((layerId: string) => {
        onAction({ type: "toggleClippingMask", layerId })
    }, [onAction])

    const handleRename = useCallback((layerId: string, name: string) => {
        onAction({ type: "rename", layerId, name })
    }, [onAction])

    const handleRemoveFilter = useCallback((layerId: string) => {
        onAction({ type: "setFilter", layerId, filterNodeId: undefined })
    }, [onAction])

    const handleAdd = useCallback(() => {
        if (layers.length >= MAX_LAYERS) return
        onAction({ type: "add" })
    }, [layers.length, onAction])

    const handleDelete = useCallback(() => {
        if (!activeLayerId || layers.length <= 1) return
        onAction({ type: "delete", layerId: activeLayerId })
    }, [activeLayerId, layers.length, onAction])

    const handleReorder = useCallback((fromIndex: number, toIndex: number) => {
        // Display is reversed: back to data indices.
        const dataFrom = layers.length - 1 - fromIndex
        const dataTo = layers.length - 1 - toIndex
        onAction({ type: "reorder", fromIndex: dataFrom, toIndex: dataTo })
    }, [layers.length, onAction])

    const handleBlendModeChange = useCallback((mode: LayerBlendMode) => {
        if (!activeLayerId) return
        onAction({ type: "setBlendMode", layerId: activeLayerId, blendMode: mode })
    }, [activeLayerId, onAction])

    const handleBlendTriggerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        const rect = e.currentTarget?.getScreenRect?.()
        if (!rect || !activeLayerId || !onOpenDropdown) return
        onOpenDropdown({ x: rect.x, y: rect.y + rect.height + 2 }, rect.width, BLEND_MODES, blendMode,
            (value) => handleBlendModeChange(value as LayerBlendMode))
    }, [activeLayerId, blendMode, onOpenDropdown, handleBlendModeChange])

    // A drag's value until its release commits it (#967): the moves leave the
    // layers prop alone, so the slider shows this.
    const [liveOpacity, setLiveOpacity] = useState<number | null>(null)
    const handleOpacityChange = useCallback((opacity: number, phase: ChangePhase) => {
        if (!activeLayerId) return
        setLiveOpacity(phase === "live" ? opacity : null)
        onAction({ type: "setOpacity", layerId: activeLayerId, opacity, interim: phase === "live" })
    }, [activeLayerId, onAction])

    const canAdd = layers.length < MAX_LAYERS
    const canDelete = layers.length > 1 && !!activeLayerId

    const nodeSurfaceStyle = {
        backgroundColor: colors.nodeBackground,
        borderWidth: ng.nodeBorderWidth,
        borderColor: colors.nodeBorder,
        borderRadius: ng.nodeBorderRadius,
        boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
    } as const

    return (
        <View
            testID={popoverTestId ?? "layers-popover"}
            style={{ width: POPOVER_WIDTH }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {/* Bar: blend mode dropdown + opacity slider + new + delete */}
            <View
                style={{
                    ...nodeSurfaceStyle,
                    height: BAR_HEIGHT,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 8,
                    gap: 8,
                    overflow: "hidden",
                }}
            >
                {/* Blend mode dropdown trigger */}
                <Pressable
                    testID="layers-blend-mode"
                    onPointerDown={handleBlendTriggerDown}
                    style={({ hovered }) => ({
                        width: 92,
                        height: 26,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 8,
                        borderRadius: 4,
                        backgroundColor: hovered ? colors.surfaceHover : colors.surface,
                    })}
                >
                    <Text testID="layers-blend-mode-label" style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                        {BLEND_MODES.find(m => m.value === blendMode)?.label ?? blendMode}
                    </Text>
                    <Icon
                        name="ui-chevron-down"
                        size={14}
                        color={colors.textSecondary}
                    />
                </Pressable>

                {/* Opacity slider */}
                <View testID="layers-opacity-slider" style={{ flex: 1, height: 24 }}>
                    <Slider
                        testID="layers-opacity"
                        value={liveOpacity ?? activeLayer?.opacity ?? 1}
                        min={0}
                        max={1}
                        step={0.01}
                        height={24}
                        onChange={(v) => handleOpacityChange(v as number, "live")}
                        onChangeEnd={(v) => handleOpacityChange(v as number, "commit")}
                        formatValue={(v) => `${Math.round((v as number) * 100)}%`}
                        trackColor={colors.surface}
                        fillColor={colors.accentFill}
                        textColor={colors.text}
                        disabled={!activeLayerId}
                    />
                </View>

                {/* New layer */}
                <BarButton
                    testID="layers-add"
                    icon="ui-circle-plus"
                    onPress={handleAdd}
                    disabled={!canAdd}
                />

                {/* Delete layer */}
                <BarButton
                    testID="layers-delete"
                    icon="ui-trash"
                    onPress={handleDelete}
                    disabled={!canDelete}
                />
            </View>

            {/* Gap between bar and rows */}
            <View style={{ height: BAR_GAP }} />

            {/* Layer rows */}
            <View style={{ height: listHeight, overflow: "hidden" }}>
                <ReorderableList
                    testID="layers-list"
                    data={displayLayers}
                    itemHeight={LAYER_ROW_HEIGHT + ROW_GAP}
                    keyExtractor={(layer: Layer) => layer.id}
                    onReorder={handleReorder}
                    dragHandle={true}
                    renderItem={({ item, dragHandleProps }) => {
                        const isActive = item.id === activeLayerId
                        const texId = getLayerTextureId?.(item.id)
                        return (
                            <View style={{ paddingBottom: ROW_GAP }}>
                                <LayerRow
                                    layer={item}
                                    isActive={isActive}
                                    isFilterDropTarget={filterDropTarget === item.id}
                                    thumbnailTextureId={texId}
                                    onSelect={handleSelect}
                                    onToggleVisible={handleToggleVisible}
                                    onToggleLocked={handleToggleLocked}
                                    onToggleAlphaLock={handleToggleAlphaLock}
                                    onToggleClippingMask={handleToggleClippingMask}
                                    onRemoveFilter={handleRemoveFilter}
                                    filterMissing={missingFilterLayerIds?.has(item.id) ?? false}
                                    onRename={handleRename}
                                    onContextMenu={onRowContextMenu}
                                    dragHandleProps={dragHandleProps}
                                    onThumbnailDragOut={onThumbnailDragOut}
                                />
                            </View>
                        )
                    }}
                />
            </View>

        </View>
    )
})

function BarButton({ testID, icon, onPress, disabled }: {
    testID: string
    icon: string
    onPress: () => void
    disabled?: boolean
}) {
    const colors = useColors()
    return (
        <Pressable
            testID={testID}
            onPress={onPress}
            disabled={disabled}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            style={({ hovered }) => ({
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 4,
                backgroundColor: hovered && !disabled ? colors.surfaceHover : "transparent",
                opacity: disabled ? 0.3 : 1,
            })}
        >
            <Icon name={icon} size={14} color={colors.text} />
        </Pressable>
    )
}
