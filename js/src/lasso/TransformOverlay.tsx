// Bounding box, handles and pivot for the lasso's Transform sub-mode (also
// Frame members and text, via handleMode / modal).
//
//   body          → translate
//   corner        → per-axis scale, opposite corner anchored (Shift: uniform,
//                   by projecting onto the diagonal)
//   edge midpoint → 1-axis scale, opposite edge anchored (none on a side
//                   too short on screen: EDGE_HANDLE_MIN_SIDE_PX)
//   rotate handle → rotate about the pivot (on a stem above the top edge)
//   pivot         → move the pivot; translate compensates so the selection
//                   stays put under an existing rotation / scale
//   outside       → nothing
//
// World space via its own sharedTransform, so pan/zoom stays on the GPU;
// screen-constant sizes divide by `worldScale`, which re-renders this overlay
// on each zoom tick (#838).

import React from "react"
import { View, Path, isPrimaryPress } from "../components"
import type { SharedValue } from "../animation"
import type { PointerEvent } from "../styles"
import type { Vec2, TransformGestureKind, OpsBbox, Transformation } from "./types"
import { applyTransformation } from "./transformation"
import { useColors } from "../theme"

export interface TransformOverlayProps {
    active: boolean
    /** The selection's bbox at lift time. NEVER re-derived from the live
     *  polygon, so the pivot stays put as scale changes the bbox. */
    localRect: OpsBbox
    transformation: Transformation
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    /** Read at event time by the gesture handlers. */
    viewportScale: SharedValue<number>
    /** The live scale for the screen-constant handle and stroke sizes: pass
     *  `useWorldScale`, so a pinch re-renders this overlay. A render-time
     *  `viewportScale.value` read would keep the old scale (#838). */
    worldScale: number
    screenToWorld: (containerX: number, containerY: number) => Vec2
    onTransformationChange: (next: Transformation | ((prev: Transformation) => Transformation)) => void
    /** Transform-local undo: on pointer-up, the transformation from the
     *  START of a gesture that changed it (a click reports nothing). */
    onGestureCommit?: (before: Transformation) => void
    /**
     * "uniform" (text members in a state): corners always scale uniformly and
     * there are no edge handles: glyphs have no independent width, and both
     * renderers apply a non-uniform state scale through its vertical
     * component, so a free corner would lie about the result.
     *
     * "rotate-only" (base-state text): bbox, stem and rotate handle only.
     * Base-state sizing belongs to the text reflow box (TextToolOverlay),
     * whose handles would collide with corners on the same rect.
     */
    handleMode?: "full" | "uniform" | "rotate-only"
    /**
     * TRUE (default) is the lasso's Transform sub-mode: floating pixels are
     * mid-gesture, so a board-wide layer swallows EVERY press to keep events
     * off the image-node shells underneath, and a press in the bbox drags it.
     *
     * FALSE is a selection that shows handles (Frame members): only the
     * handles are hit targets and the board stays live. No body-drag: the
     * member already moves by dragging its own body.
     */
    modal?: boolean
    /**
     * TRUE is the lasso's Free Transform: the scale's sign follows the
     * pointer, so dragging past the opposite edge mirrors the piece, and a
     * piece flipped from the menu stays flipped while resized. FALSE (default)
     * clamps to a positive floor: Frame members can't render negative scale.
     */
    allowFlip?: boolean
    /** FALSE hides the pivot dot: a box that stores no pivot (a Frame member
     *  at base) turns about its centre, and a press there must reach the
     *  member's own body. */
    pivotHandle?: boolean
    /** Snaps a dragged edge / corner (world point, on the axes it moves, or
     *  only along its line); Ctrl drops object snapping. */
    snapPoint?: (wx: number, wy: number, ctrl: boolean, axes: { x: boolean; y: boolean } | { along: Vec2 }) => { x: number; y: number }
    /** Snaps the dragged pivot. Unlike an edge it may land on the selection's
     *  own centre, corners and edges (a rotation origin), so it is its own. */
    snapPivotPoint?: (wx: number, wy: number, ctrl: boolean, axes: { x: boolean; y: boolean }) => { x: number; y: number }
    /** The gesture ended: drop the guides. */
    onSnapEnd?: () => void
    /** A drag began on this part of the box (the end is `onSnapEnd`). */
    onGestureStart?: (kind: TransformGestureKind) => void
}

const INPUT_LAYER_TEST_ID = "lasso-transform-input-layer"

const HANDLE_SIZE_PX = 12
const PIVOT_SIZE_PX = 10
const ROTATE_HANDLE_SIZE_PX = 12
/** Screen px above the top-edge midpoint; the stem keeps the handle clear
 *  of the corner handles. */
const ROTATE_HANDLE_OFFSET_PX = 28
/** 15°, as the Image node's rotate handle (`SNAP_ANGLE` in useRotate.ts). */
const ROTATE_SNAP_RAD = Math.PI / 12
const STROKE_WIDTH_PX = 1.5
const HANDLE_BORDER_WIDTH_PX = 1.5
/** Screen px each side: forgiving without overlapping adjacent handles. */
const HIT_SLOP_PX = 8
/** The shortest side, in screen px, that keeps the edge handle on it. The
 *  edge and corner handles sit half a side apart; at this length one's hit
 *  square (half a handle plus the slop) just reaches the other's drawn
 *  handle (half a handle), so a press on a handle you see is that handle's.
 *  A shorter side drops it: a small box keeps its corners and turn handle. */
const EDGE_HANDLE_MIN_SIDE_PX = 2 * (HANDLE_SIZE_PX + HIT_SLOP_PX)

