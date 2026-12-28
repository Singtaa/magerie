// Right-clicking INSIDE the ants opens selection-scoped actions instead of the
// background / node menu. Pure builders, so contents are unit-testable; the
// point-inside gate and dispatch live in hooks/useLassoSelectionOps.

import type { GraphNode } from "../graph-model"
import type { ContextMenuItem } from "./types"
import type { Selection, GetNodeCanvasDims } from "../lasso"
import { aabbsOverlap, buildCanvasClipPolygon, computeOpsBbox, computePolygonAABB, isLassoPixelNodeType } from "../lasso"

/**
 * The Content-Aware Fill targets. AABB-level: a false positive is fine,
 * runContentAwareFill re-checks with a real mask and no-ops on empty
 * coverage. Image-only: the fill paints an Image node's active layer.
 */
export function selectionFillTargetNodeIds(
    selection: Selection,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims?: GetNodeCanvasDims,
): string[] {
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    const selBbox = computeOpsBbox(ops)
    if (!selBbox) return []
    const out: string[] = []
    for (const node of nodes) {
        if (node.type !== "image") continue
        if (node.instanceOf) continue // paint routes to the source node
        if (node.hidden) continue
        const polygon = buildCanvasClipPolygon(node, getNodeCanvasDims?.(node))
        const aabb = computePolygonAABB(polygon)
        if (aabb && aabbsOverlap(aabb, selBbox)) out.push(node.id)
    }
    return out
}

/**
 * What copy / cut read from: Image AND Flipbook (a flipbook's active frame
 * acts as one layer), so not the fill list. Same AABB caveat.
 */
export function selectionPixelTargetNodeIds(
    selection: Selection,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims?: GetNodeCanvasDims,
): string[] {
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    const selBbox = computeOpsBbox(ops)
    if (!selBbox) return []
    const out: string[] = []
    for (const node of nodes) {
        if (!isLassoPixelNodeType(node.type)) continue
        if (node.instanceOf) continue
        if (node.hidden) continue
        const polygon = buildCanvasClipPolygon(node, getNodeCanvasDims?.(node))
        const aabb = computePolygonAABB(polygon)
        if (aabb && aabbsOverlap(aabb, selBbox)) out.push(node.id)
    }
    return out
}

export interface SelectionMenuDeps {
    /** False: the item is absent, not disabled (addon UI vanishes; the model
     *  is enabled in Settings > Addons). */
    inpaintAvailable: boolean
    /** Empty = over empty board; the item renders disabled. */
    fillTargetNodeIds: ReadonlyArray<string>
    /** False unless the shape is fully inside Image node(s). */
    canInvert: boolean
    /** Empty = over empty board; copy/cut render disabled. */
    pixelTargetNodeIds: ReadonlyArray<string>
    /** Enables Paste. */
    canPastePixels: boolean
    runContentAwareFill: (nodeIds: ReadonlyArray<string>) => void
    invertSelection: () => void
    deletePixels: () => void
    deselect: () => void
    copyPixels: () => void
    cutPixels: () => void
    pastePixels: () => void
}

export interface TransformMenuDeps {
    flipHorizontal: () => void
    flipVertical: () => void
    rotate90: () => void
}

/** The Image node's whole-canvas three, on the floating piece; Enter
 *  commits, Esc cancels. */
export function transformMenuItems(deps: TransformMenuDeps): ContextMenuItem[] {
    return [
        { id: "transform-flip-h", label: "Flip Horizontal", onSelect: deps.flipHorizontal },
        { id: "transform-flip-v", label: "Flip Vertical", onSelect: deps.flipVertical },
        { id: "transform-rotate-90", label: "Rotate 90° CW", onSelect: deps.rotate90 },
    ]
}

/** Never empty: the selection ops stay even without the inpaint addon. */
export function selectionMenuItems(deps: SelectionMenuDeps): ContextMenuItem[] {
    const fillTargets = deps.fillTargetNodeIds
    const items: ContextMenuItem[] = []
    if (deps.inpaintAvailable) {
        items.push(
            {
                id: "content-aware-fill",
                label: "Content-Aware Fill",
                disabled: fillTargets.length === 0,
                onSelect: () => deps.runContentAwareFill(fillTargets),
            },
            { separator: true },
        )
    }
    // Shortcuts are platform-neutral words; ContextMenu renders them per
    // platform (⇧⌘I / Shift+Ctrl+I).
    //
    // Clipboard first: with the ants up, Cmd+C/X/V work on pixels. Copy/cut
    // need covered pixels, or they'd produce an empty buffer.
    const hasPixels = deps.pixelTargetNodeIds.length > 0
    items.push(
        {
            id: "copy-pixels",
            label: "Copy",
            shortcut: "Cmd+C",
            disabled: !hasPixels,
            onSelect: deps.copyPixels,
        },
        {
            id: "cut-pixels",
            label: "Cut",
            shortcut: "Cmd+X",
            disabled: !hasPixels,
            onSelect: deps.cutPixels,
        },
        {
            id: "paste-pixels",
            label: "Paste",
            shortcut: "Cmd+V",
            disabled: !deps.canPastePixels,
            onSelect: deps.pastePixels,
        },
        { separator: true },
        {
            id: "invert-selection",
            label: "Invert Selection",
            shortcut: "Shift+Cmd+I",
            disabled: !deps.canInvert,
            onSelect: deps.invertSelection,
        },
        {
            id: "delete-pixels",
            label: "Delete Pixels",
            shortcut: "Backspace",
            onSelect: deps.deletePixels,
        },
        { separator: true },
        {
            id: "deselect",
            label: "Deselect",
            shortcut: "Cmd+D",
            onSelect: deps.deselect,
        },
    )
    return items
}
