// Excalidraw-style pen: renders committed strokes above nodes (below the
// toolbars) and captures input while the pen tool is active. Strokes are world
// space under a sharedTransform, so pan/zoom never re-renders.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Path } from "../components"
import type { PointerEvent } from "../styles"
import type { SharedValue } from "../animation"
import type { PenStroke } from "../graph-model"
import type { SelectModifiers } from "./types"
import { useColors } from "../theme"
import {
    DEFAULT_PEN_COLOR,
    DEFAULT_PEN_SIZE,
    generateStrokeId,
    strokeToPolylinePath,
} from "./penStrokes"
import { getStrokeBBox } from "./penStrokeGeometry"

export interface PenOverlayProps {
    /** True when pen tool is selected AND the design toolbar is visible. */
    active: boolean
    /** Pointer-select mode. When false the stroke layer is inert, so drawing,
     *  painting and nodes below are never hijacked by a stroke hit. */
    interactive: boolean
    strokes: PenStroke[]
    selectedStrokeIds: Set<string>
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    /** Convert pointer coordinates (container space) to world coordinates. */
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    onStrokeCommit: (stroke: PenStroke) => void
    /** Pointer-select mode only; carries modifiers (toggle) and the event (to
     *  start a drag). */
    onStrokePointerDown?: (strokeId: string, modifiers: SelectModifiers, e: PointerEvent) => void
    /** Per frame of a stroke drag: cumulative world delta, interim. */
    onStrokeDragMove?: (dx: number, dy: number) => void
    /** Final cumulative world delta; the caller records `moveStrokes`.
     *  `strokeId` (where the gesture began) lets a zero-delta release act as a
     *  click (reduce a multi-selection to it). */
    onStrokeDragEnd?: (strokeId: string, dx: number, dy: number) => void
    /** The OS stole capture (alt-tab, modal, blur) or a tool switch made
     *  strokes inert mid-drag: revert to the pre-drag state; nothing recorded. */
    onStrokeDragCancel?: () => void
    /** Default DEFAULT_PEN_COLOR. */
    strokeColor?: string
    /** Default DEFAULT_PEN_SIZE. */
    strokeSize?: number
}

const INPUT_LAYER_TEST_ID = "pen-input-layer"

/** Logical px between raw samples; closer ones are dropped before
 *  perfect-freehand, bounding the point count. */
const MIN_SAMPLE_DISTANCE_PX = 1.5

/** ~60Hz cap on live re-renders while drawing. */
const LIVE_RENDER_INTERVAL_MS = 16

// The layer is pointerEvents "none" and each stroke opts back in with "auto"
// in pointer-select mode, so empty space never absorbs a click meant for the
// board.
const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
}

const PATH_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
}

/** Screen-space click slack around a stroke's drawn shape. */
const STROKE_HIT_SLOP = 6

interface CommittedPath {
    id: string
    d: string
    color: string
    size: number
}

/**
 * Native stroke-shape hit-testing: clicks on the drawn line capture, others
 * fall through. `onPointerDown` is ref-backed upstream so the memo holds.
 */
interface StrokePathProps {
    id: string
    d: string
    color: string
    size: number
    interactive: boolean
    onPointerDown?: (e: PointerEvent) => void
    onPointerMove?: (e: PointerEvent) => void
    onPointerUp?: (e: PointerEvent) => void
    onLostPointerCapture?: (e: PointerEvent) => void
}

const STROKE_PATH_TEST_ID_PREFIX = "pen-stroke-"

/**
 * World-space padding of the selection box. Must exceed STROKE_HIT_SLOP so a
 * click in the margin lands on the box (drag-move) instead of an underlying
 * path sharing the hit region.
 */
const SELECTION_BBOX_PADDING = 10

const StrokePath = React.memo(function StrokePath({
    id,
    d,
    color,
    size,
    interactive,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onLostPointerCapture,
}: StrokePathProps) {
    return (
        <Path
            testID={STROKE_PATH_TEST_ID_PREFIX + id}
            d={d}
            style={{
                ...PATH_STYLE,
                fill: "none",
                stroke: color,
                strokeWidth: size,
                strokeCap: "round",
                strokeJoin: "round",
                pointerEvents: interactive ? "auto" : "none",
                hitSlop: interactive ? STROKE_HIT_SLOP : 0,
                cursor: interactive ? "move" : undefined,
            }}
            onPointerDown={interactive ? onPointerDown : undefined}
            onPointerMove={interactive ? onPointerMove : undefined}
            onPointerUp={interactive ? onPointerUp : undefined}
            onLostPointerCapture={interactive ? onLostPointerCapture : undefined}
        />
    )
})

