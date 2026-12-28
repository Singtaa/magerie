import React, { memo } from "react"
import { View, Text } from "../components"
import { NodeTitlePill } from "./Node"
import { LayersBadge, TimelapseBadge, ExportBadge } from "./NodeBadges"
import { useNodeShell } from "./hooks"
import type { SharedTransform } from "../styles"
import type { NodeChromeHandlers } from "./types"

/** NodeTitlePill content height, without the marginTop spacer. */
export const IMAGE_TITLE_PILL_HEIGHT = 28

/**
 * The pill has its own useNodeShell, capturing on itself: it renders as a
 * sibling of the body, since the body's rotation would rotate it too. It
 * follows a drag through the body's sharedTransform and forwards to the same
 * NodeGraph handlers.
 */
interface ImageNodePillBlockProps {
    nodeId: string
    label: string
    /** For the hover-reveals-type HUD. */
    nodeType?: string
    isSelected: boolean
    isDragging: boolean
    dragSharedTransform: SharedTransform | undefined
    style: Record<string, unknown>
    chrome: NodeChromeHandlers
    editTrigger?: number
    leadingContent?: React.ReactNode
    leadingCompact?: boolean
    trailingContent?: React.ReactNode
    children?: React.ReactNode
}

export const ImageNodePillBlock = memo(function ImageNodePillBlock({
    nodeId,
    label,
    nodeType,
    isSelected,
    isDragging,
    dragSharedTransform,
    style,
    chrome,
    editTrigger,
    leadingContent,
    leadingCompact,
    trailingContent,
    children,
}: ImageNodePillBlockProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onRename } = chrome
    // NodeTitlePill's inner View, the element carrying dragHandlers.
    const captureTestId = `node-title-pill-${nodeId}`
    const { dragHandlers } = useNodeShell({
        nodeId,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        captureTestId,
    })
    return (
        <View
            style={style}
            sharedTransform={isDragging ? dragSharedTransform : undefined}
        >
            <NodeTitlePill
                nodeId={nodeId}
                label={label}
                nodeType={nodeType}
                dragHandlers={dragHandlers}
                onRename={onRename}
                editTrigger={editTrigger}
                leadingContent={leadingContent}
                leadingCompact={leadingCompact}
                trailingContent={trailingContent}
            />
            {children}
        </View>
    )
})

/** Badges, dimension readout and pill, for both GraphNodeSlotBody branches;
 *  what differs between them is a prop. */
export interface ImageTitlePillRowProps {
    nodeId: string
    label: string
    nodeType?: string
    isSelected: boolean
    isDragging: boolean
    dragSharedTransform: SharedTransform | undefined
    left: number
    top: number
    width: number
    /** False for an instance: its actions belong to its source. */
    showBadges: boolean
    /** Off while a popover sits directly beneath the pill. */
    showDimLabel: boolean
    displaySize: { width: number; height: number }
    layersOpen: boolean
    historyOpen: boolean
    exported: boolean
    exportClassification?: "input" | "output" | "ignored"
    leadingContent?: React.ReactNode
    leadingCompact?: boolean
    chrome: NodeChromeHandlers
    editTrigger?: number
    onToggleLayers: (nodeId: string) => void
    onToggleTimelapse: (nodeId: string) => void
    onToggleExport: (nodeId: string) => void
}

export const ImageTitlePillRow = memo(function ImageTitlePillRow({
    nodeId, label, nodeType, isSelected, isDragging, dragSharedTransform,
    left, top, width, showBadges, showDimLabel, displaySize,
    layersOpen, historyOpen, exported, exportClassification,
    leadingContent, leadingCompact,
    chrome, editTrigger,
    onToggleLayers, onToggleTimelapse, onToggleExport,
}: ImageTitlePillRowProps) {
    return (
        <ImageNodePillBlock
            nodeId={nodeId}
            label={label}
            nodeType={nodeType}
            isSelected={isSelected}
            isDragging={isDragging}
            dragSharedTransform={dragSharedTransform}
            style={{
                position: "absolute",
                left,
                // Already minus 8, cancelling NodeTitlePill's marginTop.
                top,
                width,
                pointerEvents: "box-none",
            }}
            chrome={chrome}
            editTrigger={editTrigger}
            leadingContent={leadingContent}
            leadingCompact={leadingCompact}
            trailingContent={showBadges ? (
                <>
                    <LayersBadge nodeId={nodeId} open={layersOpen} onToggle={onToggleLayers} />
                    <TimelapseBadge nodeId={nodeId} open={historyOpen} onToggle={onToggleTimelapse} />
                    <ExportBadge
                        nodeId={nodeId}
                        exported={exported}
                        onToggleExport={onToggleExport}
                        classification={exportClassification}
                    />
                </>
            ) : undefined}
        >
            {showDimLabel && (
                <View style={{
                    marginTop: 8,
                    flexDirection: "row",
                    justifyContent: "center",
                    pointerEvents: "none",
                }}>
                    <Text
                        testID={`image-dim-label-${nodeId}`}
                        style={{
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- dimension readout over the image canvas, must stay white regardless of theme
                            color: "#ffffff",
                            fontSize: 13,
                            fontWeight: "medium",
                        }}
                    >
                        {displaySize.width}{"\u00d7"}{displaySize.height}
                    </Text>
                </View>
            )}
        </ImageNodePillBlock>
    )
})
