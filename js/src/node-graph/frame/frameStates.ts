// Frame States: pure ops on VectorFrameParams
// (docs/archive/design/frame-states-design.md). Each returns NEW params (or
// the input when the op is illegal), so callers dispatch through paramChange
// and undo, serialization and pipeline re-keying just work.
//
// Invariants, enforced only here:
// - states[0] is the BASE: no TRANSFORM overrides, since base geometry is the
//   source of truth for shape and position. PRESENTATION overrides (visible /
//   opacity) are legal there: "build in" means hidden in state 1, the base.
// - Geometry edits only while the base is active (THE STATES RULE lives at
//   the gesture sites; these ops refuse base-state transform writes).
// - The base can't be deleted or displaced by reorder.
// - Once states exist there is always at least one.

import { generateGuid, pipelineConnections } from "../../graph-model"
import type { VectorPath, VectorGroup, VectorAnchor, FrameImageElement, TextObject, GraphNode, Connection } from "../../graph-model"
import { computeUpstreamGraphHash } from "../../video"
import type { PortSigner } from "../../video"
import { translateAnchors, transformAnchors, posedAnchors } from "../../vector"
import { fnv1aHash, pathRestAffine } from "../../pipeline-core"
import { parseCanvasColor } from "../../canvas2d"
import { computeFrameMembers } from "./vectorFrameCapture"
import { affineAnchors } from "./frameGroupChain"
import type {
    VectorFrameParams,
    FrameState,
    FrameStateOverride,
    FrameKeyframes,
    FrameStateTransform,
} from "../../node-types"
import type { FrameStateRenderData } from "./types"

/**
 * Shared by the edit overlay (draws the chrome) and the committed layer (must
 * skip it or it draws twice): a lone path in a MIXED selection (another kind,
 * or a selected group, whose Delete and box are the group's) is not a target,
 * and anchor editing is base-only (THE STATES RULE) except for a Keyframes
 * member keyed only by morph keys. With `pointsPathId` given, a path in a
 * Frame is a target only while its points are open (points mode); without
 * it, the answer is whether they could open.
 */
export function resolveEditPathId(
    selectedPathIds: ReadonlySet<string>,
    selectedImageCount: number,
    selectedTextCount: number,
    selectedGroupCount: number,
    paths: readonly VectorPath[],
    frameStateData: Map<string, FrameStateRenderData> | undefined,
    pointsPathId?: string | null,
): string | null {
    const raw = selectedPathIds.size === 1 && selectedImageCount === 0 && selectedTextCount === 0 && selectedGroupCount === 0
        ? (selectedPathIds.values().next().value as string)
        : null
    if (!raw) return null
    const p = paths.find(v => v.id === raw)
    if (pointsPathId !== undefined && p?.frameId && raw !== pointsPathId) return null
    if (!frameStateData) return raw
    const sd = p?.frameId ? frameStateData.get(p.frameId) : undefined
    return sd?.suppressAnchorEdit && !sd.anchorEditMembers?.has(raw) ? null : raw
}

/** undefined when no frame needs an entry (the common case, so memos skip
 *  work). */
export function computeFrameStateRenderData(
    nodes: ReadonlyArray<{ id: string; type: string; x: number; y: number; params?: unknown }>,
): Map<string, FrameStateRenderData> | undefined {
    let map: Map<string, FrameStateRenderData> | undefined
    for (const n of nodes) {
        if (n.type !== "vectorFrame") continue
        const params = (n.params ?? {}) as VectorFrameParams
        const states = frameStates(params)
        if (states.length === 0) continue
        const idx = activeStateIndex(params)
        const overrides = states[idx]?.overrides ?? {}
        // Base with no overrides renders exactly like a stateless frame.
        if (idx === 0 && Object.keys(overrides).length === 0) continue
        if (!map) map = new Map()
        map.set(n.id, { origin: { x: n.x, y: n.y }, overrides, suppressAnchorEdit: idx > 0 })
    }
    return map
}

/**
 * Video-bake stale cue, compared against `bakeRevision`: states, transitions
 * and base member geometry, frame-local so moving the frame doesn't stale the
 * bake. `upstreamHash` is computeFrameUpstreamHash: what its node-sourced
 * images show; "" (no node-sourced image) leaves the hash as before #869.
 * The Frame's own background is in every pixel and decides the alpha pair,
 * so it signs too (#1050); the default white signs nothing, keeping the
 * hashes of Frames baked before.
 */
