// Whether a node draws an in-body preview of its output, and its size. Shared
// by the Node renderer and calculateNodeMinSize so sizing matches drawing.

import type { NodeDefinition, NodeCategory } from "../nodes"
import { BRUSH_PREVIEW_HEIGHT } from "./types"

/** Matches NodeParameters' paddingHorizontal so the edges line up. */
export const NODE_PREVIEW_PADDING_H = 14
/** Below HEADER_HEIGHT's 12px breathing pad, so a small inset suffices. */
export const NODE_PREVIEW_PADDING_TOP = 4
/** The next section has its own top padding; don't double it. */
export const NODE_PREVIEW_PADDING_BOTTOM = 0
export const NODE_PREVIEW_BORDER_RADIUS = 6

/**
 * Brush preview to ports/params: the brush preview is paintable content and
 * wants room from the controls. Shared so NodeGraph's port offsets and
 * BrushNode's JSX can't drift.
 */
export const BRUSH_PREVIEW_PADDING_BOTTOM = 6

const PREVIEW_CATEGORIES: ReadonlySet<NodeCategory> = new Set([
    "GENERATORS",
    "FILTERS",
    "BLEND",
])

/**
 * A node that builds a mesh with the generic body (a Creature part such as
 * the Torso): its first output is a mesh and it has no body of its own (the
 * Mesh node draws its own). Any category; the preview draws the mesh.
 */
export function nodePreviewsMesh(
    definition: Pick<NodeDefinition, "ports" | "capabilities"> | undefined,
): boolean {
    if (!definition || definition.capabilities?.hasOwnPreview) return false
    return definition.ports.outputs[0]?.type === "mesh"
}

/**
 * A mesh-building node (nodePreviewsMesh), or GENERATORS, FILTERS or BLEND
 * with an "image" or "material" first output and no `capabilities.hasOwnPreview` (custom body content, which the preview
 * offset would push ports below). A material previews its albedo, which the
 * pipeline surfaces in `nodeOutputTextures`.
 */
export function nodeHasPreview(
    definition: Pick<NodeDefinition, "type" | "category" | "ports" | "capabilities"> | undefined,
): boolean {
    if (!definition) return false
    if (definition.capabilities?.hasOwnPreview) return false
    if (nodePreviewsMesh(definition)) return true
    if (!PREVIEW_CATEGORIES.has(definition.category)) return false
    const firstOutput = definition.ports.outputs[0]
    if (!firstOutput) return false
    return firstOutput.type === "image" || firstOutput.type === "material"
}

/**
 * A video output named `out-audio` (the AI Audio Generator). The strip also
 * gates on video playback. It sits at the body's BOTTOM and grows the node by
 * measured height, so no port-offset / calculateNodeMinSize accounting.
 */
export function nodeHasAudioStrip(
    definition: Pick<NodeDefinition, "ports"> | undefined,
): boolean {
    if (!definition) return false
    return definition.ports.outputs.some((o) => o.id === "out-audio" && o.type === "video")
}

/**
 * Minimal (X) collapse: broader than nodeHasPreview, since the brush node's
 * own preview canvas (not pipeline output) is still collapsible content.
 */
export function nodeCanCollapse(
    definition: Pick<NodeDefinition, "type" | "category" | "ports" | "capabilities"> | undefined,
): boolean {
    if (!definition) return false
    if (hasLandscapeBodyPreview(definition)) return true
    return nodeHasPreview(definition)
}

function hasLandscapeBodyPreview(definition: Pick<NodeDefinition, "capabilities"> | undefined): boolean {
    const sizing = definition?.capabilities?.sizing
    return sizing?.kind === "body" && sizing.minimalPreview === "landscape"
}

export interface NodePreviewLayout {
    /** Side length of the preview square in world pixels. */
    size: number
    /** Total vertical space the preview occupies (paddings + size). */
    totalHeight: number
}

/** The preview is square, as wide as the node's inner content width. */
export function getNodePreviewLayout(nodeWidth: number): NodePreviewLayout {
    const size = Math.max(0, nodeWidth - NODE_PREVIEW_PADDING_H * 2)
    const totalHeight = NODE_PREVIEW_PADDING_TOP + size + NODE_PREVIEW_PADDING_BOTTOM
    return { size, totalHeight }
}

export interface MinimalNodeGeometry {
    /** Collapsed body's width and height (a square matching the preview area). */
    width: number
    height: number
    /** Horizontal shift from the uncollapsed origin to the collapsed origin. */
    xShift: number
    /** Vertical shift from the uncollapsed origin to the collapsed origin. */
    yShift: number
}

/**
 * Minimal mode covers exactly the rect the preview had, so toggling reads as
 * the chrome imploding. `headerPad` (HEADER_HEIGHT) is passed in to keep this
 * file free of graph-model.
 */
export function getMinimalNodeGeometry(fullWidth: number, headerPad: number): MinimalNodeGeometry {
    const size = Math.max(0, fullWidth - NODE_PREVIEW_PADDING_H * 2)
    return {
        width: size,
        height: size,
        xShift: NODE_PREVIEW_PADDING_H,
        yShift: headerPad + NODE_PREVIEW_PADDING_TOP,
    }
}

/** The square variant's shifts, at the brush preview's landscape height. */
export function getMinimalBrushGeometry(fullWidth: number, headerPad: number): MinimalNodeGeometry {
    const width = Math.max(0, fullWidth - NODE_PREVIEW_PADDING_H * 2)
    return {
        width,
        height: BRUSH_PREVIEW_HEIGHT,
        xShift: NODE_PREVIEW_PADDING_H,
        yShift: headerPad + NODE_PREVIEW_PADDING_TOP,
    }
}

/** Minimal-mode rect: the Brush's landscape preview, else a square one. The
 *  only place this is decided (sizing, the reducer, the toggle). */
export function getMinimalGeometryFor(
    definition: Pick<NodeDefinition, "capabilities"> | undefined,
    fullWidth: number,
    headerPad: number,
): MinimalNodeGeometry {
    return hasLandscapeBodyPreview(definition)
        ? getMinimalBrushGeometry(fullWidth, headerPad)
        : getMinimalNodeGeometry(fullWidth, headerPad)
}

/**
 * Checker cell target in BOARD units, for an `<Image checkerboard>` behind a
 * contain-fitted texture (Image canvas, node previews, Video Render /
 * Monitor). The checker texture has the raster's size, so a cell fixed in
 * raster pixels grows with resolution. Contain maps rasterMax to previewSize,
 * so cell = TARGET * rasterMax / previewSize keeps cells ~TARGET.
 */
export const PREVIEW_CHECKER_SCREEN_PX = 12
export function previewCheckerCellSize(rasterMax: number, previewSize: number): number {
    return Math.max(2, Math.round(PREVIEW_CHECKER_SCREEN_PX * rasterMax / Math.max(1, previewSize)))
}

/** previewCheckerCellSize for a raster contain-fitted into a `box`, the way
 *  `<Image resizeMode="contain">` places it: scaled to fit, never up. */
export function containCheckerCellSize(
    raster: { width: number; height: number },
    box: { width: number; height: number },
): number {
    const scale = Math.min(1, box.width / Math.max(1, raster.width), box.height / Math.max(1, raster.height))
    const rasterMax = Math.max(raster.width, raster.height)
    return previewCheckerCellSize(rasterMax, rasterMax * Math.max(scale, 1e-3))
}
