// Frame Keyframes evaluator (#631, docs/frame-keyframes-design.md § 5): the
// ONE evaluator the board preview, the raster executor and the video bake
// share, so preview == raster == bake by construction, as evaluateStates
// keeps it for States mode.
//
// Per member, per channel, a sorted keyframe list over continuous seconds.
// Before the first key the first value holds; after the last the last holds;
// between two keys the segment's easing (on the EARLIER key) drives a
// component-wise lerp. Numbers lerp on the raw (possibly overshooting) eased
// progress; opacity is clamped afterwards; a boolean never tweens (hold).
//
// Pure functions of t: no Math.random, no Date.now, no state.

import { clamp01 } from "./anim"
import { easeProgress } from "./bezierEase"
import type { FrameKeyframes, FrameStateTransform, Keyframe, MemberKeyTracks, StyleOverride } from "../node-types"
import { lerpAnchorDeltas } from "../vector"
import { parseHex } from "../utils"
import type { TrimValue, EllipseArc } from "../vector"
import type { EvaluateTracksOptions, ResolvedElementState } from "./types"

/** ONE channel's keys (sorted by t) sampled at t. */
export function sampleKeys<V>(
    keys: readonly Keyframe<V>[] | undefined,
    t: number,
    lerpV: (a: V, b: V, s: number) => V,
): V | undefined {
    if (!keys || keys.length === 0) return undefined
    if (t <= keys[0].t) return keys[0].v
    const last = keys[keys.length - 1]
    if (t >= last.t) return last.v
    // Linear scan: a track is tens of keys.
    for (let i = 0; i < keys.length - 1; i++) {
        const k0 = keys[i]
        const k1 = keys[i + 1]
        if (t < k0.t || t >= k1.t) continue
        const span = k1.t - k0.t
        const p = span > 0 ? (t - k0.t) / span : 1
        return lerpV(k0.v, k1.v, easeProgress(k0.ease, p))
    }
    return last.v
}

const lerpNum = (a: number, b: number, s: number) => a + (b - a) * s
const lerpVec2 = (a: { x: number; y: number }, b: { x: number; y: number }, s: number) =>
    ({ x: lerpNum(a.x, b.x, s), y: lerpNum(a.y, b.y, s) })
const holdBool = (a: boolean) => a

/** Duration of one pass: explicit, else the latest key across every track,
 *  else 0. */
export function keyframesDuration(kf: FrameKeyframes | undefined): number {
    if (!kf) return 0
    if (kf.duration !== undefined && kf.duration > 0) return kf.duration
    let end = 0
    for (const id in kf.tracks) {
        const tr = kf.tracks[id]
        for (const ch of CHANNELS) {
            const keys = tr[ch]
            if (keys && keys.length > 0) end = Math.max(end, keys[keys.length - 1].t)
        }
    }
    return end
}

const CHANNELS = ["translate", "scale", "rotation", "opacity", "visible", "trim", "fill", "stroke", "strokeWidth", "anchors", "arc"] as const

function formatHexColor(c: readonly [number, number, number, number]): string {
    const h = (n: number) => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, "0")
    return `#${h(c[0])}${h(c[1])}${h(c[2])}${c[3] < 1 ? h(c[3]) : ""}`
}

/** Colour lerp in straight-alpha sRGB (the CSS / Lottie convention). "none"
 *  on either side holds until the segment ends (no colour to blend to). */
export function lerpHexColor(a: string, b: string, s: number): string {
    const ca = parseHex(a), cb = parseHex(b)
    if (!ca || !cb) return s >= 1 ? b : a
    return formatHexColor([lerpNum(ca.r, cb.r, s), lerpNum(ca.g, cb.g, s), lerpNum(ca.b, cb.b, s), lerpNum(ca.a, cb.a, s)])
}
const lerpTrim = (a: TrimValue, b: TrimValue, s: number): TrimValue =>
    ({ start: lerpNum(a.start, b.start, s), end: lerpNum(a.end, b.end, s), offset: lerpNum(a.offset, b.offset, s) })