/**
 * When `interactive`, each stroke is a pickable Path inside the "none" layer:
 * native hit-testing does the picking. Same smoothed polyline as the preview,
 * so commit doesn't snap, and the filled-polygon tessellator is bypassed (see
 * strokeToPolylinePath).
 */
const CommittedStrokesLayer = React.memo(function CommittedStrokesLayer({
    strokes,
    interactive,
    strokePointerHandlers,
}: {
    strokes: PenStroke[]
    interactive: boolean
    strokePointerHandlers: {
        down: (id: string, captureTestId: string, e: PointerEvent) => void
        move: (e: PointerEvent) => void
        up: (e: PointerEvent) => void
        lostCapture: (e: PointerEvent) => void
    }
}) {
    const paths: CommittedPath[] = useMemo(
        () =>
            strokes.map(s => ({
                id: s.id,
                d: strokeToPolylinePath(s),
                color: s.color,
                size: s.size,
            })),
        [strokes],
    )

    // One stable down handler per stroke so StrokePath's memo holds; move/up
    // are shared (one drag ref).
    const downHandlersRef = useRef(new Map<string, (e: PointerEvent) => void>())
    const downHandlers = downHandlersRef.current
    const liveIds = useMemo(() => new Set(paths.map(p => p.id)), [paths])
    for (const id of downHandlers.keys()) {
        if (!liveIds.has(id)) downHandlers.delete(id)
    }
    const getDownHandler = (id: string): ((e: PointerEvent) => void) => {
        let h = downHandlers.get(id)
        if (!h) {
            h = (e: PointerEvent) => strokePointerHandlers.down(id, STROKE_PATH_TEST_ID_PREFIX + id, e)
            downHandlers.set(id, h)
        }
        return h
    }

    return (
        <>
            {paths.map(p => (
                <StrokePath
                    key={p.id}
                    id={p.id}
                    d={p.d}
                    color={p.color}
                    size={p.size}
                    interactive={interactive}
                    onPointerDown={getDownHandler(p.id)}
                    onPointerMove={strokePointerHandlers.move}
                    onPointerUp={strokePointerHandlers.up}
                    onLostPointerCapture={strokePointerHandlers.lostCapture}
                />
            ))}
        </>
    )
})

/**
 * One dashed box per selected stroke (disjoint strokes each get one), panning
 * with the content. Once selected, the box is the drag target: rendered AFTER
 * CommittedStrokesLayer so it wins hit-testing over the stroke Path.
 */