const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
    // The identity translate forces transformOrigin (0, 0); see LassoOverlay.
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

interface ScreenSpacePathProps {
    /** WORLD units (the caller divides by scale). */
    strokeWidthWorld: number
    /** WORLD coordinates. */
    d: string
    color: string
    testID: string
}

function StrokePath({ strokeWidthWorld, d, color, testID }: ScreenSpacePathProps) {
    return (
        <Path
            testID={testID}
            d={d}
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
                fill: "none",
                stroke: color,
                strokeWidth: strokeWidthWorld,
                pointerEvents: "none",
            }}
        />
    )
}

interface HandleProps {
    cx: number
    cy: number
    halfSize: number
    testID: string
    fill: string
    border: string
    borderWidth: number
}

function Handle({ cx, cy, halfSize, testID, fill, border, borderWidth }: HandleProps) {
    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                left: cx - halfSize,
                top: cy - halfSize,
                width: halfSize * 2,
                height: halfSize * 2,
                backgroundColor: fill,
                borderWidth,
                borderColor: border,
                pointerEvents: "none",
            }}
        />
    )
}

function PivotDot({ cx, cy, halfSize, testID, fill, border, borderWidth }: HandleProps) {
    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                left: cx - halfSize,
                top: cy - halfSize,
                width: halfSize * 2,
                height: halfSize * 2,
                borderRadius: halfSize,
                backgroundColor: fill,
                borderWidth,
                borderColor: border,
                pointerEvents: "none",
            }}
        />
    )
}

type HitZone =
    | { kind: "body" }
    | { kind: "corner"; index: 0 | 1 | 2 | 3 }   // TL, TR, BR, BL
    | { kind: "edge"; index: 0 | 1 | 2 | 3 }     // top, right, bottom, left
    | { kind: "rotate" }
    | { kind: "pivot" }
    | { kind: "outside" }

interface HitTestInputs {
    pointerWorld: Vec2
    transformedCorners: Vec2[]      // 4 corners (TL, TR, BR, BL)
    transformedMidEdges: Vec2[]     // 4 midpoints (top, right, bottom, left)
    edgesFit: boolean[]             // which of them have a handle (edgesFit)
    rotateHandle: Vec2              // rotation handle centre in world
    pivotWorld: Vec2                // pivot dot's rendered position in world
    /** World-units equivalent of HIT_SLOP_PX at current zoom. */
    slopWorld: number
}

function hitTestOverlay(inputs: HitTestInputs): HitZone {
    const { pointerWorld, transformedCorners, transformedMidEdges, edgesFit, rotateHandle, pivotWorld, slopWorld } = inputs
    // Perimeter handles beat the pivot and the pivot beats the body, so a
    // press at the centre grabs the pivot and anywhere else inside drags.
    if (within(pointerWorld, rotateHandle, slopWorld)) {
        return { kind: "rotate" }
    }
    for (let i = 0; i < 4; i++) {
        if (within(pointerWorld, transformedCorners[i], slopWorld)) {
            return { kind: "corner", index: i as 0 | 1 | 2 | 3 }
        }
    }
    for (let i = 0; i < 4; i++) {
        if (edgesFit[i] && within(pointerWorld, transformedMidEdges[i], slopWorld)) {
            return { kind: "edge", index: i as 0 | 1 | 2 | 3 }
        }
    }
    if (within(pointerWorld, pivotWorld, slopWorld)) {
        return { kind: "pivot" }
    }
    if (pointInConvexQuad(pointerWorld, transformedCorners)) return { kind: "body" }
    return { kind: "outside" }
}

/** Which edge handles (top, right, bottom, left) a box keeps: those on a
 *  side at least EDGE_HANDLE_MIN_SIDE_PX long on screen. */
function edgesFit(corners: Vec2[], scale: number): boolean[] {
    // A side of exactly the minimum, turned, comes back a hair short.
    const fits = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y) * scale >= EDGE_HANDLE_MIN_SIDE_PX - 1e-6
    const wide = fits(corners[0], corners[1]), tall = fits(corners[1], corners[2])
    return [wide, tall, wide, tall]
}

function within(p: Vec2, c: Vec2, slop: number): boolean {
    return Math.abs(p.x - c.x) <= slop && Math.abs(p.y - c.y) <= slop
}

/** Corners in order (CW or CCW): covers anything the affine transform
 *  makes of the bbox. */
function pointInConvexQuad(p: Vec2, q: ReadonlyArray<Vec2>): boolean {
    if (q.length !== 4) return false
    let lastSign = 0
    for (let i = 0; i < 4; i++) {
        const a = q[i]
        const b = q[(i + 1) % 4]
        const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
        if (cross !== 0) {
            const sign = cross > 0 ? 1 : -1
            if (lastSign !== 0 && sign !== lastSign) return false
            lastSign = sign
        }
    }
    return true
}

interface DragState {
    zone: HitZone
    startWorld: Vec2
    /** NON-MODAL only (the press lands on a small handle, not a board-wide
     *  layer): later world positions are
     *  `startWorld + (e - downScreen) / scale`. */
    downScreen?: Vec2
    /** The drag composes from this baseline: delta-based, not absolute. */
    startTransformation: Transformation
    /** Rotate: last pointer angle about the pivot, to unwrap atan2's ±π
     *  jump. */
    prevRotateAngle?: number
    /** Rotate: accumulated per-frame steps, each normalized to (−π, π]. */
    rotateDelta?: number
}

