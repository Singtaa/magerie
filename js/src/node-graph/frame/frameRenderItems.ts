// Frame render lists — what the board paints for every vector member, in order.
//
// ONE builder, two consumers:
//   - VectorPenOverlay's committed-paths layer, which turns the lists into
//     React elements (the authoring lane);
//   - the native playback lane (hooks/useFramePlaybackLane), which turns them
//     into imperative writes on the native elements those React elements
//     already created (the playback lane).
//
// It lives in its own module because those two must never drift: a member's
// geometry, paint order, clip space and mask grouping have to be identical
// whether the frame is idle or playing.

import { vectorPathToSvgPath, vectorStyleToPathStyle, translateAnchors, transformAnchors, trimVectorPath, posedAnchors, resolveMasksAt, paintToRamp, gradientPaintBox, vectorPathBounds, applyMarkers, hasMarkers, markerReach } from "../../vector"
import { paintToSolid } from "../../graph-model"
import type { ResolvedMask, GradientRampSpec } from "../../vector"
import type { VectorPath, VectorAnchor, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { frameMembersInOrder } from "./vectorFrameTree"
import { makeMaskResolver } from "./vectorFrameCapture"
import { makeFrameChainResolver, affineAnchors, withRestRotation } from "./frameGroupChain"
import type { ChainedOverride } from "./frameGroupChain"
import { elementDrawnOpacity } from "../../pipeline-core"
import type { Affine } from "../../pipeline-core"
import type { FrameRenderItem, FrameRenderLists, FrameStateRenderData } from "./types"

/** Frame border width the clip box insets by, so a member flush to the frame
 *  edge never paints over (or 1px past) the frame outline (#541 field bug).
 *  `borderWidth` is paint-only in this engine - it never insets children - so
 *  the clip box must do it explicitly. */
export const FRAME_CLIP_INSET = 1

export interface FrameRect { x: number; y: number; width: number; height: number }

/**
 * A path's gradient paints, ready for the board (#639 phase A4).
 *
 * `PathElement` fills with a COLOUR, so a gradient draws as a ramp `<Image>`
 * masked by the path's own coverage (#638 gave every View a `maskTexture`),
 * sitting beside the `<Path>` - which keeps whichever of its two paints is
 * still a colour. One existing primitive on both backends, no new native
 * surface, and the ramp comes from the same `paintToRamp` the raster's spec
 * does, so the two surfaces cannot disagree about a stop.
 */
export interface PathGradients {
    fill?: GradientRampSpec
    stroke?: GradientRampSpec
    /** The paint box, in the item's own space and BEFORE `xf` - the BASE
     *  bbox, the same box the raster spans (`FrameMemberData.bounds`). Base
     *  rather than as-drawn so a trim window or a morph delta, both of which
     *  move every frame, cannot slide the ramp around while the shape
     *  animates. */
    box: FrameRect
    /** The geometry the coverage mask rasterises: morph and trim applied (the
     *  ramp must stop where the paint stops), the override transform NOT (it
     *  rides `xf` instead). Equal to the item's own `d` in the common case. */
    d: string
    /** The line-end heads in the same space as `d`: the STROKE ramp paints
     *  them, so they are part of its coverage. */
    heads?: string
    /** The override transform when it is BAKED into the item's `d` - the ramp
     *  wrapper carries it so the gradient rotates with the shape, the way the
     *  raster's CTM rotates it. Absent when `CommittedVectorPath.xf` already
     *  carries it (the ramp then rides that same wrapper). */
    xf?: PathTransform
    /** The FLATTENED paints, for the invisible hit twin (#639 A3).
     *
     *  A ramp paint is blanked on the visible `<Path>` - the fill ramp draws
     *  under it, the stroke ramp over it - and `PathHitTest` only tests paints
     *  that `IsVisible()`. Blanking both would leave a gradient-painted path
     *  with NO hit region at all: a gradient-stroked line could not be selected
     *  on the board. So the flattened paints ride a twin at opacity 0 which
     *  keeps the canonical testID, the pointer handlers and the drag capture,
     *  and the painted path above it is pointer-transparent. */
    flat: { fill: string; stroke: string }
}

/** A TRS about a pivot, in the item's own space. */
export interface PathTransform {
    originX: number; originY: number
    tx: number; ty: number
    sx: number; sy: number
    rot: number
}

/** A member's override, plus the Frame-local affine it draws exactly when
 *  its group chain skews (#993; frameMemberPlacement reads it). */
export type ChainedRenderOverride = FrameStateRenderData["overrides"][string] & { affine?: Affine }

/** The chain's override for an image or a text, the affine on it when set. */
function withAffine(co: ChainedOverride): ChainedRenderOverride | undefined {
    return co.affine ? { ...co.override, affine: co.affine } : co.override
}

export interface FrameImageRender {
    el: FrameImageElement
    localX: number
    localY: number
    offsetX: number
    offsetY: number
    override?: ChainedRenderOverride
}

/** A text member ready to render (#542): frame-local origin + state override.
 *  Same placement contract as an image - see TextObjectView. */
export interface FrameTextRender {
    el: TextObject
    localX: number
    localY: number
    offsetX: number
    offsetY: number
    override?: ChainedRenderOverride
}

export interface FrameClipGroup {
    frameId: string
    rect: FrameRect
    /** Members in TREE paint order - paths, images and texts interleaved
     *  (#541/#542). ONE list so board z-order matches the raster. */
    items: FrameRenderItem[]
}

/** Per-path style objects are CACHED (playback fast lane):
 *  VectorPathView is memoized by reference, and a fresh style object per
 *  items rebuild re-rendered every member on every ticker fire. Keyed by the
 *  VectorPath object; invalidated when the override style / opacity differ. */
const styleCache = new WeakMap<VectorPath, { key: string; style: ReturnType<typeof vectorStyleToPathStyle> }>()
export function cachedPathStyle(p: VectorPath, over: { fill?: string; stroke?: string; strokeWidth?: number } | undefined, opacity: number | undefined) {
    // The rest opacity (#998) under the animation's.
    opacity = elementDrawnOpacity(p, opacity)
    const key = `${over?.fill ?? ""}|${over?.stroke ?? ""}|${over?.strokeWidth ?? ""}|${opacity ?? ""}`
    const hit = styleCache.get(p)
    if (hit && hit.key === key) return hit.style
    const base = over ? vectorStyleToPathStyle({ ...p, style: { ...p.style, ...over } }) : vectorStyleToPathStyle(p)
    const style = opacity !== undefined ? { ...base, opacity } : base
    // A GRADIENT paint is drawn by the ramp beside this <Path>, not by it
    // (#639 A4), so the flattened colour has to go: the fill ramp paints UNDER
    // the <Path> (the stroke has to stay on top of it, the order one <Path>
    // would have drawn them in), and a flat fill left here would simply hide
    // it. Blanked HERE so the cached style object stays the one the memoized
    // VectorPathView compares by reference.
    //
    // The cost is interior picking: PathHitTest only tests a fill that
    // `IsVisible()`, so a gradient-filled path is picked on its outline (the
    // 6px hitSlop) or from the Hierarchy, not by clicking its middle. Giving
    // the ramp the pointer handlers instead would pick the whole BOUNDING BOX,
    // holes and concavities included, which is worse.
    const ramps = pathRamps(p, over)
    if (pathGradientBox(p, ramps)) {
        if (ramps?.fill) style.fill = "none"
        if (ramps?.stroke) style.stroke = "none"
    }
    styleCache.set(p, { key, style })
    return style
}

/**
 * The gradient ramps a path paints with, or undefined when both paints are
 * colours. A KEYED colour is the authority: a fill key at the playhead
 * replaces the member's paint outright (#635 keys are colours), which is the
 * same rule the raster applies.
 */
export function pathRamps(
    p: VectorPath,
    over: { fill?: string; stroke?: string } | undefined,
): { fill?: GradientRampSpec; stroke?: GradientRampSpec } | undefined {
    const fill = over?.fill !== undefined ? undefined : paintToRamp(p.style.fill)
    const stroke = over?.stroke !== undefined ? undefined : paintToRamp(p.style.stroke)
    if (!fill && !stroke) return undefined
    return { ...(fill ? { fill } : {}), ...(stroke ? { stroke } : {}) }
}

/** Spread helper: an item with no gradient must not carry a `grad: undefined`
 *  key, or every memo comparison and every test snapshot gains a field. */
function gradWrap(g: PathGradients | undefined): { grad?: PathGradients } {
    return g ? { grad: g } : {}
}

/** A path item's geometry as drawn: its stroke, cut back under any line-end
 *  heads, and the heads themselves. `over` is the keyed paint at this tick: a
 *  head is sized by the keyed width and goes when the stroke does. */
export function drawnPath(
    p: VectorPath,
    over: { stroke?: string; strokeWidth?: number } | undefined,
    anchors: readonly VectorAnchor[],
    closed: boolean,
): { d: string; heads?: string } {
    if (!hasMarkers(p.style)) return { d: vectorPathToSvgPath({ ...p, anchors: anchors as VectorAnchor[], closed }) }
    const s = p.style
    const mk = (over?.stroke ?? s.stroke) === "none" ? undefined : applyMarkers(anchors, closed, {
        strokeWidth: over?.strokeWidth ?? s.strokeWidth,
        strokeCap: s.strokeCap,
        strokeJoin: s.strokeJoin,
        startMarker: s.startMarker,
        endMarker: s.endMarker,
    })
    if (!mk) return { d: vectorPathToSvgPath({ ...p, anchors: anchors as VectorAnchor[], closed }), heads: "" }
    return {
        d: vectorPathToSvgPath({ ...p, anchors: mk.anchors, closed: false }),
        heads: mk.heads.length > 0 ? vectorPathToSvgPath({ ...p, anchors: mk.heads, closed: true }) : "",
    }
}

/** A blanked item keeps its heads element, empty, for the lane. */
function blankDrawn(p: VectorPath): { d: string; heads?: string } {
    return hasMarkers(p.style) ? { d: "", heads: "" } : { d: "" }
}

function headsWrap(heads: string | undefined): { heads?: string } {
    return heads !== undefined ? { heads } : {}
}

/** The heads' own `<Path>` style: the stroke's colour as a FILL. A gradient
 *  stroke is blanked here as on the stroke, because its ramp paints the heads
 *  (`PathGradients.heads`). Cached by the stroke style object, which is itself
 *  cached, so the heads' memo holds as long as the stroke's does. */
const headStyleCache = new WeakMap<object, ReturnType<typeof vectorStyleToPathStyle>>()
export function headPathStyle(style: ReturnType<typeof vectorStyleToPathStyle>): ReturnType<typeof vectorStyleToPathStyle> {
    const hit = headStyleCache.get(style)
    if (hit) return hit
    const out: ReturnType<typeof vectorStyleToPathStyle> = { fill: style.stroke ?? "none", stroke: "none", strokeWidth: 0, fillRule: "nonzero" }
    if (style.opacity !== undefined) out.opacity = style.opacity
    headStyleCache.set(style, out)
    return out
}

/**
 * The gradient block for one path item (#639 A4), or undefined when both of
 * its paints are colours.
 *
 * `dx`/`dy` move a world point into the item's own space; `coverD` is the
 * geometry the ramp's mask rasterises (morph and trim applied, the override
 * transform not); `xf` is that transform when the item's own `d` has it baked
 * in, so the ramp wrapper can carry it instead.
 */
function gradFor(
    p: VectorPath,
    over: { fill?: string; stroke?: string } | undefined,
    dx: number,
    dy: number,
    coverD: string,
    xf: PathTransform | undefined,
    coverHeads?: string,
): PathGradients | undefined {
    const ramps = pathRamps(p, over)
    if (!ramps || !coverD) return undefined
    const box = pathGradientBox(p, ramps)
    if (!box) return undefined
    return {
        ...ramps,
        box: { x: box.x + dx, y: box.y + dy, width: box.width, height: box.height },
        d: coverD,
        ...(coverHeads && ramps.stroke ? { heads: coverHeads } : {}),
        ...(xf ? { xf } : {}),
        flat: {
            fill: over?.fill ?? paintToSolid(p.style.fill),
            stroke: over?.stroke ?? paintToSolid(p.style.stroke),
        },
    }
}

/**
 * The box a path's ramps span, in WORLD space, or undefined when there is
 * nothing for them to span.
 *
 * The BASE bbox of the member's own anchors - before any morph, trim or
 * override transform, the same box the raster spans (`FrameMemberData.bounds`,
 * captured from the same anchors) - grown by `gradientPaintBox`'s one rule.
 *
 * ONE answer, because `cachedPathStyle` blanks a ramp paint only when the ramp
 * can actually be drawn: a blanked paint with no ramp behind it is an
 * invisible, unpickable path. A straight horizontal line is exactly that case -
 * its bbox has zero height until the stroke width grows it.
 */
export function pathGradientBox(
    p: VectorPath,
    ramps: { fill?: GradientRampSpec; stroke?: GradientRampSpec } | undefined,
): FrameRect | undefined {
    if (!ramps) return undefined
    const b = vectorPathBounds(p)
    if (!b) return undefined
    const box = gradientPaintBox(
        { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY },
        p.style.strokeWidth,
        ramps.stroke !== undefined,
        markerReach(p.style),
    )
    return box.width > 0 && box.height > 0 ? box : undefined
}

/**
 * Each path's anchors as the board draws it at rest, in WORLD space: the
 * pose (arc or morph), the rest rotation, the group chain and the override
 * transform about the Frame's origin, the steps buildFrameRenderLists takes
 * (no trim, no clip inset). What an outline around a member boxes (the
 * selection's, the hover's), so a grouped member's outline sits where its
 * group put it. One chain resolver per Frame.
 */
export function makeDrawnAnchorReader(
    groups: readonly VectorGroup[] | undefined,
    frameClips: ReadonlyMap<string, FrameRect> | undefined,
    frameStateData: ReadonlyMap<string, FrameStateRenderData> | undefined,
): (p: VectorPath) => VectorAnchor[] {
    const chains = new Map<string, ((el: { id: string; parentId?: string }) => ChainedOverride) | null>()
    return p => {
        const rect = p.frameId ? frameClips?.get(p.frameId) : undefined
        const sd = p.frameId ? frameStateData?.get(p.frameId) : undefined
        let chainOf: ((el: { id: string; parentId?: string }) => ChainedOverride) | null | undefined = null
        if (p.frameId) {
            chainOf = chains.get(p.frameId)
            if (chainOf === undefined) {
                chainOf = rect || sd ? makeFrameChainResolver(p.frameId, groups, sd?.overrides) : null
                chains.set(p.frameId, chainOf)
            }
        }
        const origin = rect ?? sd?.origin ?? { x: 0, y: 0 }
        const co = withRestRotation(chainOf ? chainOf(p) : { override: sd?.overrides[p.id] }, p, origin)
        const o = co.affine ? { ...co.override, transform: undefined } : co.override
        let anchors = translateAnchors(posedAnchors(p, o).anchors, -origin.x, -origin.y)
        if (co.affine) anchors = affineAnchors(anchors, co.affine)
        if (o?.transform) anchors = transformAnchors(anchors, o.transform)
        return translateAnchors(anchors, origin.x, origin.y)
    }
}

export interface BuildFrameRenderListsOptions {
    paths: readonly VectorPath[]
    groups?: readonly VectorGroup[]
    frameImages?: readonly FrameImageElement[]
    frameTexts?: readonly TextObject[]
    frameClips?: Map<string, FrameRect>
    frameStateData?: Map<string, FrameStateRenderData>
    /** The path the edit overlay owns (rendered there, skipped here). */
    skipId?: string | null
    /** The text the inline editor owns. */
    skipTextId?: string | null
    /** Drawn last in its Frame (or its masked run): a swap drag's member, preview only. */
    liftId?: string | null
    /** Restrict the build to ONE frame (the playback lane only ever pushes the
     *  playing frame; building the other frames' lists per tick would be the
     *  cost the lane exists to remove). Wild paths are skipped too. */
    onlyFrameId?: string
}

const itemId = (it: FrameRenderItem) => ("path" in it ? it.path.id : "image" in it ? it.image.el.id : it.text.el.id)

/** `liftId` moved to the end of its masked run (one mask wrapper), or of the list. */
function lift(items: FrameRenderItem[], liftId: string | null | undefined): FrameRenderItem[] {
    if (!liftId) return items
    const i = items.findIndex(it => itemId(it) === liftId)
    if (i < 0) return items
    const g = items[i].maskGroupId
    let end = i + 1
    if (g === undefined) end = items.length
    else while (end < items.length && items[end].maskGroupId === g) end++
    if (end === i + 1) return items
    const out = items.slice()
    const [it] = out.splice(i, 1)
    out.splice(end - 1, 0, it)
    return out
}

/**
 * Build the board's ordered render lists.
 *
 * A frame whose render data carries `nativeLane` is built for the PLAYBACK
 * lane: every member is emitted even when it resolves invisible or trims away
 * (an empty `d`), because the lane can only rewrite elements React already
 * created - a member culled at play start could never come back without a
 * React render, which is the thing the lane removes. The same frames never
 * get an `xf` wrapper: the lane writes absolute geometry, and a stale native
 * transform under it would apply the override twice.
 */
export function buildFrameRenderLists(opts: BuildFrameRenderListsOptions): FrameRenderLists {
    const { paths, groups, frameImages, frameTexts, frameClips, frameStateData, skipId, skipTextId, liftId, onlyFrameId } = opts

    // ONE ordered render list (#541): wild paths first, then each
    // non-clipping frame's members in TREE order (paths + images
    // interleaved), so board z-order matches the raster and the panel.
    const flat: FrameRenderItem[] = []
    const clipGroups: FrameClipGroup[] = []
    // Masked groups per frame (#638), resolved at THIS tick. Derived here
    // rather than read off `frameStateData`, because a frame with masks and
    // no animation has no render-data entry at all - masking is not an
    // animation concern. The animation only supplies the per-mask state.
    const frameMasks = new Map<string, Map<string, ResolvedMask[]>>()
    // Non-clipping frames' members, per frame (translated as a unit on drag).
    const flatFrames: Array<{ frameId: string; items: FrameRenderItem[] }> = []

    // Wild paths (no frame) render flat in document order.
    if (!onlyFrameId) {
        for (const p of paths) {
            if (p.id === skipId) continue
            if (!p.frameId) {
                const { d, heads } = drawnPath(p, undefined, p.anchors, p.closed)
                flat.push({ path: { id: p.id, d, style: cachedPathStyle(p, undefined, undefined), ...headsWrap(heads), ...gradWrap(gradFor(p, undefined, 0, 0, d, undefined, heads)) } })
            }
        }
    }

    // Framed paths render per frame in TREE paint order, hidden-group
    // subtrees excluded. Clipping frames go in a clip box (frame-local d);
    // non-clipping frames render flat in world space.
    const frameIds = new Set<string>()
    for (const p of paths) if (p.frameId) frameIds.add(p.frameId)
    // Raster members (#541): a frame can hold ONLY images.
    for (const el of frameImages ?? []) frameIds.add(el.frameId)
    // Text members (#542): likewise - a frame can hold ONLY text.
    for (const t of frameTexts ?? []) if (t.frameId) frameIds.add(t.frameId)
    for (const frameId of frameIds) {
        if (onlyFrameId && frameId !== onlyFrameId) continue
        // ONE ordering seam (#541): the tree interleaves paths + images,
        // so the board's z-order matches the raster and the panel.
        const orderedMembers = frameMembersInOrder(frameId, paths as VectorPath[], (groups ?? []) as VectorGroup[], (frameImages ?? []) as FrameImageElement[], true, (frameTexts ?? []) as TextObject[])
        const rect = frameClips?.get(frameId)
        // Frame States (#537): the board shows the frame's SELECTED
        // arrangement - same override resolution the raster applies.
        const sd = frameStateData?.get(frameId)
        const lane = sd?.nativeLane === true
        // Groups as real parents (#993): each element draws its chain composed
        // into its own override. Overrides are Frame-local, so the chain needs
        // the Frame's origin: the clip rect, or the render data's.
        const chainOf = rect || sd ? makeFrameChainResolver(frameId, groups, sd?.overrides) : null
        const ovr = (el: { id: string; parentId?: string }): ChainedOverride => chainOf ? chainOf(el) : { override: sd?.overrides[el.id] }
        if (rect) {
            // Frame-local geometry against the COMMITTED rect. A frame
            // drag never touches this memo: the render below shifts the
            // whole clip box by frameDragOffsets (#619 perf), so member
            // d-strings and styles stay referentially stable and every
            // VectorPathView memo holds for the length of the drag.
            // The box is INSET by the border width so a flush member can
            // never paint over/past the frame outline (#541 field bug).
            const live = {
                x: rect.x + FRAME_CLIP_INSET,
                y: rect.y + FRAME_CLIP_INSET,
                width: Math.max(0, rect.width - FRAME_CLIP_INSET * 2),
                height: Math.max(0, rect.height - FRAME_CLIP_INSET * 2),
            }
            const items: FrameRenderItem[] = []
            // Mask inheritance (#638) through the SHARED resolver, so the
            // board groups members exactly as the raster does. Geometry
            // stays world-space here: only the group id is read.
            const maskOf = makeMaskResolver(frameId, (groups ?? []) as VectorGroup[], { x: rect.x, y: rect.y })
            const seenMaskGroups = new Map<string, ResolvedMask[]>()
            const noteMaskGroup = (parentId: string | undefined) => {
                const inherited = maskOf(parentId)
                if (!inherited?.maskGroupId || !inherited.masks) return undefined
                if (!seenMaskGroups.has(inherited.maskGroupId)) {
                    // The SHARED resolver, so the board's mask geometry and
                    // the raster's are the same at the same instant.
                    const gid = inherited.maskGroupId
                    seenMaskGroups.set(gid, resolveMasksAt(inherited.masks, id => chainOf ? chainOf({ id, parentId: gid }).override : sd?.overrides[id]))
                }
                return inherited.maskGroupId
            }
            for (const m of orderedMembers) {
                if (m.kind === "text") {
                    const el = m.text
                    if (el.id === skipTextId) continue   // inline edit owns it
                    items.push({ maskGroupId: noteMaskGroup(el.parentId), ...(lane ? { laneManaged: true } : {}), text: {
                        el,
                        localX: el.x - live.x,
                        localY: el.y - live.y,
                        offsetX: 0,
                        offsetY: 0,
                        override: withAffine(ovr(el)),
                    } })
                    continue
                }
                if (m.kind === "image") {
                    const el = m.image
                    items.push({ maskGroupId: noteMaskGroup(el.parentId), ...(lane ? { laneManaged: true } : {}), image: {
                        el,
                        localX: el.x - live.x,
                        localY: el.y - live.y,
                        offsetX: 0,
                        offsetY: 0,
                        override: withAffine(ovr(el)),
                    } })
                    continue
                }
                const p = m.path
                if (p.id === skipId) continue
                // A skewing chain is baked into the geometry, never a TRS. The
                // path's rest rotation joins it, under its own override.
                const co = withRestRotation(ovr(p), p, rect)
                const o = co.affine ? { ...co.override, transform: undefined } : co.override
                if (o?.visible === false && !lane) continue
                // The override lives in FRAME-ORIGIN space (its pivot is
                // relative to rect.x/y), while the clip box is INSET by
                // the border. Rebase against the origin, transform, then
                // shift by the inset; rebasing against the inset box put
                // the pivot off by the inset, and a 7x scale turned that
                // into an 8 px drift (gatin's mouth).
                const posed = posedAnchors(p, o)
                let anchors = translateAnchors(posed.anchors, -rect.x, -rect.y)
                if (co.affine) anchors = affineAnchors(anchors, co.affine)
                // Transform-only overrides ride a native wrapper (fast
                // lane); a trim or a morph must rebuild the geometry,
                // transform included (a morphing member once got the
                // transform twice during play, rewrite + native).
                const native = !lane && !!o?.transform && !o?.trim && !o?.anchors && !o?.arc && sd?.liveTransforms === true
                // A gradient member whose transform is BAKED into the geometry
                // keeps an untransformed copy for the ramp's coverage: the ramp
                // wrapper carries the transform, the way the raster's CTM does.
                const ramps = pathRamps(p, o?.style)
                const baked = !!o?.transform && !native
                let coverAnchors = ramps && baked ? anchors : undefined
                if (o?.transform && !native) anchors = transformAnchors(anchors, o.transform)
                anchors = translateAnchors(anchors, -FRAME_CLIP_INSET, -FRAME_CLIP_INSET)
                if (coverAnchors) coverAnchors = translateAnchors(coverAnchors, -FRAME_CLIP_INSET, -FRAME_CLIP_INSET)
                let closed = posed.closed
                let coverClosed = closed
                if (o?.trim) {
                    const cut = trimVectorPath(anchors, closed, o.trim); anchors = cut.anchors; closed = cut.closed
                    if (coverAnchors) { const cc = trimVectorPath(coverAnchors, coverClosed, o.trim); coverAnchors = cc.anchors; coverClosed = cc.closed }
                }
                const blank = (o?.visible === false) || (!!o?.trim && anchors.length < 2)
                if (blank && !lane) continue
                const style = cachedPathStyle(p, o?.style, o?.opacity)
                const t = native ? o!.transform! : undefined
                const { d, heads } = blank ? blankDrawn(p) : drawnPath(p, o?.style, anchors, closed)
                const cover = coverAnchors ? drawnPath(p, o?.style, coverAnchors, coverClosed) : { d, heads }
                const bt = baked ? o!.transform! : undefined
                // Native origin in the clip box's space: pivot minus the inset.
                items.push({ maskGroupId: noteMaskGroup(p.parentId), path: { id: p.id, d, style, ...headsWrap(heads),
                    ...(t ? { xf: { originX: t.pivot.x - FRAME_CLIP_INSET, originY: t.pivot.y - FRAME_CLIP_INSET, tx: t.translate.x, ty: t.translate.y, sx: t.scale.x, sy: t.scale.y, rot: t.rotation } } : {}),
                    ...gradWrap(gradFor(p, o?.style, -rect.x - FRAME_CLIP_INSET, -rect.y - FRAME_CLIP_INSET,
                        cover.d,
                        bt ? { originX: bt.pivot.x - FRAME_CLIP_INSET, originY: bt.pivot.y - FRAME_CLIP_INSET, tx: bt.translate.x, ty: bt.translate.y, sx: bt.scale.x, sy: bt.scale.y, rot: bt.rotation } : undefined,
                        cover.heads)) } })
            }
            if (items.length > 0) clipGroups.push({ frameId, rect: live, items: lift(items, liftId) })
            if (seenMaskGroups.size > 0) frameMasks.set(frameId, seenMaskGroups)
        } else {
            // Non-clipping frame: world-space members, grouped per frame
            // so a frame drag translates the group (#619 perf) instead of
            // rewriting every member.
            const ox = sd?.origin.x ?? 0
            const oy = sd?.origin.y ?? 0
            const items: FrameRenderItem[] = []
            for (const m of orderedMembers) {
                if (m.kind === "text") {
                    const el = m.text
                    if (el.id === skipTextId) continue
                    items.push({ ...(lane ? { laneManaged: true } : {}), text: sd
                        ? { el, localX: el.x - ox, localY: el.y - oy, offsetX: ox, offsetY: oy, override: withAffine(ovr(el)) }
                        : { el, localX: el.x, localY: el.y, offsetX: 0, offsetY: 0, override: undefined } })
                    continue
                }
                if (m.kind === "image") {
                    const el = m.image
                    // No state data: world coords directly (identity TRS).
                    // With state data: frame-local + origin offset back out.
                    items.push({ ...(lane ? { laneManaged: true } : {}), image: sd
                        ? { el, localX: el.x - ox, localY: el.y - oy, offsetX: ox, offsetY: oy, override: withAffine(ovr(el)) }
                        : { el, localX: el.x, localY: el.y, offsetX: 0, offsetY: 0, override: undefined } })
                    continue
                }
                const p = m.path
                if (p.id === skipId) continue
                const co = withRestRotation(ovr(p), p, { x: ox, y: oy })
                const o = co.affine ? { ...co.override, transform: undefined } : co.override
                if (o?.visible === false && !lane) continue
                let d: string
                let heads: string | undefined
                let cover: { d: string; heads?: string } | undefined
                let blank = o?.visible === false
                const native = !lane && !!o?.transform && !o?.trim && !o?.anchors && !o?.arc && sd?.liveTransforms === true
                const ramps = pathRamps(p, o?.style)
                const baked = !!o?.transform && !native
                if (o?.trim || o?.anchors || o?.arc || co.affine || (o?.transform && !native)) {
                    // World -> pose -> frame-local -> override TRS -> cut -> back to world.
                    const posed = posedAnchors(p, o)
                    let anchors = translateAnchors(posed.anchors, -ox, -oy)
                    if (co.affine) anchors = affineAnchors(anchors, co.affine)
                    // Ramp coverage: the same geometry WITHOUT the baked
                    // transform, which the ramp wrapper carries instead.
                    let coverAnchors = ramps && baked ? anchors : undefined
                    if (o?.transform) anchors = transformAnchors(anchors, o.transform)
                    let closed = posed.closed
                    let coverClosed = closed
                    if (o?.trim) {
                        const cut = trimVectorPath(anchors, closed, o.trim); anchors = cut.anchors; closed = cut.closed
                        if (coverAnchors) { const cc = trimVectorPath(coverAnchors, coverClosed, o.trim); coverAnchors = cc.anchors; coverClosed = cc.closed }
                    }
                    if (o?.trim && anchors.length < 2) blank = true
                    anchors = translateAnchors(anchors, ox, oy)
                    const dr = blank ? blankDrawn(p) : drawnPath(p, o?.style, anchors, closed)
                    d = dr.d
                    heads = dr.heads
                    if (coverAnchors) cover = drawnPath(p, o?.style, translateAnchors(coverAnchors, ox, oy), coverClosed)
                } else {
                    const dr = blank ? blankDrawn(p) : drawnPath(p, o?.style, p.anchors, p.closed)
                    d = dr.d
                    heads = dr.heads
                }
                if (blank && !lane) continue
                const style = cachedPathStyle(p, o?.style, o?.opacity)
                const t = native ? o!.transform! : undefined
                const bt = baked ? o!.transform! : undefined
                items.push({ path: { id: p.id, d, style, ...headsWrap(heads),
                    ...(t ? { xf: { originX: ox + t.pivot.x, originY: oy + t.pivot.y, tx: t.translate.x, ty: t.translate.y, sx: t.scale.x, sy: t.scale.y, rot: t.rotation } } : {}),
                    ...gradWrap(gradFor(p, o?.style, 0, 0, cover?.d ?? d,
                        bt ? { originX: ox + bt.pivot.x, originY: oy + bt.pivot.y, tx: bt.translate.x, ty: bt.translate.y, sx: bt.scale.x, sy: bt.scale.y, rot: bt.rotation } : undefined,
                        cover ? cover.heads : heads)) } })
            }
            if (items.length > 0) flatFrames.push({ frameId, items: lift(items, liftId) })
        }
    }
    return { flat, clipGroups, flatFrames, frameMasks }
}
