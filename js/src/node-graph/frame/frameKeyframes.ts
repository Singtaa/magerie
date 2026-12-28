// Pure params-in / params-out (the Keyframes twin of frameStates.ts;
// docs/frame-keyframes-design.md). Every board writer reaches a track through
// THE RULE:
//
//   keys on the channel          -> upsert the key AT THE PLAYHEAD
//   no keys, playhead at 0       -> not a key write; the caller edits base
//   no keys, playhead past 0     -> TWO keys: t=0 holding the old (identity)
//                                   value, t=playhead holding the new one
//
// `keyWriteTarget` answers the first question; the writers apply the other
// two. Values are overrides relative to base, so "the old value" is identity.
//
// The transform and presentation writers decide the base case per MEMBER:
// their router (frameAnimation.memberEditTarget) sends a member with ANY keys
// to the override at every playhead, and a write routed there must land
// there. At t=0 an unkeyed channel of such a member becomes one key at 0,
// never a silent no-op. `animatedMember` is that gate.

import { resolveMemberTracks, rebasePivot, buildStateSchedule, transitionAt } from "../../pipeline-core"
import type {
    FrameKeyframes, FrameStateTransform, KeyChannel, KeyEase, Keyframe, MemberKeyTracks, VectorFrameParams,
} from "../../node-types"
import type { VectorAnchor } from "../../graph-model"
import { FULL_ELLIPSE_ARC } from "../../vector"

export const DEFAULT_KEYFRAME_FPS = 30

/** Seconds. Only dedupes; snapping puts keys on the frame grid. */
const KEY_EPSILON = 1e-4

const IDENTITY_VALUES = {
    translate: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
    opacity: 1,
    visible: true,
    trim: { start: 0, end: 1, offset: 0 },
    fill: "none",
    stroke: "none",
    strokeWidth: 0,
    anchors: [] as VectorAnchor[],
    arc: FULL_ELLIPSE_ARC,
} as const

export function frameKeyframes(params: VectorFrameParams): FrameKeyframes {
    return params.keyframes ?? { tracks: {} }
}

/** Idempotent. The mode is DERIVED from the block having keys, so a first
 *  key write is one `keyframes` paramChange; `animationMode` belongs to the
 *  segment control. */
export function ensureKeyframes(params: VectorFrameParams): VectorFrameParams {
    if (params.keyframes) return params
    return { ...params, keyframes: { tracks: {} } }
}

export function memberTracks(params: VectorFrameParams, elementId: string): MemberKeyTracks | undefined {
    return params.keyframes?.tracks[elementId]
}

export function channelHasKeys(params: VectorFrameParams, elementId: string, channel: KeyChannel): boolean {
    return (memberTracks(params, elementId)?.[channel]?.length ?? 0) > 0
}

export function memberHasKeys(params: VectorFrameParams, elementId: string): boolean {
    const tr = memberTracks(params, elementId)
    if (!tr) return false
    return KEY_CHANNELS.some(ch => (tr[ch]?.length ?? 0) > 0)
}

/** THE RULE's routing question for a channel at the current playhead. */
export function keyWriteTarget(params: VectorFrameParams, elementId: string, channel: KeyChannel): "base" | "key" {
    if (channelHasKeys(params, elementId, channel)) return "key"
    return (params.keyframes?.playhead ?? 0) > 0 ? "key" : "base"
}

/** Write the result FINAL + TRANSIENT (as `activeState`): it must reach the
 *  UI, never undo. */
export function setKeyframePlayhead(params: VectorFrameParams, t: number): VectorFrameParams {
    const next = Math.max(0, isFinite(t) ? t : 0)
    const cur = params.keyframes?.playhead ?? 0
    if (next === cur && params.keyframes) return params
    return { ...params, keyframes: { ...frameKeyframes(params), playhead: next } }
}

function upsertKey<V>(keys: readonly Keyframe<V>[] | undefined, t: number, v: V, ease?: KeyEase): Keyframe<V>[] {
    const out = keys ? [...keys] : []
    const i = out.findIndex(k => Math.abs(k.t - t) < KEY_EPSILON)
    if (i >= 0) {
        out[i] = { ...out[i], v, ...(ease ? { ease } : {}) }
        return out
    }
    out.push(ease ? { t, v, ease } : { t, v })
    out.sort((a, b) => a.t - b.t)
    return out
}

