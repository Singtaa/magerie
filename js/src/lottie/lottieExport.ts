// Lottie exporter (K-P3, #634, docs/frame-keyframes-design.md § 6).
//
// Pure: a Frame's frame-local members + its Keyframes tracks (or a sampled
// animation for States mode) -> a bodymovin JSON. One shape layer per path
// member, in paint order. A group with a rest transform or animation (#993)
// is a precomp whose ks is the group's own (#995), its members inside;
// folder groups flatten. The layer's anchor point IS the member's pivot and its position
// starts there, so layer space equals frame-pixel space and the path's
// anchors go in unchanged. Track values map back 1:1: position = pivot +
// translate, scale * 100, rotation in degrees, opacity * 100; segment eases
// become the outgoing key's o/i handles, hold -> h:1. Visibility has no
// Lottie channel: the first on/off pair becomes the layer's ip/op; further
// toggles are counted as approximated. Text and image members are counted
// as skipped (v1). Line-end heads export as a filled group in the stroke's
// paint where they hold still; one on a trimmed, morphed or width-keyed path
// is counted as skipped, since Lottie cannot carry it along.

import { paintToSolid, isGradientPaint } from "../graph-model"
import { EASE_IN_OUT, IDENTITY_AFFINE, affineApply, anchorBoxCentre, evaluateTracks, resolveMemberTracks, groupAffine, groupAnimationPivot, groupTransformIsIdentity, trsAffine } from "../pipeline-core"
import type { Affine, ResolvedElementState } from "../pipeline-core"
import { contourRanges, morphAnchors, posedAnchors, vectorPathBounds, gradientPaintBox, applyMarkers, hasMarkers, markerReach } from "../vector"
import type { VectorAnchor, VectorGradientPaint, VectorGroupTransform } from "../graph-model"
import type { KeyEase, Keyframe, MemberKeyTracks } from "../node-types"
import type { TrimValue } from "../vector"
import type {
    LottieAnimation,
    LottieAsset,
    LottieKeyframe,
    LottieLayer,
    LottieProperty,
    LottieShape,
    LottieExportGroup,
    LottieExportInput,
    LottieExportMember,
    LottieExportResult,
    LottieExportStats,
} from "./types"
import { parseHex } from "../utils"

const r3 = (n: number) => Math.round(n * 1000) / 1000

/** A hex colour as Lottie's rounded colour triple + alpha, or null for "none" / junk. */
function lottieColour(hex: string): { c: [number, number, number]; a: number } | null {
    const p = parseHex(hex)
    return p ? { c: [r3(p.r), r3(p.g), r3(p.b)], a: p.a } : null
}

/**
 * A gradient paint as the geometry + ramp half of a `gf` / `gs` shape
 * (#639 phase A5). `box` is the member's paint box in LAYER pixels, which is
 * frame-pixel space (the layer's anchor is the member's pivot and its position
 * starts there).
 *
 * Lottie's gradient geometry is TWO POINTS and projects isotropically onto
 * `e - s`. The model's is an angle (linear) or a centre (radial) over the
 * paint box, because a box-relative paint survives a move and a scale of the
 * member - and the ramp is evaluated in the box's UNIT SQUARE and then
 * stretched to it. The two agree exactly on a square box, and on a linear ramp
 * whose angle is a multiple of 90 degrees; `approximated` says when they do
 * not, so the loss reporter can name it instead of the file quietly differing.
 *
 * Colours go in as Lottie packs them: `[pos, r, g, b] x n`, then `[pos, a] x n`
 * as a SEPARATE alpha ramp when any stop is translucent - which is also where
 * the importer reads a stop's alpha from. The shape's own `o` stays 100: the
 * importer folds `o` into the stop colours, so carrying opacity in both places
 * would square it on a round trip.
 */
