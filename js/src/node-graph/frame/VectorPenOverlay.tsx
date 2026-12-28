// The Path tool's capture surface: fits freehand input to an editable cubic
// VectorPath on pointer-up (vector/fitAnchors) and draws the stroke in
// progress, with PenOverlay's capture machinery.
//
// COMMITTED paths live in `BoardVectorContent`, inside the world container, so
// a Frame's members stack with its node; an overlay is above every slot.

import React, { useCallback, useContext, useMemo, useRef, useState } from "react"
import { View, Path } from "../../components"
import type { PointerEvent } from "../../styles"
import type { SharedValue } from "../../animation"
import { generateGuid, paintToSolid } from "../../graph-model"
import type { VectorPath, VectorPathStyle } from "../../graph-model"
import { fitAnchors, vectorPathToSvgPath, shapeFromDrag, FULL_ELLIPSE_ARC, type Point, type ShapeMode } from "../../vector"
import { useFrameSnapApi } from "./useFrameSnap"
import { ShapeOptionsContext } from "./shapeOptionsContext"
import type { Box } from "../../frame-snap"
import type { PointSnapSession } from "./types"

export const DEFAULT_VECTOR_STROKE = "#f5f5f5"
export const DEFAULT_VECTOR_WIDTH = 2

/** Logical screen px between consecutive raw samples. */
const MIN_SAMPLE_DISTANCE_PX = 1.5
/** ~60 Hz cap on live re-renders. */
const LIVE_RENDER_INTERVAL_MS = 16

const INPUT_LAYER_TEST_ID = "vector-input-layer"

export type VectorDrawMode = "freehand" | ShapeMode

export interface VectorPenOverlayProps {
    active: boolean
    /** "freehand" (default) fits a bezier; "rect" / "ellipse" / "polygon" /
     *  "star" / "line" drag out a shape. Sides, points and depth come from
     *  ShapeOptionsContext. */
    drawMode?: VectorDrawMode
    /** The same native pan/zoom transform. */
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    onPathCommit: (path: VectorPath) => void
    /** Default: white stroke, no fill. */
    pathStyle?: VectorPathStyle
}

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


function polylineD(points: Point[]): string {
    if (points.length === 0) return ""
    if (points.length === 1) return `M ${points[0].x} ${points[0].y}`
    const parts: (string | number)[] = ["M", points[0].x, points[0].y, "L"]
    for (let i = 1; i < points.length; i++) parts.push(points[i].x, points[i].y)
    return parts.join(" ")
}





/** Re-renders on throttled samples. */
const PreviewLayer = React.memo(function PreviewLayer({
    d,
    color,
    width,
}: {
    d: string
    color: string
    width: number
}) {
    if (!d) return null
    return (
        <Path
            testID="vector-current-path"
            d={d}
            style={{
                ...PATH_STYLE,
                fill: "none",
                stroke: color,
                strokeWidth: width,
                strokeCap: "round",
                strokeJoin: "round",
            }}
        />
    )
})

/** Captures freehand and shape input and draws the stroke in progress. */
/** A drawn shape's box: its anchors bound a rectangle, ellipse or line. */
function anchorBox(anchors: readonly { x: number; y: number }[]): Box | null {
    if (anchors.length === 0) return null
    const xs = anchors.map(a => a.x)
    const ys = anchors.map(a => a.y)
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}