function withMemberTracks(
    params: VectorFrameParams,
    elementId: string,
    edit: (tr: MemberKeyTracks) => MemberKeyTracks,
): VectorFrameParams {
    const base = ensureKeyframes(params)
    const kf = frameKeyframes(base)
    const prev = kf.tracks[elementId] ?? {}
    const next = edit(prev)
    if (next === prev) return params
    if (JSON.stringify(next) === JSON.stringify(prev)) return params
    return { ...base, keyframes: { ...kf, tracks: { ...kf.tracks, [elementId]: next } } }
}

/**
 * Unchanged when the target is "base" (the caller edits geometry) or nothing
 * changes. `explicit`: for controls with NO base (trim), a first value at t=0
 * becomes a single key.
 */
export function writeKeyAt<C extends KeyChannel>(
    params: VectorFrameParams,
    elementId: string,
    channel: C,
    t: number,
    value: NonNullable<MemberKeyTracks[C]>[number]["v"],
    explicit = false,
    baseValue?: NonNullable<MemberKeyTracks[C]>[number]["v"],
): VectorFrameParams {
    if (!channelHasKeys(params, elementId, channel) && t <= 0 && !explicit) return params
    return withMemberTracks(params, elementId, tr => {
        const existing = tr[channel] as Keyframe<typeof value>[] | undefined
        let keys = existing
        if ((!keys || keys.length === 0) && t > 0) {
            // The motion starts from where the member WAS: identity, or an
            // absolute channel's base value.
            keys = [{ t: 0, v: (baseValue ?? IDENTITY_VALUES[channel]) as typeof value }]
        }
        const next = upsertKey(keys, t, value)
        return { ...tr, [channel]: next }
    })
}

/** Identity when unkeyed. */
export function sampleChannelAt<C extends KeyChannel>(
    params: VectorFrameParams,
    elementId: string,
    channel: C,
    t: number,
    baseValue?: NonNullable<MemberKeyTracks[C]>[number]["v"],
): NonNullable<MemberKeyTracks[C]>[number]["v"] {
    const r = resolveMemberTracks(memberTracks(params, elementId), t, undefined)
    switch (channel) {
        case "translate": return r.transform.translate as never
        case "scale": return r.transform.scale as never
        case "rotation": return r.transform.rotation as never
        case "opacity": return r.opacity as never
        case "trim": return (r.trim ?? IDENTITY_VALUES.trim) as never
        case "fill": return (r.style?.fill ?? baseValue ?? IDENTITY_VALUES.fill) as never
        case "stroke": return (r.style?.stroke ?? baseValue ?? IDENTITY_VALUES.stroke) as never
        case "strokeWidth": return (r.style?.strokeWidth ?? baseValue ?? IDENTITY_VALUES.strokeWidth) as never
        case "anchors": return (r.anchors ?? IDENTITY_VALUES.anchors) as never
        case "arc": return (r.arc ?? baseValue ?? IDENTITY_VALUES.arc) as never
        default: return r.visible as never
    }
}

/** `writeKeyAt`'s `explicit` for these writers (see the module comment). */
function animatedMember(params: VectorFrameParams, elementId: string): boolean {
    return memberHasKeys(params, elementId)
}

/**
 * Body drag: the translate at t plus the total gesture delta. `params` is
 * the gesture-start snapshot, so the delta is never composed per event.
 */
export function translateKeyAt(
    params: VectorFrameParams,
    elementId: string,
    t: number,
    dx: number,
    dy: number,
): VectorFrameParams {
    if (!isFinite(dx) || !isFinite(dy) || (dx === 0 && dy === 0)) return params
    const cur = sampleChannelAt(params, elementId, "translate", t)
    return writeKeyAt(params, elementId, "translate", t, { x: cur.x + dx, y: cur.y + dy }, animatedMember(params, elementId))
}

/** Closer than this, the box left a channel where it was: float noise from
 *  the pivot rebase, far below anything a gesture can set. */
const BOX_UNCHANGED_EPS = 1e-6

/**
 * Transform box: the WHOLE resolved TRS at t, never a delta. The first key
 * sets the member's track pivot; later writes rebase onto it, so all keys
 * share one pivot and the channel-wise lerp is a clean TRS blend. A channel
 * with no keys whose value the box left alone takes none (#722): a turn keys
 * rotation, not identity translate and scale beside it.
 */
