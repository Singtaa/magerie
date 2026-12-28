// Lifts, drags and commits selected pixels (V-drag and the Transform
// sub-mode). A lift extracts each source node's masked pixels into a
// canvas-sized piece; dragging translates the pieces in world space, drawn
// clipped by the Image nodes they overlap; release blits each piece into
// every node it overlaps, on that node's active layer. Pointer wiring lives
// in useFloatingPixelDrag / useLassoTransform.
//
// Z-order is settled upstream: perNodeMask subtracts higher nodes from each
// node's mask, so a lift is just source × mask.

import type { GraphNode } from "../graph-model"
import { canvasToWorld, makeNodeTransform } from "./perNodeMask"
import { buildCanvasClipPolygon, computePolygonAABB, aabbsOverlap, isLassoPixelNodeType } from "./nodeClipping"
import { applyTransformation } from "./transformation"
import type { TransformOperation } from "../styles"
import type { CommitChange, FloatingOverlay, GetActiveLayerTexture, LiftedSource, OverlayRenderRect, SetActiveLayerTexture, NodePerSelectionMask, NodeTransform, GetNodeCanvasDims, Transformation } from "./types"

/** Skips nodes with no layer texture. GPU only, no readback. Callers must
 *  `releaseLiftedSources`. */
export function liftFromNodes(
    perNodeMasks: ReadonlyArray<NodePerSelectionMask>,
    nodeTransforms: ReadonlyMap<string, NodeTransform>,
    getActiveLayerTexture: GetActiveLayerTexture,
): LiftedSource[] {
    const out: LiftedSource[] = []
    const gpu = magerie.gpu
    if (!gpu) return out

    for (const m of perNodeMasks) {
        if (m.canvasW <= 0 || m.canvasH <= 0) continue
        const t = nodeTransforms.get(m.nodeId)
        if (!t) continue

        const layer = getActiveLayerTexture(m.nodeId)
        if (!layer || !layer.textureId) continue

        const maskTextureId = gpu.createMaskTexture(m.mask, m.canvasW, m.canvasH)
        if (!maskTextureId) continue

        const liftedTextureId = gpu.createBlankTexture(m.canvasW, m.canvasH, 0, 0, 0, 0)
        if (!liftedTextureId) {
            gpu.releaseTexture(maskTextureId)
            continue
        }
        gpu.blitTextureMasked(
            liftedTextureId, layer.textureId, maskTextureId,
            0, 0, 0, 0, m.canvasW, m.canvasH,
            0,    // blendMode = normal
            1.0,  // opacity
        )

        // A COPY, not the live id: the cut writes the live layer in place, so a
        // retained id would "restore" the erased pixels on cancel (data loss).
        const originalSnapshot = gpu.copyTexture(layer.textureId)
        if (!originalSnapshot) {
            gpu.releaseTexture(maskTextureId)
            gpu.releaseTexture(liftedTextureId)
            continue
        }

        out.push({
            sourceNodeId: m.nodeId,
            sourceLayerId: layer.layerId,
            liftedTextureId,
            maskTextureId,
            canvasW: m.canvasW,
            canvasH: m.canvasH,
            sourceTransform: t,
            originalLayerTextureId: originalSnapshot,
        })
    }
    return out
}

/** At the end of every drag, after commit or cancel. Not idempotent: each
 *  call releases every id again. */
export function releaseLiftedSources(sources: ReadonlyArray<LiftedSource>): void {
    const gpu = magerie.gpu
    if (!gpu) return
    for (const s of sources) {
        if (s.liftedTextureId) gpu.releaseTexture(s.liftedTextureId)
        if (s.maskTextureId) gpu.releaseTexture(s.maskTextureId)
        if (s.originalLayerTextureId) gpu.releaseTexture(s.originalLayerTextureId)
    }
}

export interface SetActiveLayerTextureOpts {
    /** False for the cut and the cancel restore: they sync pipeline state
     *  without dirtying the document; only the commit (or undo) does. */
    markMutation?: boolean
    /** False skips the canvas history entry (so the redo stack survives),
     *  for the cut + restore pair whose net effect the commit records.
     *  Default true: a history-free write the user should be able to undo
     *  is a bug. The swap-count wrappers in useLassoTransform /
     *  useFloatingPixelDrag skip these too, so swaps walked on undo ==
     *  canvas entries pushed. */
    history?: boolean
}