export const VectorPenOverlay = React.memo(function VectorPenOverlay({
    active,
    drawMode = "freehand",
    viewportX,
    viewportY,
    viewportScale,
    screenToWorld,
    onPathCommit,
    pathStyle,
}: VectorPenOverlayProps) {
    // Read by the stable pointer handlers.
    const pathStyleRef = useRef(pathStyle)
    pathStyleRef.current = pathStyle
    const onPathCommitRef = useRef(onPathCommit)
    onPathCommitRef.current = onPathCommit
    const drawModeRef = useRef(drawMode)
    drawModeRef.current = drawMode
    const shapeOptions = useContext(ShapeOptionsContext)
    const shapeOptionsRef = useRef(shapeOptions)
    shapeOptionsRef.current = shapeOptions

    // Samples mutate a ref; a version counter drives throttled previews.
    const currentPointsRef = useRef<Point[]>([])
    const activePointerIdRef = useRef<number | null>(null)
    const lastRenderTsRef = useRef(0)
    const [previewVersion, setPreviewVersion] = useState(0)

    // World space, with the live Shift flag. Null when idle.
    const shapeDragRef = useRef<{ start: Point; end: Point; shift: boolean; alt: boolean } | null>(null)
    // Draws snap inside the Frame under the press.
    const frameSnap = useFrameSnapApi()
    const snapRef = useRef<PointSnapSession | null>(null)
    const snapAt = useCallback((p: Point, ctrl: boolean, quiet = false): Point => snapRef.current ? snapRef.current.snap(p.x, p.y, ctrl, undefined, quiet) : p, [])

    const newPathStyle = useCallback((): VectorPathStyle => (
        pathStyleRef.current
            ? { ...pathStyleRef.current }
            : { fill: "none", stroke: DEFAULT_VECTOR_STROKE, strokeWidth: DEFAULT_VECTOR_WIDTH }
    ), [])

    const scheduleLiveRender = useCallback(() => {
        const now = Date.now()
        if (now - lastRenderTsRef.current < LIVE_RENDER_INTERVAL_MS) return
        lastRenderTsRef.current = now
        setPreviewVersion(v => v + 1)
    }, [])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (!active) return
        if (e.button !== 0) return
        if (activePointerIdRef.current !== null) return

        const raw = screenToWorld(e.containerX, e.containerY)
        const fid = frameSnap?.frameAt(raw.x, raw.y)
        snapRef.current = fid ? frameSnap!.beginPoint(fid) : null
        const world = snapAt(raw, e.ctrlKey, true)
        activePointerIdRef.current = e.pointerId
        lastRenderTsRef.current = 0
        if (drawModeRef.current === "freehand") {
            currentPointsRef.current = [{ x: world.x, y: world.y }]
            snapRef.current?.end()
            snapRef.current = null
        } else {
            shapeDragRef.current = { start: world, end: world, shift: !!e.shiftKey, alt: !!e.altKey }
        }
        setPreviewVersion(v => v + 1)

        magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.setPointerCapture?.()
        e.stopPropagation()
    }, [active, screenToWorld, frameSnap, snapAt])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (activePointerIdRef.current !== e.pointerId) return

        if (drawModeRef.current !== "freehand") {
            const drag = shapeDragRef.current
            if (!drag) return
            drag.end = snapAt(screenToWorld(e.containerX, e.containerY), e.ctrlKey)
            drag.shift = !!e.shiftKey
            drag.alt = !!e.altKey
            // The live W x H under the shape, as it will be committed.
            const shape = snapRef.current && shapeFromDrag(drawModeRef.current as ShapeMode, drag.start, drag.end, drag.shift, drag.alt, shapeOptionsRef.current)
            const box = shape && anchorBox(shape.anchors)
            if (box) snapRef.current?.settle(box, { label: true })
            scheduleLiveRender()
            e.stopPropagation()
            return
        }

        const points = currentPointsRef.current
        if (points.length === 0) return

        const world = screenToWorld(e.containerX, e.containerY)
        // Screen-px filter: fine detail at high zoom, no oversampling at low.
        const last = points[points.length - 1]
        const scale = viewportScale.value as number
        const dxWorld = world.x - last.x
        const dyWorld = world.y - last.y
        const distSqPx = (dxWorld * dxWorld + dyWorld * dyWorld) * scale * scale
        if (distSqPx < MIN_SAMPLE_DISTANCE_PX * MIN_SAMPLE_DISTANCE_PX) return

        points.push({ x: world.x, y: world.y })
        scheduleLiveRender()
        e.stopPropagation()
    }, [screenToWorld, viewportScale, scheduleLiveRender, snapAt])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        if (activePointerIdRef.current !== e.pointerId) return

        if (drawModeRef.current !== "freehand") {
            const drag = shapeDragRef.current
            shapeDragRef.current = null
            activePointerIdRef.current = null
            lastRenderTsRef.current = 0
            setPreviewVersion(v => v + 1)
            magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.releasePointerCapture?.()
            if (drag) {
                const mode = drawModeRef.current as ShapeMode
                const end = snapAt(screenToWorld(e.containerX, e.containerY), e.ctrlKey)
                snapRef.current?.end()
                snapRef.current = null
                // A click without a drag (< 3 px both ways) is skipped.
                if (Math.abs(end.x - drag.start.x) >= 3 || Math.abs(end.y - drag.start.y) >= 3) {
                    const shape = shapeFromDrag(mode, drag.start, end, !!e.shiftKey, !!e.altKey, shapeOptionsRef.current)
                    // An ellipse keeps its arc (Start, Sweep, Ratio), as in Figma.
                    const arc = mode === "ellipse" ? { arc: { ...FULL_ELLIPSE_ARC } } : {}
                    onPathCommitRef.current({ id: generateGuid(), anchors: shape.anchors, closed: shape.closed, style: newPathStyle(), ...arc })
                }
            }
            e.stopPropagation()
            return
        }

        const points = currentPointsRef.current
        currentPointsRef.current = []
        activePointerIdRef.current = null
        lastRenderTsRef.current = 0
        setPreviewVersion(v => v + 1)

        magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.releasePointerCapture?.()

        // A tap fits a single anchor, which renders nothing: skipped.
        const anchors = fitAnchors(points)
        if (anchors.length >= 2) {
            onPathCommitRef.current({ id: generateGuid(), anchors, closed: false, style: newPathStyle() })
        }
        e.stopPropagation()
    }, [screenToWorld, newPathStyle, snapAt])

    const previewStroke = newPathStyle()
    const shapeDrag = shapeDragRef.current
    let previewD = ""
    if (shapeDrag && drawMode !== "freehand") {
        const shape = shapeFromDrag(drawMode, shapeDrag.start, shapeDrag.end, shapeDrag.shift, shapeDrag.alt, shapeOptions)
        previewD = vectorPathToSvgPath({ id: "preview", anchors: shape.anchors, closed: shape.closed, style: newPathStyle() })
    } else {
        previewD = polylineD(currentPointsRef.current)
    }
    void previewVersion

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

    return (
        <>
            <View
                testID="vector-preview-layer"
                style={{
                    ...LAYER_STYLE,
                    // Identity transform + top-left origin, so sharedTransform's
                    // scale works from world (0, 0) like the world container.
                    transform: [{ translateX: 0 }],
                    transformOrigin: [0, 0],
                }}
                sharedTransform={sharedTransform}
            >
                <PreviewLayer
                    d={previewD}
                    color={paintToSolid(previewStroke.stroke) === "none" ? DEFAULT_VECTOR_STROKE : paintToSolid(previewStroke.stroke)}
                    width={previewStroke.strokeWidth}
                />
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