const SelectionBBoxLayer = React.memo(function SelectionBBoxLayer({
    strokes,
    selectedStrokeIds,
    color,
    interactive,
    strokePointerHandlers,
}: {
    strokes: PenStroke[]
    selectedStrokeIds: Set<string>
    color: string
    interactive: boolean
    strokePointerHandlers: {
        down: (id: string, captureTestId: string, e: PointerEvent) => void
        move: (e: PointerEvent) => void
        up: (e: PointerEvent) => void
        lostCapture: (e: PointerEvent) => void
    }
}) {
    const rects = useMemo(() => {
        if (selectedStrokeIds.size === 0) return []
        return strokes
            .filter(s => selectedStrokeIds.has(s.id))
            .map(s => {
                const bb = getStrokeBBox(s)
                return {
                    id: s.id,
                    left: bb.minX - SELECTION_BBOX_PADDING,
                    top: bb.minY - SELECTION_BBOX_PADDING,
                    width: bb.maxX - bb.minX + SELECTION_BBOX_PADDING * 2,
                    height: bb.maxY - bb.minY + SELECTION_BBOX_PADDING * 2,
                }
            })
    }, [strokes, selectedStrokeIds])

    // Per-id stable onPointerDown so React.memo on the View stays effective.
    const downHandlersRef = useRef(new Map<string, (e: PointerEvent) => void>())
    const downHandlers = downHandlersRef.current
    const liveIds = useMemo(() => new Set(rects.map(r => r.id)), [rects])
    for (const id of downHandlers.keys()) {
        if (!liveIds.has(id)) downHandlers.delete(id)
    }
    const getDownHandler = (id: string): ((e: PointerEvent) => void) => {
        let h = downHandlers.get(id)
        if (!h) {
            h = (e: PointerEvent) => strokePointerHandlers.down(id, `pen-stroke-selection-${id}`, e)
            downHandlers.set(id, h)
        }
        return h
    }

    if (rects.length === 0) return null
    return (
        <>
            {rects.map(r => (
                <View
                    key={r.id}
                    testID={`pen-stroke-selection-${r.id}`}
                    style={{
                        position: "absolute",
                        left: r.left,
                        top: r.top,
                        width: r.width,
                        height: r.height,
                        borderWidth: 1,
                        borderColor: color,
                        borderStyle: "dashed",
                        pointerEvents: interactive ? "auto" : "none",
                        cursor: interactive ? "move" : undefined,
                    }}
                    onPointerDown={interactive ? getDownHandler(r.id) : undefined}
                    onPointerMove={interactive ? strokePointerHandlers.move : undefined}
                    onPointerUp={interactive ? strokePointerHandlers.up : undefined}
                    onLostPointerCapture={interactive ? strokePointerHandlers.lostCapture : undefined}
                />
            ))}
        </>
    )
})

/**
 * The in-progress stroke only, so CommittedStrokesLayer can memo. A stroked
 * polyline, not the freehand polygon: the native tessellator reprocesses the
 * whole path each frame and a long polygon reaches 400+ms/frame. The final
 * freehand shape replaces it once, on commit.
 */
const CurrentStrokeLayer = React.memo(function CurrentStrokeLayer({
    d,
    color,
    size,
}: {
    d: string
    color: string
    size: number
}) {
    if (!d) return null
    return (
        <Path
            testID="pen-current-stroke"
            d={d}
            style={{
                ...PATH_STYLE,
                fill: "none",
                stroke: color,
                strokeWidth: size,
                strokeCap: "round",
                strokeJoin: "round",
            }}
        />
    )
})