/** Erases the masked region from each source layer: src × (1 − mask). */
export function cutFromSources(
    sources: ReadonlyArray<LiftedSource>,
    setActiveLayerTexture: SetActiveLayerTexture,
): void {
    const gpu = magerie.gpu
    if (!gpu) return
    for (const s of sources) {
        // The mask is premultiplied gray, so the luminance-sampling shader
        // gets the 1 − alpha factor.
        const cutTextureId = gpu.applyMask(s.originalLayerTextureId, s.maskTextureId, 1)
        if (!cutTextureId) continue
        // Intermediate: no dirty, no history. A history push here would clear
        // the canvas redo stack the ActionLog's redo still points at; the
        // commit records the whole gesture, a cancel nets to zero.
        setActiveLayerTexture(s.sourceNodeId, cutTextureId, { markMutation: false, history: false })
        // The setter only reads it.
        gpu.releaseTexture(cutTextureId)
        s.wasCut = true
    }
}

/** Esc: puts each source layer back to its pre-cut pixels. */
export function restoreSources(
    sources: ReadonlyArray<LiftedSource>,
    setActiveLayerTexture: SetActiveLayerTexture,
): void {
    const gpu = magerie.gpu
    if (!gpu) return
    for (const s of sources) {
        // Clipboard-paste sources (pixelClipboard.ts) were never cut.
        if (!s.sourceNodeId || !s.originalLayerTextureId) continue
        // No retain: the setter only reads, and LiftedSource keeps owning the
        // snapshot. History-free like the cut, so cancel leaves the canvas
        // undo/redo stacks exactly as they were.
        setActiveLayerTexture(s.sourceNodeId, s.originalLayerTextureId, { markMutation: false, history: false })
    }
}

export function computeOverlayRect(
    overlay: FloatingOverlay,
    destTransform: NodeTransform,
): OverlayRenderRect {
    const s = overlay.sourceTransform
    // canvasToWorld handles a rotated source.
    const centreWorld = canvasToWorld(overlay.canvasW * 0.5, overlay.canvasH * 0.5, s)
    const wcx = centreWorld.x + overlay.dragWorldDelta.x
    const wcy = centreWorld.y + overlay.dragWorldDelta.y
    const tx = wcx - destTransform.nodeX - destTransform.centerX
    const ty = wcy - destTransform.nodeY - destTransform.centerY
    // Inverse-rotate by -destRotation (matrix [cos, sin; -sin, cos]).
    const localCx = tx * destTransform.cosR + ty * destTransform.sinR + destTransform.centerX
    const localCy = -tx * destTransform.sinR + ty * destTransform.cosR + destTransform.centerY
    // Per axis: canvas px × contain scale × user scale (non-uniform from a
    // corner drag with the opposite corner anchored).
    const userScaleX = overlay.userScale?.x ?? 1
    const userScaleY = overlay.userScale?.y ?? 1
    const w = overlay.canvasW * s.scale * userScaleX
    const h = overlay.canvasH * s.scale * userScaleY
    // An integer rect with ceil dims, like the commit's blitTextureAffine dst
    // rect (ceil(w), ceil(h) unrotated), so the piece doesn't shift on Enter.
    const dstW = Math.max(1, Math.ceil(Math.abs(w)))
    const dstH = Math.max(1, Math.ceil(Math.abs(h)))
    const userRotation = overlay.userRotation ?? 0
    return {
        left: Math.round(localCx - dstW * 0.5),
        top: Math.round(localCy - dstH * 0.5),
        width: dstW,
        height: dstH,
        rotationRad: s.rotation + userRotation - destTransform.rotation,
        flipX: w < 0,
        flipY: h < 0,
    }
}

/** The style `transform` for a floating overlay rect: its rotation and
 *  its mirror. The engine applies scale before rotation, around the centre,
 *  the same order as the commit blit (R·S), so preview and bake agree. */
export function overlayRectTransform(rect: OverlayRenderRect): TransformOperation[] | undefined {
    const ops: TransformOperation[] = []
    if (rect.rotationRad !== 0) ops.push({ rotate: `${rect.rotationRad}rad` })
    if (rect.flipX) ops.push({ scaleX: -1 })
    if (rect.flipY) ops.push({ scaleY: -1 })
    return ops.length > 0 ? ops : undefined
}

