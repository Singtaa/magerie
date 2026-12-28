// Frame States schedule + evaluator (#538, docs/archive/design/frame-states-design.md
// Decision 11): the ONE evaluator the board preview, the raster executor and
// the video bake share, so preview == bake by construction.
//
// The timeline is piecewise: hold(s0) -> transition(s0->s1) -> hold(s1) ->
// ... -> hold(sN-1). Each element's spring starts at its stagger offset, and a
// transition spans the stagger spread plus the spring's true settle time, so
// a bouncy ring-out ends inside it.
//
// Pure functions of t: no Math.random, no Date.now, no state (random stagger
// order hashes the transition's stored seed).

import { springDB, springSettleDuration, clamp01 } from "./anim"
import { fnv1aHash } from "./hash"
import type {
    FrameState,
    FrameStateTransition,
    FrameStateTransform,
} from "../node-types"
import type {
    EvaluateStatesOptions,
    ResolvedElementState,
    StateSchedule,
    StateScheduleSpan,
} from "./types"

/** Defaults for a transition the user never configured (record Decision 6/9). */
export const DEFAULT_STATE_TRANSITION: FrameStateTransition = {
    duration: 0.6,
    bounce: 0.15,
    stagger: 0,
    staggerFrom: "start",
    staggerSeed: 0,
    enterExit: "fade",
}

const IDENTITY: FrameStateTransform = {
    pivot: { x: 0, y: 0 },
    translate: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
}

/** transitions[i], or the default: the one lookup seam. */
export function transitionAt(
    transitions: readonly FrameStateTransition[] | undefined,
    index: number,
): FrameStateTransition {
    return transitions?.[index] ?? DEFAULT_STATE_TRANSITION
}

export function buildStateSchedule(
    states: readonly FrameState[],
    transitions?: readonly FrameStateTransition[],
): StateSchedule {
    const spans: StateScheduleSpan[] = []
    let cursor = 0
    for (let i = 0; i < states.length; i++) {
        const hold = Math.max(0, states[i].holdSec)
        if (hold > 0 || states.length === 1) {
            spans.push({ kind: "hold", start: cursor, duration: hold, stateIndex: i })
            cursor += hold
        }
        if (i < states.length - 1) {
            const tr = transitionAt(transitions, i)
            // Span = stagger spread + the spring's TRUE settle time (#540
            // field test): ending at the perceptual duration hard-cut a
            // bouncy ring into the hold. Springs still evaluate on
            // tr.duration; only the span boundary moves past the ring-down.
            const dur = springSettleDuration(tr) + Math.max(0, tr.stagger)
            spans.push({ kind: "transition", start: cursor, duration: dur, stateIndex: i })
            cursor += dur
        }
    }
    return { spans, total: cursor }
}

interface ConcreteOverride {
    transform: FrameStateTransform
    opacity: number
    visible: boolean
}

function concrete(state: FrameState | undefined, elementId: string): ConcreteOverride {
    const o = state?.overrides[elementId]
    return {
        transform: o?.transform ?? IDENTITY,
        opacity: o?.opacity ?? 1,
        visible: o?.visible !== false,
    }
}

function lerp(a: number, b: number, s: number): number {
    return a + (b - a) * s
}

/**
 * Re-express a TRS about a DIFFERENT pivot without changing the mapping it
 * defines (#550). Interpolating two transforms with different pivots wobbles
 * - even the pivot point itself moves mid-transition - so both endpoints are
 * rebased onto one canonical pivot (the element's bbox center) before the
 * lerp. Derivation: M(x) = RS(x - p) + p + t must equal RS(x - c) + c + t',
 * so t' = t + (p - RS.p) - (c - RS.c).
 */
export function rebasePivot(t: FrameStateTransform, c: { x: number; y: number }): FrameStateTransform {
    if (t.pivot.x === c.x && t.pivot.y === c.y) return t
    const cos = Math.cos(t.rotation)
    const sin = Math.sin(t.rotation)
    // RS applied to a point (scale then rotate, the composition order).
    const rs = (p: { x: number; y: number }) => {
        const sx = p.x * t.scale.x
        const sy = p.y * t.scale.y
        return { x: sx * cos - sy * sin, y: sx * sin + sy * cos }
    }
    const rp = rs(t.pivot)
    const rc = rs(c)
    return {
        pivot: { x: c.x, y: c.y },
        translate: {
            x: t.translate.x + (t.pivot.x - rp.x) - (c.x - rc.x),
            y: t.translate.y + (t.pivot.y - rp.y) - (c.y - rc.y),
        },
        scale: { x: t.scale.x, y: t.scale.y },
        rotation: t.rotation,
    }
}

