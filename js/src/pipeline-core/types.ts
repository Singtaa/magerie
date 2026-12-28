// pipeline-core: the module's public types (#926 A8).

import type { SPRING_PRESETS } from "./anim"
import type { VectorGroupTransform } from "../graph-model"
import type {
    FrameKeyframes,
    FrameState,
    FrameStateTransform,
    FrameStateTransition,
    StyleOverride,
} from "../node-types"
import type { ImageHandle } from "../pipeline"
import type { EllipseArc, TrimValue, VectorAnchor } from "../vector"

/** A mesh output's pictures and the light they give off, by material slot. */
export interface MeshPictures {
    /** By slot, slot 0's first; a slot with none is undefined. */
    albedos: Array<ImageHandle | undefined>
    glows: Array<ImageHandle | undefined>
}

export type EaseName =
    | "linear" | "inQuad" | "outQuad" | "inOutQuad"
    | "inCubic" | "outCubic" | "inOutCubic" | "outBack" | "outElastic"

export type SpringPresetName = keyof typeof SPRING_PRESETS

export interface EaseFn {
    (x: number): number
}

/** Linear only, by design (#466). */
export interface EnvelopePoint {
    t: number
    v: number
}

export type FrameAnimationMode = "states" | "keyframes"

export interface ResolveFrameAnimationOptions {
    /** Engine / ticker clock in seconds; used only while `playing`. */
    time: number
    playing: boolean
    /** Elements to resolve, in PAINT order. */
    elementIds: readonly string[]
    /** Frame-local bbox centres. */
    pivots?: ReadonlyMap<string, { x: number; y: number }>
    /** Group ids among `elementIds` (#993): kept out of the States stagger. */
    groupIds?: ReadonlySet<string>
    /** Keyframes, idle only: resolve at THIS time instead of the stored
     *  playhead (a live ruler scrub before the param is written). Clamped
     *  like the playhead, never wrapped. */
    playheadOverride?: number
}

/** [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Affine = readonly [number, number, number, number, number, number]

/** The pivot-relative TRS every override and rest transform uses:
 *  M(x) = R S (x - pivot) + pivot + translate. */
export interface PivotTRS {
    pivot: { x: number; y: number }
    translate: { x: number; y: number }
    scale: { x: number; y: number }
    rotation: number
}

/** What the chain reads of a group. */
export interface HierarchyGroup {
    id: string
    parentId?: string
    transform?: VectorGroupTransform
}

/** What the chain reads of a resolved element (ResolvedElementState fits). */
export interface ChainResolved {
    transform?: PivotTRS
    opacity?: number
    visible?: boolean
}

export type GroupIndex = ReadonlyMap<string, HierarchyGroup>

export interface StateScheduleSpan {
    kind: "hold" | "transition"
    start: number
    duration: number
    /** hold: the held state's index; transition: the FROM state (to = +1). */
    stateIndex: number
}

export interface StateSchedule {
    spans: StateScheduleSpan[]
    /** Total seconds of one pass (holds + transitions). */
    total: number
}

export interface ResolvedElementState {
    transform: FrameStateTransform
    opacity: number
    visible: boolean
    /** Trim path (Keyframes v2, #635); absent = untrimmed. */
    trim?: TrimValue
    /** Paint overrides (Keyframes v2, #635); absent = the member's own style. */
    style?: StyleOverride
    /** Morph delta over the base anchors (Keyframes v3a, #636); absent =
     *  the base geometry. Applied before the transform and the trim. */
    anchors?: VectorAnchor[]
    /** An ellipse's arc (Keyframes); absent = its own. */
    arc?: EllipseArc
}

export interface EvaluateStatesOptions {
    states: readonly FrameState[]
    transitions?: readonly FrameStateTransition[]
    loop?: boolean
    /** Seconds on the schedule clock. */
    t: number
    /** Elements to resolve, in PAINT order (the stagger order). */
    elementIds: readonly string[]
    /** Frame-local bbox centers: the pivot both endpoints rebase onto, the
     *  fadeScale pivot and the center / edges stagger distances. */
    pivots?: ReadonlyMap<string, { x: number; y: number }>
    /** Group ids among `elementIds` (#993): resolved like members, but kept
     *  out of the stagger, so a Frame's member timing is the same with or
     *  without its groups. A group's spring starts at the transition's start. */
    groupIds?: ReadonlySet<string>
}

export interface EvaluateTracksOptions {
    keyframes: FrameKeyframes
    /** Seconds on the clock. */
    t: number
    /** Elements to resolve, in PAINT order. */
    elementIds: readonly string[]
    /** Frame-local bbox centres; fill in for tracks without a stored pivot. */
    pivots?: ReadonlyMap<string, { x: number; y: number }>
    /** "playback" (default) wraps t per `loop`; "playhead" CLAMPS so the
     *  authoring playhead parked on the last key shows the last key instead
     *  of wrapping to 0 at t === duration. */
    clock?: "playback" | "playhead"
}