export function computeFrameStatesContentHash(
    frame: { id: string; x: number; y: number; params?: unknown },
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[] = [],
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
    upstreamHash = "",
): string {
    const params = (frame.params ?? {}) as VectorFrameParams
    // Hash in OUTPUT-pixel space, not frame-local world units: the corner
    // Scale gesture rewrites every member and the world size while keeping
    // the output pixels identical, and must not read as a stale bake. `k`
    // is pixels per world unit; a window resize keeps it, a scale changes it
    // exactly inversely to the geometry.
    const k = outputPixelsPerUnit(params)
    const members = computeFrameMembers(frame, paths, groups, images, texts).map(m => ({
        ...m,
        anchors: m.anchors.map(a => ({
            x: r3(a.x * k), y: r3(a.y * k), inDx: r3(a.inDx * k), inDy: r3(a.inDy * k), outDx: r3(a.outDx * k), outDy: r3(a.outDy * k),
        })),
        style: { ...m.style, strokeWidth: r3(m.style.strokeWidth * k), strokeDasharray: m.style.strokeDasharray?.map(n => r3(n * k)) },
        pivot: m.pivot ? { x: r3(m.pivot.x * k), y: r3(m.pivot.y * k) } : undefined,
        bounds: m.bounds ? { x: r3(m.bounds.x * k), y: r3(m.bounds.y * k), width: r3(m.bounds.width * k), height: r3(m.bounds.height * k) } : undefined,
        image: m.image ? { ...m.image, rect: { x: r3(m.image.rect.x * k), y: r3(m.image.rect.y * k), width: r3(m.image.rect.width * k), height: r3(m.image.rect.height * k) } } : undefined,
        text: m.text ? { ...m.text, x: r3(m.text.x * k), y: r3(m.text.y * k), fontSize: r3(m.text.fontSize * k), maxWidth: m.text.maxWidth !== undefined ? r3(m.text.maxWidth * k) : undefined } : undefined,
    }))
    const scaleStates = (states: FrameState[] | undefined) => (states ?? []).map(st => ({
        ...st,
        overrides: Object.fromEntries(Object.entries(st.overrides ?? {}).map(([id, o]) => [id, o.transform
            ? { ...o, transform: { ...o.transform, pivot: { x: r3(o.transform.pivot.x * k), y: r3(o.transform.pivot.y * k) }, translate: { x: r3(o.transform.translate.x * k), y: r3(o.transform.translate.y * k) } } }
            : o])),
    }))
    // Keyframe tracks scaled the same (translate and pivot are world units).
    // The playhead is authoring state, not content.
    const scaleTracks = (kf: FrameKeyframes | undefined) => kf ? {
        fps: kf.fps, duration: kf.duration, loop: kf.loop,
        tracks: Object.fromEntries(Object.entries(kf.tracks).map(([id, tr]) => [id, {
            ...tr,
            pivot: tr.pivot ? { x: r3(tr.pivot.x * k), y: r3(tr.pivot.y * k) } : undefined,
            translate: tr.translate?.map(kf2 => ({ ...kf2, v: { x: r3(kf2.v.x * k), y: r3(kf2.v.y * k) } })),
        }])),
    } : undefined
    return fnv1aHash(JSON.stringify({
        s: scaleStates(params.states),
        t: params.transitions ?? [],
        k: scaleTracks(params.keyframes),
        mode: params.animationMode,
        m: members,
        ...(upstreamHash ? { u: upstreamHash } : {}),
        ...backgroundSignature(params),
    }))
}

/** What a Frame's node-sourced images show: each source node and everything
 *  feeding it, signed by the shared upstream signature (video/graphHash) over
 *  the engine's edge set, where a node-sourced member is a phantom wire into
 *  the Frame (#869). "" when no node feeds the Frame. */
export function computeFrameUpstreamHash(
    frameId: string,
    nodes: GraphNode[],
    connections: ReadonlyArray<Connection>,
    images: ReadonlyArray<FrameImageElement> | undefined,
    sign: PortSigner,
): string {
    if (!images?.some(el => el.frameId === frameId && el.source.kind === "node")) return ""
    return computeUpstreamGraphHash(frameId, nodes, pipelineConnections(nodes, connections, images), sign)
}

