// A Figma-Frame-style container for vector, raster and text members,
// rasterized to its image output. Membership is tagged on each path
// (annotations.paths[].frameId === node.id), so members stay ordinary
// world-space annotations; the node carries only presentation (size, clip,
// pixelRatio, member z-order).

import type { NodeDefinition } from "../../types"
import { keyTable } from "./keys"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VectorFrameParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { CanvasRenderingContext2D, parseCanvasColor } from "../../../canvas2d"
import {
    frameAnimationDuration, frameAnimationMode, frameIsAnimated, resolveFrameAnimation,
    groupIndex, parentChainAffine, parentChainOpacity, parentChainVisible, elementAffine, frameHasGroupTransforms,
    affineMultiply, isIdentityAffine, IDENTITY_AFFINE, groupAnimationPivots, pathRestAffine,
} from "../../../pipeline-core"
import type { ResolvedElementState, Affine, GroupIndex, HierarchyGroup } from "../../../pipeline-core"
import { makeSingleClipDescriptor, pendingVideo } from "../../../video"
import { ensureAssetExtracted } from "../../video/proxyExtract"
import { hexToRgba } from "../../../utils"
import { vectorPathToSvgPath, contourRanges, parseFill, trimVectorPath, posedAnchors, buildMaskCoverage, resolveMasksAt, gradientPaintBox, applyMarkers, markerReach } from "../../../vector"
import type { ResolvedMask, MarkedGeometry } from "../../../vector"
import type { VectorRasterPathSpec } from "../../../pipeline"
import type { FrameMember, FrameMemberAnchor, FrameMemberGroup, FrameMemberMask } from "./types"

/** Figma-style opaque white. */
const DEFAULT_BG = "#ffffff"

/** 0..1 RGBA; opaque white on miss. */
function backgroundRGBA(params: VectorFrameParams): { r: number; g: number; b: number; a: number } {
    const parsed = parseCanvasColor(params.backgroundColor ?? DEFAULT_BG)
    return parsed ?? { r: 1, g: 1, b: 1, a: 1 }
}

/** Whether Render Video bakes a two-stream alpha pair (colour + luma matte):
 *  any background not fully opaque, None included. An opaque bake turns empty
 *  pixels black, so a Frame on a Timeline lane would cover the clips below. */
export function frameBakesAlpha(params: VectorFrameParams): boolean {
    return backgroundRGBA(params).a < 1
}

/** What a member's parent groups do to it: the Frame-local affine its own
 *  override goes under, and their opacity. Absent: the identity. */
export interface MemberParent {
    affine: Affine
    opacity: number
}

/** The member's stroke cut back under its line-end heads, and the heads: the
 *  board's own geometry (`applyMarkers`), at the width this tick strokes with. */
function memberMarkers(m: FrameMember, strokeWidth: number): MarkedGeometry | undefined {
    const s = m.style
    if (!s.startMarker && !s.endMarker) return undefined
    return applyMarkers(m.anchors, m.closed, { strokeWidth, strokeCap: s.strokeCap, strokeJoin: s.strokeJoin, startMarker: s.startMarker, endMarker: s.endMarker })
}

function memberHeadReach(m: FrameMember, strokeWidth: number): number {
    return markerReach({ strokeWidth, startMarker: m.style.startMarker, endMarker: m.style.endMarker })
}

/** Compound paths: one moveTo per contour, each closed on its own. */
function traceAnchors(ctx: CanvasRenderingContext2D, a: readonly FrameMemberAnchor[], closed: boolean): void {
    for (const [s, e] of contourRanges(a)) {
        ctx.moveTo(a[s].x, a[s].y)
        for (let i = s; i < e; i++) {
            const cur = a[i]
            const nxt = a[i + 1]
            ctx.bezierCurveTo(cur.x + cur.outDx, cur.y + cur.outDy, nxt.x + nxt.inDx, nxt.y + nxt.inDy, nxt.x, nxt.y)
        }
        if (closed && e > s) {
            const last = a[e]
            const first = a[s]
            ctx.bezierCurveTo(last.x + last.outDx, last.y + last.outDy, first.x + first.inDx, first.y + first.inDy, first.x, first.y)
            ctx.closePath()
        }
    }
}

/** Forwards the FULL VectorPathStyle (fillRule, cap, join, dash) so the
 *  raster states the same intent as the on-board <Path>. The mask-pipeline
 *  backend degrades some of these (warn-once); the native 2D backend honours
 *  them all with no change here. Do NOT drop style fields in this function. */