export const TransformOverlay = React.memo(function TransformOverlay({
    active,
    localRect,
    transformation,
    viewportX,
    viewportY,
    viewportScale,
    worldScale,
    screenToWorld,
    onTransformationChange,
    onGestureCommit,
    handleMode = "full",
    modal = true,
    allowFlip = false,
    pivotHandle = true,
    snapPoint,
    snapPivotPoint,
    onSnapEnd,
    onGestureStart,
}: TransformOverlayProps) {
    const colors = useColors()
    const dragRef = React.useRef<DragState | null>(null)
    /** The edge handles drawn (edgesFit). A gesture holds them (heldEdges):
     *  one never comes or goes under the pointer, and a handle that held the
     *  pointer unmounting would end its own drag. */
    const edgesShownRef = React.useRef<boolean[]>([true, true, true, true])
    const [heldEdges, setHeldEdges] = React.useState<boolean[] | null>(null)
    const handleModeRef = React.useRef(handleMode)
    handleModeRef.current = handleMode
    const allowFlipRef = React.useRef(allowFlip)
    allowFlipRef.current = allowFlip
    const snapPointRef = React.useRef(snapPoint)
    snapPointRef.current = snapPoint
    const snapPivotPointRef = React.useRef(snapPivotPoint)
    snapPivotPointRef.current = snapPivotPoint
    const onSnapEndRef = React.useRef(onSnapEnd)
    onSnapEndRef.current = onSnapEnd
    const onGestureStartRef = React.useRef(onGestureStart)
    onGestureStartRef.current = onGestureStart
    /** testID of the element holding pointer capture for the active drag -
     *  the board-wide layer when modal, the pressed handle when not. */
    const captureIdRef = React.useRef<string>(INPUT_LAYER_TEST_ID)

    // Latest values via refs so the pointer handlers can stay stable.
    const transformationRef = React.useRef(transformation)
    transformationRef.current = transformation
    const localRectRef = React.useRef(localRect)
    localRectRef.current = localRect
    const screenToWorldRef = React.useRef(screenToWorld)
    screenToWorldRef.current = screenToWorld
    const onChangeRef = React.useRef(onTransformationChange)
    onChangeRef.current = onTransformationChange
    const onGestureCommitRef = React.useRef(onGestureCommit)
    onGestureCommitRef.current = onGestureCommit
    const viewportScaleRef = React.useRef(viewportScale)
    viewportScaleRef.current = viewportScale

    const sharedTransform = React.useMemo(
        () => ({
            translateX: viewportX.id,
            translateY: viewportY.id,
            scale: viewportScale.id,
        }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )

    const hitTestPointer = React.useCallback((containerX: number, containerY: number): { hit: HitZone; world: Vec2 } => {
        const w = screenToWorldRef.current(containerX, containerY)
        const t = transformationRef.current
        const r = localRectRef.current
        const localCorners: Vec2[] = [
            { x: r.minX, y: r.minY },
            { x: r.maxX, y: r.minY },
            { x: r.maxX, y: r.maxY },
            { x: r.minX, y: r.maxY },
        ]
        const tCorners = localCorners.map(p => applyTransformation(t, p))
        const tMid = [
            midpoint(tCorners[0], tCorners[1]),
            midpoint(tCorners[1], tCorners[2]),
            midpoint(tCorners[2], tCorners[3]),
            midpoint(tCorners[3], tCorners[0]),
        ]
        const sc = (viewportScaleRef.current.value as number) || 1
        const slopWorld = HIT_SLOP_PX / sc
        const offsetWorld = ROTATE_HANDLE_OFFSET_PX / sc
        const rotateHandle = computeRotateHandlePosition(tCorners[0], tCorners[1], tMid[0], midpoint(tCorners[0], tCorners[2]), offsetWorld)
        const pivotWorld: Vec2 = {
            x: t.pivot.x + t.translate.x,
            y: t.pivot.y + t.translate.y,
        }
        const hit = hitTestOverlay({
            pointerWorld: w,
            transformedCorners: tCorners,
            transformedMidEdges: tMid,
            edgesFit: edgesShownRef.current,
            rotateHandle,
            pivotWorld,
            slopWorld,
        })
        return { hit, world: w }
    }, [])

    // Modal reads the board-wide layer's container coords; non-modal derives
    // from the drag-start anchor (DragState.downScreen).
    const worldFromEvent = React.useCallback((e: PointerEvent, drag: DragState): Vec2 => {
        if (!drag.downScreen) return screenToWorldRef.current(e.containerX, e.containerY)
        const sc = (viewportScaleRef.current.value as number) || 1
        return {
            x: drag.startWorld.x + (e.x - drag.downScreen.x) / sc,
            y: drag.startWorld.y + (e.y - drag.downScreen.y) / sc,
        }
    }, [])

    /** A non-modal handle press: the zone is already known. */
    const beginHandleDrag = React.useCallback((zone: HitZone, anchorWorld: Vec2, e: PointerEvent, captureTestId: string) => {
        // Only the left button drags a handle or the pivot; a right press
        // goes on to the board's menu.
        if (!isPrimaryPress(e)) return
        const el = magerie.findElementByTestId(captureTestId)
        const sc = (viewportScaleRef.current.value as number) || 1
        // Seed from the TRUE pointer position, not the handle's centre: the
        // generous hit target puts them up to ~14px apart, and rotation
        // measures an angle about the pivot, so a centre seed biases every
        // later delta. The press's screen offset from the handle rect's
        // centre, divided by the zoom, is the world offset.
        const rect = el?.getScreenRect?.()
        const startWorld: Vec2 = rect
            ? {
                x: anchorWorld.x + (e.x - (rect.x + rect.width / 2)) / sc,
                y: anchorWorld.y + (e.y - (rect.y + rect.height / 2)) / sc,
            }
            : anchorWorld
        const drag: DragState = {
            zone,
            startWorld,
            startTransformation: transformationRef.current,
            downScreen: { x: e.x, y: e.y },
        }
        if (zone.kind === "rotate") {
            const t0 = drag.startTransformation
            const pivotWorld = { x: t0.pivot.x + t0.translate.x, y: t0.pivot.y + t0.translate.y }
            drag.prevRotateAngle = Math.atan2(startWorld.y - pivotWorld.y, startWorld.x - pivotWorld.x)
            drag.rotateDelta = 0
        }
        dragRef.current = drag
        setHeldEdges(edgesShownRef.current)
        if (zone.kind !== "outside") onGestureStartRef.current?.(zone.kind)
        captureIdRef.current = captureTestId
        el?.setPointerCapture?.()
        e.stopPropagation?.()
    }, [])

    const handlePointerDown = React.useCallback((e: PointerEvent) => {
        // Right-click bubbles to the board, which opens the Free Transform
        // menu.
        if (e.button === 2) return
        // Swallow every other press so nothing reaches the image-node shells.
        e.stopPropagation?.()
        const { hit, world } = hitTestPointer(e.containerX, e.containerY)
        if (hit.kind === "outside") {
            return
        }
        // A zone this handleMode doesn't offer: swallowed, no drag.
        const mode = handleModeRef.current
        if (mode !== "full" && hit.kind === "edge") return
        if (mode === "rotate-only" && (hit.kind === "corner" || hit.kind === "pivot")) return
        const drag: DragState = {
            zone: hit,
            startWorld: world,
            startTransformation: transformationRef.current,
        }
        if (hit.kind === "rotate") {
            const t0 = drag.startTransformation
            const pivotWorld = {
                x: t0.pivot.x + t0.translate.x,
                y: t0.pivot.y + t0.translate.y,
            }
            drag.prevRotateAngle = Math.atan2(world.y - pivotWorld.y, world.x - pivotWorld.x)
            drag.rotateDelta = 0
        }
        dragRef.current = drag
        setHeldEdges(edgesShownRef.current)
        onGestureStartRef.current?.(hit.kind)
        captureIdRef.current = INPUT_LAYER_TEST_ID
        magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.setPointerCapture?.()
    }, [hitTestPointer])

    const handlePointerMove = React.useCallback((e: PointerEvent) => {
        const drag = dragRef.current
        if (!drag) return
        const w = worldFromEvent(e, drag)
        const dx = w.x - drag.startWorld.x
        const dy = w.y - drag.startWorld.y
        if (drag.zone.kind === "body") {
            const baseline = drag.startTransformation.translate
            onChangeRef.current(prev => ({
                ...prev,
                translate: { x: baseline.x + dx, y: baseline.y + dy },
            }))
        } else if (drag.zone.kind === "edge") {
            // The other axis keeps t0's scale.
            const t0 = drag.startTransformation
            const edgeIdx = drag.zone.index
            const localEdge = localEdgeMidForIndex(localRectRef.current, edgeIdx)
            const oppEdgeIdx = ((edgeIdx + 2) % 4) as 0 | 1 | 2 | 3
            // Alt: about the centre.
            const r = localRectRef.current
            const localOpp = e.altKey ? { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 } : localEdgeMidForIndex(r, oppEdgeIdx)
            const edgeWorldStart = applyTransformation(t0, localEdge)
            let edgeWorldNow = { x: edgeWorldStart.x + dx, y: edgeWorldStart.y + dy }
            const movesY = edgeIdx === 0 || edgeIdx === 2
            const oppWorld = applyTransformation(t0, localOpp)
            if (snapPointRef.current) {
                // The edge moves only on the box's own axis: onto it, then
                // snapped along it, at any rotation.
                const axis = movesY ? { x: -Math.sin(t0.rotation), y: Math.cos(t0.rotation) } : { x: Math.cos(t0.rotation), y: Math.sin(t0.rotation) }
                const on = onLine(edgeWorldNow, oppWorld, axis)
                edgeWorldNow = snapPointRef.current(on.x, on.y, e.ctrlKey, { along: axis })
            }

            // Inverse-rotate into the unrotated frame first (see the corner case).
            const cosR = Math.cos(t0.rotation)
            const sinR = Math.sin(t0.rotation)
            const worldDX = edgeWorldNow.x - oppWorld.x
            const worldDY = edgeWorldNow.y - oppWorld.y
            const invX = worldDX * cosR + worldDY * sinR
            const invY = -worldDX * sinR + worldDY * cosR

            const isHorizontalEdge = edgeIdx === 0 || edgeIdx === 2
            let sx = t0.scale.x
            let sy = t0.scale.y
            // Only the active axis is non-zero: opposite midpoints share the other.
            let scaledX = 0
            let scaledY = 0
            if (isHorizontalEdge) {
                const localDiagY = localEdge.y - localOpp.y
                if (Math.abs(localDiagY) < 1e-9) return
                sy = dragScale(invY / localDiagY, allowFlipRef.current)
                scaledY = sy * localDiagY
            } else {
                const localDiagX = localEdge.x - localOpp.x
                if (Math.abs(localDiagX) < 1e-9) return
                sx = dragScale(invX / localDiagX, allowFlipRef.current)
                scaledX = sx * localDiagX
            }
            // translate = midpoint(edge, opposite) − pivot, rotation-invariant
            // because the pivot is the local midpoint; both axes shift.
            const clampedEdgeX = oppWorld.x + (scaledX * cosR - scaledY * sinR)
            const clampedEdgeY = oppWorld.y + (scaledX * sinR + scaledY * cosR)
            const tx = e.altKey ? t0.translate.x : (clampedEdgeX + oppWorld.x) / 2 - t0.pivot.x
            const ty = e.altKey ? t0.translate.y : (clampedEdgeY + oppWorld.y) / 2 - t0.pivot.y
            // All of it from t0: an owner may hand back the same mapping
            // decomposed another way (a mirrored group comes back turned).
            onChangeRef.current(prev => ({
                ...prev,
                pivot: t0.pivot,
                rotation: t0.rotation,
                scale: { x: sx, y: sy },
                translate: { x: tx, y: ty },
            }))
        } else if (drag.zone.kind === "corner") {
            // The opposite corner stays at its drag-start world position; the
            // dragged one tracks the pointer.
            const t0 = drag.startTransformation
            const cornerIdx = drag.zone.index
            const localCorner = localCornerForIndex(localRectRef.current, cornerIdx)
            const oppositeIdx = ((cornerIdx + 2) % 4) as 0 | 1 | 2 | 3
            const r = localRectRef.current
            const localOpposite = e.altKey ? { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 } : localCornerForIndex(r, oppositeIdx)
            const cornerWorldStart = applyTransformation(t0, localCorner)
            let cornerWorldNow = { x: cornerWorldStart.x + dx, y: cornerWorldStart.y + dy }
            const uniform = e.shiftKey || handleModeRef.current === "uniform"
            const oppositeWorld = applyTransformation(t0, localOpposite)
            const localDiagX = localCorner.x - localOpposite.x
            const localDiagY = localCorner.y - localOpposite.y
            if (Math.abs(localDiagX) < 1e-9 || Math.abs(localDiagY) < 1e-9) return

            // The transform is R·S·(p − pivot) + pivot + translate, so the world
            // diagonal is R·S·localDiag: inverse-rotate before dividing, or the
            // axes couple and the box spasms at any rotation.
            const cosR = Math.cos(t0.rotation)
            const sinR = Math.sin(t0.rotation)
            if (snapPointRef.current && uniform) {
                // One scale: the corner moves only on the diagonal the scale
                // below projects onto, so it snaps along that.
                const flip = allowFlipRef.current
                const ux = flip ? t0.scale.x * localDiagX : localDiagX
                const uy = flip ? t0.scale.y * localDiagY : localDiagY
                const diag = { x: ux * cosR - uy * sinR, y: ux * sinR + uy * cosR }
                const on = onLine(cornerWorldNow, oppositeWorld, diag)
                cornerWorldNow = snapPointRef.current(on.x, on.y, e.ctrlKey, { along: diag })
            } else if (snapPointRef.current) {
                // A free corner reaches any point, rotated or not.
                cornerWorldNow = snapPointRef.current(cornerWorldNow.x, cornerWorldNow.y, e.ctrlKey, { x: true, y: true })
            }
            const worldDiagX = cornerWorldNow.x - oppositeWorld.x
            const worldDiagY = cornerWorldNow.y - oppositeWorld.y
            const invX = worldDiagX * cosR + worldDiagY * sinR
            const invY = -worldDiagX * sinR + worldDiagY * cosR

            // Shift (or "uniform"): one scale, projected onto the diagonal. The
            // corner is recomputed from the clamped scale so translate stays
            // consistent.
            let sx: number, sy: number
            if (uniform) {
                if (allowFlipRef.current) {
                    // Project onto the START's scaled diagonal so a flipped piece
                    // keeps its signs; the unscaled one collapses a mirrored square.
                    const d0x = t0.scale.x * localDiagX
                    const d0y = t0.scale.y * localDiagY
                    const k = (invX * d0x + invY * d0y) / (d0x * d0x + d0y * d0y)
                    sx = dragScale(t0.scale.x * k, true)
                    sy = dragScale(t0.scale.y * k, true)
                } else {
                    const lenSq = localDiagX * localDiagX + localDiagY * localDiagY
                    const u = (invX * localDiagX + invY * localDiagY) / lenSq
                    const clamped = dragScale(u, false)
                    sx = clamped
                    sy = clamped
                }
            } else {
                sx = dragScale(invX / localDiagX, allowFlipRef.current)
                sy = dragScale(invY / localDiagY, allowFlipRef.current)
            }
            const scaledX = sx * localDiagX
            const scaledY = sy * localDiagY
            const clampedCornerX = oppositeWorld.x + (scaledX * cosR - scaledY * sinR)
            const clampedCornerY = oppositeWorld.y + (scaledX * sinR + scaledY * cosR)
            // The pivot is the local midpoint, so for any R and S:
            //   translate = (cornerWorld + oppositeWorld)/2 - pivot
            const tx = e.altKey ? t0.translate.x : (clampedCornerX + oppositeWorld.x) / 2 - t0.pivot.x
            const ty = e.altKey ? t0.translate.y : (clampedCornerY + oppositeWorld.y) / 2 - t0.pivot.y
            onChangeRef.current(prev => ({
                ...prev,
                pivot: t0.pivot,
                rotation: t0.rotation,
                scale: { x: sx, y: sy },
                translate: { x: tx, y: ty },
            }))
        } else if (drag.zone.kind === "rotate") {
            // The pivot stays fixed for the drag. Per-frame steps normalized to
            // (−π, π] unwrap atan2, which jumps +π → −π on a spin past
            // straight down.
            const t0 = drag.startTransformation
            const pivotWorld: Vec2 = {
                x: t0.pivot.x + t0.translate.x,
                y: t0.pivot.y + t0.translate.y,
            }
            const dxFromPivot = w.x - pivotWorld.x
            const dyFromPivot = w.y - pivotWorld.y
            // atan2(0, 0) is 0 in JS, but the angle is undefined.
            if (dxFromPivot * dxFromPivot + dyFromPivot * dyFromPivot < 1e-9) return
            const aN = Math.atan2(dyFromPivot, dxFromPivot)
            const aPrev = drag.prevRotateAngle ?? aN
            let step = aN - aPrev
            if (step > Math.PI) step -= 2 * Math.PI
            else if (step < -Math.PI) step += 2 * Math.PI
            drag.rotateDelta = (drag.rotateDelta ?? 0) + step
            drag.prevRotateAngle = aN
            const totalDelta = drag.rotateDelta
            // Shift snaps only the APPLIED value; the accumulator keeps the true
            // angle, so releasing Shift mid-drag doesn't jump.
            let rotation = t0.rotation + totalDelta
            if (e.shiftKey) {
                rotation = Math.round(rotation / ROTATE_SNAP_RAD) * ROTATE_SNAP_RAD
            }
            onChangeRef.current(prev => ({
                ...prev,
                rotation,
            }))
        } else if (drag.zone.kind === "pivot") {
            // The dot follows the cursor and the selection stays put
            // (applyTransformation is invariant under a pivot change with
            // translate += (R·S − I)·dPivot), so newPivot = oldPivot +
            // (R·S)⁻¹·d. At identity the pivot moves by the full d.
            const t0 = drag.startTransformation
            let dPivotScreenX = dx
            let dPivotScreenY = dy
            // The dot snaps where it lands: the start pivot's world point
            // (pivot + translate) plus the drag.
            if (snapPivotPointRef.current) {
                const p0x = t0.pivot.x + t0.translate.x, p0y = t0.pivot.y + t0.translate.y
                const snapped = snapPivotPointRef.current(p0x + dx, p0y + dy, e.ctrlKey, { x: true, y: true })
                dPivotScreenX = snapped.x - p0x
                dPivotScreenY = snapped.y - p0y
            }
            const cosR = Math.cos(t0.rotation)
            const sinR = Math.sin(t0.rotation)
            // Belt and braces: handle drags already floor |scale| at 0.01.
            const sxSafe = Math.abs(t0.scale.x) < 1e-6 ? Math.sign(t0.scale.x) * 1e-6 || 1e-6 : t0.scale.x
            const sySafe = Math.abs(t0.scale.y) < 1e-6 ? Math.sign(t0.scale.y) * 1e-6 || 1e-6 : t0.scale.y
            const dPivotWorldX = (dPivotScreenX * cosR + dPivotScreenY * sinR) / sxSafe
            const dPivotWorldY = (-dPivotScreenX * sinR + dPivotScreenY * cosR) / sySafe
            const newPivot = {
                x: t0.pivot.x + dPivotWorldX,
                y: t0.pivot.y + dPivotWorldY,
            }
            const newTranslate = {
                x: t0.translate.x + dPivotScreenX - dPivotWorldX,
                y: t0.translate.y + dPivotScreenY - dPivotWorldY,
            }
            onChangeRef.current(prev => ({
                ...prev,
                pivot: newPivot,
                translate: newTranslate,
            }))
        }
    }, [])

    const handlePointerUp = React.useCallback((_e: PointerEvent) => {
        const drag = dragRef.current
        if (!drag) return
        dragRef.current = null
        setHeldEdges(null)
        onSnapEndRef.current?.()
        magerie.findElementByTestId(captureIdRef.current)?.releasePointerCapture?.()
        // A click without a drag is not an undo step.
        const after = transformationRef.current
        if (after && !transformationsEqual(drag.startTransformation, after)) {
            onGestureCommitRef.current?.(drag.startTransformation)
        }
    }, [])

    // The pivot dot takes a drag, but a tap passes through to what is under
    // it (#1017): a click or double-click at a box's centre reaches the
    // member there, as in Figma. Non-modal only: under a modal box the
    // board-wide layer is what is under it.
    const handlePivotUp = React.useCallback((e: PointerEvent) => {
        const drag = dragRef.current
        const tap = !!drag?.downScreen && Math.hypot(e.x - drag.downScreen.x, e.y - drag.downScreen.y) <= TAP_SLOP_PX
            && transformationsEqual(drag.startTransformation, transformationRef.current)
        handlePointerUp(e)
        if (tap) e.passThrough()
    }, [handlePointerUp])

    const handleLostCapture = React.useCallback(() => {
        // The OS took capture mid-drag (alt-tab, modal): commit the last live
        // transformation, like every other gesture. Dropping the drag left a
        // Frame member stuck at its preview.
        const drag = dragRef.current
        dragRef.current = null
        setHeldEdges(null)
        onSnapEndRef.current?.()
        const after = transformationRef.current
        if (drag && after && !transformationsEqual(drag.startTransformation, after)) {
            onGestureCommitRef.current?.(drag.startTransformation)
        }
    }, [])

    if (!active) return null

    const scale = worldScale || 1
    const handleHalfWorld = (HANDLE_SIZE_PX / 2) / scale
    const pivotHalfWorld = (PIVOT_SIZE_PX / 2) / scale
    const rotateHalfWorld = (ROTATE_HANDLE_SIZE_PX / 2) / scale
    const rotateOffsetWorld = ROTATE_HANDLE_OFFSET_PX / scale
    const strokeWorld = STROKE_WIDTH_PX / scale
    const handleBorderWorld = HANDLE_BORDER_WIDTH_PX / scale

    const localCorners: Vec2[] = [
        { x: localRect.minX, y: localRect.minY }, // TL
        { x: localRect.maxX, y: localRect.minY }, // TR
        { x: localRect.maxX, y: localRect.maxY }, // BR
        { x: localRect.minX, y: localRect.maxY }, // BL
    ]
    const tCorners = localCorners.map(p => applyTransformation(transformation, p))
    const tMidEdges = [
        midpoint(tCorners[0], tCorners[1]),  // top
        midpoint(tCorners[1], tCorners[2]),  // right
        midpoint(tCorners[2], tCorners[3]),  // bottom
        midpoint(tCorners[3], tCorners[0]),  // left
    ]
    const boxCentre = midpoint(tCorners[0], tCorners[2])
    const boxMinSide = Math.min(Math.hypot(tCorners[1].x - tCorners[0].x, tCorners[1].y - tCorners[0].y), Math.hypot(tCorners[2].x - tCorners[1].x, tCorners[2].y - tCorners[1].y))
    // On the OUTWARD top-edge normal, so it stays attached under any
    // rotation / scale.
    const rotateHandlePos = computeRotateHandlePosition(
        tCorners[0], tCorners[1], tMidEdges[0], boxCentre, rotateOffsetWorld,
    )

    const bboxD = `M ${tCorners[0].x} ${tCorners[0].y}` +
        ` L ${tCorners[1].x} ${tCorners[1].y}` +
        ` L ${tCorners[2].x} ${tCorners[2].y}` +
        ` L ${tCorners[3].x} ${tCorners[3].y} Z`
    const rotateStemD = `M ${tMidEdges[0].x} ${tMidEdges[0].y}` +
        ` L ${rotateHandlePos.x} ${rotateHandlePos.y}`

    const handleFill = "#ffffff"
    const handleBorder = colors.accent
    const pivotFill = colors.accent
    const showCorners = handleMode !== "rotate-only"
    const showEdges = handleMode === "full"
    const edgeFits = heldEdges ?? edgesFit(tCorners, scale)
    edgesShownRef.current = edgeFits
    const showPivot = handleMode !== "rotate-only" && pivotHandle

    return (
        <>
            <View
                testID="lasso-transform-overlay"
                style={LAYER_STYLE}
                sharedTransform={sharedTransform}
            >
                <StrokePath
                    testID="lasso-transform-bbox"
                    d={bboxD}
                    color={colors.accent}
                    strokeWidthWorld={strokeWorld}
                />
                <StrokePath
                    testID="lasso-transform-rotate-stem"
                    d={rotateStemD}
                    color={colors.accent}
                    strokeWidthWorld={strokeWorld}
                />
                <PivotDot
                    testID="lasso-transform-handle-rotate"
                    cx={rotateHandlePos.x}
                    cy={rotateHandlePos.y}
                    halfSize={rotateHalfWorld}
                    fill={handleFill}
                    border={handleBorder}
                    borderWidth={handleBorderWorld}
                />
                {showCorners && tCorners.map((c, i) => (
                    <Handle
                        key={`corner-${i}`}
                        testID={`lasso-transform-handle-corner-${cornerName(i)}`}
                        cx={c.x}
                        cy={c.y}
                        halfSize={handleHalfWorld}
                        fill={handleFill}
                        border={handleBorder}
                        borderWidth={handleBorderWorld}
                    />
                ))}
                {showEdges && tMidEdges.map((m, i) => edgeFits[i] && (
                    <Handle
                        key={`edge-${i}`}
                        testID={`lasso-transform-handle-edge-${edgeName(i)}`}
                        cx={m.x}
                        cy={m.y}
                        halfSize={handleHalfWorld}
                        fill={handleFill}
                        border={handleBorder}
                        borderWidth={handleBorderWorld}
                    />
                ))}
                {showPivot && (
                    <PivotDot
                        testID="lasso-transform-pivot"
                        cx={transformation.pivot.x + transformation.translate.x}
                        cy={transformation.pivot.y + transformation.translate.y}
                        halfSize={pivotHalfWorld}
                        fill={pivotFill}
                        border="#ffffff"
                        borderWidth={handleBorderWorld}
                    />
                )}
            </View>
            {modal ? (
                <View
                    testID={INPUT_LAYER_TEST_ID}
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                        pointerEvents: "auto",
                    }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onLostPointerCapture={handleLostCapture}
                />
            ) : (
                // Non-modal: only the handles take input, so the board stays
                // live. Each target names its own zone: no hit-test on press.
                <View
                    testID="lasso-transform-hit-layer"
                    // LAYER_STYLE's "none" spans the board yet is click-through:
                    // it inherits to the children, and each handle re-enables
                    // with "auto".
                    style={LAYER_STYLE}
                    sharedTransform={sharedTransform}
                >
                    {[
                        ...(showCorners ? tCorners.map((c, i) => ({ id: `corner-${cornerName(i)}`, at: c, half: handleHalfWorld, zone: { kind: "corner" as const, index: i as 0 | 1 | 2 | 3 } })) : []),
                        ...(showEdges ? tMidEdges.flatMap((m, i) => edgeFits[i] ? [{ id: `edge-${edgeName(i)}`, at: m, half: handleHalfWorld, zone: { kind: "edge" as const, index: i as 0 | 1 | 2 | 3 } }] : []) : []),
                        { id: "rotate", at: rotateHandlePos, half: rotateHalfWorld, zone: { kind: "rotate" as const } },
                        ...(showPivot ? [{
                            id: "pivot",
                            at: { x: transformation.pivot.x + transformation.translate.x, y: transformation.pivot.y + transformation.translate.y },
                            half: pivotHalfWorld,
                            zone: { kind: "pivot" as const },
                        }] : []),
                    ].map(h => {
                        // The same slop the modal hit-test allows, outside the
                        // box: a corner or edge target sits out from the
                        // centre so it reaches into the box only as far as the
                        // drawn handle, and never past a quarter of the box's
                        // shorter side, so a press inside a small box drags
                        // the member under it (Figma).
                        const halfHit = h.half + HIT_SLOP_PX / scale
                        let at = h.at
                        if (h.zone.kind === "corner" || h.zone.kind === "edge") {
                            const dx = h.at.x - boxCentre.x, dy = h.at.y - boxCentre.y
                            const len = Math.hypot(dx, dy)
                            if (len > 0) {
                                const ux = dx / len, uy = dy / len
                                // The square's reach along u is halfHit * (|ux| + |uy|).
                                const out = halfHit * (Math.abs(ux) + Math.abs(uy)) - Math.min(h.half, boxMinSide / 4)
                                at = { x: h.at.x + ux * out, y: h.at.y + uy * out }
                            }
                        }
                        const testID = `lasso-transform-hit-${h.id}`
                        return (
                            <View
                                key={h.id}
                                testID={testID}
                                style={{
                                    position: "absolute",
                                    left: at.x - halfHit,
                                    top: at.y - halfHit,
                                    width: halfHit * 2,
                                    height: halfHit * 2,
                                    pointerEvents: "auto",
                                }}
                                onPointerDown={(e: PointerEvent) => beginHandleDrag(h.zone, at, e, testID)}
                                onPointerMove={handlePointerMove}
                                onPointerUp={h.zone.kind === "pivot" ? handlePivotUp : handlePointerUp}
                                onLostPointerCapture={handleLostCapture}
                            />
                        )
                    })}
                </View>
            )}
        </>
    )
})