/** Output pixels per world unit for a frame: explicit output over world
 *  width, else the legacy pixelRatio (default 2). */
export function outputPixelsPerUnit(params: VectorFrameParams): number {
    const w = params.width || 1
    if (params.outputWidth && params.outputWidth > 0) return params.outputWidth / w
    return params.pixelRatio && params.pixelRatio > 0 ? params.pixelRatio : 2
}

/** The background's hash key, as the raster reads it: parsed to RGBA, a miss
 *  or absent is opaque white, and opaque white is no key at all. */
function backgroundSignature(params: VectorFrameParams): { bg?: number[] } {
    const c = parseCanvasColor(params.backgroundColor ?? "#ffffff")
    if (!c || (c.r === 1 && c.g === 1 && c.b === 1 && c.a === 1)) return {}
    return { bg: [r3(c.r), r3(c.g), r3(c.b), r3(c.a)] }
}

/** Round to 1/1000 px so float noise from a scale-then-unscale never flips the hash. */
function r3(n: number): number {
    return Math.round(n * 1000) / 1000
}

/**
 * A path's DISPLAYED world anchors under its rest rotation and its frame's
 * active-state override.
 * Selection chrome must use these: a member moved in state 2 is SEEN there.
 */
export function displayAnchorsForPath(
    path: VectorPath,
    data: Map<string, FrameStateRenderData> | undefined,
): VectorAnchor[] {
    const sd = path.frameId ? data?.get(path.frameId) : undefined
    const o = sd?.overrides[path.id]
    // The rest rotation turns the posed anchors about the BASE anchors'
    // box centre, under the state's transform.
    const posed = posedAnchors(path, o).anchors
    const morphed = path.rotation ? affineAnchors(posed, pathRestAffine(path)) : posed
    const t = o?.transform
    if (!sd || !t) return morphed
    let anchors = translateAnchors(morphed, -sd.origin.x, -sd.origin.y)
    anchors = transformAnchors(anchors, t)
    return translateAnchors(anchors, sd.origin.x, sd.origin.y)
}

/**
 * Keep non-base ARRANGEMENTS pinned when BASE geometry moves: states store
 * overrides on base, so each state holding a TRANSFORM override for the
 * member gets a compensating translate (base+d under T displays shifted by
 * linear(T)(d) = R(S(d))). States without one follow base: nothing pinned
 * them.
 */
export function compensateBaseMove(
    params: VectorFrameParams,
    elementId: string,
    dx: number,
    dy: number,
): VectorFrameParams {
    const states = params.states
    if (!states || states.length < 2 || (dx === 0 && dy === 0)) return params
    let changed = false
    const nextStates = states.map((st, idx) => {
        if (idx === 0) return st
        const o = st.overrides?.[elementId]
        const t = o?.transform
        if (!t) return st
        const sx = dx * t.scale.x
        const sy = dy * t.scale.y
        const cos = Math.cos(t.rotation)
        const sin = Math.sin(t.rotation)
        const cdx = sx * cos - sy * sin
        const cdy = sx * sin + sy * cos
        changed = true
        return {
            ...st,
            overrides: {
                ...st.overrides,
                [elementId]: { ...o, transform: { ...t, translate: { x: t.translate.x - cdx, y: t.translate.y - cdy } } },
            },
        }
    })
    return changed ? { ...params, states: nextStates } : params
}

export const IDENTITY_STATE_TRANSFORM: FrameStateTransform = {
    pivot: { x: 0, y: 0 },
    translate: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
}

/** Default hold on a newly created state, seconds. */
export const DEFAULT_STATE_HOLD_SEC = 0.5

export function frameStates(params: VectorFrameParams): FrameState[] {
    return params.states ?? []
}

/** Clamped index of the selected state; 0 when the frame has no states. */
export function activeStateIndex(params: VectorFrameParams): number {
    const n = frameStates(params).length
    if (n === 0) return 0
    const raw = params.activeState ?? 0
    return Math.max(0, Math.min(n - 1, raw))
}