/** Value by value: the pose makes the anchors from the result, so the
 *  ends run round the ellipse. */
const lerpArc = (a: EllipseArc, b: EllipseArc, s: number): EllipseArc =>
    ({ start: lerpNum(a.start, b.start, s), sweep: lerpNum(a.sweep, b.sweep, s), ratio: lerpNum(a.ratio, b.ratio, s) })

export function keyframesHaveKeys(kf: FrameKeyframes | undefined): boolean {
    if (!kf) return false
    for (const id in kf.tracks) {
        const tr = kf.tracks[id]
        for (const ch of CHANNELS) if ((tr[ch]?.length ?? 0) > 0) return true
    }
    return false
}

const IDENTITY_XF: FrameStateTransform = {
    pivot: { x: 0, y: 0 },
    translate: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
}

/** ONE member's tracks at t (already wrapped or clamped). */
export function resolveMemberTracks(
    tr: MemberKeyTracks | undefined,
    t: number,
    pivot: { x: number; y: number } | undefined,
): ResolvedElementState {
    if (!tr) return { transform: pivot ? { ...IDENTITY_XF, pivot } : IDENTITY_XF, opacity: 1, visible: true }
    // The track's stored pivot is AUTHORITATIVE: every key's translate was
    // written about it, so re-expressing the values about a live bbox centre
    // would change the mapping. The member pivot only fills in for tracks
    // that never recorded one (opacity / visibility-only members).
    const p = tr.pivot ?? pivot ?? IDENTITY_XF.pivot
    const translate = sampleKeys(tr.translate, t, lerpVec2) ?? IDENTITY_XF.translate
    const scale = sampleKeys(tr.scale, t, lerpVec2) ?? IDENTITY_XF.scale
    const rotation = sampleKeys(tr.rotation, t, lerpNum) ?? 0
    const opacity = clamp01(sampleKeys(tr.opacity, t, lerpNum) ?? 1)
    const visible = sampleKeys(tr.visible, t, holdBool) ?? true
    const trim = sampleKeys(tr.trim, t, lerpTrim)
    const anchors = sampleKeys(tr.anchors, t, lerpAnchorDeltas)
    const arc = sampleKeys(tr.arc, t, lerpArc)
    const fill = sampleKeys(tr.fill, t, lerpHexColor)
    const stroke = sampleKeys(tr.stroke, t, lerpHexColor)
    const strokeWidth = sampleKeys(tr.strokeWidth, t, lerpNum)
    const style: StyleOverride | undefined = fill !== undefined || stroke !== undefined || strokeWidth !== undefined
        ? { ...(fill !== undefined ? { fill } : {}), ...(stroke !== undefined ? { stroke } : {}), ...(strokeWidth !== undefined ? { strokeWidth } : {}) }
        : undefined
    return {
        transform: { pivot: { x: p.x, y: p.y }, translate, scale, rotation },
        opacity,
        visible,
        ...(trim ? { trim } : {}),
        ...(style ? { style } : {}),
        ...(anchors && anchors.length > 0 ? { anchors } : {}),
        ...(arc ? { arc } : {}),
    }
}

/** Wrap (loop) or clamp t onto one pass of the keyframes' duration. */
export function keyframesClock(kf: FrameKeyframes, t: number, clock: "playback" | "playhead" = "playback"): number {
    const total = keyframesDuration(kf)
    if (total <= 0) return 0
    if (clock === "playback" && kf.loop !== false) return ((t % total) + total) % total
    return Math.max(0, Math.min(total, t))
}

export function evaluateTracks(opts: EvaluateTracksOptions): Map<string, ResolvedElementState> {
    const { keyframes, elementIds, pivots } = opts
    const t = keyframesClock(keyframes, opts.t, opts.clock)
    const out = new Map<string, ResolvedElementState>()
    for (const id of elementIds) {
        out.set(id, resolveMemberTracks(keyframes.tracks[id], t, pivots?.get(id)))
    }
    return out
}
