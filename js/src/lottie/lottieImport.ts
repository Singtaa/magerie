// Lottie importer (K-P2, #633, docs/frame-keyframes-design.md § 6).
//
// Pure: JSON in, members + tracks out. Mirrors vector/svgImport.ts in shape
// and contract. What lands:
//   - layers -> VectorGroups (one per layer, precomps nested), shape groups
//     `gr` -> nested VectorGroups; rc / el / sr / sh -> VectorPaths with the
//     first fill + stroke that applies to them (Lottie styles apply to the
//     shapes BEFORE them in the array); solids -> one filled rect
//   - a precomp whose transform is plain (#995) -> a group with that
//     transform: static as its rest transform, keyed (on the precomp, or on
//     a null it is parented to) as the group's own track, keys and eases
//     1:1; its layers import in its own space. Magerie's export writes
//     exactly that shape. Any other precomp composes down as below.
//   - each layer's transform + opacity + in/out points -> v1 tracks on every
//     path of the layer (translate / scale / rotation about the member's
//     bbox centre, opacity, visible). Values are overrides relative to the
//     BASE geometry, which is the shapes at the composition's first frame
//     under the layer's transform at that frame: O(t) = M(t) * M(ip)^-1,
//     decomposed about the pivot. Parent chains compose; an animated
//     ancestor makes the child sample the chain at the union of key times.
//   - bezier easing 1:1 (o -> i handles), hold 1:1, spatial tangents
//     sampled into sub-keys, split positions sampled at the union of times
// What is counted and skipped: masks, mattes, trim, repeater, merge, round
// corners, offset, zig-zag, pucker, text, image, effects, expressions, time
// remap, animated shape geometry / colours / group transforms, skew.

import { cubicBezierEase } from "../pipeline-core"
import type { VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform, VectorMask, VectorMaskMode, VectorPaint, VectorGradientPaint, GradientStop } from "../graph-model"
import type { KeyEase, Keyframe, MemberKeyTracks } from "../node-types"
import { vectorPathBounds, anchorDeltas, scaleAnchorDeltas } from "../vector"
import type { TrimValue } from "../vector"
import type {
    LottieAnimation, LottieAsset, LottieBezier, LottieImportOptions, LottieImportResult, LottieImportStats, LottieKeyframe,
    LottieLayer, LottieProperty, LottieShape, LottieTransform,
} from "./types"
import { listZipEntries, readZipText, utf8 } from "./zip"
import { isAnimated, keyFrames, keyframesOf, num, sampleNum, sampleVec, segmentEase, vec } from "./lottieProps"

type Affine = [number, number, number, number, number, number]
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0]
const mul = (l: Affine, r: Affine): Affine => [
    l[0] * r[0] + l[2] * r[1], l[1] * r[0] + l[3] * r[1],
    l[0] * r[2] + l[2] * r[3], l[1] * r[2] + l[3] * r[3],
    l[0] * r[4] + l[2] * r[5] + l[4], l[1] * r[4] + l[3] * r[5] + l[5],
]
const invert = (m: Affine): Affine => {
    const det = m[0] * m[3] - m[1] * m[2] || 1e-12
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det
    return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]
}
const apply = (m: Affine, x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })

// Source detection

/** True for a JSON document that is a Lottie animation. */
export function isLottieJson(text: string): boolean {
    const head = text.slice(0, 4096)
    return /"layers"\s*:/.test(head) && /"fr"\s*:/.test(head) || (/"layers"\s*:/.test(text) && /"fr"\s*:/.test(text))
}

/**
 * Resolve the animation JSON from a `.lottie` (ZIP) or a `.json` payload.
 * dotLottie: manifest.json names the animations; the first (or the
 * `activeAnimationId`) is taken. Both `a/` (v1) and `animations/` (v2)
 * layouts are accepted.
 */
export function parseLottieSource(source: string | Uint8Array): LottieAnimation {
    if (typeof source !== "string") {
        const isZip = source.length > 4 && source[0] === 0x50 && source[1] === 0x4b
        if (!isZip) return parseLottieSource(utf8(source))
        const entries = listZipEntries(source)
        const manifestEntry = entries.find(e => e.name === "manifest.json")
        let animName: string | undefined
        if (manifestEntry) {
            const manifest = JSON.parse(readZipText(source, manifestEntry)) as { animations?: Array<{ id: string }>; activeAnimationId?: string }
            const id = manifest.activeAnimationId ?? manifest.animations?.[0]?.id
            if (id) animName = id
        }
        const entry = entries.find(e => (animName ? (e.name === `a/${animName}.json` || e.name === `animations/${animName}.json`) : /^(a|animations)\/[^/]+\.json$/.test(e.name)))
            ?? entries.find(e => /^(a|animations)\/[^/]+\.json$/.test(e.name))
        if (!entry) throw new Error("No animation found in the dotLottie archive")
        return parseLottieSource(readZipText(source, entry))
    }
    let json: unknown
    try { json = JSON.parse(source) } catch { throw new Error("Not a Lottie file") }
    const anim = json as Partial<LottieAnimation>
    if (!anim || typeof anim !== "object" || !Array.isArray(anim.layers) || typeof anim.fr !== "number") throw new Error("Not a Lottie animation")
    return { ...anim, ip: anim.ip ?? 0, op: anim.op ?? 0, w: anim.w ?? 512, h: anim.h ?? 512 } as LottieAnimation
}

// Animated properties

interface Ctx {
    anim: LottieAnimation
    opts: LottieImportOptions
    stats: LottieImportStats
    paths: VectorPath[]
    groups: VectorGroup[]
    tracks: Record<string, MemberKeyTracks>
    order: number
    /** Seconds per frame. */
    spf: number
    /** The composition's in-point in FRAMES (t=0 of the tracks). */
    ip: number
    /** The composition's out-point in FRAMES. */
    op: number
}

function skip(ctx: Ctx, what: string): void {
    ctx.stats.skipped[what] = (ctx.stats.skipped[what] ?? 0) + 1
}

// Transforms

/** Lottie layer / group transform at a frame: T(p) R(r) S(s) T(-a). */
function transformAt(ks: LottieTransform | undefined, frame: number): Affine {
    if (!ks) return IDENTITY
    const a = sampleVec(ks.a, frame, [0, 0])
    const p = sampleVec(ks.p, frame, [0, 0])
    const s = sampleVec(ks.s, frame, [100, 100])
    const r = (sampleNum(ks.r, frame, 0) * Math.PI) / 180
    const cos = Math.cos(r), sin = Math.sin(r)
    const sx = (s[0] ?? 100) / 100, sy = (s[1] ?? 100) / 100
    // Columns: R*S applied to e1 and e2, then translate p, pre-translate -a.
    const m: Affine = [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0]
    const ta = apply(m, -(a[0] ?? 0), -(a[1] ?? 0))
    m[4] = ta.x + (p[0] ?? 0)
    m[5] = ta.y + (p[1] ?? 0)
    return m
}

function transformIsAnimated(ks: LottieTransform | undefined): boolean {
    return !!ks && (isAnimated(ks.a) || isAnimated(ks.p) || isAnimated(ks.s) || isAnimated(ks.r))
}

// Shapes

/** Closed flag: v5 puts `c` on the bezier, v4 `closed` on the shape; the
 *  Lottie default is OPEN (demo-gatin's tail, an open stroke, imported as
 *  a closed triangle because a missing flag read as closed). */
function shapeClosed(s: LottieShape, bez: LottieBezier | undefined): boolean {
    const v4 = (s as { closed?: boolean }).closed
    if (typeof v4 === "boolean") return v4
    return bez?.c === true
}

function bezierToAnchors(b: LottieBezier): VectorAnchor[] {
    const out: VectorAnchor[] = []
    for (let i = 0; i < b.v.length; i++) {
        const v = b.v[i] ?? [0, 0], iv = b.i?.[i] ?? [0, 0], ov = b.o?.[i] ?? [0, 0]
        out.push({ x: num(v[0], 0), y: num(v[1], 0), inDx: num(iv[0], 0), inDy: num(iv[1], 0), outDx: num(ov[0], 0), outDy: num(ov[1], 0) })
    }
    return out
}

const K = 0.5522847498

/** Map anchors through an affine. Tangent handles are RELATIVE deltas, so they
 *  go through the linear part only - transforming the absolute handle point and
 *  subtracting the mapped anchor does both in one step. */
function toWorldAnchors(m: Affine, list: VectorAnchor[]): VectorAnchor[] {
    return list.map(a => {
        const p = apply(m, a.x, a.y)
        const din = apply(m, a.x + a.inDx, a.y + a.inDy), dout = apply(m, a.x + a.outDx, a.y + a.outDy)
        return { x: p.x, y: p.y, inDx: din.x - p.x, inDy: din.y - p.y, outDx: dout.x - p.x, outDy: dout.y - p.y }
    })
}

function ellipseAnchors(cx: number, cy: number, rx: number, ry: number): VectorAnchor[] {
    return [
        { x: cx + rx, y: cy, inDx: 0, inDy: -ry * K, outDx: 0, outDy: ry * K },
        { x: cx, y: cy + ry, inDx: rx * K, inDy: 0, outDx: -rx * K, outDy: 0 },
        { x: cx - rx, y: cy, inDx: 0, inDy: ry * K, outDx: 0, outDy: -ry * K },
        { x: cx, y: cy - ry, inDx: -rx * K, inDy: 0, outDx: rx * K, outDy: 0 },
    ]
}

function rectAnchors(cx: number, cy: number, w: number, h: number, r: number): VectorAnchor[] {
    const x0 = cx - w / 2, y0 = cy - h / 2, x1 = cx + w / 2, y1 = cy + h / 2
    const rr = Math.max(0, Math.min(r, w / 2, h / 2))
    const A = (x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0): VectorAnchor => ({ x, y, inDx, inDy, outDx, outDy })
    if (rr <= 0) return [A(x1, y0), A(x1, y1), A(x0, y1), A(x0, y0)]
    const k = rr * K
    return [
        A(x1 - rr, y0, -k, 0, 0, 0), A(x1, y0 + rr, 0, -k, 0, 0),   // top-right corner
        A(x1, y1 - rr, 0, 0, 0, k), A(x1 - rr, y1, k, 0, 0, 0),     // bottom-right
        A(x0 + rr, y1, 0, 0, -k, 0), A(x0, y1 - rr, 0, k, 0, 0),    // bottom-left
        A(x0, y0 + rr, 0, 0, 0, -k), A(x0 + rr, y0, -k, 0, 0, 0),   // top-left
    ].map((a, i, arr) => {
        // Straight edges: zero the handle that faces a straight segment.
        const straightOut = i % 2 === 1
        const straightIn = i % 2 === 0
        return { ...a, outDx: straightOut ? 0 : a.outDx, outDy: straightOut ? 0 : a.outDy, inDx: straightIn ? 0 : a.inDx, inDy: straightIn ? 0 : a.inDy, ...(arr.length ? {} : {}) }
    })
}

