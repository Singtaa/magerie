// A NodeListRow plus what the shell can't generalise: the thumbnail, and a
// visibility toggle that dims instead of accent-filling (in the `leading`
// slot, per js/src/examples/recipes/node-list.tsx).

import React, { memo, useCallback, useRef } from "react"
import {
    View,
    Image,
    Keycap,
    Checkerboard,
    CHECKER_LIGHT,
    CHECKER_DARK,
    NodeListRow,
    NodeListRowToggle,
    NodeListRowLabel,
    NODE_LIST_ROW_HEIGHT,
} from "../components"
import type { DragHandleProps } from "../components"
import type { Layer } from "../nodes"
import type { PointerEvent } from "../styles"
import { useColors } from "../theme"
import { Tooltip } from "../tooltip"

const THUMB_SIZE = 36
// Px before a thumbnail press becomes a drag-out; below it, a select.
const THUMB_DRAG_THRESHOLD = 6

const thumbAbsoluteStyle = {
    position: "absolute" as const,
    top: 0,
    left: 0,
    width: THUMB_SIZE,
    height: THUMB_SIZE,
}

// LayersPopover sizes its ReorderableList slots off this.
export const LAYER_ROW_HEIGHT = NODE_LIST_ROW_HEIGHT

export interface LayerRowProps {
    layer: Layer
    isActive: boolean
    thumbnailTextureId?: string
    onSelect: (layerId: string) => void
    onToggleVisible: (layerId: string) => void
    onToggleLocked: (layerId: string) => void
    onToggleAlphaLock: (layerId: string) => void
    onToggleClippingMask: (layerId: string) => void
    onRename: (layerId: string, name: string) => void
    onRemoveFilter?: (layerId: string) => void
    /** `layer.filterNodeId` names no node on this level (#1062). */
    filterMissing?: boolean
    onContextMenu?: (layerId: string, position: { x: number; y: number }) => void
    /** During alt+drag. */
    isFilterDropTarget?: boolean
    /** Present: the shell renders a grip. */
    dragHandleProps?: DragHandleProps
    /** Window-relative coords. Omitted: the thumbnail is static. NodeGraph
     *  spawns an Image node on drop. */
    onThumbnailDragOut?: (
        phase: "begin" | "move" | "end" | "cancel",
        layerId: string,
        screenX: number,
        screenY: number,
    ) => void
}

