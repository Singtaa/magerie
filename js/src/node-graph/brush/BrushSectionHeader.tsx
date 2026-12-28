// Presentational: all section state stays in BrushNode.

import React, { memo } from "react"
import { NodeSectionHeader } from "../../components"
import { BRUSH_SECTION_ICONS } from "./brushSectionStatus"
import { NODE_PREVIEW_PADDING_H } from "../nodePreviewLayout"

/** Render order. Also the initial collapsed set, so a new brush node is
 *  compact. */
export const BRUSH_SECTIONS = ["shape", "stroke", "taper", "rendering", "wet-mix", "grain", "pen"]

/** Over the shared NodeSectionHeader. The (name, accordion, additive)
 *  toggle signature lets every header share one stable callback. */
export const BrushSectionHeader = memo(function BrushSectionHeader({
    label,
    name,
    nodeId,
    isCollapsed,
    summary,
    modified,
    onToggle,
}: {
    label: string
    name: string
    nodeId: string
    isCollapsed: boolean
    summary?: string
    modified?: boolean
    onToggle: (name: string, accordion: boolean, additive?: boolean) => void
}) {
    return (
        <NodeSectionHeader
            label={label}
            collapsed={isCollapsed}
            icon={BRUSH_SECTION_ICONS[name]}
            summary={summary}
            modified={modified}
            insetX={NODE_PREVIEW_PADDING_H}
            testID={`brush-section-${name}-${nodeId}`}
            onToggle={(accordion, additive) => onToggle(name, accordion, additive)}
        />
    )
})