export const PenOverlay = React.memo(function PenOverlay({
    active,
    interactive,
    strokes,
    selectedStrokeIds,
    viewportX,
    viewportY,
    viewportScale,
    screenToWorld,
    onStrokeCommit,
    onStrokePointerDown,
    onStrokeDragMove,
    onStrokeDragEnd,
    onStrokeDragCancel,
    strokeColor = DEFAULT_PEN_COLOR,
    strokeSize = DEFAULT_PEN_SIZE,
}: PenOverlayProps) {
    const colors = useColors()
    // Mirror stroke color/size in refs so handlePointerDown (stable) reads
    // fresh values without re-binding on every picker change.
    const strokeColorRef = useRef(strokeColor)
    strokeColorRef.current = strokeColor
    const strokeSizeRef = useRef(strokeSize)
    strokeSizeRef.current = strokeSize
    // Callback refs — used by stroke-path handlers so we don't rebuild the
    // per-stroke handler map on every parent re-render.
    const onStrokePointerDownRef = useRef(onStrokePointerDown)
    onStrokePointerDownRef.current = onStrokePointerDown
    const onStrokeDragMoveRef = useRef(onStrokeDragMove)
    onStrokeDragMoveRef.current = onStrokeDragMove
    const onStrokeDragEndRef = useRef(onStrokeDragEnd)
    onStrokeDragEndRef.current = onStrokeDragEnd
    const onStrokeDragCancelRef = useRef(onStrokeDragCancel)
    onStrokeDragCancelRef.current = onStrokeDragCancel

    // A stroke DRAG (not pen drawing). pointerId pins it to one pointer;
    // captureTestId is released explicitly on up or capture leaks to the next
    // gesture; strokeId makes a zero-delta release a click. SCREEN coords
    // (e.x/e.y), not containerX/Y: the box moves with the stroke, shifting its
    // container origin under the cursor and zeroing the delta.
    const strokeDragRef = useRef<{ strokeId: string; screenX: number; screenY: number; pointerId: number; captureTestId: string } | null>(null)

    // Mutated without re-render; a version counter bumps on throttled ticks.
    const currentStrokeRef = useRef<PenStroke | null>(null)
    const activePointerIdRef = useRef<number | null>(null)
    const lastRenderTsRef = useRef(0)
    const [strokeVersion, setStrokeVersion] = useState(0)

    const scheduleLiveRender = useCallback(() => {
        const now = Date.now()
        if (now - lastRenderTsRef.current < LIVE_RENDER_INTERVAL_MS) return
        lastRenderTsRef.current = now
        setStrokeVersion(v => v + 1)
    }, [])

    // Shared by the stroke Path and the selection box; state in a ref, so
    // stable.
    const handleStrokeDown = useCallback((strokeId: string, captureTestId: string, e: PointerEvent) => {
        if (e.button !== 0) return
        const mods: SelectModifiers = {
            metaKey: !!e.metaKey,
            ctrlKey: !!e.ctrlKey,
            shiftKey: !!e.shiftKey,
            altKey: !!e.altKey,
        }
        onStrokePointerDownRef.current?.(strokeId, mods, e)

        // Shift/Cmd/Ctrl = toggle selection only, no drag
        if (mods.shiftKey || mods.metaKey || mods.ctrlKey) {
            e.stopPropagation()
            return
        }

        strokeDragRef.current = { strokeId, screenX: e.x, screenY: e.y, pointerId: e.pointerId, captureTestId }

        // On whichever element got the down (path or box).
        magerie.findElementByTestId(captureTestId)?.setPointerCapture?.()

        e.stopPropagation()
    }, [])

    const handleStrokeMove = useCallback((e: PointerEvent) => {
        const drag = strokeDragRef.current
        if (!drag || e.pointerId !== drag.pointerId) return
        // Screen delta / scale, as useDrag (see strokeDragRef).
        const scale = viewportScale.value as number
        const dx = (e.x - drag.screenX) / scale
        const dy = (e.y - drag.screenY) / scale
        onStrokeDragMoveRef.current?.(dx, dy)
        e.stopPropagation()
    }, [viewportScale])

    const handleStrokeUp = useCallback((e: PointerEvent) => {
        const drag = strokeDragRef.current
        if (!drag || e.pointerId !== drag.pointerId) return
        const scale = viewportScale.value as number
        const dx = (e.x - drag.screenX) / scale
        const dy = (e.y - drag.screenY) / scale
        magerie.findElementByTestId(drag.captureTestId)?.releasePointerCapture?.()
        const strokeId = drag.strokeId
        strokeDragRef.current = null
        onStrokeDragEndRef.current?.(strokeId, dx, dy)
        e.stopPropagation()
    }, [viewportScale])

    // Abort without committing: OS capture loss (alt-tab, modal) or a tool
    // switch mid-drag (P/V), after which no pointer event reaches the now-inert
    // handlers.
    const cancelStrokeDrag = useCallback(() => {
        const drag = strokeDragRef.current
        if (!drag) return
        magerie.findElementByTestId(drag.captureTestId)?.releasePointerCapture?.()
        strokeDragRef.current = null
        onStrokeDragCancelRef.current?.()
    }, [])

    const handleStrokeLostCapture = useCallback((_e: PointerEvent) => {
        cancelStrokeDrag()
    }, [cancelStrokeDrag])

    const strokePointerHandlers = useMemo(
        () => ({
            down: handleStrokeDown,
            move: handleStrokeMove,
            up: handleStrokeUp,
            lostCapture: handleStrokeLostCapture,
        }),
        [handleStrokeDown, handleStrokeMove, handleStrokeUp, handleStrokeLostCapture],
    )

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (!active) return
        if (e.button !== 0) return
        if (activePointerIdRef.current !== null) return

        const world = screenToWorld(e.containerX, e.containerY)
        currentStrokeRef.current = {
            id: generateStrokeId(),
            points: [{ x: world.x, y: world.y, pressure: e.pressure }],
            color: strokeColorRef.current,
            size: strokeSizeRef.current,
        }
        activePointerIdRef.current = e.pointerId
        lastRenderTsRef.current = 0
        setStrokeVersion(v => v + 1)

        // Capture the pointer on the input layer so moves keep flowing even
        // when the finger/cursor drifts outside the layer's bounds.
        ;(globalThis as { magerie?: { findElementByTestId?: (id: string) => { setPointerCapture?: () => void } | null } })
            .magerie?.findElementByTestId?.(INPUT_LAYER_TEST_ID)
            ?.setPointerCapture?.()

        e.stopPropagation()
    }, [active, screenToWorld])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        const stroke = currentStrokeRef.current
        if (!stroke) return
        if (activePointerIdRef.current !== e.pointerId) return

        const world = screenToWorld(e.containerX, e.containerY)

        // Distance filter in *screen* pixels (so at high zoom we still
        // capture fine detail, and at low zoom we don't oversample).
        const last = stroke.points[stroke.points.length - 1]
        const scale = viewportScale.value as number
        const dxWorld = world.x - last.x
        const dyWorld = world.y - last.y
        const distSqPx = (dxWorld * dxWorld + dyWorld * dyWorld) * scale * scale
        if (distSqPx < MIN_SAMPLE_DISTANCE_PX * MIN_SAMPLE_DISTANCE_PX) return

        stroke.points.push({ x: world.x, y: world.y, pressure: e.pressure })
        scheduleLiveRender()
        e.stopPropagation()
    }, [screenToWorld, viewportScale, scheduleLiveRender])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        const stroke = currentStrokeRef.current
        if (!stroke) return
        if (activePointerIdRef.current !== e.pointerId) return

        currentStrokeRef.current = null
        activePointerIdRef.current = null
        // Force a final render so the in-progress path clears.
        lastRenderTsRef.current = 0
        setStrokeVersion(v => v + 1)

        if (stroke.points.length >= 1) {
            onStrokeCommit(stroke)
        }

        e.stopPropagation()
    }, [onStrokeCommit])

    const currentStroke = currentStrokeRef.current
    const currentPathD = currentStroke ? strokeToPolylinePath(currentStroke) : ""
    const currentPathColor = currentStroke?.color ?? DEFAULT_PEN_COLOR
    const currentPathSize = currentStroke?.size ?? DEFAULT_PEN_SIZE
    // strokeVersion only forces this render.
    void strokeVersion

    const sharedTransform = useMemo(
        () => ({
            translateX: viewportX.id,
            translateY: viewportY.id,
            scale: viewportScale.id,
        }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )

    const inputLayerStyle = useMemo(
        () => ({
            position: "absolute" as const,
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            pointerEvents: (active ? "auto" : "none") as "auto" | "none",
            cursor: active ? ("crosshair" as const) : undefined,
        }),
        [active],
    )

    // Strokes are interactive only in pointer-select mode AND when the pen
    // input layer is NOT capturing (so drawing always wins over selection).
    const strokesInteractive = interactive && !active

    // A tool switch mid-drag unwires the handlers and the up would land
    // nowhere: abort. (OS capture loss: onLostPointerCapture.)
    useEffect(() => {
        if (!strokesInteractive && strokeDragRef.current) {
            cancelStrokeDrag()
        }
    }, [strokesInteractive, cancelStrokeDrag])

    return (
        <>
            <View
                testID="pen-strokes-layer"
                style={{
                    ...LAYER_STYLE,
                    // Identity transform, top-left origin: sharedTransform then scales
                    // from world (0, 0) like the world container; otherwise strokes drift
                    // from the cursor when zoomed.
                    transform: [{ translateX: 0 }],
                    transformOrigin: [0, 0],
                }}
                sharedTransform={sharedTransform}
            >
                <CommittedStrokesLayer
                    strokes={strokes}
                    interactive={strokesInteractive}
                    strokePointerHandlers={strokePointerHandlers}
                />
                <SelectionBBoxLayer
                    strokes={strokes}
                    selectedStrokeIds={selectedStrokeIds}
                    color={colors.accent}
                    interactive={strokesInteractive}
                    strokePointerHandlers={strokePointerHandlers}
                />
                <CurrentStrokeLayer d={currentPathD} color={currentPathColor} size={currentPathSize} />
            </View>
            <View
                testID={INPUT_LAYER_TEST_ID}
                style={inputLayerStyle}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
            />
        </>
    )
})
