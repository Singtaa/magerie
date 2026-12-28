// On-canvas anchor and handle editing for the selected vector path, plus its
// floating style bar (VectorStyleToolbar). Mounts in a sharedTransform world
// layer (as TransformOverlay / MarchingAnts): world-space geometry, GPU pan /
// zoom, handle sizes kept screen-constant by dividing by viewportScale.
//
// Each anchor / handle is its own interactive View, so other clicks fall
// through to nodes. A drag previews locally per move and commits one undoable
// action on release ("live", then "commit").

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useWorldScale } from "../hooks"
import { View, Path } from "../../components"
import type { LayoutEvent, PointerEvent } from "../../styles"
import type { SharedValue } from "../../animation"
import type { VectorAnchor, VectorPath, VectorPathStyle } from "../../graph-model"
import { vectorPathBounds, vectorStyleToPathStyle, nearestOnOutline, removePoints, morphAnchors, dragHandle, bendSegment, anchorMirroring, type HandleMirroring, type PointEdit } from "../../vector"
import { isGradientPaint } from "../../graph-model"
import { cachedPathStyle, drawnPath, headPathStyle } from "./frameRenderItems"
import { SelectedPathRamp } from "./VectorPathRamp"
import { affineAnchors } from "./frameGroupChain"
import { affineInvert, affineMultiply, anchorsUnderRotation, pathRestAffine, type Affine } from "../../pipeline-core"
import { displayAnchorsForPath } from "./frameStates"
import { useColors, useNodeGraph } from "../../theme"
import { useScope } from "../../keybindings"
import { useMemberKey } from "../nodeKeys"
import { resolveSelectionStyle, clampBarCenterX, VectorStyleToolbar, VectorStylePopover, VectorFillPanel, VectorStrokePanel, VectorStampPanel, VectorAlignPanel, VectorPointPanel, VECTOR_TOOLBAR_OFFSET_PX, VECTOR_TOOLBAR_TRANSFORM_CLEARANCE_PX, VECTOR_TOOLBAR_ANCHOR_WIDTH, type VectorPanelVariant } from "./VectorStyleToolbar"
import { localPointer, isWindowsPlatform, type ChangePhase } from "../../utils"
import type { AlignMode, DistributeAxis } from "../../frame-snap"
import { useFrameSnapApi, useFrameMeasureShown, dragSnap, BODY_DRAG_THRESHOLD, type AnchorSnapSession, type DragSnap, type HandleSnapSession } from "./useFrameSnap"
import { usePointSelection } from "./usePointSelection"
import { PointsBox } from "./PointsBox"
import { pointsBoxRect } from "./pointsBoxGeometry"
import { pointsInLoop } from "./pointsLassoGeometry"
import { MarchingAnts } from "../../lasso"
import { FrameStyleSections } from "./VectorFrameInspector"
import { frameInspectorSlot } from "./frameInspectorSlot"
import type { VectorToolbarPanel, NudgeTarget, SizeLabel, MemberFieldsChannel, PointBoxStart } from "./types"

export interface VectorEditOverlayProps {
    /** True when path editing is allowed (Pointer tool active). */
    active: boolean
    /** The path with EDIT chrome (anchors/handles), or null. Single-select
     *  only - anchor editing has no multi-selection meaning. */
    path: VectorPath | null
    /** Active-state overrides, so the bar anchors to each member's DISPLAYED
     *  position, not its base geometry. */
    frameStateData?: Map<string, import("./types").FrameStateRenderData>
    /** `path` inside a transformed group (#993): its parent chain in world
     *  units. The chrome draws through it and an anchor or handle edit goes
     *  back through its inverse. */
    chain?: Affine | null
    /** The selection also shows the transform box: the bar lifts clear of its
     *  rotate handle. */
    hasTransformChrome?: boolean
    /** Set while `path` is a Frame member whose points are open (points
     *  mode): Enter, Shift+Enter and Escape close them back to its box. */
    onClosePoints?: () => void
    /** Points mode's point box: an Alt press on the Frame's empty area asks
     *  this, and the overlay registers its starter here while the points
     *  are open (docs/frame-multi-point-design.md). */
    pointBox?: React.MutableRefObject<PointBoxStart | null>
    /** Every selected path. Drives the style bar, which works on a
     *  multi-selection; equals [path] in the single-select case. */
    selectedPaths: readonly VectorPath[]
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    /** The bar is screen-constant chrome anchored in world coords and this
     *  component is memoized, so a render-time `viewportScale.value` read would
     *  freeze; `useWorldScale` subscribes here and re-renders only this overlay
     *  per zoom tick (as TextToolOverlayProps). */
    subscribeScale: (listener: () => void) => () => void
    /** Convert pointer container coords to world coords. */
    screenToWorld: (containerX: number, containerY: number) => { x: number; y: number }
    /** Anchors are the full new set; "live" mid-drag (no history), "commit"
     *  on release (one undo entry). `points`: a point inserted on a segment
     *  or removed; the writer applies it to the stored anchors and every
     *  Shape key, and `anchors` is the path as it was. */
    onEdit: (pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: EditKind, points?: PointEdit) => void
    /** Delete / Backspace. */
    onDelete: (pathId: string) => void
    /** Escape. */
    onDeselect: () => void
    /** Rasterize the selected path into the Image node it overlaps (Enter, or
     *  the style bar's bake button). */
    onBake: (pathId: string) => boolean
    /** A style PATCH for every selected path; "commit" is ONE undo entry. */
    onStyle: (pathIds: string[], patch: Partial<VectorPathStyle>, phase: ChangePhase) => void
    /** False when Bake would no-op (no fill set, or no image node under it). */
    canBake: boolean
    /** "Use as mask": member -> mask on its parent group. */
    canUseAsMask?: boolean
    onUseAsMask?: () => void
    /** Label of the image node a Stamp would target, or null when there is
     *  none (the Stamp button is disabled and explains why). */
    stampTargetLabel: string | null
    /** Renders the stamp pressure-curve editor. The host owns the component so
     *  this overlay needs no dependency on the brush / paint stack. */
    renderStampCurve: () => React.ReactNode
    /** Stamp the path's contour with the current brush onto the target node. */
    onStamp: () => void
    /** The selected Frame members (useMemberAlign). Without them no Align chip. */
    onAlign?: (mode: AlignMode) => void
    onDistribute?: (axis: DistributeAxis) => void
    onTidy?: () => void
    /** The board's arrow nudge asks this first (useFrameMemberCommands): the
     *  overlay registers its selected-point mover here. */
    pointNudge?: React.MutableRefObject<NudgeTarget | null>
    /** The points box's W x H, or its angle while it turns (PointsBox); null
     *  when it is not up. */
    onPointsBoxLabel?: (label: SizeLabel | null) => void
    /** The board's member fields channel: the inspector right of the
     *  Frame hangs off it (frameInspectorSlot.ts). */
    memberFields?: MemberFieldsChannel
}

const ANCHOR_SIZE_PX = 9
const HANDLE_SIZE_PX = 8
const LINE_WIDTH_PX = 1
/** Screen-pixel slop so anchors/handles are easy to grab. */
const HIT_SLOP_PX = 7
/** A press this close to the outline (screen px) is on a segment: a click
 *  there adds a point, and hovering shows where. */
const SEGMENT_HIT_PX = 6
/** A segment press that moves less than this (screen px) is a click. */
const CLICK_SLOP_PX = 3
/** The selected point's ring sits this far outside its square (screen px). */
const SELECTED_RING_PX = 3
const GHOST_SIZE_PX = 7