function gradientGeometry(
    paint: VectorGradientPaint,
    box: { x: number; y: number; width: number; height: number },
): { t: number; g: { p: number; k: LottieProperty<number[]> }; s: LottieProperty; e: LottieProperty<number[]>; approximated: boolean } {
    const stops = [...paint.stops].sort((x, y) => x.position - y.position)
    const colours: number[] = []
    const alphas: number[] = []
    let translucent = false
    for (const st of stops) {
        const c = lottieColour(st.color) ?? { c: [0, 0, 0] as [number, number, number], a: 1 }
        const alpha = c.a * (st.alpha ?? 1)
        colours.push(r3(st.position), ...c.c)
        alphas.push(r3(st.position), r3(alpha))
        if (alpha < 1) translucent = true
    }
    const radial = paint.kind === "radial"
    // Linear rotates about the box CENTRE (the kernel's fixed 0.5, 0.5);
    // `center` is radial-only, which is also all `paintToRamp` ever sets.
    const cx = box.x + (radial ? paint.center?.x ?? 0.5 : 0.5) * box.width
    const cy = box.y + (radial ? paint.center?.y ?? 0.5 : 0.5) * box.height
    const square = Math.abs(box.width - box.height) < 0.5
    let start: number[]
    let end: number[]
    let approximated: boolean
    if (radial) {
        // Lottie's radial is a CIRCLE of radius |e - s|; the model's spans the
        // box, so it is an ellipse unless the box is square.
        start = [r3(cx), r3(cy)]
        end = [r3(cx + box.width / 2), r3(cy)]
        approximated = !square
    } else {
        const ang = paint.angle ?? 0
        const dx = (Math.cos(ang) * box.width) / 2
        const dy = (Math.sin(ang) * box.height) / 2
        start = [r3(cx - dx), r3(cy - dy)]
        end = [r3(cx + dx), r3(cy + dy)]
        const axisAligned = Math.abs(Math.sin(2 * ang)) < 1e-6
        approximated = !square && !axisAligned
    }
    return {
        t: radial ? 2 : 1,
        g: { p: stops.length, k: staticProp(translucent ? [...colours, ...alphas] : colours) as LottieProperty<number[]> },
        s: staticProp(start),
        e: staticProp(end) as LottieProperty<number[]>,
        approximated,
    }
}

function easeHandles(ease: KeyEase | undefined): Pick<LottieKeyframe, "i" | "o" | "h"> {
    const e = ease ?? EASE_IN_OUT
    if (e.kind === "hold") return { h: 1 }
    if (e.kind === "linear") return { o: { x: [0], y: [0] }, i: { x: [1], y: [1] } }
    return { o: { x: [r3(e.x1)], y: [r3(e.y1)] }, i: { x: [r3(e.x2)], y: [r3(e.y2)] } }
}

function animated<V>(keys: readonly Keyframe<V>[], fps: number, map: (v: V) => number[]): LottieProperty {
    if (keys.length === 1) return { a: 0, k: map(keys[0].v) }
    return {
        a: 1,
        k: keys.map((k, i) => ({ t: Math.round(k.t * fps), s: map(k.v), ...(i < keys.length - 1 ? easeHandles(k.ease) : {}) })),
    }
}

function staticProp(v: number[]): LottieProperty { return { a: 0, k: v } }

/** Sample a resolved-state function into per-frame linear tracks (States mode). */
export function sampleAnimationToTracks(
    resolve: (t: number) => ReadonlyMap<string, ResolvedElementState> | undefined,
    memberIds: readonly string[],
    fps: number,
    duration: number,
): Record<string, MemberKeyTracks> {
    const out: Record<string, MemberKeyTracks> = {}
    const frames = Math.max(1, Math.round(duration * fps))
    for (let f = 0; f <= frames; f++) {
        const t = f / fps
        const res = resolve(t)
        if (!res) continue
        for (const id of memberIds) {
            const r = res.get(id)
            if (!r) continue
            const tr = out[id] ?? (out[id] = { pivot: { ...r.transform.pivot }, translate: [], scale: [], rotation: [], opacity: [], visible: [] })
            const lin: KeyEase = { kind: "linear" }
            tr.translate!.push({ t, v: { ...r.transform.translate }, ease: lin })
            tr.scale!.push({ t, v: { ...r.transform.scale }, ease: lin })
            tr.rotation!.push({ t, v: r.transform.rotation, ease: lin })
            tr.opacity!.push({ t, v: r.opacity, ease: lin })
            const vis = tr.visible!
            if (vis.length === 0 || vis[vis.length - 1].v !== r.visible) vis.push({ t, v: r.visible })
        }
    }
    return out
}