function cloneTransform(t: FrameStateTransform): FrameStateTransform {
    return {
        pivot: { x: t.pivot.x, y: t.pivot.y },
        translate: { x: t.translate.x, y: t.translate.y },
        scale: { x: t.scale.x, y: t.scale.y },
        rotation: t.rotation,
    }
}

function cloneOverrides(
    overrides: Record<string, FrameStateOverride>,
): Record<string, FrameStateOverride> {
    const out: Record<string, FrameStateOverride> = {}
    for (const [id, o] of Object.entries(overrides)) {
        out[id] = {
            ...(o.transform ? { transform: cloneTransform(o.transform) } : {}),
            ...(o.opacity !== undefined ? { opacity: o.opacity } : {}),
            ...(o.visible !== undefined ? { visible: o.visible } : {}),
        }
    }
    return out
}

function makeState(overrides: Record<string, FrameStateOverride>): FrameState {
    return { id: generateGuid(), holdSec: DEFAULT_STATE_HOLD_SEC, overrides }
}

/**
 * Duplicate the active state after it and select it. A stateless frame gets
 * its base first, so the first "+" yields [base, copy] (Keynote). Copied
 * override ids carry over: that IS the id matching.
 */
export function addFrameState(params: VectorFrameParams): VectorFrameParams {
    const existing = frameStates(params)
    if (existing.length === 0) {
        const base = makeState({})
        return { ...params, states: [base, makeState({})], activeState: 1 }
    }
    const active = activeStateIndex(params)
    const dup = makeState(cloneOverrides(existing[active].overrides))
    const states = [...existing.slice(0, active + 1), dup, ...existing.slice(active + 1)]
    return { ...params, states, activeState: active + 1 }
}

/** Select a state (clamped). No-op object identity when unchanged. */
export function selectFrameState(params: VectorFrameParams, index: number): VectorFrameParams {
    const n = frameStates(params).length
    if (n === 0) return params
    const clamped = Math.max(0, Math.min(n - 1, index))
    if (clamped === (params.activeState ?? 0)) return params
    return { ...params, activeState: clamped }
}

/** Delete a non-base state. Refuses index 0 and out-of-range. */
export function deleteFrameState(params: VectorFrameParams, index: number): VectorFrameParams {
    const existing = frameStates(params)
    if (index <= 0 || index >= existing.length) return params
    const states = existing.filter((_, i) => i !== index)
    const active = activeStateIndex(params)
    const nextActive = active === index ? Math.max(0, index - 1)
        : active > index ? active - 1 : active
    return { ...params, states, activeState: nextActive }
}

/** Reorder among NON-BASE states; base (index 0) never moves. */
export function reorderFrameState(
    params: VectorFrameParams,
    from: number,
    to: number,
): VectorFrameParams {
    const existing = frameStates(params)
    if (from <= 0 || to <= 0 || from >= existing.length || to >= existing.length || from === to) {
        return params
    }
    const states = [...existing]
    const [moved] = states.splice(from, 1)
    states.splice(to, 0, moved)
    const active = activeStateIndex(params)
    const activeId = existing[active]?.id
    const nextActive = states.findIndex(s => s.id === activeId)
    return { ...params, states, activeState: nextActive < 0 ? 0 : nextActive }
}

/** Set a state's hold, seconds (clamped to >= 0). */
export function setFrameStateHold(
    params: VectorFrameParams,
    index: number,
    holdSec: number,
): VectorFrameParams {
    const existing = frameStates(params)
    if (index < 0 || index >= existing.length || !isFinite(holdSec)) return params
    const states = existing.map((s, i) => i === index ? { ...s, holdSec: Math.max(0, holdSec) } : s)
    return { ...params, states }
}

/**
 * The non-base write path for move gestures. Deltas are FRAME-LOCAL, which
 * for a pure translate equals world, so gestures pass world deltas through.
 * Refuses base: base moves write geometry.
 */