/** Frees `previousTextureId` AND the `newTextureId` copy: the install only
 *  read the copy, so nothing else owns it. Every commit caller must run
 *  this (V-drag pointer-up, Transform / paste lifecycle). */
export function releaseCommitChanges(changes: ReadonlyArray<CommitChange>): void {
    const gpu = magerie.gpu
    if (!gpu) return
    for (const c of changes) {
        if (c.previousTextureId) gpu.releaseTexture(c.previousTextureId)
        if (c.newTextureId) gpu.releaseTexture(c.newTextureId)
    }
}

/**
 * Blits each piece into every Image node it overlaps after the drag, on that
 * node's active layer. Skips instances, hidden nodes, and nodes with no
 * layer texture.
 */
export function commitFloatingBuffer(
    sources: ReadonlyArray<LiftedSource>,
    dragWorldDelta: { x: number; y: number },
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims: GetNodeCanvasDims,
    getActiveLayerTexture: GetActiveLayerTexture,
    setActiveLayerTexture: SetActiveLayerTexture,
): CommitChange[] {
    const gpu = magerie.gpu
    if (!gpu || sources.length === 0) return []

    interface EligibleDest {
        node: GraphNode
        canvasDims: { w: number; h: number }
        transform: NodeTransform
        worldAABB: NonNullable<ReturnType<typeof computePolygonAABB>>
    }
    const dests: EligibleDest[] = []
    for (const node of nodes) {
        if (!isLassoPixelNodeType(node.type)) continue
        if (node.instanceOf) continue
        if (node.hidden) continue
        const canvasDims = getNodeCanvasDims(node)
        if (!canvasDims || canvasDims.w <= 0 || canvasDims.h <= 0) continue
        const transform = makeNodeTransform(node, canvasDims)
        const worldAABB = computePolygonAABB(buildCanvasClipPolygon(node, canvasDims))
        if (!worldAABB) continue
        dests.push({ node, canvasDims, transform, worldAABB })
    }

    // One CommitChange per touched node, accumulated across pieces.
    const changes = new Map<string, CommitChange>()

    for (const piece of sources) {
        const pieceWorldPolygon = buildPieceWorldPolygon(piece, dragWorldDelta)
        const pieceWorldBbox = computePolygonAABB(pieceWorldPolygon)
        if (!pieceWorldBbox) continue

        for (const dest of dests) {
            if (!aabbsOverlap(dest.worldAABB, pieceWorldBbox)) continue

            let existing = changes.get(dest.node.id)
            if (!existing) {
                const layer = getActiveLayerTexture(dest.node.id)
                if (!layer || !layer.textureId) continue
                gpu.retainTexture(layer.textureId)
                existing = {
                    destNodeId: dest.node.id,
                    destLayerId: layer.layerId,
                    newTextureId: gpu.copyTexture(layer.textureId),
                    previousTextureId: layer.textureId,
                }
                if (!existing.newTextureId) {
                    gpu.releaseTexture(layer.textureId)
                    continue
                }
                changes.set(dest.node.id, existing)
            }

            blitPieceInto(existing.newTextureId, piece, dragWorldDelta, dest.transform)
        }
    }

    return installCommitChanges(sources, changes, getActiveLayerTexture, setActiveLayerTexture)
}

/**
 * The cut was history-free, so the gesture owes each touched node exactly
 * ONE canvas history entry, recorded here (undo walks
 * `revertLayerSwaps(nodeId, 1)`):
 *   - Cut source: restore the pre-cut original history-free first, so the
 *     entry snapshots the true pre-gesture pixels and one undo restores the
 *     cut region too.
 *   - Pure destination: its one install snapshots the pre-commit state.
 *   - Cut source no piece landed back on: a synthesized change whose final
 *     state is the post-cut pixels, or the cut would be invisible to history.
 */