export function paintMember(
    ctx: CanvasRenderingContext2D,
    m: FrameMember,
    resolved?: { transform: { pivot: { x: number; y: number }; translate: { x: number; y: number }; scale: { x: number; y: number }; rotation: number }; opacity: number; visible: boolean; style?: { fill?: string; stroke?: string; strokeWidth?: number } },
    parent?: MemberParent,
    /** The member's rest rotation (`pathRestAffine` of its base anchors). */
    rest?: Affine,
): void {
    const a = m.anchors
    if (a.length === 0) return
    if (resolved && !resolved.visible) return
    if (parent) {
        ctx.save()
        const t = parent.affine
        ctx.transform(t[0], t[1], t[2], t[3], t[4], t[5])
    }
    // The resolved TRS drives ctx transforms; geometry stays base, so playback
    // never re-derives anchors.
    const rt = resolved?.transform
    const hasTransform = rt !== undefined && (
        rt.translate.x !== 0 || rt.translate.y !== 0 || rt.rotation !== 0 ||
        rt.scale.x !== 1 || rt.scale.y !== 1
    )
    if (hasTransform) {
        ctx.save()
        ctx.translate(rt.pivot.x + rt.translate.x, rt.pivot.y + rt.translate.y)
        if (rt.rotation !== 0) ctx.rotate(rt.rotation)
        if (rt.scale.x !== 1 || rt.scale.y !== 1) ctx.scale(rt.scale.x, rt.scale.y)
        ctx.translate(-rt.pivot.x, -rt.pivot.y)
    }
    if (rest) {
        ctx.save()
        ctx.transform(rest[0], rest[1], rest[2], rest[3], rest[4], rest[5])
    }
    // Every member sets alpha (default 1) so a translucent member can never
    // leak its alpha into the next member's paint.
    const baseAlpha = m.opacity !== undefined ? Math.max(0, Math.min(1, m.opacity)) : 1
    const stateAlpha = resolved ? Math.max(0, Math.min(1, resolved.opacity)) : 1
    ctx.globalAlpha = baseAlpha * stateAlpha * (parent?.opacity ?? 1)
    const style = resolved?.style ? { ...m.style, ...resolved.style } : m.style
    const strokes = !!style.stroke && style.stroke !== "none" && style.strokeWidth > 0
    const mk = strokes ? memberMarkers(m, style.strokeWidth) : undefined
    ctx.beginPath()
    traceAnchors(ctx, mk ? mk.anchors : a, mk ? false : m.closed)
    if (style.fill && style.fill !== "none") {
        ctx.fillStyle = style.fill
        ctx.fill(style.fillRule ?? "nonzero")
    }
    if (strokes) {
        ctx.strokeStyle = style.stroke
        ctx.lineWidth = style.strokeWidth
        ctx.lineCap = style.strokeCap ?? "butt"
        ctx.lineJoin = style.strokeJoin ?? "miter"
        ctx.setLineDash(style.strokeDasharray ?? [])
        ctx.stroke()
    }
    if (mk && mk.heads.length > 0) {
        ctx.beginPath()
        traceAnchors(ctx, mk.heads, true)
        ctx.fillStyle = style.stroke
        ctx.fill("nonzero")
    }
    if (rest) ctx.restore()
    if (hasTransform) ctx.restore()
    if (parent) ctx.restore()
}

type ResolvedRenderState = NonNullable<Parameters<typeof paintMember>[2]>

/** The 2x3 affine of a resolved state TRS: M = T(pivot + translate) . R . S . T(-pivot). */
function resolvedStateAffine(rt: ResolvedRenderState["transform"]): [number, number, number, number, number, number] {
    const cos = Math.cos(rt.rotation), sin = Math.sin(rt.rotation)
    const a = cos * rt.scale.x, b = sin * rt.scale.x
    const c = -sin * rt.scale.y, d = cos * rt.scale.y
    const e = rt.pivot.x + rt.translate.x - (a * rt.pivot.x + c * rt.pivot.y)
    const f = rt.pivot.y + rt.translate.y - (b * rt.pivot.x + d * rt.pivot.y)
    return [a, b, c, d, e, f]
}

/** A member's drawing affine: its parents' chain over its own override, over
 *  its rest rotation. Undefined when all are the identity. */
function memberAffine(rt: ResolvedRenderState["transform"] | undefined, parent: MemberParent | undefined, rest?: Affine): [number, number, number, number, number, number] | undefined {
    const state = rt && (rt.translate.x !== 0 || rt.translate.y !== 0 || rt.rotation !== 0 || rt.scale.x !== 1 || rt.scale.y !== 1)
        ? resolvedStateAffine(rt) : undefined
    const turned = state && rest ? affineMultiply(state, rest) : state ?? rest
    const own: [number, number, number, number, number, number] | undefined = turned ? [turned[0], turned[1], turned[2], turned[3], turned[4], turned[5]] : undefined
    if (!parent) return own
    const t = own ? affineMultiply(parent.affine, own) : parent.affine
    return [t[0], t[1], t[2], t[3], t[4], t[5]]
}

/**
 * One `renderVectorPathsToTexture` call for a run of consecutive VECTOR
 * members, drawn onto the frame canvas at identity. Returns false when the
 * platform has no native op, so the caller paints the run through the canvas2d
 * shim instead; z-order holds either way since runs paint in member order.
 */
