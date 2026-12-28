// An input layer over the board while the tool is active. A drag samples a
// world-space polyline with a live preview; release commits it via
// `onSelectionCommit`, and the parent's resolved selection comes back as ants.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, Path } from "../components"
import type { PointerEvent } from "../styles"
import type { SharedValue } from "../animation"
import { MarchingAnts } from "./MarchingAnts"
import type { Vec2, SelectionOp, SelectionOpType, LassoOverlayMode, AntsPolyline } from "./types"
import { opTypeFromModifiers, trimClosingDuplicates } from "./selectionState"

export interface LassoOverlayProps {
    active: boolean
    /** "rect" uses only the down and up corners. */
    mode?: LassoOverlayMode
    antsPolylines: ReadonlyArray<AntsPolyline>
    /** World units. During a V drag the ants follow the lifted pixels while
     *  the selection itself is unchanged until commit. */
    antsTranslate?: { x: number; y: number }
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    screenToWorld: (containerX: number, containerY: number) => { x: number; y: number }
    /** Only for a polygon with 3+ unique points. */
    onSelectionCommit: (op: SelectionOp) => void
}

/** Screen px between samples: caps the point count. */
const MIN_SAMPLE_DISTANCE_PX = 1.5
const LIVE_RENDER_INTERVAL_MS = 16
const MIN_COMMIT_POINTS = 3
/** Screen px. */
const PREVIEW_STROKE_WIDTH_PX = 1.5
const PREVIEW_COLOR = "#ffffff"
/** Under the white line, for light backdrops. */
const PREVIEW_UNDERLAY_COLOR = "#1a1a1a"

const INPUT_LAYER_TEST_ID = "lasso-input-layer"
const ANTS_TEST_ID = "lasso-ants"
const PREVIEW_TEST_ID = "lasso-preview"
const PREVIEW_UNDERLAY_TEST_ID = "lasso-preview-underlay"

// `transformOrigin: [0, 0]` matches NodeGraph's world container. The engine
// defaults the origin to the centre and applyTransform early-returns on an
// empty `transform`, hence the identity translate. Without it the
// sharedTransform scales around the layer centre and drifts during zoom.
const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

const PATH_BASE_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
}

function pointsToPathD(points: ReadonlyArray<Vec2>): string {
    if (points.length < 2) return ""
    let d = `M ${points[0].x} ${points[0].y}`
    for (let i = 1; i < points.length; ++i) {
        d += ` L ${points[i].x} ${points[i].y}`
    }
    return d
}

function rectCorners(a: Vec2, b: Vec2): Vec2[] {
    return [
        { x: a.x, y: a.y },
        { x: b.x, y: a.y },
        { x: b.x, y: b.y },
        { x: a.x, y: b.y },
    ]
}

/** Repeats the first corner so the preview draws the closing edge. */
function rectCornersClosed(a: Vec2, b: Vec2): Vec2[] {
    return [
        { x: a.x, y: a.y },
        { x: b.x, y: a.y },
        { x: b.x, y: b.y },
        { x: a.x, y: b.y },
        { x: a.x, y: a.y },
    ]
}