function lerpTransform(a: FrameStateTransform, b: FrameStateTransform, s: number): FrameStateTransform {
    return {
        pivot: { x: lerp(a.pivot.x, b.pivot.x, s), y: lerp(a.pivot.y, b.pivot.y, s) },
        translate: { x: lerp(a.translate.x, b.translate.x, s), y: lerp(a.translate.y, b.translate.y, s) },
        scale: { x: lerp(a.scale.x, b.scale.x, s), y: lerp(a.scale.y, b.scale.y, s) },
        rotation: lerp(a.rotation, b.rotation, s),
    }
}

/** Enter/exit preset as (transform delta, opacity target) toward "gone".
 *  `pivot` (element bbox center, frame-local) grounds the scale presets; the
 *  slide distance is fixed in frame units (reads consistently at any zoom). */
function goneState(
    preset: FrameStateTransition["enterExit"],
    base: ConcreteOverride,
    pivot: { x: number; y: number } | undefined,
): ConcreteOverride {
    const t: FrameStateTransform = {
        pivot: pivot ?? base.transform.pivot,
        translate: { ...base.transform.translate },
        scale: { ...base.transform.scale },
        rotation: base.transform.rotation,
    }
    switch (preset) {
        case "fadeScale":
            t.scale = { x: t.scale.x * 0.8, y: t.scale.y * 0.8 }
            break
        case "slideUp": t.translate = { x: t.translate.x, y: t.translate.y - 48 }; break
        case "slideDown": t.translate = { x: t.translate.x, y: t.translate.y + 48 }; break
        case "slideLeft": t.translate = { x: t.translate.x - 48, y: t.translate.y }; break
        case "slideRight": t.translate = { x: t.translate.x + 48, y: t.translate.y }; break
        case "fade": break
    }
    return { transform: t, opacity: 0, visible: true }
}

/** Resolve a HELD state (no time): the executor's idle path and the board's
 *  selected-arrangement rendering share this with the animated evaluator so
 *  the three can never drift. */
export function evaluateHold(
    states: readonly FrameState[],
    stateIndex: number,
    elementIds: readonly string[],
): Map<string, ResolvedElementState> {
    const out = new Map<string, ResolvedElementState>()
    const st = states[Math.max(0, Math.min(states.length - 1, stateIndex))]
    for (const id of elementIds) {
        const c = concrete(st, id)
        out.set(id, { transform: c.transform, opacity: c.opacity, visible: c.visible })
    }
    return out
}

/**
 * Per-element stagger start offsets (#540). Rank-based so GSAP "amount"
 * semantics hold for every mode: offset_i = amount * rank_i / (n-1).
 * - start: paint order; end: reversed
 * - center / edges: SPATIAL - distance of the element's effective pivot
 *   (base bbox pivot + the outgoing state's translate) from the members'
 *   centroid; center = closest first, edges = farthest first
 * - random: deterministic rank from fnv1a(staggerSeed + elementId) -
 *   never Math.random (the bake contract)
 */