function paintVectorRun(
    ctx: CanvasRenderingContext2D,
    gpu: NonNullable<ExecutionContext["gpu"]>,
    run: ReadonlyArray<{ m: FrameMember; resolved?: ResolvedRenderState; parent?: MemberParent; rest?: Affine }>,
    userWidth: number,
    userHeight: number,
    scale: number,
    /** Raster only this sub-rect, in user units. An unconfined run pays a
     *  FULL-FRAME CPU raster and upload per call: ~28 ms vs ~0.1 ms for a
     *  1920x1080 Frame whose mask covers 82x84, per group, per tick. */
    sub?: { x: number; y: number; width: number; height: number },
): boolean {
    if (typeof gpu.renderVectorPathsToTexture !== "function") return false
    const specs: VectorRasterPathSpec[] = []
    for (const { m, resolved, parent, rest } of run) {
        if (m.anchors.length === 0) continue
        if (resolved && !resolved.visible) continue
        // A keyed paint channel wins over the member's style.
        const st = resolved?.style ? { ...m.style, ...resolved.style } : m.style
        // A KEYED colour replaces the member's paint outright, gradient and all.
        const fillRamp = resolved?.style?.fill !== undefined ? undefined : m.style.fillGradient
        const strokeRamp = resolved?.style?.stroke !== undefined ? undefined : m.style.strokeGradient
        const fill = st.fill && st.fill !== "none" ? parseFill(st.fill) : null
        const stroke = st.stroke && st.stroke !== "none" && st.strokeWidth > 0 ? parseFill(st.stroke) : null
        // A ramp paints where its flattened colour may not - a first stop of
        // "none" is still a gradient with opaque stops after it.
        const hasStrokeRamp = strokeRamp !== undefined && st.strokeWidth > 0
        if (!fill && !stroke && !fillRamp && !hasStrokeRamp) continue
        const baseAlpha = m.opacity !== undefined ? Math.max(0, Math.min(1, m.opacity)) : 1
        const stateAlpha = resolved ? Math.max(0, Math.min(1, resolved.opacity)) : 1
        const mk = stroke || hasStrokeRamp ? memberMarkers(m, st.strokeWidth) : undefined
        const spec: VectorRasterPathSpec = {
            d: vectorPathToSvgPath({ id: m.id ?? "", anchors: mk ? mk.anchors : m.anchors, closed: mk ? false : m.closed, style: st }),
            opacity: baseAlpha * stateAlpha * (parent?.opacity ?? 1),
        }
        if (fill || fillRamp) {
            if (fill) spec.fill = fill
            if (st.fillRule === "evenodd") spec.fillRule = "evenodd"
            if (fillRamp) spec.fillGradient = fillRamp
        }
        if (stroke || hasStrokeRamp) {
            if (stroke) spec.stroke = stroke
            if (strokeRamp) spec.strokeGradient = strokeRamp
            spec.strokeWidth = st.strokeWidth
            spec.strokeCap = m.style.strokeCap ?? "butt"
            spec.strokeJoin = m.style.strokeJoin ?? "miter"
            if (m.style.strokeDasharray && m.style.strokeDasharray.length > 0) spec.strokeDash = m.style.strokeDasharray
        }
        // The box the ramps span: the member's BASE bbox, in the same local
        // units as `d` and before `transform`, so the gradient rides the shape.
        if ((fillRamp || strokeRamp) && m.bounds) {
            const box = gradientPaintBox(m.bounds, st.strokeWidth, hasStrokeRamp, memberHeadReach(m, st.strokeWidth))
            spec.paintBounds = [box.x, box.y, box.width, box.height]
        }
        const xf = memberAffine(resolved?.transform, parent, rest)
        if (xf) spec.transform = xf
        specs.push(spec)
        // The heads: a FILL in the stroke's paint, its ramp over the same box.
        if (mk && mk.heads.length > 0) {
            const head: VectorRasterPathSpec = {
                d: vectorPathToSvgPath({ id: m.id ?? "", anchors: mk.heads, closed: true, style: st }),
                opacity: spec.opacity,
            }
            if (stroke) head.fill = stroke
            if (hasStrokeRamp) head.fillGradient = strokeRamp
            if (spec.paintBounds) head.paintBounds = spec.paintBounds
            if (spec.transform) head.transform = spec.transform
            specs.push(head)
        }
    }
    if (specs.length === 0) return true
    // No caller-supplied rect: bound the run by what it covers. Every slice
    // would otherwise raster and upload the whole Frame.
    if (!sub) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (const { m, resolved, parent, rest } of run) {
            if (m.anchors.length === 0 || (resolved && !resolved.visible)) continue
            const t = memberAffine(resolved?.transform, parent, rest)
            const st = resolved?.style ? { ...m.style, ...resolved.style } : m.style
            const stroked = (st.stroke && st.stroke !== "none") || m.style.strokeGradient !== undefined
            const pad = (stroked ? Math.max(st.strokeWidth / 2, memberHeadReach(m, st.strokeWidth)) : 0) + 2
            for (const a of m.anchors) {
                for (const [px, py] of [[a.x, a.y], [a.x + a.inDx, a.y + a.inDy], [a.x + a.outDx, a.y + a.outDy]] as const) {
                    const wx = t ? t[0] * px + t[2] * py + t[4] : px
                    const wy = t ? t[1] * px + t[3] * py + t[5] : py
                    if (wx - pad < x0) x0 = wx - pad
                    if (wy - pad < y0) y0 = wy - pad
                    if (wx + pad > x1) x1 = wx + pad
                    if (wy + pad > y1) y1 = wy + pad
                }
            }
        }
        if (isFinite(x0)) {
            const cx0 = Math.max(0, Math.floor(x0)), cy0 = Math.max(0, Math.floor(y0))
            const cx1 = Math.min(userWidth, Math.ceil(x1)), cy1 = Math.min(userHeight, Math.ceil(y1))
            if (cx1 <= cx0 || cy1 <= cy0) return true   // entirely off-frame
            sub = { x: cx0, y: cy0, width: cx1 - cx0, height: cy1 - cy0 }
        }
    }
    // Shift the geometry into the sub-rect's space. The raster applies a spec's
    // own transform BEFORE its uniform scale, so pre-translating composes.
    if (sub && (sub.x !== 0 || sub.y !== 0)) {
        for (const spec of specs) {
            const t = spec.transform
            spec.transform = t
                ? [t[0], t[1], t[2], t[3], t[4] - sub.x, t[5] - sub.y]
                : [1, 0, 0, 1, -sub.x, -sub.y]
        }
    }
    const rectW = sub ? sub.width : userWidth
    const rectH = sub ? sub.height : userHeight
    const w = Math.max(1, Math.round(rectW * scale))
    const h = Math.max(1, Math.round(rectH * scale))
    const rendered = gpu.renderVectorPathsToTexture(specs, w, h, scale)
    if (!rendered) return false
    try {
        ctx.save()
        ctx.globalAlpha = 1
        ctx.drawImage(rendered, sub ? sub.x : 0, sub ? sub.y : 0, rectW, rectH)
        ctx.restore()
    } finally {
        gpu.releaseTexture(rendered.textureId)
    }
    return true
}

/** The union of the masks' own bounds in frame-user units, clamped to the
 *  frame and padded a pixel for antialiasing. Only meaningful for coverage that
 *  SHRINKS (see the caller). */
function maskBounds(masks: ReadonlyArray<ResolvedMask>, userW: number, userH: number): { x: number; y: number; width: number; height: number } {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const mk of masks) {
        const t = mk.transform
        for (const a of mk.anchors) {
            // Handles can push the outline past the anchors; include them.
            for (const [px, py] of [[a.x, a.y], [a.x + a.inDx, a.y + a.inDy], [a.x + a.outDx, a.y + a.outDy]] as const) {
                const wx = t ? t[0] * px + t[2] * py + t[4] : px
                const wy = t ? t[1] * px + t[3] * py + t[5] : py
                if (wx < x0) x0 = wx
                if (wy < y0) y0 = wy
                if (wx > x1) x1 = wx
                if (wy > y1) y1 = wy
            }
        }
    }
    if (!isFinite(x0)) return { x: 0, y: 0, width: userW, height: userH }
    x0 = Math.max(0, Math.floor(x0) - 1)
    y0 = Math.max(0, Math.floor(y0) - 1)
    x1 = Math.min(userW, Math.ceil(x1) + 1)
    y1 = Math.min(userH, Math.ceil(y1) + 1)
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
}