export const LassoOverlay = React.memo(function LassoOverlay({
    active,
    mode = "freeform",
    antsPolylines,
    antsTranslate,
    viewportX,
    viewportY,
    viewportScale,
    screenToWorld,
    onSelectionCommit,
}: LassoOverlayProps) {
    // A ref plus a throttled version counter keeps the handlers stable. Rect
    // holds 5 points (closed for the preview); commit drops the duplicate.
    const currentPointsRef = useRef<Vec2[] | null>(null)
    // Rect: the anchor corner; each move rebuilds currentPointsRef.
    const rectStartRef = useRef<Vec2 | null>(null)
    const activePointerIdRef = useRef<number | null>(null)
    const lastRenderTsRef = useRef(0)
    // Bumped to re-render after a ref-only change.
    const [, setStrokeVersion] = useState(0)

    // Locked at down (as Photoshop does): releasing a modifier mid-drag
    // doesn't change the op.
    const dragOpTypeRef = useRef<SelectionOpType>("replace")

    const modeRef = useRef(mode)
    modeRef.current = mode

    const onSelectionCommitRef = useRef(onSelectionCommit)
    onSelectionCommitRef.current = onSelectionCommit

    const scheduleLiveRender = useCallback(() => {
        const now = Date.now()
        if (now - lastRenderTsRef.current < LIVE_RENDER_INTERVAL_MS) return
        lastRenderTsRef.current = now
        setStrokeVersion(v => v + 1)
    }, [])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (!active) return
        if (e.button !== 0) return
        if (activePointerIdRef.current !== null) return

        dragOpTypeRef.current = opTypeFromModifiers(e)

        const world = screenToWorld(e.containerX, e.containerY)
        if (modeRef.current === "rect") {
            rectStartRef.current = { x: world.x, y: world.y }
            currentPointsRef.current = rectCornersClosed(world, world)
        } else {
            currentPointsRef.current = [{ x: world.x, y: world.y }]
        }
        activePointerIdRef.current = e.pointerId
        lastRenderTsRef.current = 0
        setStrokeVersion(v => v + 1)

        magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.setPointerCapture?.()
        e.stopPropagation()
    }, [active, screenToWorld])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (activePointerIdRef.current !== e.pointerId) return

        const world = screenToWorld(e.containerX, e.containerY)

        if (modeRef.current === "rect") {
            const start = rectStartRef.current
            if (!start) return
            currentPointsRef.current = rectCornersClosed(start, world)
            scheduleLiveRender()
        } else {
            const points = currentPointsRef.current
            if (!points) return
            const last = points[points.length - 1]
            const scale = (viewportScale.value as number) || 1
            const dxWorld = world.x - last.x
            const dyWorld = world.y - last.y
            const distSqPx = (dxWorld * dxWorld + dyWorld * dyWorld) * scale * scale
            if (distSqPx < MIN_SAMPLE_DISTANCE_PX * MIN_SAMPLE_DISTANCE_PX) return
            points.push({ x: world.x, y: world.y })
            scheduleLiveRender()
        }
        e.stopPropagation()
    }, [screenToWorld, viewportScale, scheduleLiveRender])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        if (activePointerIdRef.current !== e.pointerId) return

        const points = currentPointsRef.current
        const start = rectStartRef.current

        currentPointsRef.current = null
        rectStartRef.current = null
        activePointerIdRef.current = null
        lastRenderTsRef.current = 0
        setStrokeVersion(v => v + 1)

        const opType = dragOpTypeRef.current
        if (modeRef.current === "rect") {
            if (!start) return
            const world = screenToWorld(e.containerX, e.containerY)
            // A click or jitter: under 1 world unit on a side is no rect.
            const dx = world.x - start.x
            const dy = world.y - start.y
            if (Math.abs(dx) < 1 || Math.abs(dy) < 1) return
            onSelectionCommitRef.current({
                type: opType,
                polygon: rectCorners(start, world),
            })
        } else {
            if (points && points.length >= MIN_COMMIT_POINTS) {
                const polygon = trimClosingDuplicates(points)
                if (polygon.length >= MIN_COMMIT_POINTS) {
                    onSelectionCommitRef.current({ type: opType, polygon })
                }
            }
        }
        e.stopPropagation()
    }, [screenToWorld])

    const handleLostCapture = useCallback((_e: PointerEvent) => {
        // The OS took capture: discard the polygon.
        currentPointsRef.current = null
        rectStartRef.current = null
        activePointerIdRef.current = null
        lastRenderTsRef.current = 0
        setStrokeVersion(v => v + 1)
    }, [])

    // Tool switched mid-drag (B with the button held): abandon it.
    useEffect(() => {
        if (!active && currentPointsRef.current) {
            currentPointsRef.current = null
            rectStartRef.current = null
            activePointerIdRef.current = null
            magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.releasePointerCapture?.()
            setStrokeVersion(v => v + 1)
        }
    }, [active])

    const previewPoints = currentPointsRef.current
    const previewD = previewPoints ? pointsToPathD(previewPoints) : ""

    const sharedTransform = React.useMemo(
        () => ({
            translateX: viewportX.id,
            translateY: viewportY.id,
            scale: viewportScale.id,
        }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )

    // Read at render: the preview only renders during a drag, so it is fresh.
    const scale = (viewportScale.value as number) || 1
    const previewStrokeWidth = PREVIEW_STROKE_WIDTH_PX / scale

    const inputLayerStyle = React.useMemo(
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

    return (
        <>
            <View
                testID="lasso-overlay-layer"
                style={LAYER_STYLE}
                sharedTransform={sharedTransform}
            >
                {antsPolylines.length > 0 && (
                    <View
                        style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                            pointerEvents: "none",
                            transform: antsTranslate
                                ? [{ translateX: antsTranslate.x }, { translateY: antsTranslate.y }]
                                : undefined,
                            transformOrigin: [0, 0],
                        }}
                    >
                        <MarchingAnts
                            polylines={antsPolylines}
                            viewportScale={viewportScale}
                            testID={ANTS_TEST_ID}
                        />
                    </View>
                )}
                {previewD && (
                    <>
                        <Path
                            testID={PREVIEW_UNDERLAY_TEST_ID}
                            d={previewD}
                            style={{
                                ...PATH_BASE_STYLE,
                                fill: "none",
                                stroke: PREVIEW_UNDERLAY_COLOR,
                                strokeWidth: previewStrokeWidth * 2,
                                strokeCap: "round",
                                strokeJoin: "round",
                                pointerEvents: "none",
                            }}
                        />
                        <Path
                            testID={PREVIEW_TEST_ID}
                            d={previewD}
                            style={{
                                ...PATH_BASE_STYLE,
                                fill: "none",
                                stroke: PREVIEW_COLOR,
                                strokeWidth: previewStrokeWidth,
                                strokeCap: "round",
                                strokeJoin: "round",
                                pointerEvents: "none",
                            }}
                        />
                    </>
                )}
            </View>
            <View
                testID={INPUT_LAYER_TEST_ID}
                style={inputLayerStyle}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={handleLostCapture}
            />
        </>
    )
})