function staggerOffsets(
    tr: FrameStateTransition,
    elementIds: readonly string[],
    fromState: FrameState | undefined,
    pivots: ReadonlyMap<string, { x: number; y: number }> | undefined,
): number[] {
    const n = elementIds.length
    const amount = Math.max(0, tr.stagger)
    if (amount === 0 || n <= 1) return elementIds.map(() => 0)

    let keys: number[]
    switch (tr.staggerFrom) {
        case "end":
            keys = elementIds.map((_, i) => n - 1 - i)
            break
        case "center":
        case "edges": {
            const eff = elementIds.map((id, i) => {
                const p = pivots?.get(id) ?? { x: i, y: 0 }
                const tx = fromState?.overrides[id]?.transform?.translate
                return { x: p.x + (tx?.x ?? 0), y: p.y + (tx?.y ?? 0) }
            })
            const cx = eff.reduce((a, p) => a + p.x, 0) / n
            const cy = eff.reduce((a, p) => a + p.y, 0) / n
            const dist = eff.map(p => Math.hypot(p.x - cx, p.y - cy))
            keys = tr.staggerFrom === "center" ? dist : dist.map(d => -d)
            break
        }
        case "random":
            keys = elementIds.map(id => parseInt(fnv1aHash(`${tr.staggerSeed}:${id}`).slice(0, 8), 16))
            break
        default:
            keys = elementIds.map((_, i) => i)
    }

    // Stable rank (ties break by paint order), then spread across `amount`.
    const order = keys.map((k, i) => ({ k, i })).sort((a, b) => (a.k - b.k) || (a.i - b.i))
    const offsets = new Array<number>(n)
    for (let rank = 0; rank < n; rank++) {
        offsets[order[rank].i] = amount * rank / (n - 1)
    }
    return offsets
}

/**
 * Holds return the exact state's overrides; transitions interpolate component-wise by the staggered
 * spring progress (transform on the RAW spring value so overshoot reads,
 * opacity clamped). Elements whose visibility flips across the transition
 * run the enter/exit preset instead of a plain lerp.
 */
export function evaluateStates(opts: EvaluateStatesOptions): Map<string, ResolvedElementState> {
    const { states, transitions, elementIds, pivots } = opts
    const out = new Map<string, ResolvedElementState>()
    if (states.length === 0) {
        for (const id of elementIds) out.set(id, { transform: IDENTITY, opacity: 1, visible: true })
        return out
    }

    const schedule = buildStateSchedule(states, transitions)
    let t = opts.t
    if (opts.loop && schedule.total > 0) {
        t = ((t % schedule.total) + schedule.total) % schedule.total
    } else {
        t = Math.max(0, Math.min(schedule.total, t))
    }

    // Find the span covering t (last span wins at t === total).
    let span = schedule.spans[schedule.spans.length - 1]
    for (const s of schedule.spans) {
        if (t >= s.start && t < s.start + s.duration) { span = s; break }
    }

    if (span.kind === "hold") {
        const st = states[span.stateIndex]
        for (const id of elementIds) {
            const c = concrete(st, id)
            out.set(id, { transform: c.transform, opacity: c.opacity, visible: c.visible })
        }
        return out
    }

    const from = states[span.stateIndex]
    const to = states[span.stateIndex + 1]
    const tr = transitionAt(transitions, span.stateIndex)
    const local = t - span.start
    const groupIds = opts.groupIds
    const memberIds = groupIds?.size ? elementIds.filter(id => !groupIds.has(id)) : elementIds
    const memberOffsets = staggerOffsets(tr, memberIds, from, pivots)
    const offsetOf = new Map(memberIds.map((id, i) => [id, memberOffsets[i]]))
    const offsets = elementIds.map(id => offsetOf.get(id) ?? 0)

    for (let i = 0; i < elementIds.length; i++) {
        const id = elementIds[i]
        const a0 = concrete(from, id)
        const b0 = concrete(to, id)
        // Raw spring for motion (overshoot reads); clamped for opacity.
        const s = springDB(local - offsets[i], { duration: tr.duration, bounce: tr.bounce })
        const sOpacity = clamp01(s)

        let a = a0
        let b = b0
        let visible = true
        if (a0.visible && !b0.visible) {
            b = goneState(tr.enterExit, b0, pivots?.get(id))       // exit
        } else if (!a0.visible && b0.visible) {
            a = goneState(tr.enterExit, a0, pivots?.get(id))       // enter
        } else if (!a0.visible && !b0.visible) {
            visible = false                                        // hidden throughout
        }

        // Rebase both endpoints onto ONE pivot so the interpolation is a
        // clean TRS blend (see rebasePivot).
        const canonical = pivots?.get(id) ?? { x: 0, y: 0 }
        out.set(id, {
            transform: lerpTransform(rebasePivot(a.transform, canonical), rebasePivot(b.transform, canonical), s),
            opacity: lerp(a.opacity, b.opacity, sOpacity),
            visible,
        })
    }
    return out
}
