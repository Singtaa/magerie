// Board writers ask this module where an edit lands; it dispatches on the
// frame's animation mode: States write the active state's override, Keyframes
// obey THE RULE at the playhead. The render-side twin is
// pipeline-core/frameAnimation.
//
// Writers hold a gesture-start SNAPSHOT and re-derive from snapshot + TOTAL
// delta per event, so everything here is pure.

import {
    activeStateIndex, translateStateOverride, setStateOverrideTransform, setStateOverrideVisible, setStateOverrideOpacity,
    isElementVisibleInState, stateOverrideOpacity,
} from "./frameStates"
import {
    keyWriteTarget, memberHasKeys, translateKeyAt, setKeyframeTransformAt, keyframeTransformAt, setKeyVisibleAt,
    setKeyOpacityAt, sampleChannelAt, writeKeyAt, channelHasKeys, writeLinearKeyAt,
} from "./frameKeyframes"
import { frameAnimationMode, keyframePlayhead, rebasePivot, affineApply, type Affine } from "../../pipeline-core"
import type { FrameState, FrameKeyframes, FrameStateTransform, VectorFrameParams } from "../../node-types"

export { frameAnimationMode, isKeyframesMode, frameIsAnimated, frameAnimationDuration, keyframePlayhead } from "../../pipeline-core"

/**
 * - "override": a state override (non-base state active) or a key (Keyframes
 *   with keys on the member, or playhead past 0).
 * - "base": the member's own geometry.
 */
export function memberEditTarget(params: VectorFrameParams, elementId: string): "base" | "override" {
    switch (frameAnimationMode(params)) {
        case "states": return activeStateIndex(params) > 0 ? "override" : "base"
        case "keyframes":
            return memberHasKeys(params, elementId) || keyWriteTarget(params, elementId, "translate") === "key"
                ? "override" : "base"
        default: return "base"
    }
}

/**
 * Where a member's Opacity goes (#998): its rest value while the design is
 * edited (no animation, state 1, or Keyframes where the opacity channel would
 * not key) and nothing there overrides it, else the state's or key's
 * override, which the rest caps. A file faded at the design by an override
 * (all there was before #998) moves that override first.
 */
export function opacityEditTarget(params: VectorFrameParams, elementId: string): "rest" | "override" {
    const design = (() => {
        switch (frameAnimationMode(params)) {
            case "states": return activeStateIndex(params) === 0
            case "keyframes": return keyWriteTarget(params, elementId, "opacity") !== "key"
            default: return true
        }
    })()
    return design && Math.abs(memberOpacity(params, elementId) - 1) < 1e-9 ? "rest" : "override"
}

/** Anchor editing is base-only: off while a non-base state is selected or
 *  the playhead is past 0. */
export function suppressesAnchorEdit(params: VectorFrameParams): boolean {
    switch (frameAnimationMode(params)) {
        case "states": return activeStateIndex(params) > 0
        case "keyframes": return keyframePlayhead(params) > 0
        default: return false
    }
}

/** A member in MORPH authoring keeps its anchor chrome past playhead 0 (and
 *  gets no transform box; they'd fight over the corners): the Shape row is
 *  keyed and no transform / trim key moves it off base space (morph deltas
 *  are additive, so the chrome draws what the board shows). The drag writes
 *  an `anchors` key at the playhead. */
export function anchorEditStaysOpen(params: VectorFrameParams, elementId: string): boolean {
    if (frameAnimationMode(params) !== "keyframes") return false
    return channelHasKeys(params, elementId, "anchors")
        && !channelHasKeys(params, elementId, "translate") && !channelHasKeys(params, elementId, "scale")
        && !channelHasKeys(params, elementId, "rotation") && !channelHasKeys(params, elementId, "trim")
        && !channelHasKeys(params, elementId, "arc")
}

/** By a TOTAL gesture delta. */
export function translateMemberOverride(
    params: VectorFrameParams,
    elementId: string,
    dx: number,
    dy: number,
): VectorFrameParams {
    switch (frameAnimationMode(params)) {
        case "states": return translateStateOverride(params, activeStateIndex(params), elementId, dx, dy)
        case "keyframes": return translateKeyAt(params, elementId, keyframePlayhead(params), dx, dy)
        default: return params
    }
}

/** The WHOLE resolved TRS, frame-local pivot. */
export function setMemberOverrideTransform(
    params: VectorFrameParams,
    elementId: string,
    transform: FrameStateTransform,
): VectorFrameParams {
    switch (frameAnimationMode(params)) {
        case "states": return setStateOverrideTransform(params, activeStateIndex(params), elementId, transform)
        case "keyframes": return setKeyframeTransformAt(params, elementId, keyframePlayhead(params), transform)
        default: return params
    }
}

