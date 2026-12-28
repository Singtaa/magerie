// The selection shapes are data-model types (graph-model/types.ts): Action Bar
// lasso slots store them (#926 A3). Re-exported for lasso's callers.

import type { SetActiveLayerTextureOpts } from "./floatingBuffer"
import type { GraphNode, SelectionOp, Vec2 } from "../graph-model"
export type { Selection, SelectionOp, SelectionOpType, Vec2 } from "../graph-model"

export type LassoOverlayMode = "freeform" | "rect"

export type LassoMode = "freeform" | "rect"

export interface AntsPolyline {
    /** World space; 2+ to render. */
    points: ReadonlyArray<{ x: number; y: number }>
    closed?: boolean
}

/** The part of the box a drag began on. */
export type TransformGestureKind = "body" | "corner" | "edge" | "rotate" | "pivot"

export interface DeleteSelectionResult {
    /** Swaps per touched node (always 1), for `vDragUndoStackRef` so one Cmd+Z
     *  reverts the delete via revertLayerSwaps. Empty: nothing to undo. */
    swapCountsByNodeId: Map<string, number>
}

/** One source node's piece. Every texture id here is owned and freed by
 *  `releaseLiftedSources`. */
export interface LiftedSource {
    sourceNodeId: string
    /** null for a node without layers. */
    sourceLayerId: string | null
    /** Canvas-sized, transparent outside the mask. */
    liftedTextureId: string
    maskTextureId: string
    canvasW: number
    canvasH: number
    /** At lift time: where the piece sits in world before the drag. */
    sourceTransform: NodeTransform
    /** A COPY of the layer at lift time, not the live id: the cut overwrites
     *  the live layer in place. Cancel and commit restore from it. */
    originalLayerTextureId: string
    /** Clone (Alt-V) and marquee-only lifts never cut, so commit must neither
     *  restore nor synthesize a history entry for them. */
    wasCut?: boolean
}

/** layerId is null for a node without layers; null when there is no
 *  texture. */
export type GetActiveLayerTexture = (nodeId: string) =>
    | { textureId: string; layerId: string | null }
    | null

/** Writes the pixels onto the node's active layer. The callee only READS
 *  `newTextureId` (a temp-canvas clone); the caller keeps ownership. */
export type SetActiveLayerTexture = (
    nodeId: string,
    newTextureId: string,
    opts?: SetActiveLayerTextureOpts,
) => void

/** A lifted piece at its current drag position, drawn over each Image node
 *  it overlaps (`ImageNode.floatingOverlays`). */
export interface FloatingOverlay {
    liftedTextureId: string
    canvasW: number
    canvasH: number
    sourceTransform: NodeTransform
    /** World units. */
    dragWorldDelta: { x: number; y: number }
    /** The Transform sub-mode's per-axis scale on top of the contain scale;
     *  absent (V-drag) = {1, 1}. */
    userScale?: { x: number; y: number }
    /** The Transform sub-mode's rotation (radians) about the rect's own
     *  centre; the caller already placed the centre via dragWorldDelta.
     *  Absent = 0. */
    userRotation?: number
}

/** In the dest View's PRE-rotation local space: the View's own rotate
 *  transform turns the overlay with the node. */
export interface OverlayRenderRect {
    left: number
    top: number
    /** Dest-local px = world px (the zoom applies higher up the tree). */
    width: number
    height: number
    /** sourceRotation + userRotation − destRotation, so the world rotation
     *  matches the piece whatever the dest's rotation. */
    rotationRad: number
    /** The piece is mirrored (a negative user scale: a Flip from the Free
     *  Transform menu, or a handle dragged past the opposite edge).
     *  width/height stay positive; render the mirror with
     *  `overlayRectTransform`. */
    flipX: boolean
    flipY: boolean
}

/** One per destination node touched; what undo swaps back. */
export interface CommitChange {
    destNodeId: string
    /** null for a node without layers. */
    destLayerId: string | null
    newTextureId: string
    /** Retained for undo; `releaseCommitChanges` frees it. */
    previousTextureId: string
}

/** Caller-provided: the source varies (brush engine, pipeline output, loaded
 *  image, params). `undefined` falls back to the display rect, letterbox
 *  included. */
export type GetNodeCanvasDims = (node: GraphNode) => { w: number; h: number } | undefined

/** The selection on one node's canvas pixels, higher nodes subtracted. */
export interface NodePerSelectionMask {
    nodeId: string
    canvasW: number
    canvasH: number
    /** Row-major canvasW × canvasH, binarized: 0 outside, 255 inside. */
    mask: Uint8Array
}

/** Per node, computed once and reused for every vertex (and by
 *  floatingBuffer's commit). */
export interface NodeTransform {
    nodeX: number
    nodeY: number
    nodeW: number
    nodeH: number
    /** Node-local. */
    centerX: number
    centerY: number
    /** Radians; canvas -> world rotates by +rotation about the centre. Kept
     *  beside cosR/sinR so relative-rotation math skips atan2. */
    rotation: number
    /** Of +rotation; the inverse is the transpose. */
    cosR: number
    sinR: number
    /** Letterbox padding. */
    offsetX: number
    offsetY: number
    /** Display px per canvas px. */
    scale: number
}

/**
 * The texture is owned by this module (taken on set, released on replace or
 * clear). Each paste takes its own `gpu.copyTexture`, so pastes never alias.
 */
export interface PixelClipboardEntry {
    textureId: string
    width: number
    height: number
    /** World units per buffer px: the finest source's contain scale, so a
     *  same-node paste is pixel-exact. */
    scale: number
    /** Top-left at copy time, for paste in place. */
    worldX: number
    worldY: number
    /** Relative to the buffer's top-left. Paste re-anchors them as the live
     *  selection, so the ants wrap the pasted pixels. */
    ops: SelectionOp[]
}

export interface OpsBbox {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

/** World space, for clipping brush dabs at their centres; rebuilt per
 *  selection version. */
export interface SelectionMask {
    /** Row-major alpha. */
    mask: Uint8Array
    w: number
    h: number
    /** World position of pixel (0, 0)'s top-left. */
    originX: number
    originY: number
    pxPerUnit: number
    version: number
}

export interface Transformation {
    /** World space. Locked at lift (or moved by dragging the pivot dot), never
     *  recomputed from the bbox: that would drift the rotation across ticks. */
    pivot: Vec2
    /** World units, independent of the pivot. */
    translate: Vec2
    /** Around the pivot. Negative = flipped. */
    scale: { x: number; y: number }
    /** Radians, around the pivot. */
    rotation: number
}
