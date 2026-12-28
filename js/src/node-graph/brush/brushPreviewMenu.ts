// Right-click menu for a Brush node's PREVIEW:
//
//   Reset Stroke          -> back to the factory stroke
//   Apply Default Stroke  -> back to MY saved default
//   Save Stroke as Default-> this node's stroke becomes the default for every
//                            newly created Brush node
//   Clear Saved Default   -> factory again; else a bad default is permanent
//
// "Apply" vs "Save as": "set to" / "set as" is a coin flip at a glance.
//
// A scratch gesture: every action is a quiet content write (transient +
// dirties, no undo; brush-preview-diagnosis-2026-08-08.md). The recorded-stroke
// map OUTRANKS params in the regen, so `setRecordedStroke` writes it too.

import type { ContextMenuItem } from "../types"
import type { PreviewStrokeValue } from "./types"

export interface BrushPreviewMenuDeps {
    currentStroke: PreviewStrokeValue | undefined
    defaultStroke: PreviewStrokeValue | undefined
    /** undefined: the factory stroke. Updates the recorded-stroke map AND
     *  the param. */
    applyStroke: (stroke: PreviewStrokeValue | undefined) => void
    saveDefault: (stroke: PreviewStrokeValue | undefined) => void
}

export function brushPreviewMenuItems(deps: BrushPreviewMenuDeps): ContextMenuItem[] {
    const { currentStroke, defaultStroke, applyStroke, saveDefault } = deps
    const hasCurrent = !!currentStroke && currentStroke.points.length >= 2
    const hasDefault = !!defaultStroke && defaultStroke.points.length >= 2

    return [
        {
            id: "brush-preview-reset",
            label: "Reset Stroke",
            disabled: !hasCurrent,
            onSelect: () => applyStroke(undefined),
        },
        {
            id: "brush-preview-apply-default",
            label: "Apply Default Stroke",
            // No saved default: it would duplicate Reset.
            disabled: !hasDefault,
            onSelect: () => applyStroke(defaultStroke),
        },
        { separator: true },
        {
            id: "brush-preview-save-default",
            label: "Save Stroke as Default",
            disabled: !hasCurrent,
            onSelect: () => saveDefault(currentStroke),
        },
        {
            id: "brush-preview-clear-default",
            label: "Clear Saved Default",
            disabled: !hasDefault,
            onSelect: () => saveDefault(undefined),
        },
    ]
}