const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
    // Identity translate forces transformOrigin (0,0) so sharedTransform scale
    // operates from world origin (see PenOverlay / TransformOverlay).
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

type EditKind = "anchor" | "in" | "out" | "body"
/** "bend": Cmd on the outline; the writer sees a reshape (no kind). */
type DragKind = EditKind | "bend"

interface DragState {
    kind: DragKind
    index: number
    /** An anchor drag's points: the pressed one and every other selected
     *  one, all moved by the pressed one's snapped delta. */
    group: readonly number[]
    /**
     * SCREEN position at drag start: containerX/Y is in the moving, scaled
     * world layer; screen delta / viewportScale is the world delta at any zoom
     * (as PenOverlay's stroke drag).
     */
    startScreen: { x: number; y: number }
    /** Snapshot of the path's anchors at drag start (delta math baseline),
     *  as DRAWN: through `chain` when one is set. */
    original: VectorAnchor[]
    /** The stored anchors at drag start: a body move writes these plus the
     *  world delta, and the body writer maps that through the chain. */
    stored: VectorAnchor[]
    /** The path's rest rotation at drag start, and whether a Shape key's
     *  pose was shown (drawnToStored). */
    rotation: number | undefined
    posed: boolean
    captureTestId: string
    /** Handle drags: Alt held at grab = break the pair (independent handles). */
    breakPair: boolean
    /** An anchor drag's snapping, opened at its first move (null: the path is
     *  in no Frame). */
    snap?: AnchorSnapSession | null
    /** A handle drag's: snapping, or Shift's 45° steps. */
    handleSnap?: HandleSnapSession | null
    /** A body press on the outline: released within CLICK_SLOP_PX it adds a
     *  point there; moved further it is a body drag. */
    seg?: { seg: number; t: number }
    bend?: { seg: number; t: number; closed: boolean }
    /** A body drag's, as the board's: snapping, Shift's axis, Alt's copy. It
     *  moves past BODY_DRAG_THRESHOLD. */
    body?: DragSnap
    moved?: boolean
}

const LAYER_TEST_ID = "vector-edit-layer"
const LASSO_TEST_ID = "vector-points-lasso-capture"
const ANCHOR_TEST_PREFIX = "vector-anchor-"
const HANDLE_TEST_PREFIX = "vector-handle-"


/** Inert default so a host that wires no mask action still type-checks;
 *  `canUseAsMask` already gates the chip. */
const NOOP_MASK = () => {}
/** The style bar last laid out this wide (see handleBarLayout). */
let lastBarWidth = 0

