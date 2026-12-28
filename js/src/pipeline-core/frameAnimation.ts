// Frame animation mode dispatch (#631, docs/frame-keyframes-design.md § 5).
//
// A Frame has two exclusive animation modes - States (arrangements + one
// spring per transition) and Keyframes (per-property keys with easing). The
// executor, the board preview ticker and the video bake must not care which
// one produced a frame, so this is the ONE seam that reads `animationMode` and
// hands back the shared resolved-member map. A `params.states` read outside
// this file and the States ops is a mode bug waiting to happen.

import { buildStateSchedule, evaluateHold, evaluateStates } from "./frameStateSchedule"
import { evaluateTracks, keyframesDuration, keyframesHaveKeys } from "./keyframeTracks"
import type { VectorFrameParams } from "../node-types"
import type {
    FrameAnimationMode,
    ResolveFrameAnimationOptions,
    ResolvedElementState,
} from "./types"

/** An explicit `animationMode` wins (the mode control writes it). Without
 *  one: keys on any track mean Keyframes, then states mean States, then a
 *  bare keyframes block (a scrubbed playhead, no key yet) means Keyframes,
 *  else no animation. So the first key write never has to persist the mode. */
export function frameAnimationMode(params: VectorFrameParams): FrameAnimationMode | undefined {
    if (params.animationMode) return params.animationMode
    if (keyframesHaveKeys(params.keyframes)) return "keyframes"
    if ((params.states?.length ?? 0) > 0) return "states"
    if (params.keyframes) return "keyframes"
    return undefined
}

export function isKeyframesMode(params: VectorFrameParams): boolean {
    return frameAnimationMode(params) === "keyframes"
}

/** True when playback would show motion: 2+ states, or any key on any track. */
export function frameIsAnimated(params: VectorFrameParams): boolean {
    switch (frameAnimationMode(params)) {
        case "states": return (params.states?.length ?? 0) > 1
        case "keyframes": return keyframesHaveKeys(params.keyframes)
        default: return false
    }
}

/** Seconds of one pass, mode-aware (0 when not animated). */
export function frameAnimationDuration(params: VectorFrameParams): number {
    switch (frameAnimationMode(params)) {
        case "states": return (params.states?.length ?? 0) > 1 ? buildStateSchedule(params.states!, params.transitions).total : 0
        case "keyframes": return keyframesDuration(params.keyframes)
        default: return 0
    }
}

/** The Keyframes authoring playhead, seconds (0 when unset / not keyframes). */
export function keyframePlayhead(params: VectorFrameParams): number {
    return isKeyframesMode(params) ? Math.max(0, params.keyframes?.playhead ?? 0) : 0
}

/**
 * - States, playing: the shared schedule at `time`; idle: the SELECTED state.
 * - Keyframes, playing: the tracks at `time`; idle: the tracks at the
 *   authoring PLAYHEAD (what the user is looking at while they key).
 * Returns undefined when the frame has nothing to resolve (a plain frame),
 * so callers keep the cheap no-override path.
 */
export function resolveFrameAnimation(
    params: VectorFrameParams,
    opts: ResolveFrameAnimationOptions,
): Map<string, ResolvedElementState> | undefined {
    const mode = frameAnimationMode(params)
    if (mode === "states") {
        const states = params.states ?? []
        if (states.length === 0) return undefined
        if (opts.playing && states.length > 1) {
            return evaluateStates({
                states,
                transitions: params.transitions,
                loop: params.loop !== false,
                t: opts.time,
                elementIds: opts.elementIds,
                pivots: opts.pivots,
                groupIds: opts.groupIds,
            })
        }
        const active = Math.max(0, Math.min(states.length - 1, params.activeState ?? 0))
        return evaluateHold(states, active, opts.elementIds)
    }
    if (mode === "keyframes") {
        const kf = params.keyframes
        if (!kf || !keyframesHaveKeys(kf)) return undefined
        // Playback wraps per `loop`; the idle playhead clamps so a playhead
        // parked on the last key renders the last key, not a wrap to 0.
        return opts.playing
            ? evaluateTracks({ keyframes: kf, t: opts.time, elementIds: opts.elementIds, pivots: opts.pivots })
            : evaluateTracks({ keyframes: kf, t: opts.playheadOverride ?? keyframePlayhead(params), elementIds: opts.elementIds, pivots: opts.pivots, clock: "playhead" })
    }
    return undefined
}
