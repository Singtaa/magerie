// Frame Scale: scales a Frame AND its contents (Figma's Scale tool for one
// frame). One pure planner for the reducer and NodeGraph's local mirrors.
//
// What scales by `s` (uniform):
//   - node rect + params.width/height (world size)
//   - path anchors (points + handles), stroke width, dash pattern
//   - image member rects (x, y, width, height)
//   - text member origin, fontSize, maxWidth, boxHeight
//   - every Frame State override's pivot + translate (frame-local units);
//     scale / rotation overrides are ratios / angles and stay
//   - a group's mask geometry (world), and its rest transform's pivot +
//     translate (frame-local, #993); its scale, rotation, opacity stay
//   - every ruler guide's position (frame-local)
// What does NOT change: the output resolution. `outputWidth/outputHeight`
// are preserved (stamped from the pre-scale raster size when the frame never
// had an explicit output), so the image output stays pixel-identical. That is
// what makes this a DISPLAY-size change rather than a raster resize.
//
// Rounding: the world size is rounded to whole units once per gesture; the
// member geometry is rewritten from the pre-gesture values (never compounded
// mid-gesture - the live preview is an overlay transform).

import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams, FrameState, FrameKeyframes } from "../../node-types"
import { scaleAnchorDeltas } from "../../vector"
import { rasterDimensions } from "../../nodes/io/vectorFrame"

export const MIN_FRAME_SIDE = 32

export interface FrameScalePlan {
    node: GraphNode
    paths: VectorPath[]
    images: FrameImageElement[]
    texts: TextObject[]
    /** Groups with masks (world geometry) or a rest transform (#993: its
     *  pivot and translate are Frame-local lengths); folders are not here. */
    groups: VectorGroup[]
}

/** `scale`, floored so neither side drops below MIN_FRAME_SIDE; 1 when
 *  invalid. */
export function clampFrameScale(node: { width?: number; height?: number }, scale: number): number {
    const w = node.width ?? 1
    const h = node.height ?? 1
    const minScale = Math.max(MIN_FRAME_SIDE / Math.max(1, w), MIN_FRAME_SIDE / Math.max(1, h))
    if (!Number.isFinite(scale) || scale <= 0) return 1
    return Math.max(minScale, scale)
}

export type FrameScaleAnchor = "topLeft" | "center"

/** Null when the frame is missing or the scale is a no-op. */
export function planFrameScale(graph: Graph, nodeId: string, scale: number, anchor: FrameScaleAnchor = "topLeft"): FrameScalePlan | null {
    const node = graph.nodes.find(n => n.id === nodeId)
    if (!node || node.type !== "vectorFrame") return null
    const s = clampFrameScale(node, scale)
    if (Math.abs(s - 1) < 1e-9) return null
    const params = (node.params ?? {}) as VectorFrameParams & Record<string, unknown>
    const oldW = params.width || node.width || 1
    const oldH = params.height || node.height || 1
    const w = Math.max(MIN_FRAME_SIDE, Math.round(oldW * s))
    const h = Math.max(MIN_FRAME_SIDE, Math.round(oldH * s))
    // Centre: Alt+Shift+F, like the Image node's real-size toggle.
    const ox = anchor === "center" ? node.x + oldW / 2 : node.x
    const oy = anchor === "center" ? node.y + oldH / 2 : node.y
    const nx = anchor === "center" ? Math.round(ox - w / 2) : node.x
    const ny = anchor === "center" ? Math.round(oy - h / 2) : node.y
    const out = params.outputWidth && params.outputHeight
        ? { w: params.outputWidth, h: params.outputHeight }
        : rasterDimensions(params)
    const states = params.states?.map(scaleState(s))
    const nextParams: Record<string, unknown> = {
        ...params,
        width: w,
        height: h,
        outputWidth: out.w,
        outputHeight: out.h,
    }
    if (states) nextParams.states = states
    if (params.keyframes) nextParams.keyframes = scaleKeyframes(params.keyframes, s)
    if (params.guides) nextParams.guides = params.guides.map(g => ({ ...g, at: g.at * s }))

    const sx = (x: number) => ox + (x - ox) * s
    const sy = (y: number) => oy + (y - oy) * s
    const paths: VectorPath[] = []
    for (const p of graph.annotations?.paths ?? []) {
        if (p.frameId !== nodeId) continue
        paths.push({
            ...p,
            anchors: p.anchors.map(a => ({
                ...a,
                x: sx(a.x), y: sy(a.y),
                inDx: a.inDx * s, inDy: a.inDy * s,
                outDx: a.outDx * s, outDy: a.outDy * s,
            })),
            style: {
                ...p.style,
                strokeWidth: p.style.strokeWidth * s,
                ...(p.style.strokeDasharray ? { strokeDasharray: p.style.strokeDasharray.map(n => n * s) } : {}),
            },
        })
    }
    const images: FrameImageElement[] = []
    for (const el of graph.annotations?.images ?? []) {
        if (el.frameId !== nodeId) continue
        images.push({ ...el, x: sx(el.x), y: sy(el.y), width: el.width * s, height: el.height * s })
    }
    const texts: TextObject[] = []
    for (const t of graph.annotations?.texts ?? []) {
        if (t.frameId !== nodeId) continue
        texts.push({
            ...t,
            x: sx(t.x), y: sy(t.y),
            fontSize: Math.max(1, t.fontSize * s),
            ...(t.maxWidth !== undefined ? { maxWidth: t.maxWidth * s } : {}),
            ...(t.boxHeight !== undefined ? { boxHeight: t.boxHeight * s } : {}),
        })
    }
    const groups: VectorGroup[] = []
    for (const g of graph.annotations?.groups ?? []) {
        if (g.frameId !== nodeId || (!g.masks && !g.transform)) continue
        groups.push({
            ...g,
            ...(g.transform ? {
                transform: {
                    ...g.transform,
                    pivot: { x: g.transform.pivot.x * s, y: g.transform.pivot.y * s },
                    translate: { x: g.transform.translate.x * s, y: g.transform.translate.y * s },
                },
            } : {}),
            ...(g.masks ? { masks: g.masks.map(mk => ({
                ...mk,
                anchors: mk.anchors.map(a => ({
                    ...a,
                    x: sx(a.x), y: sy(a.y),
                    inDx: a.inDx * s, inDy: a.inDy * s,
                    outDx: a.outDx * s, outDy: a.outDy * s,
                })),
            })) } : {}),
        })
    }
    return {
        node: { ...node, x: nx, y: ny, width: w, height: h, params: nextParams },
        paths,
        images,
        texts,
        groups,
    }
}