export const VectorEditOverlay = React.memo(function VectorEditOverlay({
    active,
    path,
    frameStateData,
    chain,
    hasTransformChrome,
    onClosePoints,
    pointBox,
    selectedPaths,
    screenToWorld,
    viewportX,
    viewportY,
    viewportScale,
    subscribeScale,
    onEdit,
    onDelete,
    onDeselect,
    onBake,
    onStyle,
    canBake,
    canUseAsMask = false,
    onUseAsMask,
    stampTargetLabel,
    renderStampCurve,
    onStamp,
    onAlign,
    onDistribute,
    onTidy,
    pointNudge,
    onPointsBoxLabel,
    memberFields,
}: VectorEditOverlayProps) {
    const colors = useColors()
    const ng = useNodeGraph()
    const worldScale = useWorldScale(viewportScale, subscribeScale)

    // Owned here, not in the bar: the overlay renders the popovers beside it.
    const [openPanel, setOpenPanel] = useState<VectorToolbarPanel>(null)
    const openPanelRef = useRef(openPanel)
    openPanelRef.current = openPanel
    const pathIdForPanel = path?.id ?? null
    useEffect(() => {
        setOpenPanel(null)
    }, [pathIdForPanel])
    const togglePanel = useCallback((panel: Exclude<VectorToolbarPanel, null>) => {
        setOpenPanel(p => (p === panel ? null : panel))
    }, [])

    // The selected points: a press on an anchor, Shift+click, the point box,
    // Cmd+A, or the point a click adds (usePointSelection).
    const { selected, selectedRef: selectedPointsRef, set: setPoints, clear: clearPoints } = usePointSelection(path)
    const firstSelected = selected.size > 0 ? Math.min(...selected) : null
    // The Point button shows the first selected point's mirroring and sets
    // every selected point's.
    const pointMirroring = firstSelected !== null && path ? anchorMirroring(path.anchors[firstSelected]) : undefined
    useEffect(() => {
        if (firstSelected === null) setOpenPanel(p => (p === "point" ? null : p))
    }, [firstSelected])

    // Delete registers only with exactly ONE path selected (Pointer mode): a
    // useShortcut callback always consumes its key, so a multi-selection would
    // swallow Delete before the upstream removeVectorPaths handler. Otherwise
    // node Delete and graph Escape keep control.
    const singleEditing = active && !!path && path.anchors.length > 0
    // Escape is selection-wide.
    const editing = active && selectedPaths.length > 0
    const canAlign = !!onAlign && selectedPaths.some(p => !!p.frameId)
    // With points selected, Delete removes them all in one entry and their
    // neighbours join; a path left with no point goes. Without one, it
    // deletes the path.
    const deleteKey = () => {
        const p = pathRef.current
        if (!p) return
        const indices = [...selectedPointsRef.current]
        if (indices.length === 0) { onDelete(p.id); return }
        clearPoints()
        if (removePoints(p.anchors, indices)?.anchors.length === 0) onDelete(p.id)
        else onEditRef.current(p.id, p.anchors, "commit", undefined, { kind: "remove", indices })
    }
    // The points lasso (docs/frame-points-lasso-design.md): Q turns it on and
    // off while one path's points are open. Opening or closing them, or
    // another path, starts it off.
    const [lasso, setLasso] = useState(false)
    const lassoRef = useRef(lasso)
    lassoRef.current = lasso
    const lassoOpen = singleEditing && !!onClosePoints
    useEffect(() => {
        setLasso(false)
    }, [lassoOpen, path?.id])
    // A path selection is the edit:path scope, above the members' and the
    // lasso's Delete, so a selected point goes before its path.
    useScope("edit:path", editing)
    useMemberKey("points.delete", deleteKey, { enabled: singleEditing })
    // Escape unwinds one layer: the selected points (all at once), the
    // points lasso, an open popover, the open points, then the selection.
    // One registration with a branch: the first callback consumes the key.
    // A path in a group, with nothing of its own left, passes it on: the
    // members' Escape selects the group (Figma's).
    useMemberKey("points.unwind", () => {
        if (selectedPointsRef.current.size > 0) clearPoints()
        else if (lassoRef.current) setLasso(false)
        else if (openPanelRef.current) setOpenPanel(null)
        else if (onClosePoints) onClosePoints()
        else onDeselect()
    }, {
        enabled: editing,
        when: () => selectedPointsRef.current.size > 0 || lassoRef.current || !!openPanelRef.current || !!onClosePoints || !selectedPathsRef.current.some(p => p.parentId !== undefined),
    })
    const closePoints = () => onClosePoints?.()
    useMemberKey("points.close", closePoints, { enabled: singleEditing && !!onClosePoints })
    // Every point of the path; edit:path ranks above the board's Select All.
    useMemberKey("points.selectAll", () => { const p = pathRef.current; if (p) setPoints(p.anchors.map((_, i) => i)) }, { enabled: singleEditing })
    // Lasso points: on and off.
    const toggleLasso = useCallback(() => setLasso(v => !v), [])
    useMemberKey("points.lasso", toggleLasso, { enabled: lassoOpen })
    const bakeId = selectedPaths.length === 1 ? selectedPaths[0].id : ""
    useMemberKey("points.bake", () => { if (bakeId) onBake(bakeId) }, { enabled: active && bakeId !== "" })

    const onEditRef = useRef(onEdit)
    onEditRef.current = onEdit
    const viewportScaleRef = useRef(viewportScale)
    viewportScaleRef.current = viewportScale
    const pathRef = useRef(path)
    pathRef.current = path
    // What the chrome draws and edits: the stored path at the playhead's pose
    // (a Shape key's morph delta, which the writer takes back out), through
    // its group chain and its rest rotation. Anchor editing is open only
    // without transform or trim keys, so the morph is the whole pose.
    const shownM = useMemo(() => {
        const rest = path?.rotation ? pathRestAffine(path) : null
        return rest ? (chain ? affineMultiply(chain, rest) : rest) : chain ?? null
    }, [path, chain])
    const posed = useMemo(() => {
        if (!path) return path
        const delta = path.frameId ? frameStateData?.get(path.frameId)?.overrides[path.id]?.anchors : undefined
        return delta && delta.length > 0 ? { ...path, anchors: morphAnchors(path.anchors, delta) } : path
    }, [path, frameStateData])
    const shownPath = useMemo(() => (posed && shownM ? chainedPath(posed, shownM) : posed), [posed, shownM])
    const shownPathRef = useRef(shownPath)
    shownPathRef.current = shownPath
    const chainRef = useRef(chain)
    chainRef.current = chain
    const rotationRef = useRef(path?.rotation)
    rotationRef.current = path?.rotation
    const posedRef = useRef(posed !== path)
    posedRef.current = posed !== path
    /** What the write-back needs, taken when an edit starts: the turn, and
     *  the base its centre comes from while a Shape key's pose is shown. */
    const turnAtStart = () => ({ rotation: rotationRef.current, base: pathRef.current?.anchors ?? [], posed: posedRef.current })
    // The segment ghost re-renders alone per hover move (SegmentGhost).
    const ghostRef = useRef<((p: { x: number; y: number } | null) => void) | null>(null)

    // The arrows move the selected points, not their path, as a drag of them
    // does: the drawn pose plus a TOTAL world delta, back through the chain,
    // to the same writer, so THE RULE is the writer's (the base, or the
    // Shape key at the playhead). "live" per press, "commit" on the key-up:
    // one undo entry. A held key keeps its points and start pose to the key-up.
    const singleEditingRef = useRef(singleEditing)
    singleEditingRef.current = singleEditing
    const nudgeHeldRef = useRef<{ pathId: string; indices: ReadonlySet<number>; original: VectorAnchor[]; base: VectorAnchor[]; rotation: number | undefined; posed: boolean } | null>(null)
    const nudgePoint = useCallback((dx: number, dy: number, phase: ChangePhase): boolean => {
        const shown = shownPathRef.current
        const sel = selectedPointsRef.current
        const held = nudgeHeldRef.current
            ?? (shown && sel.size > 0 && singleEditingRef.current ? { pathId: shown.id, indices: sel, original: shown.anchors.map(a => ({ ...a })), ...turnAtStart() } : null)
        if (!held) return false
        nudgeHeldRef.current = phase === "live" ? held : null
        const next = held.original.map((a, k) => (held.indices.has(k) ? { ...a, x: a.x + dx, y: a.y + dy } : a))
        onEditRef.current(held.pathId, drawnToStored(next, chainRef.current, held.rotation, held.base, held.posed), phase, "anchor")
        return true
    }, [selectedPointsRef])
    // The points box writes as a drag of the points does.
    const writeDrawnPoints = useCallback((drawn: VectorAnchor[], phase: ChangePhase) => {
        const p = pathRef.current
        if (!p) return
        const turn = turnAtStart()
        onEditRef.current(p.id, drawnToStored(drawn, chainRef.current, turn.rotation, turn.base, turn.posed), phase, "anchor")
    // turnAtStart reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    const onPointsBoxLabelRef = useRef(onPointsBoxLabel)
    onPointsBoxLabelRef.current = onPointsBoxLabel
    const handlePointsBoxLabel = useCallback((l: SizeLabel | null) => onPointsBoxLabelRef.current?.(l), [])
    useEffect(() => {
        if (!pointNudge) return
        pointNudge.current = nudgePoint
        return () => { if (pointNudge.current === nudgePoint) pointNudge.current = null }
    }, [pointNudge, nudgePoint])

    /** The outline spot under a pointer, on the DRAWN path (through its
     *  chain), when within SEGMENT_HIT_PX of it. The handler's own layout
     *  space is world units (the body and the band sit at the layer origin);
     *  containerX/Y would miss by the pan at any view but the origin. */
    const segmentAt = useCallback((e: PointerEvent) => {
        const shown = shownPathRef.current
        if (!shown) return null
        const w = localPointer(e)
        const n = nearestOnOutline(shown.anchors, shown.closed, w.x, w.y)
        const scale = (viewportScaleRef.current.value as number) || 1
        return n && n.dist * scale <= SEGMENT_HIT_PX ? n : null
    }, [])

    const dragRef = useRef<DragState | null>(null)
    const frameSnap = useFrameSnapApi()
    // Alt measure up: the bar steps aside (it would sit on the red runs).
    const measuring = useFrameMeasureShown()
    const frameSnapRef = useRef(frameSnap)
    frameSnapRef.current = frameSnap

    /** A drag's world delta, snapped: the body's box, or an anchor's or a
     *  handle's raw end point, goes through the Frame's snapping (Ctrl held:
     *  free; on a handle, Shift turns it in 45° steps instead). A bend as it is. */
    const snappedDelta = useCallback((drag: DragState, pathId: string, dx: number, dy: number, e: PointerEvent) => {
        if (drag.body) return drag.body.snap(dx, dy, e)
        const orig = drag.original[drag.index]
        if (!orig) return { dx, dy }
        if (drag.kind === "anchor") {
            if (drag.snap === undefined) drag.snap = frameSnapRef.current?.beginAnchor(pathId, drag.group) ?? null
            if (!drag.snap) return { dx, dy }
            const p = drag.snap.snap(orig.x + dx, orig.y + dy, !!e.ctrlKey)
            return { dx: p.x - orig.x, dy: p.y - orig.y }
        }
        if (drag.kind !== "in" && drag.kind !== "out") return { dx, dy }
        if (drag.handleSnap === undefined) drag.handleSnap = frameSnapRef.current?.beginHandle(pathId) ?? null
        if (!drag.handleSnap) return { dx, dy }
        // The handle's end point: its anchor plus the handle.
        const hx = orig.x + (drag.kind === "out" ? orig.outDx : orig.inDx)
        const hy = orig.y + (drag.kind === "out" ? orig.outDy : orig.inDy)
        const p = drag.handleSnap.snap(orig.x, orig.y, hx + dx, hy + dy, { ctrl: !!e.ctrlKey, shift: !!e.shiftKey })
        return { dx: p.x - hx, dy: p.y - hy }
    }, [])

    const onStyleRef = useRef(onStyle)
    onStyleRef.current = onStyle
    const onBakeRef = useRef(onBake)
    onBakeRef.current = onBake

    const selectedPathsRef = useRef(selectedPaths)
    selectedPathsRef.current = selectedPaths
    const handleStyle = useCallback((patch: Partial<VectorPathStyle>, phase: ChangePhase) => {
        const ids = selectedPathsRef.current.map(p => p.id)
        if (ids.length > 0) onStyleRef.current(ids, patch, phase)
    }, [])
    const handleMirroring = useCallback((mode: HandleMirroring) => {
        const p = pathRef.current
        const indices = [...selectedPointsRef.current]
        if (!p || indices.length === 0) return
        onEditRef.current(p.id, p.anchors, "commit", undefined, { kind: "mirror", indices, mode })
    }, [selectedPointsRef])
    const handleBakePress = useCallback(() => {
        const p = pathRef.current
        if (p) onBakeRef.current(p.id)
    }, [])

    const sharedTransform = useMemo(
        () => ({
            translateX: viewportX.id,
            translateY: viewportY.id,
            scale: viewportScale.id,
        }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )

    // The bar's width for its edge clamp. The last one measured seeds the
    // next bar, so one opened at the edge clamps on its first frame.
    const [barWidth, setBarWidth] = useState(() => lastBarWidth)
    const handleBarLayout = useCallback((e: LayoutEvent) => {
        if (e.width <= 0) return
        lastBarWidth = e.width
        setBarWidth(w => (Math.abs(w - e.width) < 0.5 ? w : e.width))
    }, [])

    // Translate-only: the style bar follows pan natively but must NOT scale
    // with zoom (its position is pre-scaled below, its size stays screen-px).
    const barTransform = useMemo(
        () => ({ translateX: viewportX.id, translateY: viewportY.id }),
        [viewportX.id, viewportY.id],
    )

    const computeEdited = useCallback((dx: number, dy: number): VectorAnchor[] | null => {
        const drag = dragRef.current
        if (!drag) return null

        if (drag.kind === "body") {
            return drag.original.map(a => ({ ...a, x: a.x + dx, y: a.y + dy }))
        }
        if (drag.bend) return bendSegment(drag.original, drag.bend.closed, drag.bend.seg, drag.bend.t, dx, dy)

        const orig = drag.original[drag.index]
        if (!orig) return null
        const next = drag.original.slice()
        if (drag.kind === "anchor") {
            for (const i of drag.group) next[i] = { ...drag.original[i], x: drag.original[i].x + dx, y: drag.original[i].y + dy }
            return next
        }
        // A handle: the other follows the point's mirroring; Alt breaks it.
        next[drag.index] = dragHandle(orig, drag.kind === "in" ? "in" : "out", dx, dy, drag.breakPair)
        return next
    }, [])

    const beginDrag = useCallback((kind: DragKind, index: number, captureTestId: string, e: PointerEvent) => {
        if (e.button !== 0) return
        const p = pathRef.current
        const shown = shownPathRef.current
        if (!p || !shown) return
        const hit = kind === "body" ? segmentAt(e) : null
        const bend = !!hit && primaryKey(e)
        // A plain press on a point picks it alone, or keeps the selection it
        // is in; Shift adds it (and the drag moves the set) or takes it out
        // (no drag).
        let group: number[] = []
        if (kind === "anchor") {
            const before = selectedPointsRef.current
            if (e.shiftKey && before.has(index)) {
                setPoints([...before].filter(i => i !== index))
                e.stopPropagation()
                return
            }
            group = e.shiftKey ? [...before, index] : before.has(index) ? [...before] : [index]
            setPoints(group)
        } else if (kind === "body") clearPoints()
        dragRef.current = {
            kind: bend ? "bend" : kind,
            index,
            group,
            startScreen: { x: e.x, y: e.y },
            original: shown.anchors.map(a => ({ ...a })),
            stored: p.anchors.map(a => ({ ...a })),
            rotation: p.rotation,
            posed: posedRef.current,
            captureTestId,
            breakPair: (kind === "in" || kind === "out") && !!e.altKey,
            ...(hit && !bend ? { seg: { seg: hit.seg, t: hit.t } } : {}),
            ...(hit && bend ? { bend: { seg: hit.seg, t: hit.t, closed: shown.closed } } : {}),
            body: kind === "body" && !bend ? dragSnap(frameSnapRef.current, p.id, e, undefined, true) : undefined,
        }
        ghostRef.current?.(null)
        magerie.findElementByTestId(captureTestId)?.setPointerCapture?.()
        e.stopPropagation()
    }, [segmentAt, selectedPointsRef, setPoints, clearPoints])

    const handleMove = useCallback((e: PointerEvent) => {
        const drag = dragRef.current
        if (!drag) return
        const p = pathRef.current
        if (!p) return
        // A segment press stays a click until it moves past the slop.
        if (drag.seg) {
            if (Math.hypot(e.x - drag.startScreen.x, e.y - drag.startScreen.y) <= CLICK_SLOP_PX) { e.stopPropagation(); return }
            drag.seg = undefined
        }
        // Screen-delta -> world-delta via viewportScale (see DragState.startScreen).
        const scale = (viewportScaleRef.current.value as number) || 1
        const rawDx = (e.x - drag.startScreen.x) / scale
        const rawDy = (e.y - drag.startScreen.y) / scale
        if (drag.body && !drag.moved && rawDx * rawDx + rawDy * rawDy < BODY_DRAG_THRESHOLD * BODY_DRAG_THRESHOLD) return
        drag.moved = true
        // Snapped on the drawn anchors, then mapped back to the stored path.
        const d = snappedDelta(drag, p.id, rawDx, rawDy, e)
        const next = toStored(drag, computeEdited(d.dx, d.dy), d.dx, d.dy, chainRef.current)
        if (next) onEditRef.current(p.id, next, "live", editKind(drag.kind))
        e.stopPropagation()
    }, [computeEdited, snappedDelta])

    const handleUp = useCallback((e: PointerEvent) => {
        const drag = dragRef.current
        if (!drag) return
        const p = pathRef.current
        if (drag.seg) {
            // A click on the outline: a point there, selected.
            magerie.findElementByTestId(drag.captureTestId)?.releasePointerCapture?.()
            dragRef.current = null
            if (p) {
                onEditRef.current(p.id, p.anchors, "commit", undefined, { kind: "insert", seg: drag.seg.seg, t: drag.seg.t })
                setPoints([drag.seg.seg + 1], p.anchors.length + 1)
            }
            e.stopPropagation()
            return
        }
        const scale = (viewportScaleRef.current.value as number) || 1
        const rawDx = (e.x - drag.startScreen.x) / scale
        const rawDy = (e.y - drag.startScreen.y) / scale
        // A body or bend press that never moved is a click: no edit.
        const still = (!!drag.body || !!drag.bend) && !drag.moved
        const d = p && !still ? snappedDelta(drag, p.id, rawDx, rawDy, e) : { dx: rawDx, dy: rawDy }
        const next = still ? null : toStored(drag, computeEdited(d.dx, d.dy), d.dx, d.dy, chainRef.current)
        magerie.findElementByTestId(drag.captureTestId)?.releasePointerCapture?.()
        const kind = drag.kind
        dragRef.current = null
        if (p && next) onEditRef.current(p.id, next, "commit", editKind(kind))
        drag.snap?.end()
        drag.handleSnap?.end()
        drag.body?.end()
        e.stopPropagation()
    }, [computeEdited, snappedDelta, setPoints])

    const handleLostCapture = useCallback(() => {
        // OS yanked capture mid-drag: drop the drag without committing. The
        // last preview stays as local state; the caller can undo if needed.
        dragRef.current?.snap?.end()
        dragRef.current?.body?.end()
        dragRef.current?.handleSnap?.end()
        dragRef.current = null
    }, [])

    // The point box: Alt+drag on the Frame's empty area while the points are
    // open, Shift+Alt adding (docs/frame-multi-point-design.md). The Frame
    // body hands the press over (pointBox), this layer takes the pointer, and
    // every drawn anchor inside the box is selected as it grows. A press that
    // never moves past the click slop is an empty box.
    const [band, setBand] = useState<{ minX: number; minY: number; maxX: number; maxY: number } | null>(null)
    const boxRef = useRef<{ from: { x: number; y: number }; startScreen: { x: number; y: number }; base: number[]; moved: boolean } | null>(null)
    const pointsOpen = !!onClosePoints
    useEffect(() => {
        if (!pointBox || !pointsOpen) return
        const start: PointBoxStart = (frameId, e) => {
            const p = pathRef.current
            const layer = magerie.findElementByTestId(LAYER_TEST_ID)
            if (!p || p.frameId !== frameId || !layer) return false
            boxRef.current = { from: localPointer(e, layer), startScreen: { x: e.x, y: e.y }, base: e.shiftKey ? [...selectedPointsRef.current] : [], moved: false }
            layer.setPointerCapture?.()
            return true
        }
        pointBox.current = start
        return () => { if (pointBox.current === start) pointBox.current = null }
    }, [pointBox, pointsOpen, selectedPointsRef])
    const handleBoxMove = useCallback((e: PointerEvent) => {
        const b = boxRef.current
        const shown = shownPathRef.current
        if (!b || !shown) return
        e.stopPropagation()
        if (!b.moved && Math.hypot(e.x - b.startScreen.x, e.y - b.startScreen.y) <= CLICK_SLOP_PX) return
        b.moved = true
        const w = localPointer(e, magerie.findElementByTestId(LAYER_TEST_ID))
        const r = { minX: Math.min(b.from.x, w.x), minY: Math.min(b.from.y, w.y), maxX: Math.max(b.from.x, w.x), maxY: Math.max(b.from.y, w.y) }
        setBand(r)
        const inside = shown.anchors.flatMap((a, i) => (a.x >= r.minX && a.x <= r.maxX && a.y >= r.minY && a.y <= r.maxY ? [i] : []))
        setPoints([...b.base, ...inside])
    }, [setPoints])
    const handleBoxUp = useCallback((e: PointerEvent) => {
        const b = boxRef.current
        if (!b) return
        e.stopPropagation()
        magerie.findElementByTestId(LAYER_TEST_ID)?.releasePointerCapture?.()
        boxRef.current = null
        setBand(null)
        if (!b.moved) setPoints(b.base)
    }, [setPoints])
    const handleBoxLost = useCallback(() => {
        if (!boxRef.current) return
        boxRef.current = null
        setBand(null)
    }, [])

    // The points lasso's loop, as the point box: a press anywhere while it is
    // on (the capture View), Shift adding, every drawn anchor inside the loop
    // selected as it grows. A press that never moves past the click slop
    // clears. The loop is in the layer's space, where the anchors are drawn.
    const [loopPts, setLoopPts] = useState<{ x: number; y: number }[] | null>(null)
    const lassoDragRef = useRef<{ startScreen: { x: number; y: number }; base: number[]; loop: { x: number; y: number }[]; moved: boolean } | null>(null)
    const handleLassoDown = useCallback((e: PointerEvent) => {
        const layer = magerie.findElementByTestId(LAYER_TEST_ID)
        if (e.button !== 0 || !layer) return
        e.stopPropagation()
        lassoDragRef.current = { startScreen: { x: e.x, y: e.y }, base: e.shiftKey ? [...selectedPointsRef.current] : [], loop: [localPointer(e, layer)], moved: false }
        magerie.findElementByTestId(LASSO_TEST_ID)?.setPointerCapture?.()
    }, [selectedPointsRef])
    const handleLassoMove = useCallback((e: PointerEvent) => {
        const l = lassoDragRef.current
        const shown = shownPathRef.current
        if (!l || !shown) return
        e.stopPropagation()
        if (!l.moved && Math.hypot(e.x - l.startScreen.x, e.y - l.startScreen.y) <= CLICK_SLOP_PX) return
        l.moved = true
        l.loop = [...l.loop, localPointer(e, magerie.findElementByTestId(LAYER_TEST_ID))]
        setLoopPts(l.loop)
        setPoints([...l.base, ...pointsInLoop(shown.anchors, l.loop)])
    }, [setPoints])
    const handleLassoUp = useCallback((e: PointerEvent) => {
        const l = lassoDragRef.current
        if (!l) return
        e.stopPropagation()
        magerie.findElementByTestId(LASSO_TEST_ID)?.releasePointerCapture?.()
        lassoDragRef.current = null
        setLoopPts(null)
        if (!l.moved) setPoints(l.base)
    }, [setPoints])
    const handleLassoLost = useCallback(() => {
        if (!lassoDragRef.current) return
        lassoDragRef.current = null
        setLoopPts(null)
    }, [])

    // The body's moves: a drag's, else a hover that shows the segment ghost.
    const handleBodyMove = useCallback((e: PointerEvent) => {
        if (dragRef.current) { handleMove(e); return }
        ghostRef.current?.(primaryKey(e) ? null : segmentAt(e))
    }, [handleMove, segmentAt])
    const handleBodyLeave = useCallback(() => ghostRef.current?.(null), [])

    // One stable down handler per element, so the View's memo holds.
    const downHandlersRef = useRef(new Map<string, (e: PointerEvent) => void>())
    const getAnchorDown = (i: number): ((e: PointerEvent) => void) => {
        const key = `a${i}`
        let h = downHandlersRef.current.get(key)
        if (!h) {
            h = (e: PointerEvent) => beginDrag("anchor", i, ANCHOR_TEST_PREFIX + i, e)
            downHandlersRef.current.set(key, h)
        }
        return h
    }
    const getHandleDown = (i: number, which: "in" | "out"): ((e: PointerEvent) => void) => {
        const key = `h${i}${which}`
        let h = downHandlersRef.current.get(key)
        if (!h) {
            h = (e: PointerEvent) => beginDrag(which, i, `${HANDLE_TEST_PREFIX}${i}-${which}`, e)
            downHandlersRef.current.set(key, h)
        }
        return h
    }

    // Paths all in one Frame show their style in the inspector beside it
    // (frameInspectorSlot.ts), not on the floating bar.
    const inspectorFrameId = !!memberFields && active && selectedPaths.length > 0
        && selectedPaths.every(p => !!p.frameId && p.frameId === selectedPaths[0].frameId) ? selectedPaths[0].frameId! : null
    const inspectorPath = shownPath && shownPath.anchors.length > 0 ? shownPath : selectedPaths.length === 1 ? selectedPaths[0] : null
    const inspectorSections = inspectorFrameId ? (
        <FrameStyleSections
            selection={resolveSelectionStyle(selectedPaths.map(p => p.style))}
            onChange={handleStyle}
            selectedCount={selectedPaths.length}
            anchorCount={inspectorPath?.anchors.length ?? 0}
            closed={inspectorPath?.closed ?? false}
            align={canAlign && onDistribute ? { onAlign, onDistribute, onTidy } : undefined}
            pointMirroring={pointMirroring}
            onMirroring={handleMirroring}
            stamp={{ renderPressureCurve: renderStampCurve, targetLabel: stampTargetLabel, onStamp }}
            onBake={handleBakePress}
            canBake={canBake}
            canUseAsMask={canUseAsMask}
            onUseAsMask={onUseAsMask}
        />
    ) : null
    useEffect(() => {
        if (memberFields) frameInspectorSlot(memberFields).set(inspectorFrameId && inspectorSections ? { frameId: inspectorFrameId, sections: inspectorSections } : null)
    })
    useEffect(() => () => { if (memberFields) frameInspectorSlot(memberFields).set(null) }, [memberFields])
    const onBar = inspectorFrameId === null

    if (!active || selectedPaths.length === 0) return null
    // Edit chrome (anchors/handles/body drag) is single-path; the style bar is
    // not. `path` is null for a multi-selection, so everything below that needs
    // one path is guarded and only the bar renders.
    const editPath = shownPath && shownPath.anchors.length > 0 ? shownPath : null
    // The bar counts the one selected path's points, open or in its box.
    const infoPath = editPath ?? (selectedPaths.length === 1 ? selectedPaths[0] : null)

    const scale = (viewportScale.value as number) || 1
    const anchorHalf = (ANCHOR_SIZE_PX / 2) / scale
    const handleHalf = (HANDLE_SIZE_PX / 2) / scale
    const lineWidth = LINE_WIDTH_PX / scale
    const slop = HIT_SLOP_PX / scale
    const ringPad = SELECTED_RING_PX / scale

    const anchors = editPath ? editPath.anchors : []
    const accent = colors.accent
    // The points box's turn handle sits above it: the bar lifts clear, as
    // for a member box.
    const pointsBoxUp = !!editPath && pointsBoxRect(anchors, selected) !== null
    const ringHalf = anchorHalf + ringPad
    const ringBox = [...selected].reduce<{ minX: number; minY: number; maxX: number; maxY: number } | null>((acc, i) => {
        const a = anchors[i]
        if (!a) return acc
        const b = { minX: a.x - ringHalf, minY: a.y - ringHalf, maxX: a.x + ringHalf, maxY: a.y + ringHalf }
        return acc ? { minX: Math.min(acc.minX, b.minX), minY: Math.min(acc.minY, b.minY), maxX: Math.max(acc.maxX, b.maxX), maxY: Math.max(acc.maxY, b.maxY) } : b
    }, null)
    // Drawn as the committed layer draws it: cut back under any line-end heads.
    const body = editPath ? drawnPath(editPath, undefined, editPath.anchors, editPath.closed) : { d: "" }
    const bodyD = body.d
    // A gradient path is two styles, as in the committed layer: `vector-body`
    // keeps the FLATTENED paints (PathHitTest only tests a visible paint) to stay
    // the grab target and paints nothing; a pointer-transparent twin above the
    // ramp carries the blanked paints. A solid path is one <Path>.
    const flatStyle = editPath ? vectorStyleToPathStyle(editPath) : {}
    const bodyStyle = editPath ? cachedPathStyle(editPath, undefined, undefined) : {}
    const bodyIsGradient = !!editPath && (isGradientPaint(editPath.style.fill) || isGradientPaint(editPath.style.stroke))

    // Generous screen-constant grab band so the thin path is easy to grab for a
    // whole-path move.
    const grabSlop = 10 / scale

    const selectionStyle = resolveSelectionStyle(selectedPaths.map(p => p.style))

    // Bar anchor: centred over the bbox of the WHOLE selection, a fixed screen
    // distance above it. World coords are pre-scaled by the live zoom (see
    // barTransform) so the bar keeps its screen size.
    const bounds = selectedPaths.reduce<{ minX: number; minY: number; maxX: number; maxY: number } | null>((acc, p) => {
        // The DISPLAYED position (state override applied; the edit path's
        // group chain, which the state data does not carry).
        const b = vectorPathBounds(p === path && shownPath && shownM ? shownPath : { ...p, anchors: displayAnchorsForPath(p, frameStateData) })
        if (!b) return acc
        if (!acc) return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY }
        return {
            minX: Math.min(acc.minX, b.minX),
            minY: Math.min(acc.minY, b.minY),
            maxX: Math.max(acc.maxX, b.maxX),
            maxY: Math.max(acc.maxY, b.maxY),
        }
    }, null)
    const s = worldScale || 1
    const barCenterX = bounds ? ((bounds.minX + bounds.maxX) / 2) * s : 0
    const barTop = bounds
        ? bounds.minY * s - VECTOR_TOOLBAR_OFFSET_PX - (hasTransformChrome || pointsBoxUp ? VECTOR_TOOLBAR_TRANSFORM_CLEARANCE_PX : 0)
        : 0
    // Popovers ride the bar's translate-only transform (pan skips React); the
    // pan offset is read only for the screen-space edge clamp.
    const panX = (viewportX.value as number) || 0
    const panY = (viewportY.value as number) || 0
    // The bar stays on the board as its panels do; they centre on it.
    const placedBarCenterX = clampBarCenterX(barCenterX, panX, barWidth)

    // Panel identity for placement: the height depends on which panel is open
    // AND on whether its paint slot is set (a set slot reveals extra controls).
    // A MIXED slot shows the extra controls too, so it sizes like a set one.
    const panelVariant: VectorPanelVariant = openPanel === "fill"
        ? (isGradientPaint(selectionStyle.style.fill) && !selectionStyle.mixed.has("fill") ? "fillGradient"
            : selectionStyle.mixed.has("fill") || selectionStyle.style.fill !== "none" ? "fillWithRule" : "fill")
        : openPanel === "stroke"
            ? (isGradientPaint(selectionStyle.style.stroke) && !selectionStyle.mixed.has("stroke") ? "strokeGradient"
                : selectionStyle.mixed.has("stroke") || selectionStyle.style.stroke !== "none" ? "strokeWithPaint" : "stroke")
            : openPanel === "align" || openPanel === "point" ? openPanel : "stamp"

    return (
        <>
        <View
            testID={LAYER_TEST_ID}
            style={LAYER_STYLE}
            sharedTransform={sharedTransform}
            onPointerMove={handleBoxMove}
            onPointerUp={handleBoxUp}
            onLostPointerCapture={handleBoxLost}
        >
            {/* Anchor/handle editing is SINGLE-path. A multi-selection renders
                the style bar and nothing else here - not even an empty body -
                because the committed layer already draws those paths with a
                dashed highlight, and a zero-length <Path> would still be a live
                element in the tree. */}
            {editPath && <>
            {/* The selected path itself, rendered ONCE here (VectorPenOverlay
                skips it while selected) so there is no double image. It is also
                the grab target for a whole-path move; the chrome sits on top. */}
            <Path
                testID="vector-body"
                d={bodyD}
                style={{
                    position: "absolute", left: 0, top: 0, right: 0, bottom: 0,
                    ...(bodyIsGradient ? flatStyle : bodyStyle),
                    ...(bodyIsGradient ? { opacity: 0 } : {}),
                    pointerEvents: "auto", hitSlop: grabSlop, cursor: "move",
                }}
                onPointerDown={(e: PointerEvent) => beginDrag("body", -1, "vector-body", e)}
                onPointerMove={handleBodyMove}
                onPointerLeave={handleBodyLeave}
                onPointerUp={handleUp}
                onLostPointerCapture={handleLostCapture}
            />
            {/* Gradient paints (#639 A3/A4): fill ramp under the painted path,
                stroke ramp over it - the order one <Path> would have drawn
                them in. */}
            <SelectedPathRamp path={editPath} d={bodyD} kind="fill" scale={scale} />
            {bodyIsGradient && (
                <Path
                    testID="vector-body-paint"
                    d={bodyD}
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, ...bodyStyle, pointerEvents: "none" }}
                />
            )}
            {body.heads !== undefined && (
                <Path
                    testID="vector-body-heads"
                    d={body.heads}
                    style={{
                        position: "absolute", left: 0, top: 0, right: 0, bottom: 0,
                        ...headPathStyle(bodyStyle as ReturnType<typeof cachedPathStyle>),
                        pointerEvents: "auto", cursor: "move",
                    }}
                    onPointerDown={(e: PointerEvent) => beginDrag("body", -1, "vector-body", e)}
                    onPointerMove={handleMove}
                    onPointerUp={handleUp}
                    onLostPointerCapture={handleLostCapture}
                />
            )}
            <SelectedPathRamp path={editPath} d={bodyD} heads={body.heads} kind="stroke" scale={scale} />
            {/* The outline's press band: SEGMENT_HIT_PX either side of it,
                outside a fill-only shape too (a fill hit-tests only inside
                itself). Unpainted (opacity 0 still hit-tests, as the gradient
                twin); a press here is a body press, a click adds a point. */}
            <Path
                testID="vector-outline-hit"
                d={bodyD}
                style={{
                    position: "absolute", left: 0, top: 0, right: 0, bottom: 0,
                    fill: "none", stroke: accent, strokeWidth: (SEGMENT_HIT_PX * 2) / scale, opacity: 0,
                    pointerEvents: "auto", cursor: "move",
                }}
                onPointerDown={(e: PointerEvent) => beginDrag("body", -1, "vector-outline-hit", e)}
                onPointerMove={handleBodyMove}
                onPointerLeave={handleBodyLeave}
                onPointerUp={handleUp}
                onLostPointerCapture={handleLostCapture}
            />
            </>}
        </View>
        {/* The points lasso takes every press over the board while it is on,
            but for the points box's handles and the selected points above
            it, which keep their drags. */}
        {editPath && lasso && (
            <View
                testID={LASSO_TEST_ID}
                style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "auto", cursor: "crosshair" }}
                onPointerDown={handleLassoDown}
                onPointerMove={handleLassoMove}
                onPointerUp={handleLassoUp}
                onLostPointerCapture={handleLassoLost}
            />
        )}
        {/* The points box: over the body and the outline, so its handles win
            there; under the points, so a point on a handle wins. */}
        {editPath && selected.size > 1 && (
            <PointsBox
                pathId={editPath.id}
                anchors={editPath.anchors}
                selected={selected}
                write={writeDrawnPoints}
                onLabel={handlePointsBoxLabel}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                worldScale={worldScale || 1}
                screenToWorld={screenToWorld}
            />
        )}
        <View testID="vector-edit-points-layer" style={LAYER_STYLE} sharedTransform={sharedTransform}>
            {editPath && <>
            {/* Handle lines first (under the dots/squares). */}
            {anchors.map((a, i) => {
                const segs: string[] = []
                if (a.inDx !== 0 || a.inDy !== 0) segs.push(`M ${a.x} ${a.y} L ${a.x + a.inDx} ${a.y + a.inDy}`)
                if (a.outDx !== 0 || a.outDy !== 0) segs.push(`M ${a.x} ${a.y} L ${a.x + a.outDx} ${a.y + a.outDy}`)
                if (segs.length === 0) return null
                return (
                    <Path
                        key={`line-${i}`}
                        testID={`vector-handle-line-${i}`}
                        d={segs.join(" ")}
                        style={{
                            position: "absolute", left: 0, top: 0, right: 0, bottom: 0,
                            fill: "none", stroke: accent, strokeWidth: lineWidth, pointerEvents: "none",
                        }}
                    />
                )
            })}

            {/* Handle dots (interactive). */}
            {anchors.map((a, i) => (
                <React.Fragment key={`handles-${i}`}>
                    {(a.inDx !== 0 || a.inDy !== 0) && (
                        <View
                            testID={`${HANDLE_TEST_PREFIX}${i}-in`}
                            style={{
                                position: "absolute",
                                left: a.x + a.inDx - handleHalf,
                                top: a.y + a.inDy - handleHalf,
                                width: handleHalf * 2,
                                height: handleHalf * 2,
                                borderRadius: handleHalf,
                                // eslint-disable-next-line magerie/no-raw-hex-colors -- white bezier handle knob for contrast over arbitrary board content
                                backgroundColor: "#ffffff",
                                borderWidth: lineWidth,
                                borderColor: accent,
                                pointerEvents: lasso ? "none" : "auto",
                                hitSlop: slop,
                                cursor: "move",
                            }}
                            onPointerDown={getHandleDown(i, "in")}
                            onPointerMove={handleMove}
                            onPointerUp={handleUp}
                            onLostPointerCapture={handleLostCapture}
                        />
                    )}
                    {(a.outDx !== 0 || a.outDy !== 0) && (
                        <View
                            testID={`${HANDLE_TEST_PREFIX}${i}-out`}
                            style={{
                                position: "absolute",
                                left: a.x + a.outDx - handleHalf,
                                top: a.y + a.outDy - handleHalf,
                                width: handleHalf * 2,
                                height: handleHalf * 2,
                                borderRadius: handleHalf,
                                // eslint-disable-next-line magerie/no-raw-hex-colors -- white bezier handle knob for contrast over arbitrary board content
                                backgroundColor: "#ffffff",
                                borderWidth: lineWidth,
                                borderColor: accent,
                                pointerEvents: lasso ? "none" : "auto",
                                hitSlop: slop,
                                cursor: "move",
                            }}
                            onPointerDown={getHandleDown(i, "out")}
                            onPointerMove={handleMove}
                            onPointerUp={handleUp}
                            onLostPointerCapture={handleLostCapture}
                        />
                    )}
                </React.Fragment>
            ))}

            {/* Anchor squares (interactive, on top). Corner anchors render
                with the accent fill so smooth vs corner is visible. */}
            {anchors.map((a, i) => (
                <View
                    key={`anchor-${i}`}
                    testID={`${ANCHOR_TEST_PREFIX}${i}`}
                    style={{
                        position: "absolute",
                        left: a.x - anchorHalf,
                        top: a.y - anchorHalf,
                        width: anchorHalf * 2,
                        height: anchorHalf * 2,
                        backgroundColor: a.corner ? accent : "#ffffff",
                        borderWidth: lineWidth,
                        borderColor: accent,
                        // Under the lasso, only the selected points keep their drags.
                        pointerEvents: lasso && !selected.has(i) ? "none" : "auto",
                        hitSlop: slop,
                        cursor: "move",
                    }}
                    onPointerDown={getAnchorDown(i)}
                    onPointerMove={handleMove}
                    onPointerUp={handleUp}
                    onLostPointerCapture={handleLostCapture}
                />
            ))}
            {ringBox && (
                // Round the selected points' rings; with one point, its ring.
                <View
                    testID="vector-anchor-selected"
                    style={{ position: "absolute", left: ringBox.minX, top: ringBox.minY, width: ringBox.maxX - ringBox.minX, height: ringBox.maxY - ringBox.minY, pointerEvents: "none" }}
                >
                    {[...selected].map(i => anchors[i] && (
                        <View
                            key={`ring-${i}`}
                            testID={`vector-anchor-selected-${i}`}
                            style={{
                                position: "absolute",
                                left: anchors[i].x - anchorHalf - ringPad - ringBox.minX,
                                top: anchors[i].y - anchorHalf - ringPad - ringBox.minY,
                                width: (anchorHalf + ringPad) * 2,
                                height: (anchorHalf + ringPad) * 2,
                                borderWidth: lineWidth * 1.5,
                                borderColor: accent,
                                pointerEvents: "none",
                            }}
                        />
                    ))}
                </View>
            )}
            {band && (
                <View
                    testID="vector-point-box"
                    style={{
                        position: "absolute", left: band.minX, top: band.minY, width: band.maxX - band.minX, height: band.maxY - band.minY,
                        backgroundColor: ng.boxSelectFill, borderWidth: lineWidth, borderColor: ng.boxSelectBorder, pointerEvents: "none",
                    }}
                />
            )}
            {loopPts && loopPts.length > 1 && (
                <MarchingAnts testID="vector-points-lasso" polylines={[{ points: loopPts, closed: true }]} viewportScale={viewportScale} />
            )}
            <SegmentGhost register={ghostRef} half={(GHOST_SIZE_PX / 2) / scale} lineWidth={lineWidth} color={accent} />
            </>}
        </View>

        {/* Popover backdrop — catches clicks OUTSIDE an open panel so they
            close it instead of deselecting the path. Rendered BEFORE the bar
            so the bar's chips still win their own hits (clicking Stroke while
            Fill is open switches panels rather than just closing). */}
        {onBar && bounds && openPanel && (
            <View
                testID="vector-fmt-popover-backdrop"
                style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "auto" }}
                onPointerDown={(e: PointerEvent) => { setOpenPanel(null); e.stopPropagation() }}
            />
        )}

        {/* Style bar — a fixed-width box centred on the point the bar should
            hover over, with `alignItems: "center"` so the engine centres the
            bar from its own laid-out width. Correct on the first frame;
            deriving `left` from a MEASURED width instead renders one frame
            off-centre and only corrects when something repaints. The box needs
            real size: a zero-size anchor centres just as well but its children
            stop receiving pointer events and auditLayout flags every one of
            them. `box-none` keeps the slack either side click-through, and the
            translate-only sharedTransform makes it follow pan natively with no
            React re-render. */}
        {onBar && bounds && !measuring && (
            <View
                testID="vector-style-toolbar-anchor"
                style={{
                    position: "absolute",
                    left: placedBarCenterX - VECTOR_TOOLBAR_ANCHOR_WIDTH / 2,
                    top: barTop,
                    width: VECTOR_TOOLBAR_ANCHOR_WIDTH,
                    alignItems: "center",
                    pointerEvents: "box-none",
                }}
                sharedTransform={barTransform}
            >
                <VectorStyleToolbar
                    selection={selectionStyle}
                    selectedCount={selectedPaths.length}
                    anchorCount={infoPath?.anchors.length ?? 0}
                    closed={infoPath?.closed ?? false}
                    openPanel={openPanel}
                    onTogglePanel={togglePanel}
                    onBake={handleBakePress}
                    canBake={canBake}
                    canUseAsMask={canUseAsMask}
                    onUseAsMask={onUseAsMask ?? NOOP_MASK}
                    onLayout={handleBarLayout}
                    canAlign={canAlign}
                    pointMirroring={pointMirroring}
                />
            </View>
        )}
        {/* The popover paints AFTER the bar; it always opens upward, so they
            do not overlap. The backdrop stays BEFORE the bar so the chips
            keep winning their own hits. */}
        {onBar && bounds && openPanel && (
            <VectorStylePopover
                // `key` is load-bearing: the popover's height state is
                // per-variant, so switching panels must remount rather than
                // re-render carrying the previous panel's size.
                key={panelVariant}
                testID="vector-fmt-popover"
                anchorCenterX={placedBarCenterX}
                anchorTop={barTop}
                panX={panX}
                panY={panY}
                sharedTransform={barTransform}
                variant={panelVariant}
            >
                {openPanel === "fill" && <VectorFillPanel selection={selectionStyle} onChange={handleStyle} />}
                {openPanel === "stroke" && <VectorStrokePanel selection={selectionStyle} onChange={handleStyle} />}
                {openPanel === "align" && onAlign && onDistribute && (
                    <VectorAlignPanel onAlign={onAlign} onDistribute={onDistribute} onTidy={onTidy} />
                )}
                {openPanel === "point" && pointMirroring && <VectorPointPanel mirroring={pointMirroring} onMirroring={handleMirroring} />}
                {openPanel === "stamp" && (
                    <VectorStampPanel
                        renderPressureCurve={renderStampCurve}
                        targetLabel={stampTargetLabel}
                        onStamp={onStamp}
                    />
                )}
            </VectorStylePopover>
        )}

        </>
    )
})