/** Frame-local. Undefined = identity / none. */
export function memberOverrideTransform(params: VectorFrameParams, elementId: string): FrameStateTransform | undefined {
    switch (frameAnimationMode(params)) {
        case "states": return params.states?.[activeStateIndex(params)]?.overrides?.[elementId]?.transform
        case "keyframes": return keyframeTransformAt(params, elementId, keyframePlayhead(params))
        default: return undefined
    }
}

/**
 * A base edit `m` (world units, a box gesture on the element itself) carried
 * into its animation: every state's override pivot and its Keyframes track
 * pivot go through `m`, so each still turns and scales about the same point
 * of the element. Translate, scale, rotation and opacity keep their values.
 * `origin` is the Frame's corner, since the pivots are Frame-local. Returns
 * `params` when nothing moves.
 */
export function overridePivotsFollow(params: VectorFrameParams, elementId: string, m: Affine, origin: { x: number; y: number }): VectorFrameParams {
    const follow = (p: { x: number; y: number }) => {
        const q = affineApply(m, p.x + origin.x, p.y + origin.y)
        return { x: q.x - origin.x, y: q.y - origin.y }
    }
    let states = params.states
    if (states?.some(st => st.overrides?.[elementId]?.transform)) {
        states = states.map(st => {
            const o = st.overrides?.[elementId]
            if (!o?.transform) return st
            return { ...st, overrides: { ...st.overrides, [elementId]: { ...o, transform: { ...o.transform, pivot: follow(o.transform.pivot) } } } }
        })
    }
    let keyframes = params.keyframes
    const tr = keyframes?.tracks?.[elementId]
    if (keyframes && tr?.pivot) keyframes = { ...keyframes, tracks: { ...keyframes.tracks, [elementId]: { ...tr, pivot: follow(tr.pivot) } } }
    if (states === params.states && keyframes === params.keyframes) return params
    return { ...params, ...(states !== params.states ? { states } : {}), ...(keyframes !== params.keyframes ? { keyframes } : {}) }
}

/**
 * ONE linear part, the rest untouched. Keyframes: a key on that channel at
 * the playhead. States: the active override, first re-expressed about
 * `pivot` (the member's centre) so it turns or scales about the member; a
 * body-drag override pivots at the frame corner and would fling it. Radians,
 * unbounded (two turns is a real value). Returns `params` for a base edit.
 */
export function setMemberLinear(
    params: VectorFrameParams,
    elementId: string,
    patch: { scale: { x: number; y: number } } | { rotation: number },
    pivot: { x: number; y: number },
): VectorFrameParams {
    switch (frameAnimationMode(params)) {
        case "states": {
            const idx = activeStateIndex(params)
            if (idx <= 0) return params
            const cur = params.states?.[idx]?.overrides?.[elementId]?.transform
                ?? { pivot, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }
            return setStateOverrideTransform(params, idx, elementId, { ...rebasePivot(cur, pivot), ...patch })
        }
        case "keyframes": {
            const t = keyframePlayhead(params)
            return "scale" in patch
                ? writeLinearKeyAt(params, elementId, "scale", t, patch.scale, pivot)
                : writeLinearKeyAt(params, elementId, "rotation", t, patch.rotation, pivot)
        }
        default: return params
    }
}

export function setMemberVisible(params: VectorFrameParams, elementId: string, visible: boolean): VectorFrameParams {
    switch (frameAnimationMode(params)) {
        case "states": return setStateOverrideVisible(params, activeStateIndex(params), elementId, visible)
        case "keyframes": return setKeyVisibleAt(params, elementId, keyframePlayhead(params), visible)
        default: return params
    }
}

export function setMemberOpacity(params: VectorFrameParams, elementId: string, opacity: number): VectorFrameParams {
    switch (frameAnimationMode(params)) {
        case "states": return setStateOverrideOpacity(params, activeStateIndex(params), elementId, opacity)
        case "keyframes": return setKeyOpacityAt(params, elementId, keyframePlayhead(params), opacity)
        default: return params
    }
}

export function isMemberVisible(params: VectorFrameParams, elementId: string): boolean {
    switch (frameAnimationMode(params)) {
        case "states": return isElementVisibleInState(params, activeStateIndex(params), elementId)
        case "keyframes": return sampleChannelAt(params, elementId, "visible", keyframePlayhead(params))
        default: return true
    }
}

export function memberOpacity(params: VectorFrameParams, elementId: string): number {
    switch (frameAnimationMode(params)) {
        case "states": return stateOverrideOpacity(params, activeStateIndex(params), elementId)
        case "keyframes": return sampleChannelAt(params, elementId, "opacity", keyframePlayhead(params))
        default: return 1
    }
}