/** Pivot, translate, stroke width and morph
 *  deltas are lengths and scale with the frame; the rest is invariant. */
function scaleKeyframes(kf: FrameKeyframes, s: number): FrameKeyframes {
    const tracks: FrameKeyframes["tracks"] = {}
    for (const [id, tr] of Object.entries(kf.tracks)) {
        tracks[id] = {
            ...tr,
            ...(tr.pivot ? { pivot: { x: tr.pivot.x * s, y: tr.pivot.y * s } } : {}),
            ...(tr.translate ? { translate: tr.translate.map(k => ({ ...k, v: { x: k.v.x * s, y: k.v.y * s } })) } : {}),
            ...(tr.strokeWidth ? { strokeWidth: tr.strokeWidth.map(k => ({ ...k, v: k.v * s })) } : {}),
            ...(tr.anchors ? { anchors: tr.anchors.map(k => ({ ...k, v: scaleAnchorDeltas(k.v, s) })) } : {}),
        }
    }
    return { ...kf, tracks }
}

/** Overrides live in frame-local units: pivot + translate scale with the
 *  frame, scale/rotation/opacity/visible are invariant. */
function scaleState(s: number): (state: FrameState) => FrameState {
    return (state) => {
        const overrides: FrameState["overrides"] = {}
        for (const [id, o] of Object.entries(state.overrides ?? {})) {
            overrides[id] = o.transform
                ? {
                    ...o,
                    transform: {
                        ...o.transform,
                        pivot: { x: o.transform.pivot.x * s, y: o.transform.pivot.y * s },
                        translate: { x: o.transform.translate.x * s, y: o.transform.translate.y * s },
                    },
                }
                : o
        }
        return { ...state, overrides }
    }
}

export function applyFrameScalePlan(graph: Graph, plan: FrameScalePlan): Graph {
    const pathById = new Map(plan.paths.map(p => [p.id, p]))
    const imageById = new Map(plan.images.map(el => [el.id, el]))
    const textById = new Map(plan.texts.map(t => [t.id, t]))
    const groupById = new Map(plan.groups.map(g => [g.id, g]))
    const ann = graph.annotations
    return {
        ...graph,
        nodes: graph.nodes.map(n => (n.id === plan.node.id ? plan.node : n)),
        annotations: {
            ...ann,
            strokes: ann?.strokes ?? [],
            paths: ann?.paths?.map(p => pathById.get(p.id) ?? p),
            images: ann?.images?.map(el => imageById.get(el.id) ?? el),
            texts: ann?.texts?.map(t => textById.get(t.id) ?? t),
            groups: ann?.groups?.map(g => groupById.get(g.id) ?? g),
        },
    }
}