function installCommitChanges(
    sources: ReadonlyArray<LiftedSource>,
    changes: Map<string, CommitChange>,
    getActiveLayerTexture: GetActiveLayerTexture,
    setActiveLayerTexture: SetActiveLayerTexture,
): CommitChange[] {
    const gpu = magerie.gpu
    if (!gpu) return []

    // Clone, marquee-only and paste sources never cut.
    const cutSourceByNodeId = new Map<string, LiftedSource>()
    for (const s of sources) {
        if (s.wasCut && s.sourceNodeId && s.originalLayerTextureId) {
            cutSourceByNodeId.set(s.sourceNodeId, s)
        }
    }

    // Copied BEFORE the restore below overwrites the live layer.
    for (const nodeId of cutSourceByNodeId.keys()) {
        if (changes.has(nodeId)) continue
        const layer = getActiveLayerTexture(nodeId)
        if (!layer || !layer.textureId) continue
        const newTextureId = gpu.copyTexture(layer.textureId)
        if (!newTextureId) continue
        gpu.retainTexture(layer.textureId)
        changes.set(nodeId, {
            destNodeId: nodeId,
            destLayerId: layer.layerId,
            newTextureId,
            previousTextureId: layer.textureId,
        })
    }

    const out: CommitChange[] = []
    for (const change of changes.values()) {
        const cutSource = cutSourceByNodeId.get(change.destNodeId)
        if (cutSource) {
            // The setter only reads; releaseLiftedSources frees the original.
            setActiveLayerTexture(change.destNodeId, cutSource.originalLayerTextureId, {
                markMutation: false, history: false,
            })
        }
        setActiveLayerTexture(change.destNodeId, change.newTextureId)
        out.push(change)
    }
    return out
}

/**
 * Axis-aligned at equal scale takes the exact-pixel `blitTexture`, anything
 * else `blitTextureAffine`: the one home for that rule, shared by the drag
 * commit and the clipboard flatten. `destTransform` need not be a real
 * node's: pixelClipboard.ts synthesizes one for the clipboard buffer.
 */
export function blitPieceInto(
    destTextureId: string,
    piece: LiftedSource,
    dragWorldDelta: { x: number; y: number },
    destTransform: NodeTransform,
): void {
    const gpu = magerie.gpu
    if (!gpu) return
    const srcRot = piece.sourceTransform.rotation
    const dstRot = destTransform.rotation
    const sameRotation = Math.abs(srcRot - dstRot) < 1e-6
    const sameScale = Math.abs(piece.sourceTransform.scale - destTransform.scale) < 1e-6
    if (sameRotation && sameScale && srcRot === 0 && dstRot === 0) {
        blitPieceAxisAligned(gpu, destTextureId, piece, dragWorldDelta, destTransform)
    } else {
        blitPieceAffine(gpu, destTextureId, piece, dragWorldDelta, destTransform)
    }
}

/** The piece's canvas corners in world after the drag. */
function buildPieceWorldPolygon(
    piece: LiftedSource,
    dragWorldDelta: { x: number; y: number },
): { x: number; y: number }[] {
    const t = piece.sourceTransform
    const corners: Array<[number, number]> = [
        [0, 0],
        [piece.canvasW, 0],
        [piece.canvasW, piece.canvasH],
        [0, piece.canvasH],
    ]
    return corners.map(([cx, cy]) => {
        const w = canvasToWorld(cx, cy, t)
        return { x: w.x + dragWorldDelta.x, y: w.y + dragWorldDelta.y }
    })
}

function blitPieceAxisAligned(
    gpu: NonNullable<typeof magerie.gpu>,
    destTextureId: string,
    piece: LiftedSource,
    dragWorldDelta: { x: number; y: number },
    destTransform: NodeTransform,
): void {
    const s = piece.sourceTransform
    const worldX = s.nodeX + s.offsetX + dragWorldDelta.x
    const worldY = s.nodeY + s.offsetY + dragWorldDelta.y
    const dstX = Math.round((worldX - destTransform.nodeX - destTransform.offsetX) / destTransform.scale)
    const dstY = Math.round((worldY - destTransform.nodeY - destTransform.offsetY) / destTransform.scale)

    gpu.blitTexture(
        destTextureId, piece.liftedTextureId,
        dstX, dstY,
        0, 0,
        piece.canvasW, piece.canvasH,
        0,    // blendMode = normal (premultiplied over)
        1.0,  // opacity
    )
}