/** Pre-translate a mask's affine into a sub-rect's space. */
function shiftMaskTransform(t: ResolvedMask["transform"], dx: number, dy: number): [number, number, number, number, number, number] {
    return t ? [t[0], t[1], t[2], t[3], t[4] - dx, t[5] - dy] : [1, 0, 0, 1, -dx, -dy]
}

/** Apply a resolved state TRS to the ctx. Returns true when a save() was
 *  pushed (caller must restore()). Shared by path + image member painting. */
function applyResolvedTRS(ctx: CanvasRenderingContext2D, resolved?: ResolvedRenderState, parent?: MemberParent): boolean {
    const rt = resolved?.transform
    const has = rt !== undefined && (
        rt.translate.x !== 0 || rt.translate.y !== 0 || rt.rotation !== 0 ||
        rt.scale.x !== 1 || rt.scale.y !== 1
    )
    if ((!has || !rt) && !parent) return false
    ctx.save()
    if (parent) {
        const t = parent.affine
        ctx.transform(t[0], t[1], t[2], t[3], t[4], t[5])
    }
    if (has && rt) {
        ctx.translate(rt.pivot.x + rt.translate.x, rt.pivot.y + rt.translate.y)
        if (rt.rotation !== 0) ctx.rotate(rt.rotation)
        if (rt.scale.x !== 1 || rt.scale.y !== 1) ctx.scale(rt.scale.x, rt.scale.y)
        ctx.translate(-rt.pivot.x, -rt.pivot.y)
    }
    return true
}

/**
 * Asset textures are cached in the node's execution state, keyed by ref, for
 * the doc session (bounded by distinct assets in frames).
 *
 * Returns true when the member is missing because a read failed for now
 * (#936): the document lists the asset, but its bytes did not read or decode.
 * The frame's output is then transient. An asset the document does not list
 * is "no such thing", not a failure.
 */
export function paintImageMember(
    ctx: CanvasRenderingContext2D,
    m: FrameMember,
    context: ExecutionContext,
    resolved?: ResolvedRenderState,
    parent?: MemberParent,
): boolean {
    const img = m.image
    if (!img) return false
    if (resolved && !resolved.visible) return false
    let src: { textureId: string; width: number; height: number } | undefined
    let unread = false
    if (img.assetRef && context.gpu) {
        const cacheKey = `frameImgTex:${img.assetRef}`
        const cached = context.getState<{ textureId: string; width: number; height: number }>(cacheKey)
        if (cached && context.gpu.hasTexture(cached.textureId)) {
            src = cached
        } else {
            const bytes = context.readAsset?.(img.assetRef)
            const loaded = bytes ? context.gpu.loadImageFromBytes(bytes) : undefined
            if (loaded) {
                context.setState(cacheKey, loaded)
                src = loaded
            } else {
                unread = !!bytes || !!context.locateAsset?.(img.assetRef)
            }
        }
    }
    if (!src && img.sourceNodeId && m.id) {
        // NODE source: the live output arrives on a synthetic `in-image-<elementId>`
        // input fed by a phantom connection, so dirty propagation re-executes this
        // frame when the source changes.
        const input = context.getInput(`in-image-${m.id}`)
        if (input && input.type === "image" && input.handle.isGPU) {
            src = { textureId: input.handle.textureId, width: input.handle.width, height: input.handle.height }
        }
    }
    if (!src) return unread
    const pushed = applyResolvedTRS(ctx, resolved, parent)
    const baseAlpha = m.opacity !== undefined ? Math.max(0, Math.min(1, m.opacity)) : 1
    const stateAlpha = resolved ? Math.max(0, Math.min(1, resolved.opacity)) : 1
    ctx.globalAlpha = baseAlpha * stateAlpha * (parent?.opacity ?? 1)
    // Own rotation (radians about the rect centre) composes UNDER the state TRS,
    // as in paintTextMember, so a rotated image still animates rigidly. The board
    // (FrameImageView) composes the same way; keep them in step or the bake stops
    // matching the preview.
    const rot = img.rotation ?? 0
    if (rot !== 0 || img.flipX) {
        const cx = img.rect.x + img.rect.width / 2
        const cy = img.rect.y + img.rect.height / 2
        ctx.save()
        ctx.translate(cx, cy)
        if (rot !== 0) ctx.rotate(rot)
        if (img.flipX) ctx.scale(-1, 1)
        ctx.translate(-cx, -cy)
        ctx.drawImage(src, img.rect.x, img.rect.y, img.rect.width, img.rect.height)
        ctx.restore()
    } else {
        ctx.drawImage(src, img.rect.x, img.rect.y, img.rect.width, img.rect.height)
    }
    if (pushed) ctx.restore()
    return false
}

/**
 * Rasterizes through the platform text engine (`gpu.renderTextToTexture`, as
 * the Text Image node does) and blits at the frame-local origin under the
 * resolved state TRS.
 *
 * The raster is cached keyed by the full type spec: re-rastering per frame
 * stalls playback. The origin is NOT in the key, so moving text never
 * re-rasterizes. Own `rotation` (degrees about the top-left) composes UNDER
 * the state TRS.
 */
