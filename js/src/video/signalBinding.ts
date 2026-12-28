// Signal -> clip lowering (docs/signal-design.md)
//
// A clip's `signalBindings` are lowered here, in the Video Timeline's EXECUTOR,
// into plain `transformKeys` over the clip window. The descriptor, the schema
// and both native engines never see a binding: they see keyframes they already
// interpolate per frame, in preview and in export alike. That is what makes
// preview equal export by construction rather than by a second implementation
// of the same curve on the export path.
//
// Pure: a function of (clip, channels, fps). No clock, no state, no I/O.

import type { SignalChannel } from "../signal"
import { isUsableChannel, sampleChannelInSpan, pruneCollinearFlat } from "../signal"
import type { TransformKey, TimelineClip, SignalBindableParam } from "../node-types"
import { transformAtTime } from "./timelineOps"

/** Below this difference two neighbouring keys count as "on the line between
 *  their neighbours" and the middle one is dropped. 1/512 is finer than a
 *  viewer can see in an opacity ramp or a sub-pixel offset, and it collapses a
 *  gate channel (mostly flat) from one key per frame to a handful. */
const PRUNE_EPS = 1 / 512

/** Ceiling on the keys a clip contributes to the descriptor, applied AFTER
 *  pruning. A cap on the STEP COUNT drops the key rate on any clip over about
 *  6.7 minutes: a 20 minute clip at 30 fps wants 36,000 steps, and at 12,000
 *  it runs at 10 Hz, gate edges up to 100 ms late instead of 33 ms. A 20
 *  minute narration is the target use case, not a pathological clip.
 *
 *  Pruning is what keeps the descriptor small: on a gate-shaped channel it
 *  removes about 93% of the keys (12,001 -> 800), so after it the ceiling
 *  almost never bites. */
const MAX_KEYS = 12000

/** Backstop on the STEP count, so a nonsense duration cannot allocate without
 *  bound before pruning gets a chance. ~4.6 hours of per-frame keys at 30 Hz -
 *  far past anything the rate cap above is about, and not a rate the caller
 *  will ever notice losing. */
const MAX_STEPS = 500000

/** Order the fields are written into a key, so the pruning comparison and the
 *  key construction agree on the vector. */
const KEY_FIELDS: readonly SignalBindableParam[] = ["x", "y", "scale", "rotation", "opacity"]

/** Clamp a driven value to what the field can mean. Opacity is 0..1 and scale
 *  cannot be negative; x/y/rotation are unbounded by design (the user shapes
 *  them with Remap). */
function clampField(param: SignalBindableParam, v: number): number {
    if (param === "opacity") return Math.max(0, Math.min(1, v))
    if (param === "scale") return Math.max(0, v)
    return v
}

/**
 * Lower a clip's signal bindings into transform keys.
 *
 * `channels` maps a channel NAME to the merged channel under it. A binding
 * naming a channel with no contributors is INERT: it is skipped, so the field
 * keeps its static value (or its manual keys) rather than snapping to zero.
 * Deleting the last narration clip must not black out the graphic that was
 * following it.
 *
 * Returns null when the clip has no usable binding, meaning "leave
 * `transformKeys` alone".
 */
export function lowerSignalBindings(
    clip: TimelineClip,
    channels: ReadonlyMap<string, SignalChannel>,
    fps: number,
): TransformKey[] | null {
    const bindings = clip.signalBindings
    if (!bindings || bindings.length === 0) return null
    if (clip.duration <= 0) return null

    const live = bindings.filter(b => isUsableChannel(channels.get(b.channel)))
    if (live.length === 0) return null

    // Never above the comp fps: a key the compositor cannot land on is bytes in
    // the descriptor and nothing on the screen. Never above the channel's own
    // rate either, for the same reason in the other direction.
    const channelHz = Math.max(...live.map(b => channels.get(b.channel)!.hz))
    const rate = Math.max(1, Math.min(fps > 0 ? fps : 30, channelHz))

    let steps = Math.round(clip.duration * rate)
    if (steps > MAX_STEPS) steps = MAX_STEPS
    if (steps < 1) steps = 1

    // A clip with no manual keys has ONE transform for its whole length.
    // Resolving it per step cost about 55 ms on a 20 minute clip on EVERY
    // timeline execute, which runs on every tracks commit. The hand-keyed case
    // resolves per step, because there it genuinely varies.
    const staticBase = (clip.transformKeys?.length ?? 0) > 0 ? null : transformAtTime(clip, 0)

    // Resolve each binding's channel ONCE. The loop below runs tens of
    // thousands of times on a long clip, and a Map lookup per binding per step
    // is the kind of cost that only shows up at that scale.
    const bound = live.map(b => ({ param: b.param, channel: channels.get(b.channel)! }))
    const start = clip.timelineStart
    const dur = clip.duration

    const keys: TransformKey[] = []
    // The same numbers the keys carry, flat, for an allocation-free prune.
    const times: number[] = new Array(steps + 1)
    const flat: number[] = new Array((steps + 1) * KEY_FIELDS.length)
    for (let i = 0; i <= steps; i++) {
        // Inclusive of both ends: the last key sits exactly on the clip's out
        // point, so the held value past it is the value the signal ended on.
        const tRel = i === steps ? dur : (i / steps) * dur
        // Unbound fields come from whatever the clip already says at this time
        // (its static transform, or its manual keys), so a hand-keyed slide and
        // a signal-driven opacity compose instead of overwriting each other.
        const base = staticBase ?? transformAtTime(clip, tRel)
        // Written out rather than spread: a spread per step allocates a second
        // object nothing reads, 36,000 of them at 36,000 steps. Measured, the
        // spread costs 4.7% of the lowering on Windows and 2-3% on the Mac
        // (staticBase above is worth 36-59%): kept for the allocations, too
        // small for a wall-clock test to pin (#656).
        const key: TransformKey = {
            t: tRel, x: base.x, y: base.y, scale: base.scale,
            rotation: base.rotation, opacity: base.opacity,
        }
        for (let j = 0; j < bound.length; j++) {
            // sampleChannelInSpan, not sampleChannel: past the end of the
            // narration the level is ZERO, not the last syllable held. A
            // graphic bound to a channel that has run out goes away.
            const v = sampleChannelInSpan(bound[j].channel, start + tRel)
            key[bound[j].param] = clampField(bound[j].param, v)
        }
        keys.push(key)
        times[i] = tRel
        const o = i * KEY_FIELDS.length
        for (let k = 0; k < KEY_FIELDS.length; k++) flat[o + k] = key[KEY_FIELDS[k]] as number
    }

    const pruned = pruneCollinearFlat(keys, times, flat, KEY_FIELDS.length, PRUNE_EPS)
    if (pruned.length <= MAX_KEYS) return pruned
    // Past the ceiling even after pruning: keep an evenly spaced subset, ends
    // included, rather than truncating and losing the tail entirely.
    const stride = pruned.length / MAX_KEYS
    const out: TransformKey[] = []
    for (let i = 0; i < MAX_KEYS; i++) out.push(pruned[Math.min(pruned.length - 1, Math.floor(i * stride))])
    if (out[out.length - 1] !== pruned[pruned.length - 1]) out[out.length - 1] = pruned[pruned.length - 1]
    return out
}