/** Linear sampling: slightly soft edges when rotated or scaled. */
function blitPieceAffine(
    gpu: NonNullable<typeof magerie.gpu>,
    destTextureId: string,
    piece: LiftedSource,
    dragWorldDelta: { x: number; y: number },
    destTransform: NodeTransform,
): void {
    const s = piece.sourceTransform
    const worldCentre = canvasToWorld(piece.canvasW * 0.5, piece.canvasH * 0.5, s)
    const wcx = worldCentre.x + dragWorldDelta.x
    const wcy = worldCentre.y + dragWorldDelta.y
    let destCx: number, destCy: number
    if (destTransform.rotation === 0) {
        destCx = (wcx - destTransform.nodeX - destTransform.offsetX) / destTransform.scale
        destCy = (wcy - destTransform.nodeY - destTransform.offsetY) / destTransform.scale
    } else {
        // Inverse rotation around dest node centre, then unscale.
        const localX = wcx - destTransform.nodeX - destTransform.centerX
        const localY = wcy - destTransform.nodeY - destTransform.centerY
        const ux = localX * destTransform.cosR + localY * destTransform.sinR + destTransform.centerX
        const uy = -localX * destTransform.sinR + localY * destTransform.cosR + destTransform.centerY
        destCx = (ux - destTransform.offsetX) / destTransform.scale
        destCy = (uy - destTransform.offsetY) / destTransform.scale
    }

    // dst px per src px.
    const affineScale = s.scale / destTransform.scale
    // The shader samples rotated by -affineRotation, so with the dest shown
    // at destRot the piece appears at sourceRot in world.
    const affineRotation = s.rotation - destTransform.rotation

    // The dst rect must enclose the ROTATED piece's bbox: the shader never
    // writes outside it, so a tight rect chops the corners.
    const pieceW = piece.canvasW * affineScale  // dst canvas px (pre-rotation)
    const pieceH = piece.canvasH * affineScale
    const cosA = Math.abs(Math.cos(affineRotation))
    const sinA = Math.abs(Math.sin(affineRotation))
    const dstW = Math.max(1, Math.ceil(pieceW * cosA + pieceH * sinA))
    const dstH = Math.max(1, Math.ceil(pieceW * sinA + pieceH * cosA))
    const dstX = Math.round(destCx - dstW * 0.5)
    const dstY = Math.round(destCy - dstH * 0.5)

    gpu.blitTextureAffine(
        destTextureId, piece.liftedTextureId,
        dstX, dstY, dstW, dstH,
        affineScale, affineScale, affineRotation,  // uniform — V-drag has no per-axis scale
        0,    // blendMode = normal
        1.0,  // opacity
    )
}

/**
 * commitFloatingBuffer under the Transform sub-mode's transformation
 * (per-axis scale, rotation about a pivot, translation), all absorbed by
 * blitTextureAffine's per-axis primitive. Leaves the selection alone; the
 * caller moves it.
 */
export function commitFloatingBufferWithTransform(
    sources: ReadonlyArray<LiftedSource>,
    transformation: Transformation,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims: GetNodeCanvasDims,
    getActiveLayerTexture: GetActiveLayerTexture,
    setActiveLayerTexture: SetActiveLayerTexture,
): CommitChange[] {
    const gpu = magerie.gpu
    if (!gpu || sources.length === 0) return []

    interface EligibleDest {
        node: GraphNode
        canvasDims: { w: number; h: number }
        transform: NodeTransform
        worldAABB: NonNullable<ReturnType<typeof computePolygonAABB>>
    }
    const dests: EligibleDest[] = []
    for (const node of nodes) {
        if (!isLassoPixelNodeType(node.type)) continue
        if (node.instanceOf) continue
        if (node.hidden) continue
        const canvasDims = getNodeCanvasDims(node)
        if (!canvasDims || canvasDims.w <= 0 || canvasDims.h <= 0) continue
        const transform = makeNodeTransform(node, canvasDims)
        const worldAABB = computePolygonAABB(buildCanvasClipPolygon(node, canvasDims))
        if (!worldAABB) continue
        dests.push({ node, canvasDims, transform, worldAABB })
    }

    const changes = new Map<string, CommitChange>()

    for (const piece of sources) {
        const pieceWorldPolygon = buildTransformedPieceWorldPolygon(piece, transformation)
        const pieceWorldBbox = computePolygonAABB(pieceWorldPolygon)
        if (!pieceWorldBbox) continue

        for (const dest of dests) {
            if (!aabbsOverlap(dest.worldAABB, pieceWorldBbox)) continue

            let existing = changes.get(dest.node.id)
            if (!existing) {
                const layer = getActiveLayerTexture(dest.node.id)
                if (!layer || !layer.textureId) continue
                gpu.retainTexture(layer.textureId)
                existing = {
                    destNodeId: dest.node.id,
                    destLayerId: layer.layerId,
                    newTextureId: gpu.copyTexture(layer.textureId),
                    previousTextureId: layer.textureId,
                }
                if (!existing.newTextureId) {
                    gpu.releaseTexture(layer.textureId)
                    continue
                }
                changes.set(dest.node.id, existing)
            }

            blitPieceTransformAffine(gpu, existing.newTextureId, piece, transformation, dest.transform)
        }
    }

    return installCommitChanges(sources, changes, getActiveLayerTexture, setActiveLayerTexture)
}