/** Where a click on the outline would add a point: a small hollow dot that
 *  follows the hover. It keeps its own state, so a hover move re-renders it
 *  and nothing else; `register` hands the overlay its setter. */
const SegmentGhost = React.memo(function SegmentGhost({ register, half, lineWidth, color }: {
    register: React.MutableRefObject<((p: { x: number; y: number } | null) => void) | null>
    half: number
    lineWidth: number
    color: string
}) {
    const [at, setAt] = useState<{ x: number; y: number } | null>(null)
    useEffect(() => {
        register.current = setAt
        return () => { register.current = null }
    }, [register])
    if (!at) return null
    return (
        <View
            testID="vector-segment-ghost"
            style={{
                position: "absolute",
                left: at.x - half,
                top: at.y - half,
                width: half * 2,
                height: half * 2,
                borderRadius: half,
                borderWidth: lineWidth * 1.5,
                borderColor: color,
                pointerEvents: "none",
            }}
        />
    )
})

/** The stored path as its group chain draws it: anchors and handles through
 *  `m`, the stroke scaled as the board's transform scales it. */
function chainedPath(path: VectorPath, m: Affine): VectorPath {
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
    return {
        ...path,
        anchors: affineAnchors(path.anchors, m),
        style: k === 1 ? path.style : { ...path.style, strokeWidth: path.style.strokeWidth * k },
    }
}