export function translateStateOverride(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
    dx: number,
    dy: number,
): VectorFrameParams {
    const existing = frameStates(params)
    if (stateIndex <= 0 || stateIndex >= existing.length) return params
    if (!isFinite(dx) || !isFinite(dy) || (dx === 0 && dy === 0)) return params
    const state = existing[stateIndex]
    const prev = state.overrides[elementId]
    const prevT = prev?.transform ?? IDENTITY_STATE_TRANSFORM
    const override: FrameStateOverride = {
        ...prev,
        transform: {
            ...cloneTransform(prevT),
            translate: { x: prevT.translate.x + dx, y: prevT.translate.y + dy },
        },
    }
    const states = existing.map((s, i) =>
        i === stateIndex ? { ...s, overrides: { ...s.overrides, [elementId]: override } } : s)
    return { ...params, states }
}

/**
 * Non-base only: the base's geometry IS its transform. Identity clears the
 * field.
 */
export function setStateOverrideTransform(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
    transform: FrameStateTransform,
): VectorFrameParams {
    if (stateIndex <= 0) return params
    const isIdentity = transform.translate.x === 0 && transform.translate.y === 0 &&
        transform.scale.x === 1 && transform.scale.y === 1 && transform.rotation === 0
    return writePresentationOverride(params, stateIndex, elementId, o => {
        const next = { ...o }
        if (isIdentity) delete next.transform
        else next.transform = cloneTransform(transform)
        return next
    })
}

/**
 * Legal in EVERY state, the base included (hidden in 1, shown in 2 is "build
 * in"). Writing visible clears the field.
 */
export function setStateOverrideVisible(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
    visible: boolean,
): VectorFrameParams {
    return writePresentationOverride(params, stateIndex, elementId, o => {
        const next = { ...o }
        if (visible) delete next.visible
        else next.visible = false
        return next
    })
}

/** 0..1, legal in every state; 1 clears the field. */
export function setStateOverrideOpacity(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
    opacity: number,
): VectorFrameParams {
    const clamped = Math.max(0, Math.min(1, opacity))
    return writePresentationOverride(params, stateIndex, elementId, o => {
        const next = { ...o }
        if (clamped >= 1) delete next.opacity
        else next.opacity = clamped
        return next
    })
}

/** Shared write path for presentation overrides: applies `edit`, prunes the
 *  entry when it ends up empty, and returns the input unchanged on no-op. */
function writePresentationOverride(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
    edit: (o: FrameStateOverride) => FrameStateOverride,
): VectorFrameParams {
    const existing = frameStates(params)
    if (stateIndex < 0 || stateIndex >= existing.length) return params
    const state = existing[stateIndex]
    const prev = state.overrides[elementId] ?? {}
    const next = edit(prev)
    const isEmpty = next.transform === undefined && next.opacity === undefined && next.visible === undefined
    const overrides = { ...state.overrides }
    if (isEmpty) delete overrides[elementId]
    else overrides[elementId] = next
    // No-op guard: identical JSON means nothing to record.
    if (JSON.stringify(overrides[elementId] ?? null) === JSON.stringify(state.overrides[elementId] ?? null)) return params
    const states = existing.map((s, i) => i === stateIndex ? { ...s, overrides } : s)
    return { ...params, states }
}

/** Is an element visible in the given state? (default true) */
export function isElementVisibleInState(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
): boolean {
    return frameStates(params)[stateIndex]?.overrides[elementId]?.visible !== false
}

/** An element's opacity in the given state, 0..1 (default 1). */
export function stateOverrideOpacity(
    params: VectorFrameParams,
    stateIndex: number,
    elementId: string,
): number {
    const o = frameStates(params)[stateIndex]?.overrides[elementId]?.opacity
    return o === undefined ? 1 : Math.max(0, Math.min(1, o))
}

/**
 * Drop entries for elements that left the frame. Called from membership
 * mutations so states don't collect orphans.
 */
export function pruneStateOverrides(
    params: VectorFrameParams,
    liveElementIds: ReadonlySet<string>,
): VectorFrameParams {
    const existing = frameStates(params)
    if (existing.length === 0) return params
    let changed = false
    const states = existing.map(s => {
        const keys = Object.keys(s.overrides)
        if (keys.every(k => liveElementIds.has(k))) return s
        changed = true
        const overrides: Record<string, FrameStateOverride> = {}
        for (const k of keys) {
            if (liveElementIds.has(k)) overrides[k] = s.overrides[k]
        }
        return { ...s, overrides }
    })
    return changed ? { ...params, states } : params
}