/** The piece's canvas corners in world after the user transformation. */
function buildTransformedPieceWorldPolygon(
    piece: LiftedSource,
    t: Transformation,
): { x: number; y: number }[] {
    const ts = piece.sourceTransform
    const corners: Array<[number, number]> = [
        [0, 0],
        [piece.canvasW, 0],
        [piece.canvasW, piece.canvasH],
        [0, piece.canvasH],
    ]
    return corners.map(([cx, cy]) => {
        const w = canvasToWorld(cx, cy, ts)
        return applyTransformation(t, w)
    })
}

/** One per-axis affine blit: src × user scale, rotated by source + user −
 *  dest rotation, centred where the transformation puts the piece. */
function blitPieceTransformAffine(
    gpu: NonNullable<typeof magerie.gpu>,
    destTextureId: string,
    piece: LiftedSource,
    t: Transformation,
    destTransform: NodeTransform,
): void {
    const s = piece.sourceTransform
    const srcWorldCentre = canvasToWorld(piece.canvasW * 0.5, piece.canvasH * 0.5, s)
    const transformedCentre = applyTransformation(t, srcWorldCentre)
    // Inverse canvasToWorld for the dest.
    let destCx: number
    let destCy: number
    if (destTransform.rotation === 0) {
        destCx = (transformedCentre.x - destTransform.nodeX - destTransform.offsetX) / destTransform.scale
        destCy = (transformedCentre.y - destTransform.nodeY - destTransform.offsetY) / destTransform.scale
    } else {
        const localX = transformedCentre.x - destTransform.nodeX - destTransform.centerX
        const localY = transformedCentre.y - destTransform.nodeY - destTransform.centerY
        const ux = localX * destTransform.cosR + localY * destTransform.sinR + destTransform.centerX
        const uy = -localX * destTransform.sinR + localY * destTransform.cosR + destTransform.centerY
        destCx = (ux - destTransform.offsetX) / destTransform.scale
        destCy = (uy - destTransform.offsetY) / destTransform.scale
    }

    // dst px per src px, per axis.
    const affineScaleX = (s.scale * t.scale.x) / destTransform.scale
    const affineScaleY = (s.scale * t.scale.y) / destTransform.scale
    const affineRotation = s.rotation + t.rotation - destTransform.rotation

    // Signed scales mirror (a Flip); the dst rect needs only magnitudes.
    const pieceW = piece.canvasW * Math.abs(affineScaleX)
    const pieceH = piece.canvasH * Math.abs(affineScaleY)
    const cosA = Math.abs(Math.cos(affineRotation))
    const sinA = Math.abs(Math.sin(affineRotation))
    const dstW = Math.max(1, Math.ceil(pieceW * cosA + pieceH * sinA))
    const dstH = Math.max(1, Math.ceil(pieceW * sinA + pieceH * cosA))
    const dstX = Math.round(destCx - dstW * 0.5)
    const dstY = Math.round(destCy - dstH * 0.5)

    gpu.blitTextureAffine(
        destTextureId, piece.liftedTextureId,
        dstX, dstY, dstW, dstH,
        affineScaleX, affineScaleY, affineRotation,
        0,    // blendMode = normal
        1.0,  // opacity
    )
}