function starAnchors(cx: number, cy: number, points: number, outer: number, inner: number, rotDeg: number, star: boolean): VectorAnchor[] {
    const out: VectorAnchor[] = []
    const n = Math.max(3, Math.round(points))
    const total = star ? n * 2 : n
    const start = (rotDeg * Math.PI) / 180 - Math.PI / 2
    for (let i = 0; i < total; i++) {
        const rad = star && i % 2 === 1 ? inner : outer
        const ang = start + (i / total) * Math.PI * 2
        out.push({ x: cx + Math.cos(ang) * rad, y: cy + Math.sin(ang) * rad, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    }
    return out
}

function colourHex(c: number[] | undefined, opacity01: number): string {
    if (!c || c.length < 3) return "none"
    // Bodymovin v4 files (the lottie-web demos) store
    // colours in 0..255; v5+ in 0..1. A 0..1 colour never exceeds 1, so any
    // component above 1 means the byte scale (lottie-web's own rule).
    const k = c.some(v => v > 1) ? 1 / 255 : 1
    const h = (n: number) => Math.max(0, Math.min(255, Math.round(n * k * 255))).toString(16).padStart(2, "0")
    const a = Math.max(0, Math.min(1, (c[3] ?? 1) * k * opacity01))
    return `#${h(c[0])}${h(c[1])}${h(c[2])}${a < 1 ? h(a) : ""}`
}

interface Paint {
    fill: VectorPaint; fillRule?: "nonzero" | "evenodd"; stroke: VectorPaint; strokeWidth: number
    strokeCap?: "butt" | "round" | "square"; strokeJoin?: "miter" | "round" | "bevel"; strokeDasharray?: number[]
    /** Animated paint (#635): keys in FRAMES, converted by the caller. */
    fillKeys?: Array<{ f: number; v: string; ease?: KeyEase }>
    strokeKeys?: Array<{ f: number; v: string; ease?: KeyEase }>
    widthKeys?: Array<{ f: number; v: number; ease?: KeyEase }>
}
const NO_PAINT: Paint = { fill: "none", stroke: "none", strokeWidth: 0 }

/** Colour keys of a fill / stroke: c and o sampled at the union of their key frames. */
function colourKeys(c: LottieProperty | undefined, o: LottieProperty<number> | undefined): Array<{ f: number; v: string; ease?: KeyEase }> | undefined {
    if (!isAnimated(c) && !isAnimated(o)) return undefined
    const frames = new Set<number>([...keyFrames(c), ...keyFrames(o as LottieProperty | undefined)])
    const eases = new Map<number, KeyEase | undefined>()
    for (const k of keyframesOf(c)) if (!eases.has(k.t)) eases.set(k.t, segmentEase(k))
    for (const k of keyframesOf(o)) if (!eases.has(k.t)) eases.set(k.t, segmentEase(k))
    return [...frames].sort((a, b) => a - b).map(f => ({ f, v: colourHex(sampleVec(c, f, [0, 0, 0, 1]), sampleNum(o, f, 100) / 100), ease: eases.get(f) ?? { kind: "linear" } }))
}


/**
 * A Lottie gradient (`gf` / `gs`) as a VectorPaint (#639 phase A).
 *
 * `g.k.k` is a flat ramp: `p` colour stops of `[position, r, g, b]`, optionally
 * followed by ALPHA stops of `[position, alpha]` on their own positions. The
 * two ramps are independent in the format and one list here, so a stop's alpha
 * is sampled from the alpha ramp at that stop's position - which is exact
 * wherever the two agree, and a linear read where they do not.
 *
 * Geometry: `s` and `e` are the start and end points in the layer's space. We
 * store the angle and a centre as a FRACTION of the painted bbox, so the paint
 * survives a move or a scale of the member (the bbox is not known here, so the
 * centre is left out and the consumer defaults to the middle).
 */
function gradientPaintOf(sh: LottieShape, frame: number, opacity: number): VectorGradientPaint | undefined {
    const count = sh.g?.p ?? 0
    const flat = vec(sh.g?.k?.k as number[] | undefined)
    if (count < 1 || flat.length < count * 4) return undefined
    const alphaRamp: Array<{ pos: number; a: number }> = []
    for (let i = count * 4; i + 1 < flat.length; i += 2) alphaRamp.push({ pos: flat[i], a: flat[i + 1] })
    const alphaAt = (pos: number): number => {
        if (alphaRamp.length === 0) return 1
        if (pos <= alphaRamp[0].pos) return alphaRamp[0].a
        for (let i = 0; i < alphaRamp.length - 1; i++) {
            const a = alphaRamp[i], b = alphaRamp[i + 1]
            if (pos >= a.pos && pos <= b.pos) {
                const u = b.pos === a.pos ? 0 : (pos - a.pos) / (b.pos - a.pos)
                return a.a + (b.a - a.a) * u
            }
        }
        return alphaRamp[alphaRamp.length - 1].a
    }
    const stops: GradientStop[] = []
    for (let i = 0; i < count; i++) {
        const o = i * 4
        const pos = flat[o]
        stops.push({ position: pos, color: colourHex([flat[o + 1], flat[o + 2], flat[o + 3], 1], opacity), alpha: alphaAt(pos) })
    }
    stops.sort((a, b) => a.position - b.position)
    const st = sampleVec(sh.s as LottieProperty | undefined, frame, [0, 0])
    const en = sampleVec(sh.e as LottieProperty | undefined, frame, [1, 0])
    const kind = sh.t === 2 ? "radial" : "linear"
    return { kind, stops, ...(kind === "linear" ? { angle: Math.atan2(en[1] - st[1], en[0] - st[0]) } : {}) }
}

function paintOf(ctx: Ctx, styles: LottieShape[], frame: number): Paint {
    const p: Paint = { ...NO_PAINT }
    let haveFill = false, haveStroke = false
    for (const s of styles) {
        if (s.hd) continue
        if ((s.ty === "fl" || s.ty === "gf") && !haveFill) {
            haveFill = true
            const op = sampleNum(s.o, frame, 100) / 100
            if (s.ty === "gf") {
                const grad = gradientPaintOf(s, frame, op)
                if (grad) {
                    p.fill = grad
                    // Counted while it RENDERS flat (#639 A2/A4): the data is
                    // kept now, the ramp is not drawn yet.
                    ctx.stats.flattenedPaints++
                } else {
                    const g = vec(s.g?.k?.k as number[] | undefined)
                    p.fill = colourHex([g[1] ?? 0, g[2] ?? 0, g[3] ?? 0, 1], op)
                    ctx.stats.flattenedPaints++
                }
            } else {
                p.fill = colourHex(sampleVec(s.c as LottieProperty | undefined, frame, [0, 0, 0, 1]), op)
                p.fillKeys = colourKeys(s.c as LottieProperty | undefined, s.o)
            }
            if (typeof s.r === "number" && s.r === 2) p.fillRule = "evenodd"
        } else if ((s.ty === "st" || s.ty === "gs") && !haveStroke) {
            haveStroke = true
            const op = sampleNum(s.o, frame, 100) / 100
            if (s.ty === "gs") {
                const grad = gradientPaintOf(s, frame, op)
                if (grad) { p.stroke = grad } else {
                    const g = vec(s.g?.k?.k as number[] | undefined)
                    p.stroke = colourHex([g[1] ?? 0, g[2] ?? 0, g[3] ?? 0, 1], op)
                }
                ctx.stats.flattenedPaints++
            } else {
                p.stroke = colourHex(sampleVec(s.c as LottieProperty | undefined, frame, [0, 0, 0, 1]), op)
                p.strokeKeys = colourKeys(s.c as LottieProperty | undefined, s.o)
            }
            p.strokeWidth = sampleNum(s.w, frame, 1)
            if (isAnimated(s.w)) p.widthKeys = keyframesOf(s.w).map(k => ({ f: k.t, v: vec(k.s)[0] ?? p.strokeWidth, ease: segmentEase(k) }))
            p.strokeCap = s.lc === 1 ? "butt" : s.lc === 3 ? "square" : "round"
            p.strokeJoin = s.lj === 1 ? "miter" : s.lj === 3 ? "bevel" : "round"
            if (Array.isArray(s.d)) {
                const dashes = s.d.filter(d => d.n === "d" || d.n === "g").map(d => sampleNum(d.v, frame, 0))
                if (dashes.length > 0) p.strokeDasharray = dashes
            }
        }
    }
    return p
}

const MODIFIERS: Record<string, string> = { rp: "repeater", mm: "merge", rd: "roundCorners", op: "offsetPath", zz: "zigZag", pb: "puckerBloat" }

/** Trim keys (frames -> seconds) from a `tm` shape: s / e percent, o degrees. */
function trimKeysOf(ctx: Ctx, tm: LottieShape, timeMap: (frame: number) => number): Keyframe<TrimValue>[] {
    const props = [tm.s, tm.e, tm.o] as Array<LottieProperty | undefined>
    const times = new Set<number>()
    for (const pr of props) for (const f of keyFrames(pr)) times.add(f)
    const at = (f: number): TrimValue => ({
        start: sampleNum(tm.s as LottieProperty<number> | undefined, f, 0) / 100,
        end: sampleNum(tm.e as LottieProperty<number> | undefined, f, 100) / 100,
        offset: sampleNum(tm.o as LottieProperty<number> | undefined, f, 0) / 360,
    })
    if (times.size === 0) return [{ t: 0, v: at(0) }]
    const eases = new Map<number, KeyEase | undefined>()
    for (const pr of props) for (const k of keyframesOf(pr)) if (!eases.has(k.t)) eases.set(k.t, segmentEase(k))
    const sec = (frame: number) => Math.max(0, (timeMap(frame) - ctx.ip) * ctx.spf)
    return [...times].sort((a, b) => a - b).map(f => {
        const e = eases.get(f) ?? { kind: "linear" as const }
        return { t: sec(f), v: at(f), ease: e }
    })
}

/** Emit the paths of one shape list (a layer's `shapes` or a group's `it`)
 *  under `matrix` (layer-local, including enclosing group transforms). */
const IDENTITY_CLOCK = { local: (f: number) => f, toRoot: (t: number) => t }

/** One geometry item resolved against its paint, waiting to be merged with any
 *  adjacent siblings that resolved against the SAME style elements. */
interface PendingGeometry {
    styleKey: string
    anchors: VectorAnchor[]
    closed: boolean
    shapeKeys: Array<{ f: number; v: VectorAnchor[]; ease?: KeyEase }> | null
    paint: Paint
}

/** Stable per-style-object key, so two geometries can be asked whether they
 *  resolved against the SAME style elements rather than merely equal-looking
 *  ones. Two identical fills in different groups must NOT merge. */
const STYLE_KEYS = new WeakMap<object, number>()
let styleKeySeq = 0
function styleKeyOf(s: LottieShape): number {
    let k = STYLE_KEYS.get(s as unknown as object)
    if (k === undefined) { k = ++styleKeySeq; STYLE_KEYS.set(s as unknown as object, k) }
    return k
}

function emitShapes(ctx: Ctx, shapes: LottieShape[], matrix: Affine, frame: number, layerCtx: LayerCtx, parentId: string | undefined, clock: { local: (frame: number) => number; toRoot: (t: number) => number } = IDENTITY_CLOCK, inherited: LottieShape[] = []): void {
    const timeMap = clock.toRoot
    // Lottie renders the list bottom-to-top and styles apply to the shapes
    // BEFORE them (earlier in the array) up to the previous style. Walk in
    // reverse so paint order is bottom-up, resolving each geometry's paint
    // from the styles that FOLLOW it.
    //
    // `inherited` carries the styles still OPEN from outer levels. lottie-web
    // keeps ONE style list per layer and attaches every style that is open when
    // a shape is walked, closing a level's own styles only when that level
    // finishes - so a style sitting beside a group paints the geometry INSIDE
    // it. demo-happy2016's "A LineaAzul" is exactly that (a group of paths,
    // then a layer-level stroke), and without `inherited` it imports with no
    // outline at all (#637).
    const styles = shapes.filter(s => s.ty === "fl" || s.ty === "st" || s.ty === "gf" || s.ty === "gs")
    for (const s of shapes) if (MODIFIERS[s.ty]) skip(ctx, MODIFIERS[s.ty])
    // Trim path (#635): the FIRST tm in the list applies to the geometry in
    // it (identity trims are not worth a track).
    const tm = shapes.find(s => s.ty === "tm" && !s.hd)
    const trimKeys = tm ? trimKeysOf(ctx, tm, timeMap) : null
    const trimIsIdentity = !trimKeys || trimKeys.every(k => k.v.start <= 0 && k.v.end >= 1)
    if (tm && (tm as { m?: number }).m === 2) skip(ctx, "trimSequential")
    // Group transform (tr) applies to everything in the group.
    const tr = shapes.find(s => s.ty === "tr")
    let m = matrix
    if (tr) {
        const gks: LottieTransform = { a: tr.a, p: tr.p, s: tr.s, r: tr.r as LottieProperty<number> | undefined, o: tr.o, sk: tr.sk }
        if (transformIsAnimated(gks)) skip(ctx, "animatedGroupTransform")
        m = mul(matrix, transformAt(gks, frame))
        if (tr.sk && sampleNum(tr.sk, frame, 0) !== 0) skip(ctx, "skew")
    }
    // Geometry is buffered, not emitted: items that share a paint merge into
    // one compound path below.
    const pending: PendingGeometry[] = []
    for (let i = shapes.length - 1; i >= 0; i--) {
        const s = shapes[i]
        if (s.hd) continue
        if (s.ty === "gr") {
            const gid = ctx.opts.newId()
            if (ctx.opts.frameId) {
                ctx.groups.push({ id: gid, frameId: ctx.opts.frameId, parentId, order: ctx.order++, name: s.nm })
                ctx.stats.groups++
            }
            emitShapes(ctx, s.it ?? [], m, frame, layerCtx, ctx.opts.frameId ? gid : parentId, clock,
                [...styles.filter(st => shapes.indexOf(st) > i), ...inherited])
            continue
        }
        let anchors: VectorAnchor[] | null = null
        let closed = true
        // Path morph (#636): animated geometry becomes `anchors` keys (deltas
        // from the base = the shape at its first key), in shape-local space
        // here and mapped to world with the base below. Keys whose anchor
        // count differs from the base are dropped (the layout guard).
        let shapeKeys: Array<{ f: number; v: VectorAnchor[]; ease?: KeyEase }> | null = null
        if (s.ty === "sh") {
            const unwrap = (raw: unknown) => (Array.isArray(raw) ? raw[0] : raw) as LottieBezier | undefined
            if (isAnimated(s.ks)) {
                const keys = keyframesOf(s.ks)
                let prev: LottieBezier | undefined
                shapeKeys = []
                for (const k of keys) {
                    const bez = unwrap(k.s) ?? prev
                    if (!bez || !Array.isArray(bez.v)) continue
                    prev = unwrap(k.e) ?? bez
                    shapeKeys.push({ f: k.t, v: bezierToAnchors(bez), ease: segmentEase(k) })
                }
                if (shapeKeys.length === 0) continue
                anchors = shapeKeys[0].v
                closed = shapeClosed(s, unwrap(keys[0]?.s))
            } else {
                // Exporters wrap a bezier VALUE in a one-element array on
                // static k too; unwrap either form.
                const bez = unwrap(s.ks?.k)
                if (!bez || !Array.isArray(bez.v)) continue
                anchors = bezierToAnchors(bez)
                closed = shapeClosed(s, bez)
            }
        } else if (s.ty === "rc" || s.ty === "el") {
            const rProp = typeof s.r === "number" ? undefined : s.r as LottieProperty<number> | undefined
            const at = (f: number): VectorAnchor[] => {
                const p = sampleVec(s.p, f, [0, 0]), sz = sampleVec(s.s, f, [0, 0])
                return s.ty === "rc"
                    ? rectAnchors(p[0] ?? 0, p[1] ?? 0, sz[0] ?? 0, sz[1] ?? 0, typeof s.r === "number" ? s.r : sampleNum(rProp, f, 0))
                    : ellipseAnchors(p[0] ?? 0, p[1] ?? 0, (sz[0] ?? 0) / 2, (sz[1] ?? 0) / 2)
            }
            if (isAnimated(s.p) || isAnimated(s.s) || isAnimated(rProp)) {
                const props = [s.p, s.s, rProp] as Array<LottieProperty | undefined>
                const times = new Set<number>()
                for (const pr of props) for (const f of keyFrames(pr)) times.add(f)
                const eases = new Map<number, KeyEase | undefined>()
                for (const pr of props) for (const k of keyframesOf(pr)) if (!eases.has(k.t)) eases.set(k.t, segmentEase(k))
                shapeKeys = [...times].sort((a, b) => a - b).map(f => ({ f, v: at(f), ease: eases.get(f) ?? { kind: "linear" as const } }))
                anchors = shapeKeys[0].v
            } else {
                anchors = at(frame)
            }
        } else if (s.ty === "sr") {
            const p = sampleVec(s.p, frame, [0, 0])
            anchors = starAnchors(p[0] ?? 0, p[1] ?? 0, sampleNum(s.pt, frame, 5), sampleNum(s.or, frame, 50), sampleNum(s.ir, frame, 25), sampleNum(s.r as LottieProperty<number> | undefined, frame, 0), (s.sy ?? 1) === 1)
        } else {
            continue
        }
        if (anchors.length === 0) continue
        // Paint: the styles OPEN at this point - this level's styles after the
        // geometry in the array (the reverse walk means "already created"),
        // then whatever outer levels left open.
        const after = styles.filter(st => shapes.indexOf(st) > i)
        const applicable = [...(after.length > 0 ? after : styles), ...inherited]
        const paint = paintOf(ctx, applicable, frame)
        if (paint.fill === "none" && paint.stroke === "none") continue
        pending.push({ styleKey: applicable.map(styleKeyOf).join(","), anchors, closed, shapeKeys, paint })
    }

    // Emit
    //
    // Geometry that shares a paint is ONE COMPOUND PATH, not one path each.
    // That is what a hole is: lottie-web gives each STYLE a single <path> whose
    // `d` concatenates every shape attached to it, so two contours under one
    // fill render with the fill rule between them. Emitting them separately
    // fills the hole with the second contour - demo-happy2016's "A" and "P"
    // both did (#637).
    //
    // Only ADJACENT entries merge, so paint order is preserved, and only
    // entries that agree on `closed`, since a VectorPath carries one flag for
    // the whole path.
    const scaleLen = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
    const toWorld = (list: VectorAnchor[]) => toWorldAnchors(m, list)
    /** Concatenate contours, flagging every contour start after the first. */
    const joinContours = (lists: VectorAnchor[][]): VectorAnchor[] => {
        const out: VectorAnchor[] = []
        for (let ri = 0; ri < lists.length; ri++) {
            const w = lists[ri]
            for (let ai = 0; ai < w.length; ai++) {
                out.push(ri > 0 && ai === 0 ? { ...w[ai], newSubpath: true } : w[ai])
            }
        }
        return out
    }

    let at = 0
    while (at < pending.length) {
        const first = pending[at]
        let end = at + 1
        while (end < pending.length && pending[end].styleKey === first.styleKey && pending[end].closed === first.closed) end++
        const run = pending.slice(at, end)
        at = end

        const paint = first.paint
        const base = joinContours(run.map(r => toWorld(r.anchors)))
        const path: VectorPath = {
            id: ctx.opts.newId(),
            anchors: base,
            closed: first.closed,
            style: {
                fill: paint.fill, stroke: paint.stroke, strokeWidth: paint.strokeWidth * scaleLen,
                ...(paint.fillRule ? { fillRule: paint.fillRule } : {}),
                ...(paint.stroke !== "none" ? { strokeCap: paint.strokeCap, strokeJoin: paint.strokeJoin } : {}),
                ...(paint.strokeDasharray ? { strokeDasharray: paint.strokeDasharray.map(d => d * scaleLen) } : {}),
            },
            ...(ctx.opts.frameId ? { frameId: ctx.opts.frameId, order: ctx.order++ } : {}),
            ...(ctx.opts.frameId && parentId ? { parentId } : {}),
        }
        ctx.paths.push(path)
        ctx.stats.paths++
        if (run.length > 1) ctx.stats.compoundPaths++
        layerCtx.pathIds.push(path.id)

        if (trimKeys && !trimIsIdentity && ctx.opts.frameId) {
            const tr2 = ctx.tracks[path.id] ?? (ctx.tracks[path.id] = {})
            tr2.trim = trimKeys.map(k => ({ ...k, v: { ...k.v } }))
            ctx.stats.keyedChannels++
        }

        // Morph: every contour of the compound path animates on ONE track, so
        // the union of their key times is sampled and the contours concatenated
        // at each. A contour with no keys contributes its static geometry.
        const perContour = run.map(r => (r.shapeKeys && r.shapeKeys.length > 1 ? geometryKeysOnRootClock(r.shapeKeys, clock) : null))
        const animated = perContour.filter((k): k is Array<{ f: number; v: VectorAnchor[]; ease?: KeyEase }> => k !== null)
        if (animated.length > 0) {
            if (!ctx.opts.frameId) skip(ctx, "animatedShape")
            else {
                // ROOT frames out of the resampler, so this is the plain map.
                const sec = (f: number) => Math.max(0, (f - ctx.ip) * ctx.spf)
                const r3 = (n: number) => Math.round(n * 1000) / 1000
                const times = new Set<number>()
                for (const ks of animated) for (const k of ks) times.add(k.f)
                const sorted = [...times].sort((a, b) => a - b)
                // With ONE animated contour the samples land exactly on its own
                // keys, so its easing still describes each segment. With several
                // the union is sampled and every segment is linear by
                // construction.
                const sole = animated.length === 1 ? animated[0] : null
                const keys: Keyframe<VectorAnchor[]>[] = []
                let dropped = 0
                for (const f of sorted) {
                    const merged = joinContours(run.map((r, ri) => toWorld(perContour[ri] ? geoAtLocal(perContour[ri]!, f) : r.anchors)))
                    const delta = anchorDeltas(base, merged)
                    if (!delta) { dropped++; continue }
                    // Three decimals: the source carries no more, and the world
                    // mapping's float noise would otherwise bloat a 400-shape
                    // file's tracks several times over.
                    const rounded = delta.map(d => ({ ...d, x: r3(d.x), y: r3(d.y), inDx: r3(d.inDx), inDy: r3(d.inDy), outDx: r3(d.outDx), outDy: r3(d.outDy) }))
                    const ease = sole?.find(k => k.f === f)?.ease
                    keys.push({ t: sec(f), v: rounded, ...(ease ? { ease } : {}) })
                }
                if (dropped > 0) skip(ctx, "morphLayout")
                // A track whose every key is the identity is not motion.
                if (keys.length > 1 && keys.some(k => k.v.length > 0)) {
                    const tr2 = ctx.tracks[path.id] ?? (ctx.tracks[path.id] = {})
                    tr2.anchors = keys
                    ctx.stats.keyedChannels++
                }
            }
        }

        // Paint keys (#635): frames -> seconds; stroke widths scale with the group.
        if (ctx.opts.frameId && (paint.fillKeys || paint.strokeKeys || paint.widthKeys)) {
            const tr2 = ctx.tracks[path.id] ?? (ctx.tracks[path.id] = {})
            const sec = (f: number) => Math.max(0, (timeMap(f) - ctx.ip) * ctx.spf)
            if (paint.fillKeys) { tr2.fill = paint.fillKeys.map(k => ({ t: sec(k.f), v: k.v, ease: k.ease })); ctx.stats.keyedChannels++ }
            if (paint.strokeKeys) { tr2.stroke = paint.strokeKeys.map(k => ({ t: sec(k.f), v: k.v, ease: k.ease })); ctx.stats.keyedChannels++ }
            if (paint.widthKeys) { tr2.strokeWidth = paint.widthKeys.map(k => ({ t: sec(k.f), v: k.v * scaleLen, ease: k.ease })); ctx.stats.keyedChannels++ }
        }
    }
}

/** One source geometry key, in the layer's LOCAL frame space. */
interface GeoKey { f: number; v: VectorAnchor[]; ease?: KeyEase }

/** Componentwise lerp of two anchor lists of the same layout. */
function lerpAnchorList(a: VectorAnchor[], b: VectorAnchor[], u: number): VectorAnchor[] {
    return a.map((p, i) => {
        const q = b[i] ?? p
        return {
            x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u,
            inDx: p.inDx + (q.inDx - p.inDx) * u, inDy: p.inDy + (q.inDy - p.inDy) * u,
            outDx: p.outDx + (q.outDx - p.outDx) * u, outDy: p.outDy + (q.outDy - p.outDy) * u,
        }
    })
}

/** The source geometry at a LOCAL frame, with the leaving key's ease. */
function geoAtLocal(keys: GeoKey[], f: number): VectorAnchor[] {
    if (f <= keys[0].f) return keys[0].v
    const last = keys[keys.length - 1]
    if (f >= last.f) return last.v
    let i = 0
    while (i < keys.length - 1 && keys[i + 1].f <= f) i++
    const a = keys[i], b = keys[i + 1]
    if (!b || b.f === a.f) return a.v
    if (a.ease?.kind === "hold") return a.v
    const raw = (f - a.f) / (b.f - a.f)
    const u = a.ease?.kind === "bezier" ? cubicBezierEase(a.ease.x1, a.ease.y1, a.ease.x2, a.ease.y2)(raw) : raw
    if (a.v.length !== b.v.length) return a.v
    return lerpAnchorList(a.v, b.v, u)
}

/**
 * Geometry keys re-expressed on the ROOT clock (#637 P6a).
 *
 * A track lerps between its keys in ROOT time. When the layer's clock is
 * AFFINE (the ordinary case: no time remap), mapping each source key through
 * `toRoot` preserves the motion exactly and nothing is inserted. Under a
 * precomp time remap the clock is not affine - demo-happy2016 holds its whole
 * comp at time 0 until root frame 15 and then eases through it - so a straight
 * lerp between two mapped keys starts the morph early and smears it. Sub-keys
 * are inserted at whole root frames until the error is under tolerance, the
 * same adaptive refinement the transform tracks already use.
 *
 * Returns keys in ROOT frames. An inserted key is an exact sample, so the
 * segment leaving it is linear and carries no ease.
 */
function geometryKeysOnRootClock(
    keys: GeoKey[],
    clock: { local: (frame: number) => number; toRoot: (t: number) => number },
): Array<{ f: number; v: VectorAnchor[]; ease?: KeyEase }> {
    const out = keys.map(k => ({ f: clock.toRoot(k.f), v: k.v, ease: k.ease }))
    if (out.length < 2) return out
    /** Max per-anchor deviation between the true sample and the chord, in units. */
    const TOL = 0.5
    const MAX_INSERTS = 240
    let inserted = 0
    let i = 0, guard = 0
    while (i < out.length - 1 && guard++ < 4000) {
        const a = out[i], b = out[i + 1]
        if (b.f - a.f <= 1 + 1e-6 || a.ease?.kind === "hold" || a.v.length !== b.v.length || inserted >= MAX_INSERTS) { i++; continue }
        let worst = -1, worstErr = TOL
        for (let f = Math.floor(a.f) + 1; f < b.f - 1e-6; f++) {
            if (f <= a.f + 1e-6) continue
            const s = (f - a.f) / (b.f - a.f)
            const eased = a.ease?.kind === "bezier" ? cubicBezierEase(a.ease.x1, a.ease.y1, a.ease.x2, a.ease.y2)(s) : s
            const chord = lerpAnchorList(a.v, b.v, eased)
            const truth = geoAtLocal(keys, clock.local(f))
            if (truth.length !== chord.length) continue
            let err = 0
            for (let k = 0; k < truth.length; k++) {
                err = Math.max(err, Math.abs(truth[k].x - chord[k].x), Math.abs(truth[k].y - chord[k].y))
            }
            if (err > worstErr) { worstErr = err; worst = f }
        }
        if (worst < 0) { i++; continue }
        // An exact sample: the segment leaving the previous key is now linear.
        out.splice(i + 1, 0, { f: worst, v: geoAtLocal(keys, clock.local(worst)), ease: { kind: "linear" } })
        out[i] = { ...a, ease: { kind: "linear" } }
        inserted++
    }
    return out
}

// Layer masks (#637 P6a)

/** One entry of a layer's `masksProperties`. */
interface LottieMaskProp {
    mode?: string
    inv?: boolean
    pt?: LottieProperty<LottieBezier>
    o?: LottieProperty<number>
    x?: LottieProperty<number>
    nm?: string
}

/** Bounds-only style: `vectorPathBounds` takes a VectorPath, and a mask has no
 *  paint of its own. */
const MASK_BOUNDS_STYLE = { fill: "none", stroke: "none", strokeWidth: 0 } as const

const MASK_MODES: Record<string, VectorMaskMode> = {
    a: "add", s: "subtract", i: "intersect", l: "lighten", d: "darken", f: "difference",
}

/**
 * A layer's masks become `VectorMask`s on the layer's GROUP: a mask clips the
 * whole layer, and the group is the layer. Geometry maps into world through the
 * layer matrix exactly like its shapes, so a mask and the art it clips land in
 * the same space.
 *
 * An ANIMATED mask path keys the `anchors` (morph) channel under the mask's own
 * id, reusing the shape-morph machinery whole: per-anchor deltas from the base,
 * the same layout guard, the same lerp. `mode: "n"` (None) is dropped, and a
 * non-zero expansion is counted - offsetting a path needs a geometry pass we do
 * not have.
 */
function emitMasks(
    ctx: Ctx,
    props: unknown[],
    m: Affine,
    frame0: number,
    clock: { local: (frame: number) => number; toRoot: (t: number) => number },
): VectorMask[] | undefined {
    const out: VectorMask[] = []
    // `geometryKeysOnRootClock` hands back ROOT frames, so this is the plain
    // root-frame to seconds map, not the layer clock.
    const sec = (f: number) => Math.max(0, (f - ctx.ip) * ctx.spf)
    const r3 = (n: number) => Math.round(n * 1000) / 1000
    for (const raw of props) {
        const mp = raw as LottieMaskProp
        const mode = MASK_MODES[mp.mode ?? "a"]
        if (!mode) { skip(ctx, "mask"); continue }          // "n" (None) and unknowns
        if (sampleNum(mp.x, frame0, 0) !== 0) skip(ctx, "maskExpansion")
        const unwrap = (v: unknown) => (Array.isArray(v) ? v[0] : v) as LottieBezier | undefined
        const usable = (b: LottieBezier | undefined): b is LottieBezier => !!b && Array.isArray(b.v) && b.v.length > 0

        let base: VectorAnchor[] | null = null
        let closed = true
        let keys: Array<{ f: number; v: VectorAnchor[]; ease?: KeyEase }> | null = null
        if (isAnimated(mp.pt) || Array.isArray(mp.pt?.k)) {
            const kfs = keyframesOf(mp.pt)
            keys = []
            let prevEnd: LottieBezier | undefined
            for (const k of kfs) {
                // An exporter's terminator key carries an EMPTY bezier; its real
                // value is the previous key's `e` (the #636 f77 lesson, restated
                // here so masks do not relearn it).
                const bez = usable(unwrap(k.s)) ? unwrap(k.s) : prevEnd
                prevEnd = usable(unwrap(k.e)) ? unwrap(k.e) : prevEnd
                if (!usable(bez)) continue
                keys.push({ f: k.t, v: bezierToAnchors(bez), ease: segmentEase(k) })
            }
            if (keys.length === 0) { keys = null } else {
                base = keys[0].v
                closed = unwrap(kfs[0]?.s)?.c !== false
            }
        }
        if (!base) {
            const bez = unwrap(mp.pt?.k)
            if (!usable(bez)) { skip(ctx, "mask"); continue }
            base = bezierToAnchors(bez)
            closed = bez.c !== false
        }
        if (base.length < 2) { skip(ctx, "mask"); continue }

        const world = toWorldAnchors(m, base)
        const id = ctx.opts.newId()
        const opacity = sampleNum(mp.o, frame0, 100) / 100
        out.push({
            id,
            anchors: world,
            closed,
            mode,
            ...(mp.inv ? { inverted: true } : {}),
            ...(opacity < 1 ? { opacity } : {}),
        })
        ctx.stats.masks = (ctx.stats.masks ?? 0) + 1

        if (keys && keys.length > 1 && ctx.opts.frameId) {
            const track: Keyframe<VectorAnchor[]>[] = []
            let dropped = 0
            for (const k of geometryKeysOnRootClock(keys, clock)) {
                const delta = anchorDeltas(world, toWorldAnchors(m, k.v))
                if (!delta) { dropped++; continue }
                track.push({
                    t: sec(k.f),
                    v: delta.map(d => ({ ...d, x: r3(d.x), y: r3(d.y), inDx: r3(d.inDx), inDy: r3(d.inDy), outDx: r3(d.outDx), outDy: r3(d.outDy) })),
                    ...(k.ease ? { ease: k.ease } : {}),
                })
            }
            if (dropped > 0) skip(ctx, "morphLayout")
            if (track.length > 1 && track.some(k => k.v.length > 0)) {
                const tr = ctx.tracks[id] ?? (ctx.tracks[id] = {})
                tr.anchors = track
                ctx.stats.keyedChannels++
            }
        }
    }
    return out.length > 0 ? out : undefined
}

// Layers

interface LayerCtx {
    /** Paths emitted for this layer; the layer's tracks apply to all of them. */
    pathIds: string[]
    /** Masks emitted for this layer (#637 P6a). A mask sits in LAYER space, so
     *  it takes the layer's TRANSFORM tracks exactly like a path does, or an
     *  animated layer slides out from under its own mask. It takes neither the
     *  opacity nor the visibility track: a mask is coverage, not content. */
    maskGeoms: Array<{ id: string; anchors: VectorAnchor[] }>
}

interface LayerNode {
    layer: LottieLayer
    /** World transform at a frame (parent chain composed, in the PARENT
     *  composition's frame space). */
    world: (frame: number) => Affine
    animated: boolean
    /** An ANCESTOR rotates or scales: the child's world path between keys
     *  is a curve (an orbit under a parent rotation), not a chord. A
     *  translating parent moves it straight, no sub-keys needed. */
    ancestorCurved: boolean
    /** This layer or an ancestor rotates / scales (feeds children). */
    curved: boolean
    /** Frame times at which any transform in the chain has a key. */
    keyFrames: number[]
    /**
     * The frame whose world transform the layer's geometry is baked through.
     *
     * Normally the composition's first frame, but that transform has to be
     * INVERTIBLE: our tracks are `O(t) = M(t) * M(base)^-1`, and a layer whose
     * scale is 0 at the first frame bakes every anchor to one point, which no
     * later scale key can grow back. A puff of smoke that swells from nothing
     * is exactly that shape - demo-adrock's "Humo" precomp holds scale 0 until
     * root frame 103 and its 30 circles imported as 30 points. So when the
     * first frame is degenerate this walks the chain's
     * key times for the first frame that is not.
     */
    baseFrame: (compIp: number, compOp: number) => number
}

/** |det| at or below this and the world transform has collapsed the geometry:
 *  a linear scale under ~3e-5, which no real design uses and no inverse
 *  recovers. */
const DEGENERATE_DET = 1e-9
const collapsed = (m: Affine): boolean => Math.abs(m[0] * m[3] - m[1] * m[2]) <= DEGENERATE_DET

/** A position that moves on a curve between its keys: spatial tangents, or
 *  split x / y (each eased on its own). */
function positionIsCurved(p: LottieProperty | undefined): boolean {
    if (!p) return false
    if (p.s && (p.x || p.y)) return isAnimated(p.x) || isAnimated(p.y)
    return keyframesOf(p).some(k => (k.to && k.to.some(v => v !== 0)) || (k.ti && k.ti.some(v => v !== 0)))
}

/**
 * The two clocks a layer has, which are NOT the same.
 *
 * `own` - the layer's OWN properties (transform, shape, mask, trim, paint).
 * lottie-web evaluates them at `parentComp - st` and compares key times as
 * `t - st`, so **`st` cancels**; `sr` never touches them at all. A layer's own
 * key at `t` therefore happens at PARENT COMP frame `t`, full stop. Applying
 * `st` here put demo-happy2016's "0" ball 40 frames out of range, so its whole
 * grow-into-the-blob morph collapsed onto one key and the ball sat frozen.
 *
 * `child` - the frames a PRECOMP's CHILDREN see: `(parentComp - st) / sr`, or
 * the time remap when the layer carries one. This is the only place `st` and
 * `sr` do anything, which is why they exist.
 *
 * The remap inverse is tabulated per root frame (monotonic remaps; a reversed
 * remap maps to its first crossing).
 */
function layerClock(l: LottieLayer, timeMap: (frame: number) => number, compToRoot: (comp: number) => number, remap?: { fr: number; rootIp: number; rootOp: number }) {
    const st = num(l.st, 0), sr = num(l.sr, 1) || 1
    const own = {
        /** root frame -> the frame this layer's own properties are keyed in */
        local: (frame: number) => timeMap(frame),
        /** that frame -> root frame */
        toRoot: (t: number) => compToRoot(t),
    }
    const plainChild = {
        local: (frame: number) => (timeMap(frame) - st) / sr,
        toRoot: (t: number) => compToRoot(t * sr + st),
    }
    if (!remap || !l.tm || !isAnimated(l.tm)) return { own, child: plainChild }
    const tm = l.tm
    // `tm` is a property of THIS layer, so it is sampled on the OWN clock; its
    // value is the child comp's time in seconds.
    const local = (frame: number) => sampleNum(tm, own.local(frame), 0) * remap.fr
    const table: Array<[number, number]> = []
    for (let f = Math.floor(remap.rootIp); f <= Math.ceil(remap.rootOp); f++) table.push([f, local(f)])
    const toRoot = (t: number): number => {
        if (table.length === 0) return plainChild.toRoot(t)
        if (t <= table[0][1]) return table[0][0]
        for (let i = 1; i < table.length; i++) {
            const [f0, c0] = table[i - 1], [f1, c1] = table[i]
            if (c1 >= t && c0 < t) return c1 === c0 ? f1 : f0 + ((t - c0) / (c1 - c0)) * (f1 - f0)
        }
        return table[table.length - 1][0]
    }
    return { own, child: { local, toRoot } }
}

function buildLayerNodes(layers: LottieLayer[], outer: (frame: number) => Affine, outerAnimated: boolean, outerCurved: boolean, outerKeys: number[], timeMap: (frame: number) => number, compToRoot: (comp: number) => number, remap: { fr: number; rootIp: number; rootOp: number }): Map<LottieLayer, LayerNode> {
    const byInd = new Map<number, LottieLayer>()
    for (const l of layers) if (typeof l.ind === "number") byInd.set(l.ind, l)
    const nodes = new Map<LottieLayer, LayerNode>()
    // One answer per node: the geometry bake and the track basis MUST agree.
    const baseCache = new Map<LayerNode, number>()
    const build = (l: LottieLayer, depth: number): LayerNode => {
        const cached = nodes.get(l)
        if (cached) return cached
        const parent = typeof l.parent === "number" && depth < 64 ? byInd.get(l.parent) : undefined
        const pnode = parent ? build(parent, depth + 1) : undefined
        const clock = layerClock(l, timeMap, compToRoot, remap).own
        const own = (frame: number) => transformAt(l.ks, clock.local(frame))
        const ownAnimated = transformIsAnimated(l.ks)
        const ownKeys = [...keyFrames(l.ks?.a), ...keyFrames(l.ks?.p), ...keyFrames(l.ks?.s), ...keyFrames(l.ks?.r)].map(clock.toRoot)
        const node: LayerNode = {
            layer: l,
            world: (frame) => mul(pnode ? pnode.world(frame) : outer(frame), own(frame)),
            animated: ownAnimated || (pnode ? pnode.animated : outerAnimated),
            ancestorCurved: pnode ? pnode.curved : outerCurved,
            // A curved own path (rotation / scale, a spatial or split position)
            // bends every descendant's world path too (demo-gatin's closed eyes
            // held still while their parent, the open eyes, dipped along a
            // spatial bezier the child never sampled).
            curved: isAnimated(l.ks?.r) || isAnimated(l.ks?.s) || positionIsCurved(l.ks?.p) || (pnode ? pnode.curved : outerCurved),
            keyFrames: [...ownKeys, ...(pnode ? pnode.keyFrames : outerKeys)],
            baseFrame: (compIp, compOp) => {
                const hit = baseCache.get(node)
                if (hit !== undefined) return hit
                const pick = pickBaseFrame(node, compIp, compOp)
                baseCache.set(node, pick)
                return pick
            },
        }
        nodes.set(l, node)
        return node
    }
    for (const l of layers) build(l, 0)
    return nodes
}

/**
 * The first frame in the layer's range whose world transform is invertible.
 *
 * Candidates are the chain's own key times (the scale that grows from 0 has
 * its key exactly where it stops being 0), then a bounded sweep for the
 * layers whose collapse is inherited from an ancestor with no key of its own.
 * Falls back to the first frame: a layer that is collapsed for its whole life
 * draws nothing either way.
 */
function pickBaseFrame(node: LayerNode, compIp: number, compOp: number): number {
    if (!collapsed(node.world(compIp))) return compIp
    const keys = [...new Set(node.keyFrames)]
        .filter(f => isFinite(f) && f > compIp && f <= compOp)
        .sort((a, b) => a - b)
    for (const f of keys) if (!collapsed(node.world(f))) return f
    const span = Math.max(1, compOp - compIp)
    const step = Math.max(1, Math.floor(span / 120))
    for (let f = compIp + step; f <= compOp; f += step) if (!collapsed(node.world(f))) return f
    return compIp
}

/** Decompose a world->world override O about `pivot` into our TRS. */
function decompose(o: Affine, pivot: { x: number; y: number }): { translate: { x: number; y: number }; scale: { x: number; y: number }; rotation: number } {
    const sx = Math.hypot(o[0], o[1]) || 1e-9
    const rotation = Math.atan2(o[1], o[0])
    const cos = Math.cos(rotation), sin = Math.sin(rotation)
    const sy = o[2] * -sin + o[3] * cos
    const p = apply(o, pivot.x, pivot.y)
    return { translate: { x: p.x - pivot.x, y: p.y - pivot.y }, scale: { x: sx, y: sy }, rotation }
}

function pushKey<V>(list: Keyframe<V>[], t: number, v: V, ease?: KeyEase): void {
    const i = list.findIndex(k => Math.abs(k.t - t) < 1e-6)
    const key: Keyframe<V> = ease ? { t, v, ease } : { t, v }
    if (i >= 0) list[i] = key
    else list.push(key)
}

/**
 * True when mapping the layer's LOCAL frames to ROOT frames is not affine, so a
 * straight lerp between two mapped keys is not what the source does (#637:
 * demo-happy2016's "H Outlines" rotated through the first 15
 * root frames, where the reference holds every layer still).
 *
 * A precomp time remap is the cause, and it does not have to be on THIS layer:
 * an inner layer's clock composes its ancestors', so `l.tm` is the wrong thing
 * to test. Sampling the composed map is, and it answers for any shape of remap.
 *
 * Deviation of more than half a frame counts as non-affine; the adaptive
 * refinement this gates then measures the real error frame by frame.
 */
function clockIsNonAffine(clock: { toRoot: (t: number) => number }, from: number, to: number): boolean {
    if (!(to > from)) return false
    const a = clock.toRoot(from), b = clock.toRoot(to)
    if (!isFinite(a) || !isFinite(b)) return false
    for (const u of [0.25, 0.5, 0.75]) {
        const mid = clock.toRoot(from + (to - from) * u)
        if (!isFinite(mid)) continue
        if (Math.abs(mid - (a + (b - a) * u)) > 0.5) return true
    }
    return false
}

function emitLayerTracks(ctx: Ctx, node: LayerNode, layerCtx: LayerCtx, compIp: number, compOp: number, timeMap: (frame: number) => number, compToRoot: (comp: number) => number): void {
    if (!ctx.opts.frameId || (layerCtx.pathIds.length === 0 && layerCtx.maskGeoms.length === 0)) return
    const l = node.layer
    const clock = layerClock(l, timeMap, compToRoot, { fr: 1 / ctx.spf, rootIp: ctx.ip, rootOp: ctx.op }).own
    const base = node.baseFrame(compIp, compOp)
    const m0 = node.world(base)
    const m0inv = invert(m0)
    /** ROOT frame -> seconds. */
    const sec = (frame: number) => Math.max(0, (frame - ctx.ip) * ctx.spf)

    // Transform keys: the layer's own keys keep their easing; an animated
    // ancestor (or a split / spatial position) adds sampled times.
    const ownP = l.ks?.p
    const spatial = keyframesOf(ownP as LottieProperty | undefined).some(k => k.to || k.ti)
    if (spatial) ctx.stats.sampledSpatial++
    const times = new Set<number>()
    for (const f of node.keyFrames) times.add(f)
    // Between two keys our channels lerp straight, so a curved world path
    // needs sampled sub-keys: a spatial / split position, or an animated
    // ANCESTOR (a child of a rotating parent orbits; per-key decomposition
    // alone drew the chord, 30 px off at 45 deg in the hand-computed pin).
    // Up to 4 sub-steps per gap, on WHOLE frames at least one frame apart
    // (sub-frame keys read as a smear on the dope sheet).
    let frames = [...times].filter(f => isFinite(f)).sort((a, b) => a - b)
    // Sampled mode: the world path between emitted frames is not what a
    // straight lerp of our channels draws (a spatial / split position, a
    // rotating or scaling ancestor, or one channel's segment cut by
    // another's key). Refine adaptively: at every whole frame inside a gap,
    // compare the true decomposed transform with the chord between the
    // gap's ends and insert the worst frame while it is off by more than
    // the tolerance (fixed sub-steps left gatin's face 2 px off as the eyes
    // came back down).
    const ownKeyFrames = (prop: LottieProperty | undefined) => new Set(keyFrames(prop).map(clock.toRoot))
    const ownP2 = ownKeyFrames(ownP as LottieProperty | undefined), ownS = ownKeyFrames(l.ks?.s as LottieProperty | undefined), ownR = ownKeyFrames(l.ks?.r as LottieProperty | undefined)
    const subdivided = frames.some((f, i) => i < frames.length - 1 && [ownP2, ownS, ownR].some(set => set.has(f) && !set.has(frames[i + 1]) && [...set].some(k => k > f)))
    // A non-affine clock (a time remap anywhere in the chain) makes the chord
    // between two mapped keys wrong even when every channel is plain, which is
    // the one case the conditions above cannot see.
    const ownKeyTimes = [...keyFrames(ownP as LottieProperty | undefined), ...keyFrames(l.ks?.s as LottieProperty | undefined), ...keyFrames(l.ks?.r as LottieProperty | undefined)]
    const remapped = ownKeyTimes.length > 1 && clockIsNonAffine(clock, Math.min(...ownKeyTimes), Math.max(...ownKeyTimes))
    if (frames.length > 1 && (spatial || (ownP?.s && (ownP.x || ownP.y)) || node.ancestorCurved || subdivided || remapped)) {
        const m0inv2 = invert(node.world(base))
        const probe = { x: 0, y: 0 }
        let cnt = 0
        for (const id of layerCtx.pathIds) { const b = vectorPathBounds(ctx.paths.find(p => p.id === id)!); if (b) { probe.x += (b.minX + b.maxX) / 2; probe.y += (b.minY + b.maxY) / 2; cnt++ } }
        if (cnt > 0) { probe.x /= cnt; probe.y /= cnt }
        const at = (f: number) => decompose(mul(node.world(f), m0inv2), probe)
        const TOL = 0.75
        let i = 0, guard = 0
        while (i < frames.length - 1 && guard++ < 4000) {
            const a = frames[i], b = frames[i + 1]
            const da = at(a), db = at(b)
            let worst = -1, worstErr = 0
            for (let f = Math.floor(a) + 1; f < b - 1e-6; f++) {
                if (f <= a + 1e-6) continue
                const s = (f - a) / (b - a)
                const d = at(f)
                const ex = da.translate.x + (db.translate.x - da.translate.x) * s - d.translate.x
                const ey = da.translate.y + (db.translate.y - da.translate.y) * s - d.translate.y
                const er = Math.abs(da.rotation + (db.rotation - da.rotation) * s - d.rotation) * 100
                const es = (Math.abs(da.scale.x + (db.scale.x - da.scale.x) * s - d.scale.x) + Math.abs(da.scale.y + (db.scale.y - da.scale.y) * s - d.scale.y)) * 50
                const err = Math.hypot(ex, ey) + er + es
                if (err > worstErr) { worstErr = err; worst = f }
            }
            if (worst >= 0 && worstErr > TOL) { frames.splice(i + 1, 0, worst); continue }
            i++
        }
    }
    // Per-channel segment eases: a channel keeps its own key's ease ONLY
    // when the segment leaving that key is intact, i.e. the next emitted
    // frame is the channel's own next key. A segment subdivided by another
    // channel's key or a sampled sub-step is emitted as exact samples, so
    // every sub-segment is linear; applying the whole segment's ease to the
    // first sub-segment bent the channel away from the others
    // (demo-gatin's mouth, five paths under one eased scale,
    // tore apart between frames 15 and 19). Keyed by ROOT frame.
    const easeMap = (prop: LottieProperty | undefined) => {
        const m = new Map<number, KeyEase | undefined>()
        for (const k of keyframesOf(prop)) m.set(clock.toRoot(k.t), segmentEase(k))
        return m
    }
    const easeP = easeMap(l.ks?.p as LottieProperty | undefined)
    const easeS = easeMap(l.ks?.s as LottieProperty | undefined)
    const easeR = easeMap(l.ks?.r as LottieProperty | undefined)
    const LIN: KeyEase = { kind: "linear" }
    const easeAt = (m: Map<number, KeyEase | undefined>, i: number): KeyEase | undefined => {
        const f = frames[i]
        if (!m.has(f)) return LIN
        const next = frames[i + 1]
        if (next === undefined) return m.get(f)
        // Intact only when no emitted frame sits before the channel's next key.
        let nextOwn = Infinity
        for (const k of m.keys()) if (k > f && k < nextOwn) nextOwn = k
        return next < nextOwn ? LIN : m.get(f)
    }
    if (frames.length > 0 && node.animated) {
        const targets: Array<{ id: string; anchors: VectorAnchor[] }> = [
            ...layerCtx.pathIds.map(id => ({ id, anchors: ctx.paths.find(p => p.id === id)!.anchors })),
            ...layerCtx.maskGeoms,
        ]
        for (const { id, anchors } of targets) {
            const b = vectorPathBounds({ id, anchors, closed: true, style: MASK_BOUNDS_STYLE })
            const pivot = b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 }
            const tr: MemberKeyTracks = { pivot, translate: [], scale: [], rotation: [] }
            for (let i = 0; i < frames.length; i++) {
                const f = frames[i]
                const o = mul(node.world(f), m0inv)
                const d = decompose(o, pivot)
                pushKey(tr.translate!, sec(f), d.translate, spatial ? LIN : easeAt(easeP, i))
                pushKey(tr.scale!, sec(f), d.scale, easeAt(easeS, i))
                pushKey(tr.rotation!, sec(f), d.rotation, easeAt(easeR, i))
            }
            ctx.tracks[id] = { ...ctx.tracks[id], ...tr }
            ctx.stats.keyedChannels += 3
        }
    }
    // Opacity + in/out. Both are PRESENTATION: a precomp applies them to
    // everything inside it, tracked children included, which is why they are
    // built here and handed back rather than written straight onto the paths.
    const pres = layerPresentation(ctx, node, compIp, compOp, compToRoot, sec)
    for (const id of layerCtx.pathIds) applyPresentation(ctx, id, pres)
    for (const mk of layerCtx.maskGeoms) applyPresentation(ctx, mk.id, pres)
}

interface LayerPresentation {
    opacity?: Keyframe<number>[]
    visible?: Keyframe<boolean>[]
}

/** A layer's own opacity + in/out visibility, in root seconds. */
function layerPresentation(ctx: Ctx, node: LayerNode, compIp: number, compOp: number, compToRoot: (comp: number) => number, sec: (frame: number) => number): LayerPresentation {
    const l = node.layer
    const clock = layerClock(l, () => 0, compToRoot, { fr: 1 / ctx.spf, rootIp: ctx.ip, rootOp: ctx.op }).own
    const out: LayerPresentation = {}
    const oKeys = keyframesOf(l.ks?.o)
    if (oKeys.length > 0) {
        const opacity: Keyframe<number>[] = []
        for (const k of oKeys) {
            // Sample at the key time so the legacy END marker (a key
            // without `s`) carries the previous key's `e` (gatin's
            // closed eyes never faded back out, so
            // the slit sat over the open eye from frame 66 on).
            const v = sampleNum(l.ks?.o, k.t, 100)
            pushKey(opacity, sec(clock.toRoot(k.t)), v / 100, segmentEase(k))
        }
        out.opacity = opacity
    } else {
        const o = sampleNum(l.ks?.o, clock.local(compIp), 100)
        if (o < 100) out.opacity = [{ t: 0, v: o / 100 }]
    }
    // In / out points (COMP frames) -> visibility, in root frames.
    const lin = compToRoot(l.ip), lout = compToRoot(l.op)
    if (lin > compIp || lout < compOp) {
        const vis: Keyframe<boolean>[] = []
        if (lin > compIp) { pushKey(vis, 0, false); pushKey(vis, sec(lin), true) } else pushKey(vis, 0, true)
        if (lout < compOp) pushKey(vis, sec(lout), false)
        out.visible = vis
    }
    return out
}

/**
 * Fold a layer's presentation into one member's tracks.
 *
 * A precomp's opacity and in/out apply to its whole subtree, so a child that
 * already carries its own are COMBINED rather than replaced: opacity
 * multiplies, visibility ANDs. Sampled at the union of both key times, since
 * the two can be keyed on different frames. (demo-adrock's
 * "Humo" precomp is in for root frames 95..133, but every circle inside it is
 * animated and therefore had tracks of its own, so the precomp's in/out
 * reached none of them and the smoke hung on screen for the whole animation.)
 */
function applyPresentation(ctx: Ctx, id: string, pres: LayerPresentation): void {
    if (!pres.opacity && !pres.visible) return
    const tr = ctx.tracks[id] ?? (ctx.tracks[id] = {})
    if (pres.opacity) {
        tr.opacity = tr.opacity
            ? mergeKeys(tr.opacity, pres.opacity, 1, (a, b) => a * b)
            : pres.opacity.map(k => ({ ...k }))
        ctx.stats.keyedChannels++
    }
    if (pres.visible) {
        tr.visible = tr.visible
            ? mergeKeys(tr.visible, pres.visible, true, (a, b) => a && b)
            : pres.visible.map(k => ({ ...k }))
        ctx.stats.keyedChannels++
    }
}

/** Combine two key lists at the union of their times. Easing is dropped: the
 *  combined curve is not either input's, and the sampled times carry it. */
function mergeKeys<V>(a: Keyframe<V>[], b: Keyframe<V>[], fallback: V, combine: (x: V, y: V) => V): Keyframe<V>[] {
    const times = [...new Set([...a.map(k => k.t), ...b.map(k => k.t)])].sort((x, y) => x - y)
    const at = (list: Keyframe<V>[], t: number): V => {
        let v = fallback
        for (const k of list) { if (k.t > t + 1e-9) break; v = k.v }
        return list.length > 0 && t < list[0].t - 1e-9 ? list[0].v : v
    }
    return times.map(t => ({ t, v: combine(at(a, t), at(b, t)) }))
}

/** A transform our group can carry as it is: no skew, a still anchor, a
 *  position that moves straight between keys, no auto-orient. */
function plainTransform(l: LottieLayer): boolean {
    const ks = l.ks
    if ((l as { ao?: number }).ao === 1) return false
    if (ks?.sk && (isAnimated(ks.sk) || sampleNum(ks.sk, 0, 0) !== 0)) return false
    if (isAnimated(ks?.a) || ks?.p?.s || positionIsCurved(ks?.p)) return false
    return true
}

/**
 * A precomp kept as a group (#995): its rest transform and the transform
 * whose keys become the group's track, or null when it has to compose down.
 * Magerie composes a group as its animation over its rest (A R); a Lottie
 * parent acts after its child, so a precomp parented to a null is R under A.
 * Only where nothing outside the precomp needs composing: its comp sits
 * in a group's own space (`outerIsIdentity`), its children run on its own
 * clock, and it carries no masks.
 */
function precompAsGroup(l: LottieLayer, byInd: ReadonlyMap<number, LottieLayer>, outerIsIdentity: boolean, frame0: number): { rest?: VectorGroupTransform; motion?: LottieTransform } | null {
    if (!outerIsIdentity || num(l.st, 0) !== 0 || num(l.sr, 1) !== 1 || l.tm) return null
    if (l.masksProperties && l.masksProperties.length > 0) return null
    if (!plainTransform(l)) return null
    if (typeof l.parent === "number") {
        const parent = byInd.get(l.parent)
        if (!parent || parent.ty !== 3 || typeof parent.parent === "number" || !plainTransform(parent)) return null
        if (transformIsAnimated(l.ks)) return null
        return { rest: restTransform(l.ks, frame0), motion: parent.ks }
    }
    return transformIsAnimated(l.ks) ? { motion: l.ks } : { rest: restTransform(l.ks, frame0) }
}

/** A still transform as a rest transform: pivot = anchor, translate =
 *  position - anchor; a still opacity rides it too. */
function restTransform(ks: LottieTransform | undefined, frame: number): VectorGroupTransform {
    const a = sampleVec(ks?.a, frame, [0, 0]), p = sampleVec(ks?.p, frame, [0, 0]), sc = sampleVec(ks?.s, frame, [100, 100])
    return {
        pivot: { x: a[0] ?? 0, y: a[1] ?? 0 },
        translate: { x: (p[0] ?? 0) - (a[0] ?? 0), y: (p[1] ?? 0) - (a[1] ?? 0) },
        scale: { x: (sc[0] ?? 100) / 100, y: (sc[1] ?? 100) / 100 },
        rotation: (sampleNum(ks?.r, frame, 0) * Math.PI) / 180,
        opacity: isAnimated(ks?.o) ? 1 : sampleNum(ks?.o, frame, 100) / 100,
    }
}

/** A transform's keys as a group track about its anchor, eases 1:1. `sec`
 *  takes a key's own frame to root seconds. A still channel that is not
 *  identity is one key. */
function motionTrack(ks: LottieTransform, sec: (frame: number) => number): MemberKeyTracks {
    const a = sampleVec(ks.a, 0, [0, 0])
    const tr: MemberKeyTracks = { pivot: { x: a[0] ?? 0, y: a[1] ?? 0 } }
    const channel = <V>(prop: LottieProperty | undefined, value: (frame: number) => V, identity: (v: V) => boolean): Keyframe<V>[] | undefined => {
        const keys = keyframesOf(prop)
        if (keys.length > 0) return keys.map(k => ({ t: sec(k.t), v: value(k.t), ease: segmentEase(k) }))
        const v = value(0)
        return identity(v) ? undefined : [{ t: 0, v }]
    }
    const translate = channel(ks.p, f => { const p = sampleVec(ks.p, f, [0, 0]); return { x: (p[0] ?? 0) - (a[0] ?? 0), y: (p[1] ?? 0) - (a[1] ?? 0) } }, v => v.x === 0 && v.y === 0)
    const scale = channel(ks.s, f => { const v = sampleVec(ks.s, f, [100, 100]); return { x: (v[0] ?? 100) / 100, y: (v[1] ?? 100) / 100 } }, v => v.x === 1 && v.y === 1)
    const rotation = channel(ks.r as LottieProperty | undefined, f => (sampleNum(ks.r, f, 0) * Math.PI) / 180, v => v === 0)
    if (translate) tr.translate = translate
    if (scale) tr.scale = scale
    if (rotation) tr.rotation = rotation
    return tr
}

function emitLayers(ctx: Ctx, layers: LottieLayer[], parentGroupId: string | undefined, outer: (frame: number) => Affine, outerAnimated: boolean, outerCurved: boolean, outerKeys: number[], timeMap: (frame: number) => number, compToRoot: (comp: number) => number, compIp: number, compOp: number, depth: number): void {
    const nodes = buildLayerNodes(layers, outer, outerAnimated, outerCurved, outerKeys, timeMap, compToRoot, { fr: 1 / ctx.spf, rootIp: ctx.ip, rootOp: ctx.op })
    const byInd = new Map<number, LottieLayer>()
    for (const l of layers) if (typeof l.ind === "number") byInd.set(l.ind, l)
    const outerIsIdentity = !outerAnimated && outer(compIp).every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-9)
    /** ROOT frame -> seconds. */
    const sec = (frame: number) => Math.max(0, (frame - ctx.ip) * ctx.spf)
    // Lottie lists the TOP layer first; paint order is bottom-up.
    for (let i = layers.length - 1; i >= 0; i--) {
        const l = layers[i]
        if (l.hd) continue
        ctx.stats.layers++
        if (l.tt) skip(ctx, "matte")
        if (l.ef && l.ef.length > 0) skip(ctx, "effect")
        const node = nodes.get(l)!
        const clocks = layerClock(l, timeMap, compToRoot, { fr: 1 / ctx.spf, rootIp: ctx.ip, rootOp: ctx.op })
        const clock = clocks.own
        if (l.ks?.sk && sampleNum(l.ks.sk, clock.local(compIp), 0) !== 0) skip(ctx, "skew")
        const frame0 = node.baseFrame(compIp, compOp)
        const m = node.world(frame0)
        const layerCtx: LayerCtx = { pathIds: [], maskGeoms: [] }
        let gid = parentGroupId
        const kept = ctx.opts.frameId && l.ty === 0 ? precompAsGroup(l, byInd, outerIsIdentity, clock.local(frame0)) : null
        if (ctx.opts.frameId && (l.ty === 4 || l.ty === 0 || l.ty === 1)) {
            gid = ctx.opts.newId()
            // Masks clip the LAYER, and the group is the layer (#637 P6a).
            const masks = l.masksProperties && l.masksProperties.length > 0
                ? emitMasks(ctx, l.masksProperties, m, clock.local(frame0), clock)
                : undefined
            // The layer's transform tracks have to reach its masks too.
            if (masks) for (const mk of masks) layerCtx.maskGeoms.push({ id: mk.id, anchors: mk.anchors })
            const rest = kept?.rest
            const still = !rest || (rest.translate.x === 0 && rest.translate.y === 0 && rest.scale.x === 1 && rest.scale.y === 1 && rest.rotation === 0 && rest.opacity === 1)
            ctx.groups.push({
                id: gid, frameId: ctx.opts.frameId, parentId: parentGroupId, order: ctx.order++, name: l.nm,
                ...(masks ? { masks } : {}),
                ...(still ? {} : { transform: rest }),
            })
            ctx.stats.groups++
        } else if (l.masksProperties && l.masksProperties.length > 0) {
            // No group to hang them on (a wild-path import, or a layer kind that
            // does not get one): the art still lands, the mask is counted.
            skip(ctx, "mask")
        }
        if (l.ty === 4) {
            // Shape keys are in the layer's LOCAL frames; the emitter maps
            // them to root frames through the layer clock.
            emitShapes(ctx, l.shapes ?? [], m, clock.local(frame0), layerCtx, gid, clock)
        } else if (l.ty === 1) {
            const w = num(l.sw, 0), h = num(l.sh, 0)
            const anchors = rectAnchors(w / 2, h / 2, w, h, 0).map(a => { const p = apply(m, a.x, a.y); return { ...a, x: p.x, y: p.y } })
            const path: VectorPath = { id: ctx.opts.newId(), anchors, closed: true, style: { fill: l.sc ?? "#000000", stroke: "none", strokeWidth: 0 }, ...(ctx.opts.frameId ? { frameId: ctx.opts.frameId, order: ctx.order++, parentId: gid } : {}) }
            ctx.paths.push(path)
            ctx.stats.paths++
            layerCtx.pathIds.push(path.id)
        } else if (l.ty === 0) {
            const asset = (ctx.anim.assets ?? []).find(a => a.id === l.refId)
            if (asset?.layers && depth < 8 && kept && gid) {
                // Kept as a group (#995): its layers import in its own space,
                // and its transform is the group's, not baked into them.
                emitLayers(ctx, asset.layers, gid, () => IDENTITY, false, false, [], clocks.child.local, clocks.child.toRoot, compIp, compOp, depth + 1)
                const tr: MemberKeyTracks = kept.motion ? motionTrack(kept.motion, f => sec(clock.toRoot(f))) : {}
                ctx.stats.keyedChannels += (tr.translate ? 1 : 0) + (tr.scale ? 1 : 0) + (tr.rotation ? 1 : 0)
                // Opacity and in / out are the group's own; a still opacity
                // over a rest transform is already in it.
                const pres = layerPresentation(ctx, node, compIp, compOp, compToRoot, sec)
                if (pres.opacity && !(kept.rest && !isAnimated(l.ks?.o))) { tr.opacity = pres.opacity; ctx.stats.keyedChannels++ }
                if (pres.visible) { tr.visible = pres.visible; ctx.stats.keyedChannels++ }
                if (Object.keys(tr).some(key => key !== "pivot")) ctx.tracks[gid] = tr
                continue
            }
            if (asset?.layers && depth < 8) {
                // Child times: the precomp's frame f maps from the parent's
                // via start offset + time stretch.
                const inner: LayerCtx = { pathIds: [], maskGeoms: [] }
                const before = ctx.paths.length
                const beforeGroups = ctx.groups.length
                emitLayers(ctx, asset.layers, gid, node.world, node.animated, node.curved, node.keyFrames, clocks.child.local, clocks.child.toRoot, compIp, compOp, depth + 1)
                for (let k = before; k < ctx.paths.length; k++) inner.pathIds.push(ctx.paths[k].id)
                // Masks created inside the precomp ride the precomp's transform
                // for the same reason its paths do (#637 P6a).
                for (let k = beforeGroups; k < ctx.groups.length; k++) {
                    for (const mk of ctx.groups[k].masks ?? []) inner.maskGeoms.push({ id: mk.id, anchors: mk.anchors })
                }
                // The precomp's TRANSFORM is already composed into every
                // child's world matrix, so re-applying it to a child that
                // tracked its own would apply it twice: transform tracks go to
                // the untracked only. Its opacity and in/out are presentation
                // and apply to the whole subtree either way.
                const untracked: LayerCtx = {
                    pathIds: inner.pathIds.filter(id => !ctx.tracks[id]),
                    maskGeoms: inner.maskGeoms.filter(mk => !ctx.tracks[mk.id]),
                }
                const tracked = {
                    pathIds: inner.pathIds.filter(id => !untracked.pathIds.includes(id)),
                    maskGeoms: inner.maskGeoms.filter(mk => !untracked.maskGeoms.includes(mk)),
                }
                emitLayerTracks(ctx, node, untracked, compIp, compOp, timeMap, compToRoot)
                const pres = layerPresentation(ctx, node, compIp, compOp, compToRoot, f => Math.max(0, (f - ctx.ip) * ctx.spf))
                for (const id of tracked.pathIds) applyPresentation(ctx, id, pres)
                for (const mk of tracked.maskGeoms) applyPresentation(ctx, mk.id, pres)
                continue
            }
            skip(ctx, "precomp")
        } else if (l.ty === 2) {
            skip(ctx, "image")
        } else if (l.ty === 5) {
            skip(ctx, "text")
        } else {
            if (l.ty !== 3) skip(ctx, `layer${l.ty}`)
        }
        emitLayerTracks(ctx, node, layerCtx, compIp, compOp, timeMap, compToRoot)
    }
}