/** Smallest scale magnitude a handle drag can reach. */
const MIN_DRAG_SCALE = 0.01

/** How far a press on the pivot dot may travel and still be a tap. */
const TAP_SLOP_PX = 3

/** A handle drag's scale on one axis. Without flip the raw value clamps to
 *  a positive floor; with flip its sign follows the pointer and only the
 *  magnitude is floored, so crossing the opposite edge mirrors the piece. */
function dragScale(raw: number, allowFlip: boolean): number {
    if (!allowFlip) return Math.max(MIN_DRAG_SCALE, raw)
    if (Math.abs(raw) >= MIN_DRAG_SCALE) return raw
    return raw < 0 ? -MIN_DRAG_SCALE : MIN_DRAG_SCALE
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
    return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 }
}

/** Exact compare: a no-op click reuses the same values. */
function transformationsEqual(a: Transformation, b: Transformation): boolean {
    return a.pivot.x === b.pivot.x && a.pivot.y === b.pivot.y
        && a.translate.x === b.translate.x && a.translate.y === b.translate.y
        && a.scale.x === b.scale.x && a.scale.y === b.scale.y
        && a.rotation === b.rotation
}

function cornerName(i: number): string {
    return ["tl", "tr", "br", "bl"][i] ?? String(i)
}

function edgeName(i: number): string {
    return ["top", "right", "bottom", "left"][i] ?? String(i)
}