function paintTextMember(
    ctx: CanvasRenderingContext2D,
    m: FrameMember,
    context: ExecutionContext,
    resolved?: ResolvedRenderState,
    parent?: MemberParent,
): void {
    const t = m.text
    if (!t) return
    if (resolved && !resolved.visible) return
    if (!context.gpu || !t.content || t.content.trim().length === 0) return

    const spec = [
        t.content, t.fontFamily, t.fontSize, t.color,
        t.fontWeight ?? 400, t.italic === true, t.align ?? "left", t.maxWidth ?? 0,
    ].join("\u0000")
    const cacheKey = `frameTextTex:${m.id}`
    let src: { textureId: string; width: number; height: number } | undefined
    const cached = context.getState<{ spec: string; tex: { textureId: string; width: number; height: number } }>(cacheKey)
    if (cached && cached.spec === spec && context.gpu.hasTexture(cached.tex.textureId)) {
        src = cached.tex
    } else {
        const color = hexToRgba(t.color)
        const rendered = context.gpu.renderTextToTexture(t.content, {
            fontSize: t.fontSize,
            fontFamily: t.fontFamily && t.fontFamily.length > 0 ? t.fontFamily : undefined,
            color,
            weight: t.fontWeight ?? 400,
            italic: t.italic === true,
            align: t.align,
            maxWidth: t.maxWidth !== undefined && t.maxWidth > 0 ? t.maxWidth : undefined,
            padding: 0,
        })
        if (!rendered || !rendered.textureId) return
        context.setState(cacheKey, { spec, tex: rendered })
        src = rendered
    }

    const pushed = applyResolvedTRS(ctx, resolved, parent)
    const baseAlpha = m.opacity !== undefined ? Math.max(0, Math.min(1, m.opacity)) : 1
    const stateAlpha = resolved ? Math.max(0, Math.min(1, resolved.opacity)) : 1
    ctx.globalAlpha = baseAlpha * stateAlpha * (parent?.opacity ?? 1)
    // The raster comes back at DEVICE pixels for the requested world fontSize,
    // so it draws at its own size in the frame's user space.
    const rot = t.rotation ?? 0
    if (rot !== 0 || t.flipX) {
        ctx.save()
        ctx.translate(t.x, t.y)
        if (rot !== 0) ctx.rotate((rot * Math.PI) / 180)
        if (t.flipX) ctx.scale(-1, 1)
        ctx.drawImage(src, 0, 0, src.width, src.height)
        ctx.restore()
    } else {
        ctx.drawImage(src, t.x, t.y, src.width, src.height)
    }
    if (pushed) ctx.restore()
}

/** World units. Used by the on-board body and the base raster. */
export const DEFAULT_FRAME_WIDTH = 512
export const DEFAULT_FRAME_HEIGHT = 512

/**
 * Raster scale for `out-image` (what downstream filters, paint round-trips
 * and export receive); the on-board frame renders live at any ratio. At 1 a
 * 512pt frame viewed at 1024 device pixels lost half its resolution entering
 * the pipeline.
 *
 * Fixed 2, not the live display scale: the raster is persisted in the bake,
 * so a document must resolve the same on every machine. Renderer2D uses the
 * same policy.
 */
export const DEFAULT_FRAME_PIXEL_RATIO = 2

/** Per axis; mirrors Renderer2D's device-safe bound. */
const MAX_BACKING_DIM = 8192

/**
 * Both axes clamp through ONE shared scale: independent clamps distort the
 * aspect once either axis hits the cap (8000x1000 at ratio 2 would get
 * 8192x2000). Renderer2D also steps the ratio down instead.
 */
export function rasterDimensions(params: VectorFrameParams): { w: number; h: number } {
    const baseW = params.width || DEFAULT_FRAME_WIDTH
    const baseH = params.height || DEFAULT_FRAME_HEIGHT
    // An explicit output size is honoured as written, through the same shared
    // clamp.
    if (params.outputWidth && params.outputHeight && params.outputWidth > 0 && params.outputHeight > 0) {
        const longest = Math.max(params.outputWidth, params.outputHeight)
        const fit = longest > MAX_BACKING_DIM ? MAX_BACKING_DIM / longest : 1
        return {
            w: Math.max(1, Math.min(MAX_BACKING_DIM, Math.round(params.outputWidth * fit))),
            h: Math.max(1, Math.min(MAX_BACKING_DIM, Math.round(params.outputHeight * fit))),
        }
    }
    const requested = params.pixelRatio && params.pixelRatio > 0
        ? params.pixelRatio
        : DEFAULT_FRAME_PIXEL_RATIO
    const longest = Math.max(baseW, baseH)
    // Largest ratio that keeps BOTH axes inside the cap.
    const maxRatio = longest > 0 ? MAX_BACKING_DIM / longest : requested
    const pr = Math.min(requested, Math.max(maxRatio, Number.EPSILON))
    const w = Math.max(1, Math.min(MAX_BACKING_DIM, Math.round(baseW * pr)))
    const h = Math.max(1, Math.min(MAX_BACKING_DIM, Math.round(baseH * pr)))
    return { w, h }
}

/** Largest output side the frame raster can back per axis. */
export const MAX_FRAME_OUTPUT_DIM = MAX_BACKING_DIM

/**
 * Prefers the size the MP4 was ACTUALLY written at, with the H.264 writer's
 * even-clamp. Recomputing from the current size and pixelRatio breaks when the
 * ratio changes: a bake would declare a resolution its file does not have, and
 * nothing marks it stale.
 *
 * The formula is the fallback for bakes made before the dimensions were
 * persisted; `migrateParams` stamps those, so only a bake this build neither
 * produced nor migrated reaches it.
 */
export function bakedVideoDimensions(params: VectorFrameParams): { w: number; h: number } {
    const raw = params.bakeWidth && params.bakeHeight
        ? { w: params.bakeWidth, h: params.bakeHeight }
        : rasterDimensions(params)
    return { w: Math.max(48, raw.w & ~1), h: Math.max(48, raw.h & ~1) }
}

function buildVideoOutput(params: VectorFrameParams, context: ExecutionContext): PortOutput {
    const empty: PortOutput = { portId: "out-video", output: { type: "empty" } }
    // An animated Frame not rendered yet: nothing to play, so a Monitor offers
    // its Render (#1060). A still Frame has nothing to render.
    if (!params.assetRef || !params.sourceGuid || !params.bakeDurationSec || params.bakeDurationSec <= 0) {
        if (!frameIsAnimated(params)) return empty
        return { portId: "out-video", output: { type: "video", descriptor: pendingVideo(context.nodeId, "vectorFrame", 30) } }
    }
    const path = ensureAssetExtracted(context.readAsset, params.assetRef, ".mp4")
    if (!path) return empty
    const { w, h } = bakedVideoDimensions(params)
    // Two-stream alpha: carry the matte so our compositors rebuild the alpha.
    // Absent = opaque.
    const mattePath = params.bakeMatteRef
        ? ensureAssetExtracted(context.readAsset, params.bakeMatteRef, ".mp4") || undefined
        : undefined
    const descriptor = makeSingleClipDescriptor(
        { path, guid: params.sourceGuid, matteRef: params.bakeMatteRef || undefined, mattePath },
        {
            duration: params.bakeDurationSec,
            fps: params.bakeFps || 30,
            width: w,
            height: h,
            rotation: 0,
            hasAudio: false,
            codec: "avc1",
        },
    )
    return { portId: "out-video", output: { type: "video", descriptor } }
}