// Entry

export function importLottie(anim: LottieAnimation, options: LottieImportOptions): LottieImportResult {
    const fr = num(anim.fr, 30) || 30
    const ip = num(anim.ip, 0), op = Math.max(ip, num(anim.op, ip))
    const stats: LottieImportStats = { layers: 0, paths: 0, groups: 0, keyedChannels: 0, sampledSpatial: 0, flattenedPaints: 0, masks: 0, compoundPaths: 0, skipped: {} }
    const ctx: Ctx = { anim, opts: options, stats, paths: [], groups: [], tracks: {}, order: 0, spf: 1 / fr, ip, op }
    emitLayers(ctx, anim.layers ?? [], undefined, () => IDENTITY, false, false, [], f => f, f => f, ip, op, 0)

    // Size cap (the SVG importer's contract): scale geometry + tracks.
    const maxSide = options.maxSide ?? 4096
    let width = num(anim.w, 512), height = num(anim.h, 512)
    const longest = Math.max(width, height)
    if (longest > maxSide) {
        const s = maxSide / longest
        width *= s; height *= s
        const scaleAnchors = (list: VectorAnchor[]) => list.map(a => ({ x: a.x * s, y: a.y * s, inDx: a.inDx * s, inDy: a.inDy * s, outDx: a.outDx * s, outDy: a.outDy * s }))
        for (const p of ctx.paths) {
            p.anchors = scaleAnchors(p.anchors)
            p.style = { ...p.style, strokeWidth: p.style.strokeWidth * s, ...(p.style.strokeDasharray ? { strokeDasharray: p.style.strokeDasharray.map(d => d * s) } : {}) }
        }
        // Masks scale with the art they clip, or a capped import clips the
        // wrong region (#637 P6a).
        for (const g of ctx.groups) {
            // A kept precomp's rest transform is in the same units (#995).
            if (g.transform) g.transform = { ...g.transform, pivot: { x: g.transform.pivot.x * s, y: g.transform.pivot.y * s }, translate: { x: g.transform.translate.x * s, y: g.transform.translate.y * s } }
            if (!g.masks) continue
            g.masks = g.masks.map(mk => ({ ...mk, anchors: scaleAnchors(mk.anchors) }))
        }
        scaleKeyTracks(ctx.tracks, s)
    }
    const lossy = stats.flattenedPaints > 0 || stats.sampledSpatial > 0 || Object.keys(stats.skipped).length > 0
    return { width, height, fps: fr, duration: (op - ip) / fr, paths: ctx.paths, groups: ctx.groups, tracks: ctx.tracks, stats, lossy }
}