/** `offset` world units out along the top edge's outward normal. */
function computeRotateHandlePosition(tl: Vec2, tr: Vec2, midTop: Vec2, centre: Vec2, offset: number): Vec2 {
    const edgeX = tr.x - tl.x
    const edgeY = tr.y - tl.y
    const len = Math.hypot(edgeX, edgeY)
    if (len < 1e-9) {
        // Zero-width bbox: straight up.
        return { x: midTop.x, y: midTop.y - offset }
    }
    // The edge turned -90° points up for an identity bbox; a mirrored piece
    // reverses the edge, so the normal is flipped away from the centre.
    let nx = edgeY / len
    let ny = -edgeX / len
    if (nx * (midTop.x - centre.x) + ny * (midTop.y - centre.y) < 0) {
        nx = -nx
        ny = -ny
    }
    return {
        x: midTop.x + nx * offset,
        y: midTop.y + ny * offset,
    }
}

/** TL/TR/BR/BL: the hit-tester's corner index. */
function localCornerForIndex(rect: OpsBbox, i: 0 | 1 | 2 | 3): Vec2 {
    switch (i) {
        case 0: return { x: rect.minX, y: rect.minY }  // TL
        case 1: return { x: rect.maxX, y: rect.minY }  // TR
        case 2: return { x: rect.maxX, y: rect.maxY }  // BR
        case 3: return { x: rect.minX, y: rect.maxY }  // BL
    }
}

/** top/right/bottom/left: the hit-tester's edge index; opposite =
 *  (i + 2) % 4. */
/** `p` moved onto the line through `origin` along `dir`. */
function onLine(p: Vec2, origin: Vec2, dir: Vec2): Vec2 {
    const len2 = dir.x * dir.x + dir.y * dir.y
    if (len2 < 1e-18) return p
    const t = ((p.x - origin.x) * dir.x + (p.y - origin.y) * dir.y) / len2
    return { x: origin.x + t * dir.x, y: origin.y + t * dir.y }
}

function localEdgeMidForIndex(rect: OpsBbox, i: 0 | 1 | 2 | 3): Vec2 {
    const cx = (rect.minX + rect.maxX) * 0.5
    const cy = (rect.minY + rect.maxY) * 0.5
    switch (i) {
        case 0: return { x: cx, y: rect.minY }  // top
        case 1: return { x: rect.maxX, y: cy }  // right
        case 2: return { x: cx, y: rect.maxY }  // bottom
        case 3: return { x: rect.minX, y: cy }  // left
    }
}