export function setKeyframeTransformAt(
    params: VectorFrameParams,
    elementId: string,
    t: number,
    transform: FrameStateTransform,
): VectorFrameParams {
    const stored = memberTracks(params, elementId)?.pivot
    const pivot = stored ?? transform.pivot
    const xf = rebasePivot(transform, pivot)
    const animated = animatedMember(params, elementId)
    let next = params
    if (!stored) next = withMemberTracks(next, elementId, tr => ({ ...tr, pivot: { x: pivot.x, y: pivot.y } }))
    const changed = (channel: "translate" | "scale" | "rotation", v: { x: number; y: number } | number) => {
        if (channelHasKeys(params, elementId, channel)) return true
        const cur = sampleChannelAt(params, elementId, channel, t)
        if (typeof v === "number") return Math.abs(v - (cur as number)) > BOX_UNCHANGED_EPS
        const c = cur as { x: number; y: number }
        return Math.abs(v.x - c.x) > BOX_UNCHANGED_EPS || Math.abs(v.y - c.y) > BOX_UNCHANGED_EPS
    }
    const translate = { x: xf.translate.x, y: xf.translate.y }
    const scale = { x: xf.scale.x, y: xf.scale.y }
    if (changed("translate", translate)) next = writeKeyAt(next, elementId, "translate", t, translate, animated)
    if (changed("scale", scale)) next = writeKeyAt(next, elementId, "scale", t, scale, animated)
    if (changed("rotation", xf.rotation)) next = writeKeyAt(next, elementId, "rotation", t, xf.rotation, animated)
    return next
}

/**
 * Typed fields: ONE linear channel, so typing a rotation keys only rotation.
 * `pivot` (frame-local centre) seeds the track pivot when the member has
 * none; a stored pivot wins, since existing keys were written about it.
 */
export function writeLinearKeyAt(
    params: VectorFrameParams,
    elementId: string,
    channel: "scale" | "rotation",
    t: number,
    value: { x: number; y: number } | number,
    pivot: { x: number; y: number },
): VectorFrameParams {
    // No keys at t=0: the caller edits the design instead.
    const animated = animatedMember(params, elementId)
    if (!animated && t <= 0) return params
    let next = params
    if (!memberTracks(params, elementId)?.pivot) {
        next = withMemberTracks(next, elementId, tr => ({ ...tr, pivot: { x: pivot.x, y: pivot.y } }))
    }
    return channel === "scale"
        ? writeKeyAt(next, elementId, "scale", t, value as { x: number; y: number }, animated)
        : writeKeyAt(next, elementId, "rotation", t, value as number, animated)
}

/** For live-preview seeds; undefined without transform keys. */
export function keyframeTransformAt(
    params: VectorFrameParams,
    elementId: string,
    t: number,
): FrameStateTransform | undefined {
    const tr = memberTracks(params, elementId)
    if (!tr || !((tr.translate?.length ?? 0) > 0 || (tr.scale?.length ?? 0) > 0 || (tr.rotation?.length ?? 0) > 0)) return undefined
    return resolveMemberTracks(tr, t, undefined).transform
}

export function setKeyOpacityAt(params: VectorFrameParams, elementId: string, t: number, opacity: number): VectorFrameParams {
    return writeKeyAt(params, elementId, "opacity", t, Math.max(0, Math.min(1, opacity)), animatedMember(params, elementId))
}

export function setKeyVisibleAt(params: VectorFrameParams, elementId: string, t: number, visible: boolean): VectorFrameParams {
    return writeKeyAt(params, elementId, "visible", t, visible, animatedMember(params, elementId))
}

export function deleteKeyAt(params: VectorFrameParams, elementId: string, channel: KeyChannel, t: number): VectorFrameParams {
    return withMemberTracks(params, elementId, tr => {
        const keys = tr[channel] as Keyframe<unknown>[] | undefined
        if (!keys) return tr
        const rest = keys.filter(k => Math.abs(k.t - t) >= KEY_EPSILON)
        if (rest.length === keys.length) return tr
        const next = { ...tr } as Record<string, unknown>
        if (rest.length === 0) delete next[channel]
        else next[channel] = rest
        return next as MemberKeyTracks
    })
}

/** For members that left the frame (pruneStateOverrides' twin, same
 *  reducer sites). */
export function pruneKeyTracks(params: VectorFrameParams, liveElementIds: ReadonlySet<string>): VectorFrameParams {
    const kf = params.keyframes
    if (!kf) return params
    const ids = Object.keys(kf.tracks)
    if (ids.every(id => liveElementIds.has(id))) return params
    const tracks: Record<string, MemberKeyTracks> = {}
    for (const id of ids) if (liveElementIds.has(id)) tracks[id] = kf.tracks[id]
    return { ...params, keyframes: { ...kf, tracks } }
}

export interface KeyRef {
    id: string
    channel: KeyChannel
    t: number
}