/** Cmd on Mac, Ctrl elsewhere: a press on the outline bends it (Figma). */
const primaryKey = (e: PointerEvent) => (isWindowsPlatform() ? !!e.ctrlKey : !!e.metaKey)

const editKind = (k: DragKind): EditKind | undefined => (k === "bend" ? undefined : k)

/** An edit made on the drawn anchors, as the writer takes it: an anchor or
 *  handle edit back through the chain's inverse and out of the rest
 *  rotation (drawnToStored); a body move as the stored anchors plus the
 *  world delta, which the body writer maps itself (a move never passes
 *  through the turn). */
function toStored(drag: DragState, next: VectorAnchor[] | null, dx: number, dy: number, chain: Affine | null | undefined): VectorAnchor[] | null {
    if (!next || (!chain && !drag.rotation)) return next
    if (drag.kind === "body") return drag.stored.map(a => ({ ...a, x: a.x + dx, y: a.y + dy }))
    return drawnToStored(next, chain, drag.rotation, drag.stored, drag.posed)
}

/** Drawn anchors as the writer takes them: back through the chain's
 *  inverse, then out of the rest rotation. With a Shape key's pose shown,
 *  the writer keys the edit against the base, which stays, so the turn
 *  keeps the base's centre. Otherwise the base itself is written, and the
 *  one write-back function turns it about its new box's centre. */
function drawnToStored(drawn: VectorAnchor[], chain: Affine | null | undefined, rotation: number | undefined, base: readonly VectorAnchor[], posed: boolean): VectorAnchor[] {
    const unchained = chain ? affineAnchors(drawn, affineInvert(chain)) : drawn
    if (!rotation) return unchained
    if (posed) return affineAnchors(unchained, affineInvert(pathRestAffine({ rotation, anchors: base })))
    return anchorsUnderRotation(unchained, rotation)
}