/** "in state 2" in States mode. Nothing in Keyframes: the timeline already
 *  shows the playhead ("Group at 0.00s" on a selected Group told nothing). */
export function memberAuthoringLabel(params: VectorFrameParams): string {
    return frameAnimationMode(params) === "states" ? `in state ${activeStateIndex(params) + 1}` : ""
}

export type AnimationParamKey = "states" | "keyframes"

export interface AnimationParamWrite {
    paramKey: AnimationParamKey
    value: FrameState[] | FrameKeyframes | undefined
    previousValue: FrameState[] | FrameKeyframes | undefined
}

/**
 * Null when neither block changed. States carry `states`; Keyframes the
 * whole `keyframes` block. The mode is DERIVED from keys existing, so a
 * first key needs no second write.
 */
export function animationParamWrite(prev: VectorFrameParams, next: VectorFrameParams): AnimationParamWrite | null {
    if (next === prev) return null
    if (next.keyframes !== prev.keyframes) return { paramKey: "keyframes", value: next.keyframes, previousValue: prev.keyframes }
    if (next.states !== prev.states) return { paramKey: "states", value: next.states, previousValue: prev.states }
    return null
}

/**
 * fill / stroke / strokeWidth become KEYS at the playhead when the channel
 * has keys or the playhead is past 0 (the base value is the key at 0). Null
 * for a plain base edit, so the caller writes the style. Other fields
 * (fill rule, caps, joins, dashes) are always base edits.
 */
export function writeMemberStylePatch(
    params: VectorFrameParams,
    elementId: string,
    patch: { fill?: string; stroke?: string; strokeWidth?: number },
    base: { fill: string; stroke: string; strokeWidth: number },
): VectorFrameParams | null {
    if (frameAnimationMode(params) !== "keyframes") return null
    const t = keyframePlayhead(params)
    let next = params
    let keyed = false
    if (patch.fill !== undefined && (t > 0 || channelHasKeys(params, elementId, "fill"))) { next = writeKeyAt(next, elementId, "fill", t, patch.fill, false, base.fill); keyed = true }
    if (patch.stroke !== undefined && (t > 0 || channelHasKeys(params, elementId, "stroke"))) { next = writeKeyAt(next, elementId, "stroke", t, patch.stroke, false, base.stroke); keyed = true }
    if (patch.strokeWidth !== undefined && (t > 0 || channelHasKeys(params, elementId, "strokeWidth"))) { next = writeKeyAt(next, elementId, "strokeWidth", t, patch.strokeWidth, false, base.strokeWidth); keyed = true }
    return keyed ? next : null
}

/**
 * Per Frame, one composed `keyframes` write for the paths whose patch became
 * keys; the rest stay base edits.
 */
export function routeStylePatchToKeys(
    pathIds: readonly string[],
    patch: { fill?: string; stroke?: string; strokeWidth?: number },
    // Paint fields only decide whether a key is NEEDED, so a gradient is as
    // good as a colour here.
    paths: readonly { id: string; frameId?: string; style: { fill: unknown; stroke: unknown; strokeWidth: number } }[],
    nodes: readonly { id: string; type: string; params?: unknown }[],
): { writes: Array<{ frameId: string; prev: VectorFrameParams; next: VectorFrameParams }>; remaining: string[] } {
    const keyed = new Set<string>()
    const byFrame = new Map<string, { prev: VectorFrameParams; next: VectorFrameParams }>()
    for (const id of pathIds) {
        const path = paths.find(p => p.id === id)
        const frameNode = path?.frameId ? nodes.find(n => n.id === path.frameId) : undefined
        if (!path || !frameNode || frameNode.type !== "vectorFrame") continue
        const params = (frameNode.params ?? {}) as VectorFrameParams
        const entry = byFrame.get(frameNode.id) ?? { prev: params, next: params }
        // Keys seed from SOLID base paints only; a gradient base seeds "none"
        // and the patch supplies the value (gradients aren't keyable yet).
        const base = {
            fill: typeof path.style.fill === "string" ? path.style.fill : "none",
            stroke: typeof path.style.stroke === "string" ? path.style.stroke : "none",
            strokeWidth: path.style.strokeWidth,
        }
        const next = writeMemberStylePatch(entry.next, id, patch, base)
        if (!next) continue
        entry.next = next
        byFrame.set(frameNode.id, entry)
        keyed.add(id)
    }
    const writes: Array<{ frameId: string; prev: VectorFrameParams; next: VectorFrameParams }> = []
    for (const [frameId, entry] of byFrame) if (entry.next !== entry.prev) writes.push({ frameId, ...entry })
    return { writes, remaining: pathIds.filter(id => !keyed.has(id)) }
}