export const vectorFrameNode: NodeDefinition<"vectorFrame"> = {
    type: "vectorFrame",
    // Internal type id stays "vectorFrame" (no document migration); the old name
    // stays a search alias.
    displayName: "Frame",
    description: "A frame for shapes, text and images; outputs what it holds as an image",
    searchAliases: ["vector frame", "vector", "artboard", "container"],
    category: "INPUT",
    keyTable,
    capabilities: {
        sizing: { kind: "sizeParams" },
        // The output port floats on the right edge and hides until hover/select/
        // connect, so the frame reads as a canvas region, not a wired generator.
        sideFloatingPorts: true,
        autoHidePorts: true,
        // Animated (two states, or a key) the output moves under the engine
        // clock; a static Frame never re-rasters on a playback tick (#863).
        timeDependent: (params) => frameIsAnimated(params as unknown as VectorFrameParams),
        naturalDurationSec: (params) => {
            const p = params as unknown as VectorFrameParams
            return frameIsAnimated(p) ? frameAnimationDuration(p) : null
        },
        // User-resizable: skip the auto height-recalc on paramChange.
        userSized: true,
    },
    width: DEFAULT_FRAME_WIDTH,
    height: DEFAULT_FRAME_HEIGHT,
    // Can shrink well below the global node minimum, like the Image node.
    minWidth: 32,
    minHeight: 32,
    // Inherit-sized nodes follow the OUTPUT pixels, not the world size.
    outputSize(params) {
        const { w, h } = rasterDimensions(params as unknown as VectorFrameParams)
        return { width: w, height: h }
    },

    // v2: `pixelRatio` 1 -> 2. It was never user-settable, so a stamped 1 is a
    // default, not intent, and migrating it forward is safe; otherwise old
    // documents emit half-resolution rasters forever.
    paramsVersion: 2,

    migrateParams(fromVersion: number, params: Record<string, unknown>) {
        if (fromVersion < 2) {
            // Pin an EXISTING bake's dimensions to what it was written at BEFORE raising
            // pixelRatio, or its descriptor describes a file twice its real size. The
            // effective ratio was 1 whether stamped or absent. Must run before the bump.
            if (params.assetRef && params.sourceGuid &&
                params.bakeWidth === undefined && params.bakeHeight === undefined) {
                const legacy = rasterDimensions({ ...params, pixelRatio: 1 } as VectorFrameParams)
                params.bakeWidth = legacy.w
                params.bakeHeight = legacy.h
            }
            if (params.pixelRatio === 1) {
                params.pixelRatio = DEFAULT_FRAME_PIXEL_RATIO
            }
        }
        return params
    },

    ports: {
        inputs: [],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            // Empty until the first Render; Monitor / Timeline / Exporter consume the
            // descriptor with no type-specific wiring.
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Size and frame options are edited in the bottom-pill popover.
    parameters: {},

    // The app handles these (useFrameStatesBake, useLottieExport). Lottie opens
    // a save dialog for a person; an agent passes the path on the press.
    agentSurface: {
        buttons: [
            {
                key: "renderButton",
                label: "Render",
                description: "Render the Frame's animation (its States or its Keyframes) into an in-document H.264 video on the Video output, at 30 fps. The Frame must be animated (two states or a key); otherwise an alert shows and nothing is written. Asynchronous: params assetRef/bakeDurationSec/lastBakeAt update on finish.",
                completion: { kind: "param-change", paramKey: "lastBakeAt" },
            },
            {
                key: "exportLottieButton",
                label: "Export Lottie",
                description: "Export the Frame's vector members and their animation as a Lottie JSON file. Pass the destination on the press: triggerButton \"args\": { \"path\": \"<absolute path ending in .json>\" }. Hidden folders, system folders and app data are refused, and an existing file is only replaced if it is already a Lottie. Text and image members are left out (the result's note says so). Params lottieExportResult updates when done: { at, path } on success, { at, error } when refused.",
                completion: { kind: "param-change", paramKey: "lottieExportResult" },
            },
        ],
    },

    getDefaultParams(): VectorFrameParams {
        return {
            width: DEFAULT_FRAME_WIDTH,
            height: DEFAULT_FRAME_HEIGHT,
            backgroundColor: DEFAULT_BG,
            clipContents: true,
            sizeMode: "fixed",
            pixelRatio: DEFAULT_FRAME_PIXEL_RATIO,
            memberOrder: [],
        }
    },

    async execute(
        params: VectorFrameParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }, { portId: "out-video", output: { type: "empty" } }]
        }

        const videoOut = buildVideoOutput(params, context)
        const { w, h } = rasterDimensions(params)
        const gpu = context.gpu

        // CPU fallback (unit tests): a zeroed buffer is transparent.
        if (!gpu) {
            const handle = createCPUImageHandle("vectorframe", w, h)
            return [{ portId: "out-image", output: { type: "image", handle } }, videoOut]
        }

        // Start from the frame's fill; members composite on top.
        const bg = backgroundRGBA(params)
        const target = gpu.createBlankTexture(w, h, bg.r, bg.g, bg.b, bg.a)
        if (!target) return [{ portId: "out-image", output: { type: "empty" } }, videoOut]

        // Injected (engine-only, frame-local) by the graph→pipeline sync.
        const members = (params as VectorFrameParams & { _members?: FrameMember[] })._members
        if (!members || members.length === 0) {
            const handle = createGPUImageHandle("vectorframe", target, w, h)
            return [{ portId: "out-image", output: { type: "image", handle } }, videoOut]
        }

        // User space is the frame's WxH with pixelRatio as the base scale, like
        // Renderer2D. The wrapper mutates its output texture per op, so read the FINAL
        // id after painting. The canvas IS the frame, so no clip is needed here
        // (`clipContents` governs the on-board visual). Use rasterDimensions, not the
        // raw param: when the cap steps the ratio down, scaling by the REQUESTED ratio
        // draws members off their own raster.
        const pr = (params.width || DEFAULT_FRAME_WIDTH) > 0
            ? w / (params.width || DEFAULT_FRAME_WIDTH)
            : DEFAULT_FRAME_PIXEL_RATIO
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: target, width: w, height: h })
        ctx.scale(pr, pr)
        // Idle renders the SELECTED state / the authoring PLAYHEAD; playback
        // evaluates the shared evaluator at the engine clock, the one the board
        // preview and the bake use (bake == Play). The pipeline-core mode seam is the
        // only reader of `states` vs `keyframes` here.
        // The members' parent groups (#993), outermost first on each member.
        const hierGroups = new Map<string, HierarchyGroup & FrameMemberGroup>()
        for (const m of members) {
            m.groups?.forEach((g, i) => {
                if (!hierGroups.has(g.id)) hierGroups.set(g.id, { ...g, ...(i > 0 ? { parentId: m.groups![i - 1].id } : {}) })
            })
        }
        let resolvedById: Map<string, ResolvedElementState> | undefined
        if (frameAnimationMode(params)) {
            const elementIds = members.map((m, i) => m.id ?? `#${i}`)
            // Mask paths are keyable too: an animated mask keys `anchors` under the
            // MASK's id, so it must be in the resolve set or the mask stays at its base
            // shape while the art it clips animates.
            const seenMasks = new Set<string>()
            for (const m of members) {
                if (!m.masks) continue
                for (const mk of m.masks) if (!seenMasks.has(mk.id)) { seenMasks.add(mk.id); elementIds.push(mk.id) }
            }
            const pivots = new Map<string, { x: number; y: number }>()
            for (const m of members) if (m.id && m.pivot) pivots.set(m.id, m.pivot)
            // Groups resolve like members, kept out of the States stagger, about
            // the pivot the board uses.
            const groupIds = new Set(hierGroups.keys())
            if (groupIds.size > 0) {
                const boxes = members.map(m => ({ parentId: m.groups?.[m.groups.length - 1]?.id, bounds: m.image ? m.image.rect : m.text ? undefined : m.bounds }))
                for (const [id, p] of groupAnimationPivots([...hierGroups.values()], boxes)) {
                    elementIds.push(id)
                    pivots.set(id, p)
                }
            }
            resolvedById = resolveFrameAnimation(params, {
                playing: context.isPlaying === true && frameIsAnimated(params),
                time: context.time ?? 0,
                elementIds,
                pivots,
                ...(groupIds.size > 0 ? { groupIds } : {}),
            })
        }
        // Only a Frame whose groups move, scale, turn or fade leaves today's path.
        const chain: GroupIndex | undefined = hierGroups.size > 0 && frameHasGroupTransforms([...hierGroups.values()], resolvedById)
            ? groupIndex([...hierGroups.values()]) : undefined
        const parents = new Map<string, MemberParent | null | undefined>()
        /** Undefined: the identity. Null: an ancestor's animation hides it. */
        const parentOf = (m: FrameMember): MemberParent | null | undefined => {
            if (!chain || !m.groups || m.groups.length === 0) return undefined
            const pid = m.groups[m.groups.length - 1].id
            if (parents.has(pid)) return parents.get(pid)
            let out: MemberParent | null | undefined
            if (!parentChainVisible(chain, pid, resolvedById)) out = null
            else {
                const affine = parentChainAffine(chain, pid, resolvedById)
                const opacity = parentChainOpacity(chain, pid, resolvedById)
                out = isIdentityAffine(affine) && opacity === 1 ? undefined : { affine, opacity }
            }
            parents.set(pid, out)
            return out
        }
        /** A mask moves with the group that owns it: that group's whole step. */
        const maskOwner = new Map<string, string>()
        for (const g of hierGroups.values()) for (const id of g.masks ?? []) maskOwner.set(id, g.id)
        // An image member a read failed to give (#936): the raster is a stand-in.
        let unread = false
        try {
            // Vector members batch into native runs; image / text members break a run
            // so z-order interleaves exactly as the member list says.
            const userW = params.width || DEFAULT_FRAME_WIDTH
            const userH = params.height || DEFAULT_FRAME_HEIGHT
            /** Shared by the top level and each masked group, which paints into its own
             *  texture before the mask alpha applies. */
            const paintSlice = (target: CanvasRenderingContext2D, slice: FrameMember[], indexOffset: number, sub?: { x: number; y: number; width: number; height: number }) => {
                let run: Array<{ m: FrameMember; resolved?: ResolvedRenderState; parent?: MemberParent; rest?: Affine }> = []
                const flushRun = () => {
                    if (run.length === 0) return
                    if (!paintVectorRun(target, gpu, run, userW, userH, pr, sub)) {
                        for (const { m, resolved, parent, rest } of run) paintMember(target, m, resolved, parent, rest)
                    }
                    run = []
                }
                for (let i = 0; i < slice.length; i++) {
                    const m = slice[i]
                    const resolved = resolvedById?.get(m.id ?? `#${indexOffset + i}`)
                    const parent = parentOf(m)
                    if (parent === null) continue
                    // From the BASE anchors, before a morph or a trim reshapes them.
                    const rest = m.rotation ? pathRestAffine(m) : undefined
                    if (m.image) { flushRun(); if (paintImageMember(target, m, context, resolved, parent)) unread = true }
                    else if (m.text) { flushRun(); paintTextMember(target, m, context, resolved, parent) }
                    else if (resolved?.trim || resolved?.anchors || resolved?.arc) {
                        // Pose first (a keyed arc, or base + resolved delta), then trim: cut the
                        // GEOMETRY to the resolved window, fill and stroke alike (After Effects
                        // semantics). An empty window paints nothing.
                        const posed = posedAnchors(m, resolved)
                        const cut = resolved.trim ? trimVectorPath(posed.anchors, posed.closed, resolved.trim) : posed
                        if (cut.anchors.length >= 2) run.push({ m: { ...m, anchors: cut.anchors, closed: cut.closed }, resolved, parent, rest })
                    }
                    else run.push({ m, resolved, parent, rest })
                }
                flushRun()
            }

            /**
             * The group's members paint into their OWN texture, the combined
             * mask coverage modulates its alpha, and the result composites
             * into the frame. Per group, not per member, so a partial-alpha
             * mask is correct where members overlap. Members are in paint
             * order, so a group is always contiguous.
             */
            const paintMaskedSlice = (slice: FrameMember[], indexOffset: number) => {
                // One resolver for raster and board, so a mask cannot clip differently.
                const base = slice[0].masks
                const resolvedMasks: ResolvedMask[] | undefined = base
                    ? resolveMasksAt(base, id => resolvedById?.get(id))
                    : undefined
                const masks = chain && base && resolvedMasks
                    ? resolvedMasks.map((mk, i) => {
                        const owner = chain.get(maskOwner.get(base[i].id) ?? "")
                        if (!owner) return mk
                        const step = elementAffine(chain, owner, resolvedById)
                        if (isIdentityAffine(step)) return mk
                        const t = affineMultiply(step, mk.transform ?? IDENTITY_AFFINE)
                        return { ...mk, transform: [t[0], t[1], t[2], t[3], t[4], t[5]] as [number, number, number, number, number, number] }
                    })
                    : resolvedMasks
                if (!masks || masks.length === 0) {
                    paintSlice(ctx, slice, indexOffset)   // unmasked rather than missing
                    return
                }
                // When every mask only SHRINKS coverage, the masks' bounds contain the whole
                // result and the work can run at that size. Subtract / difference / inverted
                // can put coverage anywhere, so those keep the full frame.
                const bounded = masks.every(mk => !mk.inverted && mk.mode !== "subtract" && mk.mode !== "difference")
                const box = bounded ? maskBounds(masks, userW, userH) : { x: 0, y: 0, width: userW, height: userH }
                if (box.width <= 0 || box.height <= 0) return
                const boxW = Math.max(1, Math.round(box.width * pr))
                const boxH = Math.max(1, Math.round(box.height * pr))
                const layerTex = gpu.createBlankTexture(boxW, boxH, 0, 0, 0, 0)
                if (!layerTex) { paintSlice(ctx, slice, indexOffset); return }
                const layerCtx = new CanvasRenderingContext2D(gpu, { outputTextureId: layerTex, width: boxW, height: boxH })
                layerCtx.scale(pr, pr)
                layerCtx.translate(-box.x, -box.y)
                paintSlice(layerCtx, slice, indexOffset, box)
                // The wrapper mutates its output texture per op: read the id AFTER painting.
                const paintedId = layerCtx.getTextureId()
                const shifted = box.x !== 0 || box.y !== 0
                    ? masks.map(mk => ({ ...mk, transform: shiftMaskTransform(mk.transform, box.x, box.y) }))
                    : masks
                const maskTex = buildMaskCoverage(gpu, shifted, boxW, boxH, pr)
                if (!maskTex) {
                    ctx.drawImage({ textureId: paintedId, width: boxW, height: boxH }, box.x, box.y, box.width, box.height)
                    gpu.releaseTexture(paintedId)
                    return
                }
                const masked = gpu.applyMask(paintedId, maskTex, false)
                gpu.releaseTexture(maskTex)
                gpu.releaseTexture(paintedId)
                if (!masked) return
                ctx.drawImage({ textureId: masked, width: boxW, height: boxH }, box.x, box.y, box.width, box.height)
                gpu.releaseTexture(masked)
            }

            /**
             * A blend-mode member composites against what is UNDER it, which a
             * batched run cannot give it, so it is its own segment. The op rides
             * the CONTEXT, which owns the frame texture; `drawImage` resolves
             * the mode and blits with it.
             */
            const paintBlendSlice = (slice: FrameMember[], indexOffset: number, composite: string) => {
                const prev = ctx.globalCompositeOperation
                ctx.globalCompositeOperation = composite
                try {
                    if (slice[0].maskGroupId !== undefined) paintMaskedSlice(slice, indexOffset)
                    else paintSlice(ctx, slice, indexOffset)
                } finally {
                    ctx.globalCompositeOperation = prev
                }
            }

            // Masks group members together, a blend mode splits them apart: both are
            // "what does this draw need to see".
            const segmentKey = (m: FrameMember | undefined) =>
                m === undefined ? undefined
                    : m.blendComposite ? `blend:${m.id ?? ""}`
                    : m.maskGroupId !== undefined ? `mask:${m.maskGroupId}`
                    : undefined
            let segStart = 0
            for (let i = 0; i <= members.length; i++) {
                const key = segmentKey(members[i])
                const segKey = segmentKey(members[segStart])
                if (i === members.length || key !== segKey) {
                    if (i > segStart) {
                        const slice = members.slice(segStart, i)
                        const composite = slice[0].blendComposite
                        if (composite) paintBlendSlice(slice, segStart, composite)
                        else if (slice[0].maskGroupId !== undefined) paintMaskedSlice(slice, segStart)
                        else paintSlice(ctx, slice, segStart)
                    }
                    segStart = i
                }
            }
        } catch (e) {
            gpu.releaseTexture(ctx.getTextureId())
            if (typeof console !== "undefined") {
                console.warn("[VectorFrame] raster failed:", e instanceof Error ? e.message : String(e))
            }
            return [{ portId: "out-image", output: { type: "empty" } }, videoOut]
        }

        const handle = createGPUImageHandle("vectorframe", ctx.getTextureId(), w, h)
        const imageOut: PortOutput = { portId: "out-image", output: { type: "image", handle } }
        if (unread) imageOut.transient = true
        return [imageOut, videoOut]
    },
}