export const LayerRow = memo(function LayerRow({
    layer,
    isActive,
    thumbnailTextureId,
    onSelect,
    onToggleVisible,
    onToggleLocked,
    onToggleAlphaLock,
    onToggleClippingMask,
    onRename,
    onRemoveFilter,
    filterMissing,
    onContextMenu,
    isFilterDropTarget,
    dragHandleProps,
    onThumbnailDragOut,
}: LayerRowProps) {
    const colors = useColors()
    const handleSelect = useCallback(() => onSelect(layer.id), [layer.id, onSelect])
    const thumbDragRef = useRef<{
        startX: number
        startY: number
        crossed: boolean
    } | null>(null)

    const handleThumbPointerDown = useCallback((e: PointerEvent) => {
        if (e.button !== 0) return
        if (!onThumbnailDragOut) return
        // Hides the press from the row's Pressable; a tap selects manually.
        e.stopPropagation()
        thumbDragRef.current = {
            startX: e.x,
            startY: e.y,
            crossed: false,
        }
        const target = e.currentTarget as { setPointerCapture?: () => void } | undefined
        target?.setPointerCapture?.()
    }, [onThumbnailDragOut])

    const handleThumbPointerMove = useCallback((e: PointerEvent) => {
        const drag = thumbDragRef.current
        if (!drag || !onThumbnailDragOut) return
        if (!drag.crossed) {
            const dx = e.x - drag.startX
            const dy = e.y - drag.startY
            if (dx * dx + dy * dy < THUMB_DRAG_THRESHOLD * THUMB_DRAG_THRESHOLD) return
            drag.crossed = true
            onThumbnailDragOut("begin", layer.id, e.x, e.y)
            return
        }
        onThumbnailDragOut("move", layer.id, e.x, e.y)
    }, [layer.id, onThumbnailDragOut])

    const handleThumbPointerUp = useCallback((e: PointerEvent) => {
        const drag = thumbDragRef.current
        thumbDragRef.current = null
        const target = e.currentTarget as { releasePointerCapture?: () => void } | undefined
        target?.releasePointerCapture?.()
        if (!drag || !onThumbnailDragOut) return
        if (drag.crossed) {
            e.stopPropagation()
            onThumbnailDragOut("end", layer.id, e.x, e.y)
        } else {
            // The shell's Pressable never saw the press.
            onSelect(layer.id)
        }
    }, [layer.id, onSelect, onThumbnailDragOut])

    const handleThumbLostCapture = useCallback(() => {
        const drag = thumbDragRef.current
        thumbDragRef.current = null
        if (drag?.crossed && onThumbnailDragOut) {
            // No coords on capture loss; cancel is not a drop.
            onThumbnailDragOut("cancel", layer.id, 0, 0)
        }
    }, [layer.id, onThumbnailDragOut])
    const handleContextMenu = useCallback(
        (pos: { x: number; y: number }) => onContextMenu?.(layer.id, pos),
        [layer.id, onContextMenu],
    )
    const handleRename = useCallback(
        (name: string) => onRename(layer.id, name),
        [layer.id, onRename],
    )
    const handleToggleVisible = useCallback(() => onToggleVisible(layer.id), [layer.id, onToggleVisible])
    const handleToggleLocked = useCallback(() => onToggleLocked(layer.id), [layer.id, onToggleLocked])
    const handleToggleAlphaLock = useCallback(() => onToggleAlphaLock(layer.id), [layer.id, onToggleAlphaLock])
    const handleToggleClipping = useCallback(() => onToggleClippingMask(layer.id), [layer.id, onToggleClippingMask])
    const handleRemoveFilter = useCallback(() => onRemoveFilter?.(layer.id), [layer.id, onRemoveFilter])

    return (
        <NodeListRow
            testID={`layer-row-${layer.id}`}
            selected={isActive}
            dropTarget={isFilterDropTarget}
            dragHandleProps={dragHandleProps}
            onSelect={handleSelect}
            onContextMenu={onContextMenu ? handleContextMenu : undefined}
            leading={
                <>
                    <NodeListRowToggle
                        testID={`layer-visible-${layer.id}`}
                        icon={layer.visible ? "ui-eye" : "ui-eye-closed"}
                        active={false}
                        dimWhenInactive={!layer.visible}
                        onPress={handleToggleVisible}
                    />
                    {/* Thumbnail, also a drag-out source */}
                    <View
                        testID={`layer-thumb-target-${layer.id}`}
                        onPointerDown={handleThumbPointerDown}
                        onPointerMove={handleThumbPointerMove}
                        onPointerUp={handleThumbPointerUp}
                        onLostPointerCapture={handleThumbLostCapture}
                        style={{
                            width: THUMB_SIZE,
                            height: THUMB_SIZE,
                            borderRadius: 4,
                            overflow: "hidden",
                        }}
                    >
                        {/* Every row, the bottom one too: a new node's white
                         *  page IS Layer 1's pixels, so a clear texel is
                         *  checker on the node and in the thumb. */}
                        <Checkerboard
                            testID={`layer-checker-${layer.id}`}
                            cellSize={4}
                            lightColor={CHECKER_LIGHT}
                            darkColor={CHECKER_DARK}
                            style={thumbAbsoluteStyle}
                        />
                        {thumbnailTextureId && (
                            <Image
                                testID={`layer-thumb-${layer.id}`}
                                textureId={thumbnailTextureId}
                                style={thumbAbsoluteStyle}
                            />
                        )}
                    </View>
                </>
            }
            trailing={
                <>
                    {/* A guide (the 3D editor's UV Layout) shows here and on
                     *  the board, never in the node's output. */}
                    {layer.guide && (
                        <Tooltip id="layerRow.guide" testID={`layer-guide-tip-${layer.id}`}>
                            <Keycap testID={`layer-guide-${layer.id}`} textTestID={`layer-guide-${layer.id}-text`} label="Guide" size="xs" />
                        </Tooltip>
                    )}
                    {/* Accent-filled while the filter resolves; a ref to a node
                     *  this level lacks (Convert to Subgraph leaves one) shows a
                     *  warning "f", as a Frame Baker's filter row reads
                     *  "(missing)". Pressing clears the ref either way. */}
                    {layer.filterNodeId && (filterMissing ? (
                        <Tooltip id="layerRow.filterMissing" testID={`layer-filter-missing-tip-${layer.id}`}>
                            <NodeListRowToggle
                                testID={`layer-filter-${layer.id}`}
                                letter="f"
                                active={false}
                                glyphColor={colors.warning}
                                onPress={handleRemoveFilter}
                            />
                        </Tooltip>
                    ) : (
                        <NodeListRowToggle
                            testID={`layer-filter-${layer.id}`}
                            letter="f"
                            active
                            onPress={handleRemoveFilter}
                        />
                    ))}
                    <NodeListRowToggle
                        testID={`layer-clipping-${layer.id}`}
                        letter="c"
                        active={layer.clippingMask}
                        dimWhenInactive
                        onPress={handleToggleClipping}
                    />
                    <NodeListRowToggle
                        testID={`layer-alpha-lock-${layer.id}`}
                        letter={"α"}
                        active={layer.alphaLock}
                        dimWhenInactive
                        onPress={handleToggleAlphaLock}
                    />
                    <NodeListRowToggle
                        testID={`layer-lock-${layer.id}`}
                        icon={layer.locked ? "ui-lock" : "ui-unlock"}
                        active={layer.locked}
                        dimWhenInactive
                        onPress={handleToggleLocked}
                    />
                </>
            }
        >
            <NodeListRowLabel
                testID={`layer-name-${layer.id}`}
                editTestID={`layer-name-input-${layer.id}`}
                name={layer.name}
                onRename={handleRename}
            />
        </NodeListRow>
    )
})