export function exportLottie(input: LottieExportInput): LottieExportResult {
    const k = input.pixelsPerUnit
    const fps = Math.max(1, Math.round(input.fps))
    const op = Math.max(1, Math.round(input.duration * fps))
    const stats: LottieExportStats = { layers: 0, keyedChannels: 0, approximatedVisibility: 0, approximatedGradients: 0, groupOpacity: 0, skipped: {} }
    const tracks = input.tracks ?? {}

    const t2 = (keys: readonly Keyframe<{ x: number; y: number }>[] | undefined, map: (v: { x: number; y: number }) => number[], fallback: number[]) =>
        keys && keys.length > 0 ? animated(keys, fps, map) : staticProp(fallback)
    const t1 = (keys: readonly Keyframe<number>[] | undefined, map: (v: number) => number[], fallback: number[]) =>
        keys && keys.length > 0 ? animated(keys, fps, map) : staticProp(fallback)
    /** A layer transform from a track, about `pivot`; identity when unkeyed.
     *  `opacityScale` folds a rest opacity into its keys: a group's into its
     *  precomp, a member's (#998) into its own layer. */
    const trackKs = (tr: MemberKeyTracks | undefined, pivot: { x: number; y: number }, opacityScale = 1): LottieLayer["ks"] => {
        const px = { x: pivot.x * k, y: pivot.y * k }
        for (const ch of ["translate", "scale", "rotation", "opacity"] as const) if ((tr?.[ch]?.length ?? 0) > 1) stats.keyedChannels++
        return {
            a: staticProp([r3(px.x), r3(px.y)]),
            p: t2(tr?.translate, v => [r3(px.x + v.x * k), r3(px.y + v.y * k)], [r3(px.x), r3(px.y)]),
            s: t2(tr?.scale, v => [r3(v.x * 100), r3(v.y * 100)], [100, 100]),
            r: t1(tr?.rotation, v => [r3((v * 180) / Math.PI)], [0]) as LottieProperty<number>,
            o: t1(tr?.opacity, v => [r3(v * opacityScale * 100)], [r3(opacityScale * 100)]) as LottieProperty<number>,
        }
    }
    /** Visibility -> in / out; null when the track never shows it. */
    const inOut = (vis: readonly Keyframe<boolean>[] | undefined): { ip: number; op: number } | null => {
        if (!vis || vis.length === 0) return { ip: 0, op }
        const sorted = [...vis].sort((a, b) => a.t - b.t)
        const firstOn = sorted[0].v ? sorted[0] : sorted.find(v => v.v)
        if (!firstOn) return null
        const off = sorted.find(v => !v.v && v.t > firstOn.t)
        const toggles = sorted.filter((v, j) => j > 0 && v.v !== sorted[j - 1].v).length
        if (toggles > 2) stats.approximatedVisibility++
        stats.keyedChannels++
        return { ip: Math.round(firstOn.t * fps), op: off ? Math.round(off.t * fps) : op }
    }

    // Paint order is bottom-up; Lottie lists the TOP layer first. Labels
    // number the PATH members in paint order ("Path 1" is painted first).
    const paintOrder = [...input.members]
    const pathNo = new Map<string, number>()
    let pn = 0
    for (const m of paintOrder) if (m.kind !== "image" && m.kind !== "text") pathNo.set(m.id, ++pn)

    const memberOf = new Map<LottieLayer, LottieExportMember>()
    /** One member's shape layer (no `ind` yet), or null when nothing of it draws. */
    const memberLayer = (m: LottieExportMember): LottieLayer | null => {
        if (m.kind === "image" || m.kind === "text") { stats.skipped[m.kind] = (stats.skipped[m.kind] ?? 0) + 1; return null }
        if (m.anchors.length === 0) return null
        const tr = tracks[m.id]
        const pivot = tr?.pivot ?? m.pivot ?? { x: 0, y: 0 }
        // Path contours in frame px.
        const shapes: LottieShape[] = []
        const bezierOf = (list: readonly VectorAnchor[], s: number, e: number, closed = m.closed) => {
            const a = list.slice(s, e + 1)
            return {
                c: closed,
                v: a.map(p => [r3(p.x * k), r3(p.y * k)]),
                i: a.map(p => [r3(p.inDx * k), r3(p.inDy * k)]),
                o: a.map(p => [r3(p.outDx * k), r3(p.outDy * k)]),
            }
        }
        // Path morph (#636): `anchors` keys export as animated ks per contour
        // (base + delta at each key, the value wrapped in a one-element array).
        const morphKeys = tr?.anchors && tr.anchors.length > 1 ? tr.anchors : undefined
        if (morphKeys) stats.keyedChannels++
        // Arc keys pose the anchors again (vector/arc.ts posedAnchors); they win over a morph.
        const arcKeys = m.arc && tr?.arc && tr.arc.length > 0 ? tr.arc : undefined
        if (arcKeys && arcKeys.length > 1) stats.keyedChannels++
        const headCount = (m.style.startMarker ? 1 : 0) + (m.style.endMarker ? 1 : 0)
        const strokesAt0 = (tr?.stroke?.[0]?.v ?? m.style.stroke) !== "none" && (tr?.strokeWidth?.[0]?.v ?? m.style.strokeWidth) > 0
        const headsMove = !!(tr?.trim?.length || morphKeys || arcKeys || (tr?.strokeWidth && tr.strokeWidth.length > 1))
        // A closed path shows heads only where a trim opens it.
        if (headCount > 0 && strokesAt0 && headsMove && (!m.closed || !!tr?.trim?.length)) stats.skipped.arrowhead = (stats.skipped.arrowhead ?? 0) + headCount
        const marked = headCount > 0 && strokesAt0 && !headsMove
            ? applyMarkers(m.anchors, m.closed, { strokeWidth: tr?.strokeWidth?.[0]?.v ?? m.style.strokeWidth, strokeCap: m.style.strokeCap, strokeJoin: m.style.strokeJoin, startMarker: m.style.startMarker, endMarker: m.style.endMarker })
            : undefined
        if (arcKeys) {
            // One held shape per frame: a tween can change the vertex count
            // (a pie to a ring), which a Lottie shape key can not tween.
            const poses = arcKeys.length === 1
                ? [posedAnchors(m, { arc: arcKeys[0].v })]
                : Array.from({ length: op + 1 }, (_, f) => posedAnchors(m, resolveMemberTracks(tr, f / fps, undefined)))
            const ranges = poses.map(p => contourRanges(p.anchors))
            const contours = Math.max(...ranges.map(r => r.length))
            for (let c = 0; c < contours; c++) {
                // A frame without this contour (a ring's inner one) draws none.
                const at = (f: number) => {
                    const r = ranges[f][c]
                    return r ? bezierOf(poses[f].anchors, r[0], r[1], poses[f].closed) : { c: false, v: [], i: [], o: [] }
                }
                shapes.push(poses.length === 1
                    ? { ty: "sh", ks: { a: 0, k: at(0) } }
                    : { ty: "sh", ks: { a: 1, k: poses.map((_, f) => ({ t: f, s: [at(f)], h: 1 })) } as never })
            }
        } else if (morphKeys) {
            for (const [s, e] of contourRanges(m.anchors)) {
                shapes.push({ ty: "sh", ks: { a: 1, k: morphKeys.map((key, i) => ({
                    t: Math.round(key.t * fps), s: [bezierOf(morphAnchors(m.anchors, key.v), s, e)], ...(i < morphKeys.length - 1 ? easeHandles(key.ease) : {}),
                })) } as never })
            }
        } else {
            // Cut back under the heads, as the board draws it.
            const geo = marked ? marked.anchors : m.anchors
            for (const [s, e] of contourRanges(geo)) shapes.push({ ty: "sh", ks: { a: 0, k: bezierOf(geo, s, e, marked ? false : m.closed) } })
        }
        // Trim path (#635): a tm modifier after the geometry, before the styles.
        if (tr?.trim && tr.trim.length > 0) {
            const keys = tr.trim
            const chan = (pick: (v: TrimValue) => number) => keys.length === 1 ? staticProp([r3(pick(keys[0].v))]) : animated(keys, fps, v => [r3(pick(v))])
            shapes.push({ ty: "tm", s: chan(v => v.start * 100) as LottieProperty<number>, e: chan(v => v.end * 100) as LottieProperty<number>, o: chan(v => v.offset * 360) as LottieProperty<number>, m: 1 } as LottieShape)
            stats.keyedChannels++
        }
        // Paint channels (#635): a keyed field is exported animated (c + o
        // from the hex keys, w from the width keys); the first key decides
        // whether the style exists at all.
        const fillKeys = tr?.fill, strokeKeys = tr?.stroke, widthKeys = tr?.strokeWidth
        const fillHex = fillKeys && fillKeys.length > 0 ? fillKeys[0].v : m.style.fill
        const strokeHex = strokeKeys && strokeKeys.length > 0 ? strokeKeys[0].v : m.style.stroke
        const width0 = widthKeys && widthKeys.length > 0 ? widthKeys[0].v : m.style.strokeWidth
        const fill = fillHex !== "none" ? lottieColour(paintToSolid(fillHex)) : null
        const stroke = strokeHex !== "none" && width0 > 0 ? lottieColour(paintToSolid(strokeHex)) : null
        // Gradient paints (#639 A5) export as gf / gs. A KEYED colour wins, the
        // same rule the board and the raster apply: paint keys hold colours, so
        // a keyed member exports the ramp's flat stand-in rather than a
        // gradient that would ignore its own animation.
        const fillRamp = fillKeys && fillKeys.length > 0 ? undefined : isGradientPaint(m.style.fill) ? m.style.fill : undefined
        const strokeRamp = strokeKeys && strokeKeys.length > 0 ? undefined : isGradientPaint(m.style.stroke) ? m.style.stroke : undefined
        // The paint box the ramps span, in LAYER pixels - the same box
        // `gradientPaintBox` gives the board and the raster, so lottie-web
        // draws the gradient over the box Magerie drew it over.
        const bb = fillRamp || strokeRamp ? vectorPathBounds({ id: m.id, anchors: m.anchors, closed: m.closed, style: m.style }) : null
        const boxPx = bb ? gradientPaintBox(
            { x: bb.minX * k, y: bb.minY * k, width: (bb.maxX - bb.minX) * k, height: (bb.maxY - bb.minY) * k },
            m.style.strokeWidth * k,
            strokeRamp !== undefined,
            hasMarkers(m.style) ? markerReach({ ...m.style, strokeWidth: m.style.strokeWidth * k }) : 0,
        ) : null
        const usableFillRamp = boxPx && boxPx.width > 0 && boxPx.height > 0 ? fillRamp : undefined
        const usableStrokeRamp = boxPx && boxPx.width > 0 && boxPx.height > 0 ? strokeRamp : undefined
        const colourProps = (keys: readonly Keyframe<string>[] | undefined, hex: { c: [number, number, number]; a: number }) => {
            if (!keys || keys.length < 2) return { c: staticProp([...hex.c, 1]) as LottieProperty<number[]>, o: staticProp([r3(hex.a * 100)]) as LottieProperty<number> }
            const parsed = keys.map(kk => lottieColour(kk.v) ?? hex)
            const c = animated(keys.map((kk, i) => ({ ...kk, v: parsed[i] })), fps, v => [...v.c, 1]) as LottieProperty<number[]>
            const o = animated(keys.map((kk, i) => ({ ...kk, v: parsed[i] })), fps, v => [r3(v.a * 100)]) as LottieProperty<number>
            stats.keyedChannels++
            return { c, o }
        }
        if (usableFillRamp && boxPx) {
            const g = gradientGeometry(usableFillRamp, boxPx)
            if (g.approximated) stats.approximatedGradients++
            shapes.push({ ty: "gf", t: g.t, g: g.g, s: g.s, e: g.e, o: staticProp([100]) as LottieProperty<number>, r: m.style.fillRule === "evenodd" ? 2 : 1 })
        } else if (fill) {
            shapes.push({ ty: "fl", ...colourProps(fillKeys, fill), r: m.style.fillRule === "evenodd" ? 2 : 1 })
        }
        // The heads take whichever paint the stroke ends up with.
        let headPaint: LottieShape | undefined
        if (usableStrokeRamp && boxPx && width0 > 0) {
            const g = gradientGeometry(usableStrokeRamp, boxPx)
            if (g.approximated) stats.approximatedGradients++
            headPaint = { ty: "gf", t: g.t, g: g.g, s: g.s, e: g.e, o: staticProp([100]) as LottieProperty<number>, r: 1 }
            const gs: LottieShape = {
                ty: "gs", t: g.t, g: g.g, s: g.s, e: g.e, o: staticProp([100]) as LottieProperty<number>,
                w: staticProp([r3(width0 * k)]) as LottieProperty<number>,
                lc: m.style.strokeCap === "butt" ? 1 : m.style.strokeCap === "square" ? 3 : 2,
                lj: m.style.strokeJoin === "miter" ? 1 : m.style.strokeJoin === "bevel" ? 3 : 2,
            }
            if (m.style.strokeDasharray && m.style.strokeDasharray.length > 0) {
                gs.d = m.style.strokeDasharray.map((d, j) => ({ n: (j % 2 === 0 ? "d" : "g") as "d" | "g", v: staticProp([r3(d * k)]) as LottieProperty<number> }))
                gs.d.push({ n: "o", v: staticProp([0]) as LottieProperty<number> })
            }
            shapes.push(gs)
        } else if (stroke) {
            const wProp = widthKeys && widthKeys.length > 1
                ? (stats.keyedChannels++, animated(widthKeys, fps, v => [r3(v * k)]) as LottieProperty<number>)
                : staticProp([r3(width0 * k)]) as LottieProperty<number>
            const strokeColour = colourProps(strokeKeys, stroke)
            headPaint = { ty: "fl", ...strokeColour, r: 1 }
            const st: LottieShape = {
                ty: "st", ...strokeColour,
                w: wProp,
                lc: m.style.strokeCap === "butt" ? 1 : m.style.strokeCap === "square" ? 3 : 2,
                lj: m.style.strokeJoin === "miter" ? 1 : m.style.strokeJoin === "bevel" ? 3 : 2,
            }
            if (m.style.strokeDasharray && m.style.strokeDasharray.length > 0) {
                st.d = m.style.strokeDasharray.map((d, j) => ({ n: (j % 2 === 0 ? "d" : "g") as "d" | "g", v: staticProp([r3(d * k)]) as LottieProperty<number> }))
                st.d.push({ n: "o", v: staticProp([0]) as LottieProperty<number> })
            }
            shapes.push(st)
        }
        if (!fill && !stroke && !usableFillRamp && !usableStrokeRamp) return null
        if (marked && marked.heads.length > 0 && headPaint) {
            // AFTER the stroke, so the root stroke does not outline them too.
            const it: LottieShape[] = []
            for (const [s, e] of contourRanges(marked.heads)) it.push({ ty: "sh", ks: { a: 0, k: bezierOf(marked.heads, s, e, true) } })
            it.push(headPaint)
            it.push({ ty: "tr", a: staticProp([0, 0]), p: staticProp([0, 0]), s: staticProp([100, 100]), r: staticProp([0]) as LottieProperty<number>, o: staticProp([100]) as LottieProperty<number> })
            shapes.push({ ty: "gr", nm: "Arrowheads", it })
        }
        // The group's own transform carries the rest rotation, about the
        // anchors' box centre, so the layer's track applies over it exactly.
        const c = m.rotation ? anchorBoxCentre(m.anchors) : { x: 0, y: 0 }
        const at = staticProp([r3(c.x * k), r3(c.y * k)])
        shapes.push({ ty: "tr", a: at, p: at, s: staticProp([100, 100]), r: staticProp([r3(((m.rotation ?? 0) * 180) / Math.PI)]) as LottieProperty<number>, o: staticProp([100]) as LottieProperty<number> })

        // Layer transform from the tracks (identity when unkeyed). A group's
        // transform is its precomp's, so the member keeps its own keys 1:1,
        // under its own rest opacity (#998).
        const ks = trackKs(tr, pivot, m.opacity ?? 1)
        const range = inOut(tr?.visible)
        if (!range) { stats.skipped.hidden = (stats.skipped.hidden ?? 0) + 1; return null }
        stats.layers++
        const layer: LottieLayer = {
            ty: 4, nm: m.label ?? `Path ${pathNo.get(m.id) ?? 0}`, ip: range.ip, op: range.op, st: 0, sr: 1, ks,
            shapes: [{ ty: "gr", nm: m.label ?? "Shape", it: shapes }],
        }
        memberOf.set(layer, m)
        return layer
    }

    // The groups that are precomps (#995): a rest transform, or a track that
    // moves. A folder flattens, so a Frame with no such group lists its
    // members exactly as before, byte for byte.
    const groups = new Map((input.groups ?? []).map(g => [g.id, g]))
    const isPrecomp = (g: LottieExportGroup) => !groupTransformIsIdentity(g.transform) || moves(tracks[g.id])
    /** A member's precomp ancestors, outermost first (a cycle ends the chain). */
    const precompsOver = (parentId: string | undefined): LottieExportGroup[] => {
        const out: LottieExportGroup[] = []
        const seen = new Set<string>()
        for (let id = parentId; id !== undefined && groups.has(id) && !seen.has(id); id = groups.get(id)!.parentId) {
            seen.add(id)
            if (isPrecomp(groups.get(id)!)) out.push(groups.get(id)!)
        }
        return out.reverse()
    }

    // The comp tree, top layer first. A group's members are consecutive in
    // paint order; one that is not takes a precomp per run, so paint order
    // holds either way.
    interface Comp { group?: LottieExportGroup; entries: Array<LottieLayer | Comp> }
    const root: Comp = { entries: [] }
    for (let i = paintOrder.length - 1; i >= 0; i--) {
        const m = paintOrder[i]
        const layer = memberLayer(m)
        if (!layer) continue
        let comp = root
        for (const g of precompsOver(m.parentId)) {
            const last = comp.entries[comp.entries.length - 1]
            if (last && "entries" in last && last.group === g) comp = last
            else { const next: Comp = { group: g, entries: [] }; comp.entries.push(next); comp = next }
        }
        comp.entries.push(layer)
    }

    const w = Math.max(1, Math.round(input.width * k)), h = Math.max(1, Math.round(input.height * k))
    const assets: LottieAsset[] = []

    // A player clips a precomp to its w x h in its own space, so its box has
    // to hold its content at every frame: each member under its own keys,
    // each nested precomp under its group's. Frame units, resolved once.
    const ids = [...input.members.map(m => m.id), ...groups.keys()]
    const pivots = new Map<string, { x: number; y: number }>()
    for (const m of input.members) pivots.set(m.id, tracks[m.id]?.pivot ?? m.pivot ?? { x: 0, y: 0 })
    for (const g of groups.values()) pivots.set(g.id, tracks[g.id]?.pivot ?? g.pivot ?? groupAnimationPivot(groupTransformIsIdentity(g.transform) ? undefined : g.transform, { x: 0, y: 0 }))
    let frames: Array<ReadonlyMap<string, ResolvedElementState>> | null = null
    const resolvedAt = (f: number) => (frames ??= Array.from({ length: op + 1 }, (_, i) => evaluateTracks({ keyframes: { tracks }, t: i / fps, elementIds: ids, pivots, clock: "playhead" })))[f]
    const boxIn = (c: Comp, f: number): Box | null => {
        let out: Box | null = null
        for (const e of c.entries) {
            let b: Box | null = null
            if ("entries" in e) {
                const inner = boxIn(e, f)
                if (inner) b = mapBox(groupAffine(e.group!, resolvedAt(f)), inner)
            } else {
                const m = memberOf.get(e)
                const bb = m ? vectorPathBounds({ id: m.id, anchors: m.anchors, closed: m.closed, style: m.style }) : null
                if (m && bb) {
                    const grow = m.style.strokeWidth / 2 + (hasMarkers(m.style) ? markerReach(m.style) : 0) + 1
                    const own = resolvedAt(f).get(m.id)?.transform
                    b = mapBox(own ? trsAffine(own) : IDENTITY_AFFINE, { minX: bb.minX - grow, minY: bb.minY - grow, maxX: bb.maxX + grow, maxY: bb.maxY + grow })
                }
            }
            if (b) out = out ? { minX: Math.min(out.minX, b.minX), minY: Math.min(out.minY, b.minY), maxX: Math.max(out.maxX, b.maxX), maxY: Math.max(out.maxY, b.maxY) } : b
        }
        return out
    }
    const shapeLayers = (c: Comp): number => c.entries.reduce((n, e) => n + ("entries" in e ? shapeLayers(e) : 1), 0)
    /** A comp's entries as layers, numbered from 1; precomps go to `assets`. */
    const emit = (c: Comp): LottieLayer[] => {
        const out: LottieLayer[] = []
        for (const e of c.entries) {
            if (!("entries" in e)) { const { ty, ...rest } = e; out.push({ ty, ind: out.length + 1, ...rest }); continue }
            const g = e.group!
            const tr = tracks[g.id]
            const range = inOut(tr?.visible)
            if (!range) { stats.skipped.hidden = (stats.skipped.hidden ?? 0) + 1; continue }
            let id = `group_${g.id}`
            for (let n = 2; assets.some(a => a.id === id); n++) id = `group_${g.id}_${n}`
            assets.push({ id, layers: [] })
            const asset = assets[assets.length - 1]
            asset.layers = emit(e)
            const rest = groupTransformIsIdentity(g.transform) ? undefined : g.transform
            const restOpacity = rest?.opacity ?? 1
            const pivot = tr?.pivot ?? g.pivot ?? groupAnimationPivot(rest, { x: 0, y: 0 })
            // A (the track) acts over R (the rest), and a Lottie parent acts
            // after its child: with both, the precomp holds R under a null
            // that holds A. A null's opacity is not inherited, so all of it
            // rides the precomp.
            const motion = movesInSpace(tr)
            const pre: LottieLayer = { ty: 0, ind: out.length + 1, nm: g.name, refId: id, w, h, ip: range.ip, op: range.op, st: 0, sr: 1, ks: undefined as never }
            if (rest && motion) {
                const restKs = staticKs(rest, k)
                pre.ks = { ...restKs, o: t1(tr?.opacity, v => [r3(v * restOpacity * 100)], [r3(restOpacity * 100)]) as LottieProperty<number> }
                if ((tr?.opacity?.length ?? 0) > 1) stats.keyedChannels++
                const nul: LottieLayer = { ty: 3, ind: out.length + 2, nm: g.name, ip: 0, op, st: 0, sr: 1, ks: trackKs({ ...tr, opacity: undefined }, pivot) }
                pre.parent = nul.ind
                out.push(pre, nul)
            } else if (rest) {
                pre.ks = { ...staticKs(rest, k), o: t1(tr?.opacity, v => [r3(v * restOpacity * 100)], [r3(restOpacity * 100)]) as LottieProperty<number> }
                if ((tr?.opacity?.length ?? 0) > 1) stats.keyedChannels++
                out.push(pre)
            } else {
                pre.ks = trackKs(tr, pivot)
                out.push(pre)
            }
            // The precomp's box: the Frame's, grown to its content. Content
            // left of or above it shifts every layer inside right or down by
            // d, and the anchor takes d back, so nothing moves.
            let lo = { x: 0, y: 0 }, hi = { x: input.width, y: input.height }
            for (let f = 0; f <= op; f++) {
                const b = boxIn(e, f)
                if (b) { lo = { x: Math.min(lo.x, b.minX), y: Math.min(lo.y, b.minY) }; hi = { x: Math.max(hi.x, b.maxX), y: Math.max(hi.y, b.maxY) } }
            }
            const dx = Math.ceil(-lo.x * k), dy = Math.ceil(-lo.y * k)
            pre.w = Math.max(w, Math.ceil(hi.x * k) + dx)
            pre.h = Math.max(h, Math.ceil(hi.y * k) + dy)
            if (dx !== 0 || dy !== 0) {
                pre.ks.a = shiftProp(pre.ks.a!, dx, dy)
                for (const l of asset.layers) if (l.parent === undefined) l.ks.p = shiftProp(l.ks.p!, dx, dy)
            }
            const translucent = restOpacity < 1 || (tr?.opacity ?? []).some(kf => kf.v < 1)
            if (translucent && shapeLayers(e) > 1) stats.groupOpacity++
        }
        return out
    }
    const layers = emit(root)
    const anim: LottieAnimation = {
        v: "5.7.4", fr: fps, ip: 0, op, w, h,
        nm: input.name, assets, layers,
    }
    const lossy = stats.approximatedVisibility > 0 || stats.approximatedGradients > 0 || stats.groupOpacity > 0 || Object.keys(stats.skipped).length > 0
    return { anim, stats, lossy }
}

interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** The box around a box's corners under `m`. */
function mapBox(m: Affine, b: Box): Box {
    const c = [affineApply(m, b.minX, b.minY), affineApply(m, b.maxX, b.minY), affineApply(m, b.maxX, b.maxY), affineApply(m, b.minX, b.maxY)]
    return { minX: Math.min(...c.map(p => p.x)), minY: Math.min(...c.map(p => p.y)), maxX: Math.max(...c.map(p => p.x)), maxY: Math.max(...c.map(p => p.y)) }
}

/** A 2D property, still or keyed, moved by (dx, dy). */
function shiftProp(p: LottieProperty, dx: number, dy: number): LottieProperty {
    const move = (v: number[]) => [r3(v[0] + dx), r3(v[1] + dy), ...v.slice(2)]
    if (p.a !== 1) return { ...p, k: move(p.k as number[]) }
    return { ...p, k: (p.k as LottieKeyframe[]).map(kf => ({ ...kf, ...(kf.s ? { s: move(kf.s as number[]) } : {}) })) }
}

/** True when a track does anything a frame would show. */
function moves(tr: MemberKeyTracks | undefined): boolean {
    return movesInSpace(tr) || (tr?.opacity ?? []).some(kf => kf.v !== 1) || (tr?.visible ?? []).some(kf => !kf.v)
}