export const KEY_CHANNELS: readonly KeyChannel[] = ["translate", "scale", "rotation", "opacity", "visible", "trim", "fill", "stroke", "strokeWidth", "anchors", "arc"]

export function hasKeyAt(params: VectorFrameParams, elementId: string, channel: KeyChannel, t: number): boolean {
    return (memberTracks(params, elementId)?.[channel] ?? []).some(k => Math.abs(k.t - t) < KEY_EPSILON)
}

export function keyedChannels(params: VectorFrameParams, elementId: string): KeyChannel[] {
    return KEY_CHANNELS.filter(ch => channelHasKeys(params, elementId, ch))
}

/** The property row's diamond: key the current value at t (a hold), or
 *  remove the key there. */
export function toggleKeyAt(params: VectorFrameParams, elementId: string, channel: KeyChannel, t: number, baseValue?: unknown): VectorFrameParams {
    if (hasKeyAt(params, elementId, channel, t)) return deleteKeyAt(params, elementId, channel, t)
    const v = sampleChannelAt(params, elementId, channel, t, baseValue as never)
    // The diamond is explicit: THE RULE's base case is for gesture writes.
    if (!channelHasKeys(params, elementId, channel) && t <= 0) {
        return withMemberTracks(params, elementId, tr => ({ ...tr, [channel]: [{ t: 0, v }] }))
    }
    return writeKeyAt(params, elementId, channel, t, v as never, false, baseValue as never)
}

/** Translate when nothing is animated yet. */
export function keyAllAt(params: VectorFrameParams, elementId: string, t: number): VectorFrameParams {
    const channels = keyedChannels(params, elementId)
    let next = params
    for (const ch of channels.length > 0 ? channels : ["translate" as const]) {
        if (!hasKeyAt(next, elementId, ch, t)) next = toggleKeyAt(next, elementId, ch, t)
    }
    return next
}

export function deleteKeys(params: VectorFrameParams, keys: readonly KeyRef[]): VectorFrameParams {
    let next = params
    for (const k of keys) next = deleteKeyAt(next, k.id, k.channel, k.t)
    return next
}

/** Floored at 0. A key landing on an unselected key of its channel
 *  replaces it. */
export function moveKeys(params: VectorFrameParams, keys: readonly KeyRef[], dt: number): VectorFrameParams {
    if (dt === 0 || keys.length === 0) return params
    const minT = Math.min(...keys.map(k => k.t))
    const shift = Math.max(dt, -minT)
    if (shift === 0) return params
    const selected = new Set(keys.map(k => `${k.id}|${k.channel}|${k.t}`))
    let next = params
    const byTrack = new Map<string, KeyRef[]>()
    for (const k of keys) {
        const key = `${k.id}|${k.channel}`
        const list = byTrack.get(key)
        if (list) list.push(k)
        else byTrack.set(key, [k])
    }
    for (const list of byTrack.values()) {
        const { id, channel } = list[0]
        const track = (memberTracks(next, id)?.[channel] ?? []) as Keyframe<unknown>[]
        const moved = track.map(k => selected.has(`${id}|${channel}|${k.t}`) ? { ...k, t: k.t + shift } : k)
        const movedTimes = new Set(moved.filter((_, i) => selected.has(`${id}|${channel}|${track[i].t}`)).map(k => k.t))
        const merged = moved.filter((k, i) => selected.has(`${id}|${channel}|${track[i].t}`) || !movedTimes.has(k.t))
        merged.sort((a, b) => a.t - b.t)
        next = withMemberTracks(next, id, tr => ({ ...tr, [channel]: merged }))
    }
    return next
}

export function setKeysEase(params: VectorFrameParams, keys: readonly KeyRef[], ease: KeyEase | undefined): VectorFrameParams {
    let next = params
    for (const k of keys) {
        next = withMemberTracks(next, k.id, tr => {
            const track = tr[k.channel] as Keyframe<unknown>[] | undefined
            if (!track) return tr
            const i = track.findIndex(kk => Math.abs(kk.t - k.t) < KEY_EPSILON)
            if (i < 0) return tr
            const updated = [...track]
            const { ease: _drop, ...rest } = updated[i]
            void _drop
            updated[i] = ease ? { ...rest, ease } : rest
            return { ...tr, [k.channel]: updated }
        })
    }
    return next
}

