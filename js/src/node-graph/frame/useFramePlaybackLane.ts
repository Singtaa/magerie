// Native playback lane: a Frame animates without React.
//
// Through React, playback is a `setState` every ~33 ms: NodeGraph re-renders
// whole, the overlay rebuilds every member's geometry, and React reconciles
// ~100 Path elements. Measured on demo-happy2016 (93 members), that is 28
// NodeGraph renders a second at ~16 ms each, close to half the main thread,
// so the board stutters under a pan while the animation plays ("panning the
// board becomes super laggy").
//
// So playback leaves React. React renders the frame's members ONCE, when
// playback starts; every tick after that resolves the animation and writes the
// result straight onto the native elements React already created: `setPath`
// for geometry, the paint setters for an animated fill / stroke / opacity, and
// a fresh coverage texture for an animated mask.
//
// Two invariants make that safe:
//   1. The render lists come from the SAME builder the authoring lane uses
//      (frameRenderItems.ts), so a playing frame and an idle one can never
//      disagree about geometry, paint order, clip space or mask grouping.
//   2. A frame in the lane is rendered STRUCTURALLY COMPLETE: members that
//      resolve invisible are emitted with an empty `d` instead of culled, and
//      no member gets an `xf` wrapper. The lane can only rewrite elements that
//      exist, and a stale native transform under absolute geometry would apply
//      the override twice.
//
// It covers all three member kinds. A path resolves into one `d` string; an
// image or a text resolves into LAYOUT - a position, a box, an opacity, a
// transform - so those go through `frameMemberPlacement`, the same functions
// the React views place themselves with, and land on the member's wrapper
// element (#640). Every Lottie import is paths; images and text are the
// hand-authored cases.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { BoxElement, Element, PathElement } from "../../magerie"
import { parseAngle, parseTransformOrigin } from "../../reconciler"
import { resolveColor } from "../../styles"
import type { VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { buildFrameRenderLists, headPathStyle, type FrameRect } from "./frameRenderItems"
import { imageMemberPlacement, textMemberPlacement, type MemberPlacement } from "./frameMemberPlacement"
import { buildFrameMaskCoverage, maskCoverageKey, quantizeCoverageScale } from "./useFrameMaskTextures"
import type { FrameRenderItem, FrameStateRenderData } from "./types"

/** Test id prefix of a committed member path (VectorPenOverlay's VectorPathView). */
const VECTOR_PATH_TEST_ID_PREFIX = "vector-path-"
/** Its line-end heads (BoardVectorContent's VectorHeadsView). */
const headsTestId = (id: string) => `vector-path-heads-${id}`
/** Test ids of the two layout-placed member kinds' wrapper Views. */
const imageTestId = (id: string) => `frame-image-${id}`
const textTestId = (id: string) => `text-object-${id}`
/** Test id of a masked group's wrapper View (VectorPenOverlay's renderMaskedRuns). */
const maskWrapperTestId = (frameId: string, groupId: string) => `vector-mask-${frameId}-${groupId}`

const TRANSPARENT = { r: 0, g: 0, b: 0, a: 0 }

/** Everything the lane reads at tick time. Held in a ref by the caller so a
 *  tick never depends on a React render having happened. */
export interface FramePlaybackLaneSources {
    paths: readonly VectorPath[]
    groups: readonly VectorGroup[]
    images: readonly FrameImageElement[]
    texts: readonly TextObject[]
    clips: Map<string, FrameRect> | undefined
    /** Live board zoom (read at tick time) - the coverage texture is
     *  rasterised at this scale, exactly as useFrameMaskTextures does it. */
    viewportScale?: { value: unknown }
}

export interface FramePlaybackLane {
    /** True when this frame's members are all kinds the lane can write. */
    applies(frameId: string): boolean
    /** Record what React just rendered, so the first tick only rewrites what
     *  actually changed (and a static mask keeps React's texture). */
    seed(frameId: string, data: FrameStateRenderData): void
    /** Write one tick's resolved animation onto the native elements.
     *  `pathsOnly` skips the mask coverage - the final landing push uses it,
     *  since `reset` has already handed the mask textures back to React. */
    push(frameId: string, data: FrameStateRenderData, pathsOnly?: boolean): void
    /** Playback ended: drop the caches and release the textures the lane owns.
     *  Safe only because the stop render rebuilds the frame's coverage
     *  unconditionally - see `laneEpoch`. */
    reset(): void
}

interface MaskEntry { key: string; tex: string | null }

export function useFramePlaybackLane(sourcesRef: MutableRefObject<FramePlaybackLaneSources>): FramePlaybackLane {
    // id -> last value WRITTEN by the lane. `style` compares by reference:
    // frameRenderItems caches one style object per (path, paint) pair, so a
    // frame whose paint is static never re-sends colours.
    const pathCacheRef = useRef(new Map<string, { d: string; heads?: string; style: unknown }>())
    // id -> last placement WRITTEN, compared field by field (the object is
    // rebuilt every tick, so reference equality would never hold).
    const placeCacheRef = useRef(new Map<string, MemberPlacement>())
    const maskCacheRef = useRef(new Map<string, MaskEntry>())

    // Every member kind is writable now (#640); the hook keeps the predicate so
    // a future kind can opt out in one place instead of at every call site.
    const applies = useCallback((_frameId: string) => true, [])

    /** Shared by seed and push: build this frame's items at `data`. */
    const build = useCallback((frameId: string, data: FrameStateRenderData) => {
        const src = sourcesRef.current
        const one = new Map<string, FrameStateRenderData>([[frameId, data]])
        const lists = buildFrameRenderLists({
            paths: src.paths,
            groups: src.groups,
            frameImages: src.images,
            frameTexts: src.texts,
            frameClips: src.clips,
            frameStateData: one,
            onlyFrameId: frameId,
        })
        const items = lists.clipGroups.find(g => g.frameId === frameId)?.items
            ?? lists.flatFrames.find(g => g.frameId === frameId)?.items
        return { items, masks: lists.frameMasks.get(frameId), rect: src.clips?.get(frameId), scale: quantizeCoverageScale((src.viewportScale?.value as number) || 1) }
    }, [sourcesRef])

    const seed = useCallback((frameId: string, data: FrameStateRenderData) => {
        const { items, masks, rect, scale } = build(frameId, data)
        const pathCache = pathCacheRef.current
        pathCache.clear()
        const placeCache = placeCacheRef.current
        placeCache.clear()
        for (const it of items ?? []) {
            if ("path" in it) { pathCache.set(it.path.id, { d: it.path.d, heads: it.path.heads, style: it.path.style }); continue }
            const p = placementOf(it)
            if (p) placeCache.set(p.id, p.placement)
        }
        const maskCache = maskCacheRef.current
        maskCache.clear()
        if (masks && rect) {
            // Key only - no texture. React already built and owns these; the
            // lane takes a group over the first time its coverage changes.
            for (const [groupId, resolved] of masks) {
                maskCache.set(groupId, { key: coverageKey(resolved, rect, scale), tex: null })
            }
        }
    }, [build])

    const push = useCallback((frameId: string, data: FrameStateRenderData, pathsOnly?: boolean) => {
        const { items, masks, rect, scale } = build(frameId, data)
        if (!items) return
        const cache = pathCacheRef.current
        const placeCache = placeCacheRef.current
        for (const it of items) {
            if (!("path" in it)) {
                const m = placementOf(it)
                if (m) { writePlacement(m.id, m.testId, m.placement, placeCache); }
                continue
            }
            const p = it.path
            const prev = cache.get(p.id)
            if (prev && prev.d === p.d && prev.heads === p.heads && prev.style === p.style) continue
            const el = magerie.findElementByTestId(VECTOR_PATH_TEST_ID_PREFIX + p.id) as PathElement | undefined
            // Not mounted yet (the first tick can beat React's commit) - leave
            // the cache alone so the next tick writes it.
            if (!el) continue
            if (!prev || prev.d !== p.d) el.setPath(p.d)
            if (!prev || prev.style !== p.style) {
                const st = p.style as { fill?: string; stroke?: string; strokeWidth?: number; opacity?: number }
                el.setFill(resolveColor(st.fill) ?? TRANSPARENT)
                el.setStroke(resolveColor(st.stroke) ?? TRANSPARENT)
                el.setStrokeWidth(st.strokeWidth ?? 0)
                el.setOpacity(st.opacity ?? 1)
            }
            if (p.heads !== undefined) {
                const hel = magerie.findElementByTestId(headsTestId(p.id)) as PathElement | undefined
                if (hel) {
                    if (!prev || prev.heads !== p.heads) hel.setPath(p.heads)
                    if (!prev || prev.style !== p.style) {
                        const hs = headPathStyle(p.style) as { fill?: string; opacity?: number }
                        hel.setFill(resolveColor(hs.fill) ?? TRANSPARENT)
                        hel.setOpacity(hs.opacity ?? 1)
                    }
                }
            }
            cache.set(p.id, { d: p.d, heads: p.heads, style: p.style })
        }
        if (pathsOnly || !masks || !rect) return
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        const maskCache = maskCacheRef.current
        for (const [groupId, resolved] of masks) {
            const key = coverageKey(resolved, rect, scale)
            const prev = maskCache.get(groupId)
            if (prev && prev.key === key) continue
            const el = magerie.findElementByTestId(maskWrapperTestId(frameId, groupId)) as BoxElement | undefined
            if (!el) continue
            const tex = buildFrameMaskCoverage(resolved, rect, scale)
            if (!tex) continue
            el.setMaskTextureId(tex)
            if (prev?.tex && gpu) gpu.releaseTexture(prev.tex)
            maskCache.set(groupId, { key, tex })
        }
    }, [build])

    const reset = useCallback(() => {
        pathCacheRef.current.clear()
        placeCacheRef.current.clear()
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        for (const entry of maskCacheRef.current.values()) {
            if (entry.tex && gpu) gpu.releaseTexture(entry.tex)
        }
        maskCacheRef.current.clear()
    }, [])

    return useRefStable({ applies, seed, push, reset })
}

/** An image / text item's placement plus the element that carries it. */
function placementOf(it: FrameRenderItem): { id: string; testId: string; placement: MemberPlacement } | null {
    if ("image" in it) {
        const r = it.image
        return { id: r.el.id, testId: imageTestId(r.el.id), placement: imageMemberPlacement(r.el, r.localX, r.localY, r.offsetX, r.offsetY, r.override) }
    }
    if ("text" in it) {
        const r = it.text
        return { id: r.el.id, testId: textTestId(r.el.id), placement: textMemberPlacement(r.el, r.localX, r.localY, r.offsetX, r.offsetY, r.override) }
    }
    return null
}

/** Same fields the React views set, written straight onto the wrapper. */
function writePlacement(id: string, testId: string, next: MemberPlacement, cache: Map<string, MemberPlacement>): void {
    const prev = cache.get(id)
    if (prev && samePlacement(prev, next)) return
    const el = magerie.findElementByTestId(testId)
    // Not mounted (an image whose texture has not resolved, or React has not
    // committed yet): leave the cache alone so the next tick writes it.
    if (!el) return
    if (!prev || prev.left !== next.left) el.setPositionValue(magerie.Edge.Left, next.left)
    if (!prev || prev.top !== next.top) el.setPositionValue(magerie.Edge.Top, next.top)
    if (next.width !== undefined && (!prev || prev.width !== next.width)) el.setWidth(next.width)
    if (next.height !== undefined && (!prev || prev.height !== next.height)) el.setHeight(next.height)
    // Hidden paints nothing rather than unmounting: the element has to stay so
    // the lane can bring it back (the views mount it for exactly that reason).
    const alpha = next.hidden ? 0 : next.opacity
    if (!prev || (prev.hidden ? 0 : prev.opacity) !== alpha) el.setOpacity(alpha)
    if (!prev || !sameTransform(prev, next)) applyPlacementTransform(el, next)
    cache.set(id, next)
}

function samePlacement(a: MemberPlacement, b: MemberPlacement): boolean {
    return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height
        && a.hidden === b.hidden && a.opacity === b.opacity && sameTransform(a, b)
}

function sameTransform(a: MemberPlacement, b: MemberPlacement): boolean {
    const x = a.transform, y = b.transform
    if (x !== y) {
        if (!x || !y || x.length !== y.length) return false
        for (let i = 0; i < x.length; i++) if (JSON.stringify(x[i]) !== JSON.stringify(y[i])) return false
    }
    return a.transformOrigin?.[0] === b.transformOrigin?.[0] && a.transformOrigin?.[1] === b.transformOrigin?.[1]
}

/**
 * Flatten the op list the way the RECONCILER does and set it natively.
 *
 * `parseAngle` and `parseTransformOrigin` come from the reconciler itself:
 * they decide what a bare number means and where an absent origin sits, and a
 * second opinion on either is a lane that places a member a few degrees or
 * half a box away from where a React commit would.
 */
function applyPlacementTransform(el: Element, p: MemberPlacement): void {
    let tx = 0, ty = 0, sx = 1, sy = 1, rot = 0, skX = 0, skY = 0
    for (const op of p.transform ?? []) {
        if ("translateX" in op) tx += op.translateX
        else if ("translateY" in op) ty += op.translateY
        else if ("scale" in op) { sx *= op.scale; sy *= op.scale }
        else if ("scaleX" in op) sx *= op.scaleX
        else if ("scaleY" in op) sy *= op.scaleY
        else if ("rotate" in op) rot += parseAngle(op.rotate)
        else if ("rotateZ" in op) rot += parseAngle(op.rotateZ)
        else if ("skewX" in op) skX += parseAngle(op.skewX)
        else if ("skewY" in op) skY += parseAngle(op.skewY)
    }
    const [ox, oy] = parseTransformOrigin(p.transformOrigin)
    el.setTransform(tx, ty, sx, sy, rot, skX, skY, ox, oy)
}

function coverageKey(resolved: Parameters<typeof maskCoverageKey>[0], rect: FrameRect, scale: number): string {
    return `s${scale}|${Math.round(rect.width)}x${Math.round(rect.height)}|${maskCoverageKey(resolved)}`
}

/** One stable object for the lane's whole lifetime (its methods already are). */
function useRefStable(lane: FramePlaybackLane): FramePlaybackLane {
    const ref = useRef<FramePlaybackLane | null>(null)
    if (!ref.current) ref.current = lane
    else Object.assign(ref.current, lane)
    return ref.current
}