/** True when a track moves, turns or scales. */
function movesInSpace(tr: MemberKeyTracks | undefined): boolean {
    return (tr?.translate ?? []).some(kf => kf.v.x !== 0 || kf.v.y !== 0)
        || (tr?.scale ?? []).some(kf => kf.v.x !== 1 || kf.v.y !== 1)
        || (tr?.rotation ?? []).some(kf => kf.v !== 0)
}

/** A group's rest transform as static ks, in pixels (`k` per unit). */
function staticKs(r: VectorGroupTransform, k: number): LottieLayer["ks"] {
    return {
        a: staticProp([r3(r.pivot.x * k), r3(r.pivot.y * k)]),
        p: staticProp([r3((r.pivot.x + r.translate.x) * k), r3((r.pivot.y + r.translate.y) * k)]),
        s: staticProp([r3(r.scale.x * 100), r3(r.scale.y * 100)]),
        r: staticProp([r3((r.rotation * 180) / Math.PI)]) as LottieProperty<number>,
    }
}

export function describeLottieExportLoss(stats: LottieExportStats): string {
    const parts: string[] = []
    if (stats.approximatedVisibility > 0) parts.push(`${stats.approximatedVisibility} visibility track${stats.approximatedVisibility === 1 ? "" : "s"} reduced to in/out`)
    // Named because the file is a near miss, not a copy: Lottie projects a
    // gradient isotropically onto e - s, and a non-square paint box stretches
    // the model's ramp (#639 A5).
    if (stats.approximatedGradients > 0) parts.push(`${stats.approximatedGradients} gradient${stats.approximatedGradients === 1 ? "" : "s"} reshaped to a non-square box`)
    if (stats.groupOpacity > 0) parts.push(`${stats.groupOpacity} translucent group${stats.groupOpacity === 1 ? " blends" : "s blend"} as one layer in some players`)
    const skipped = Object.entries(stats.skipped)
    if (skipped.length > 0) parts.push("skipped " + skipped.map(([what, n]) => `${n} ${what}`).join(", "))
    return parts.join("; ")
}