export function keyTimes(params: VectorFrameParams): number[] {
    const set = new Set<number>()
    const kf = params.keyframes
    if (!kf) return []
    for (const id in kf.tracks) {
        const tr = kf.tracks[id]
        for (const ch of KEY_CHANNELS) for (const k of tr[ch] ?? []) set.add(k.t)
    }
    return [...set].sort((a, b) => a - b)
}

export function nextKeyTime(params: VectorFrameParams, t: number): number | undefined {
    return keyTimes(params).find(kt => kt > t + KEY_EPSILON)
}

export function prevKeyTime(params: VectorFrameParams, t: number): number | undefined {
    const times = keyTimes(params).filter(kt => kt < t - KEY_EPSILON)
    return times.length > 0 ? times[times.length - 1] : undefined
}

/** `duration: undefined` = auto. */
export function setKeyframesSettings(
    params: VectorFrameParams,
    patch: { fps?: number; duration?: number | undefined; loop?: boolean },
): VectorFrameParams {
    const kf = frameKeyframes(params)
    const next: FrameKeyframes = { ...kf }
    if ("fps" in patch) next.fps = patch.fps
    if ("duration" in patch) { if (patch.duration === undefined) delete next.duration; else next.duration = patch.duration }
    if ("loop" in patch) next.loop = patch.loop
    return { ...params, keyframes: next }
}

export function snapToFrame(t: number, fps: number): number {
    const f = Math.max(1, fps)
    return Math.round(t * f) / f
}

/** Gentle / Snappy settle, Bouncy / Wobbly overshoot (y past 1).
 *  Approximate by design. */
function easeForTransition(tr: { duration: number; bounce: number }): KeyEase {
    if (tr.bounce > 0.25) return { kind: "bezier", x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 }
    if (tr.bounce > 0.05) return { kind: "bezier", x1: 0.34, y1: 1.3, x2: 0.7, y2: 1 }
    if (tr.duration < 0.4) return { kind: "bezier", x1: 0.2, y1: 0, x2: 0, y2: 1 }
    return { kind: "bezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
}

/**
 * Each state's hold becomes two keys (hold at its start, the transition's
 * ease at its end) on every member any state overrides; a visibility flip
 * becomes an opacity fade. Stagger isn't carried. The states stay in params
 * under an explicit Keyframes mode, so switching back restores them.
 */
export function convertStatesToKeyframes(params: VectorFrameParams): VectorFrameParams {
    const states = params.states ?? []
    if (states.length === 0) return { ...params, animationMode: "keyframes", keyframes: frameKeyframes(params) }
    const schedule = buildStateSchedule(states, params.transitions)
    const ids = new Set<string>()
    for (const s of states) for (const id in s.overrides) ids.add(id)
    const tracks: Record<string, MemberKeyTracks> = {}
    for (const id of ids) {
        let pivot: { x: number; y: number } | undefined
        for (const s of states) { const p = s.overrides[id]?.transform?.pivot; if (p) { pivot = { ...p }; break } }
        const tr: MemberKeyTracks = { pivot: pivot ?? { x: 0, y: 0 } }
        const push = <C extends KeyChannel>(ch: C, t: number, v: NonNullable<MemberKeyTracks[C]>[number]["v"], ease?: KeyEase) => {
            const list = (tr[ch] ?? []) as Keyframe<typeof v>[]
            list.push(ease ? { t, v, ease } : { t, v })
            ;(tr as Record<string, unknown>)[ch] = list
        }
        for (const span of schedule.spans) {
            if (span.kind !== "hold") continue
            const i = span.stateIndex
            const o = states[i].overrides[id]
            const xf = o?.transform ? rebasePivot(o.transform, tr.pivot!) : undefined
            const trans = transitionAt(params.transitions, i)
            const ease = easeForTransition(trans)
            const isLast = i === states.length - 1
            const times = isLast ? [span.start] : [span.start, span.start + span.duration]
            times.forEach((t, k) => {
                const seg: KeyEase | undefined = k === 0 && !isLast ? { kind: "hold" } : (isLast ? undefined : ease)
                push("translate", t, xf ? { ...xf.translate } : { x: 0, y: 0 }, seg)
                push("scale", t, xf ? { ...xf.scale } : { x: 1, y: 1 }, seg)
                push("rotation", t, xf?.rotation ?? 0, seg)
                push("opacity", t, o?.visible === false ? 0 : (o?.opacity ?? 1), seg)
            })
        }
        tracks[id] = tr
    }
    return {
        ...params,
        animationMode: "keyframes",
        keyframes: { ...frameKeyframes(params), tracks, duration: schedule.total > 0 ? schedule.total : undefined, loop: params.loop !== false },
    }
}