/** Scale the length-bearing parts of tracks (translate + pivot) in place. */
export function scaleKeyTracks(tracks: Record<string, MemberKeyTracks>, s: number): void {
    if (s === 1) return
    for (const id in tracks) {
        const tr = tracks[id]
        if (tr.pivot) tr.pivot = { x: tr.pivot.x * s, y: tr.pivot.y * s }
        if (tr.translate) tr.translate = tr.translate.map(k => ({ ...k, v: { x: k.v.x * s, y: k.v.y * s } }))
        if (tr.strokeWidth) tr.strokeWidth = tr.strokeWidth.map(k => ({ ...k, v: k.v * s }))
        if (tr.anchors) tr.anchors = tr.anchors.map(k => ({ ...k, v: scaleAnchorDeltas(k.v, s) }))
    }
}

export function describeLottieImportLoss(stats: LottieImportStats): string {
    const parts: string[] = []
    if (stats.flattenedPaints > 0) parts.push(`${stats.flattenedPaints} gradient${stats.flattenedPaints === 1 ? "" : "s"} flattened`)
    if (stats.sampledSpatial > 0) parts.push(`${stats.sampledSpatial} curved motion path${stats.sampledSpatial === 1 ? "" : "s"} sampled`)
    const skipped = Object.entries(stats.skipped)
    if (skipped.length > 0) parts.push("skipped " + skipped.map(([what, n]) => `${n} ${what}`).join(", "))
    return parts.join("; ")
}

export type { LottieAsset }
