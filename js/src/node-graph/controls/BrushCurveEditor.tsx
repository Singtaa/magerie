// X = raw pressure, Y = effective, both 0..1; the line is the monotone-cubic
// spline through the points (brush/curve.ts).
//
//   • Drag a handle to reshape. Endpoints keep their x; interior x stays
//     strictly between its neighbours so the curve stays a function.
//   • Click empty graph area to insert a handle (up to maxPoints).
//   • Tap an interior handle to delete it.
//
// Pointer handlers are stable (refs, empty deps) so native listeners aren't
// re-attached mid-drag; livePoints renders interim drags the parent skips.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Path, isPrimaryPress } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import type { PointerEvent, LayoutEvent } from "../../styles"
import { evalCurve } from "../../brush"
import type { CurvePoint } from "../../brush"
import type { ChangePhase } from "../../utils"

export interface BrushCurveEditorProps {
    label?: string
    /** In [0,1]^2. Undefined / <2 points = the identity diagonal. */
    value: CurvePoint[] | undefined
    onChange: (points: CurvePoint[], phase?: ChangePhase) => void
    onLayout?: (e: LayoutEvent) => void
    /** Including the two endpoints. */
    maxPoints?: number
    /** Points. Width fills the container. Default 150. */
    height?: number
    testID?: string
}

const HANDLE_R = 5
const HIT_R = 13
const CURVE_SAMPLES = 48
// A shared x would divide by zero in the spline secant.
const MIN_X_GAP = 0.004
// Screen px: under this, a press on an interior handle is a delete tap.
const TAP_MOVE_THRESHOLD = 4

const IDENTITY: CurvePoint[] = [{ x: 0, y: 0 }, { x: 1, y: 1 }]

function normalize(value: CurvePoint[] | undefined): CurvePoint[] {
    if (!value || value.length < 2) return IDENTITY.map(p => ({ ...p }))
    return [...value].sort((a, b) => a.x - b.x).map(p => ({ x: p.x, y: p.y }))
}

function samePoints(a: CurvePoint[], b: CurvePoint[]): boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
        if (Math.abs(a[i].x - b[i].x) > 1e-9 || Math.abs(a[i].y - b[i].y) > 1e-9) return false
    }
    return true
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

export function BrushCurveEditor({
    label,
    value,
    onChange,
    onLayout,
    maxPoints = 6,
    height = 150,
    testID = "brush-curve-editor",
}: BrushCurveEditorProps) {
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()

    const [livePoints, setLivePoints] = useState<CurvePoint[]>(() => normalize(value))
    const [plotSize, setPlotSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
    const [selected, setSelected] = useState(-1)

    // The authoritative live array; render mirrors it via setLivePoints.
    const pointsRef = useRef(livePoints)
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const plotRectRef = useRef<{ x: number; y: number; width: number; height: number }>({ x: 0, y: 0, width: 0, height: 0 })
    const dragIndexRef = useRef<number | null>(null)
    const maxPointsRef = useRef(maxPoints)
    maxPointsRef.current = maxPoints
    const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
    const dragMovedRef = useRef(false)
    const downInteriorRef = useRef(-1)

    // External commits sync in, never mid-drag: the prop lags interim
    // onChange and would snap the handle back.
    useEffect(() => {
        if (dragIndexRef.current !== null) return
        const norm = normalize(value)
        if (!samePoints(norm, pointsRef.current)) {
            pointsRef.current = norm
            setLivePoints(norm)
        }
    }, [value])

    const commit = useCallback((next: CurvePoint[], phase: ChangePhase) => {
        pointsRef.current = next
        setLivePoints(next)
        onChangeRef.current(next, phase)
    }, [])

    const handlePlotLayout = useCallback((e: LayoutEvent) => {
        if (Math.abs(e.width - plotSize.w) > 0.5 || Math.abs(e.height - plotSize.h) > 0.5) {
            setPlotSize({ w: e.width, h: e.height })
        }
    }, [plotSize.w, plotSize.h])

    const fractionFromEvent = (e: PointerEvent): { fx: number; fy: number } => {
        const r = plotRectRef.current
        const fx = r.width > 0 ? clamp01((e.x - r.x) / r.width) : 0
        // Y is inverted: top of the plot = output 1.
        const fy = r.height > 0 ? clamp01(1 - (e.y - r.y) / r.height) : 0
        return { fx, fy }
    }

    const hitTestHandle = (e: PointerEvent): number => {
        const r = plotRectRef.current
        if (r.width <= 0 || r.height <= 0) return -1
        let best = -1
        let bestDist = HIT_R * HIT_R
        const pts = pointsRef.current
        for (let i = 0; i < pts.length; i++) {
            const hx = r.x + pts[i].x * r.width
            const hy = r.y + (1 - pts[i].y) * r.height
            const dx = e.x - hx
            const dy = e.y - hy
            const d2 = dx * dx + dy * dy
            if (d2 <= bestDist) { bestDist = d2; best = i }
        }
        return best
    }

    const handlePointerDown = useCallback((e: PointerEvent) => {
        // Only the left button adds or drags a point.
        if (!isPrimaryPress(e)) return
        e.stopPropagation()
        if (e.currentTarget?.getScreenRect) {
            plotRectRef.current = e.currentTarget.getScreenRect()
        }
        if (plotRectRef.current.width <= 0) return
        dragStartRef.current = { x: e.x, y: e.y }
        dragMovedRef.current = false

        const hit = hitTestHandle(e)
        if (hit >= 0) {
            // A tap deletes it in endDrag; a drag moves it.
            downInteriorRef.current = (hit > 0 && hit < pointsRef.current.length - 1) ? hit : -1
            dragIndexRef.current = hit
            setSelected(hit)
            e.currentTarget?.setPointerCapture?.()
            return
        }

        downInteriorRef.current = -1
        if (pointsRef.current.length >= maxPointsRef.current) return
        const { fx, fy } = fractionFromEvent(e)
        const pts = pointsRef.current
        let insertAt = pts.length
        for (let i = 0; i < pts.length; i++) {
            if (pts[i].x > fx) { insertAt = i; break }
        }
        // Keep x strictly between the neighbors it lands among.
        const lo = insertAt > 0 ? pts[insertAt - 1].x + MIN_X_GAP : MIN_X_GAP
        const hi = insertAt < pts.length ? pts[insertAt].x - MIN_X_GAP : 1 - MIN_X_GAP
        if (lo > hi) return // no room between neighbors
        const nx = Math.max(lo, Math.min(hi, fx))
        const next = [...pts.slice(0, insertAt), { x: nx, y: fy }, ...pts.slice(insertAt)]
        dragIndexRef.current = insertAt
        setSelected(insertAt)
        e.currentTarget?.setPointerCapture?.()
        commit(next, "commit")
    }, [commit])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        const idx = dragIndexRef.current
        if (idx === null) return
        e.stopPropagation()
        const ds = dragStartRef.current
        if (Math.hypot(e.x - ds.x, e.y - ds.y) > TAP_MOVE_THRESHOLD) dragMovedRef.current = true
        const pts = pointsRef.current
        if (idx >= pts.length) return
        const { fx, fy } = fractionFromEvent(e)
        const isFirst = idx === 0
        const isLast = idx === pts.length - 1
        let nx: number
        if (isFirst) nx = 0
        else if (isLast) nx = 1
        else {
            const lo = pts[idx - 1].x + MIN_X_GAP
            const hi = pts[idx + 1].x - MIN_X_GAP
            nx = Math.max(lo, Math.min(hi, fx))
        }
        const next = pts.map((p, i) => i === idx ? { x: nx, y: fy } : p)
        commit(next, "live")
    }, [commit])

    const endDrag = useCallback(() => {
        if (dragIndexRef.current === null) return
        dragIndexRef.current = null
        const di = downInteriorRef.current
        downInteriorRef.current = -1
        if (di > 0 && di < pointsRef.current.length - 1 && !dragMovedRef.current) {
            const next = pointsRef.current.filter((_, i) => i !== di)
            setSelected(-1)
            commit(next, "commit")
            return
        }
        onChangeRef.current(pointsRef.current, "commit")
    }, [commit])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        if (dragIndexRef.current === null) return
        e.stopPropagation()
        endDrag()
    }, [endDrag])

    const curveD = useMemo(() => {
        const { w, h } = plotSize
        if (w <= 0 || h <= 0) return ""
        const sorted = [...livePoints].sort((a, b) => a.x - b.x)
        let d = ""
        for (let i = 0; i <= CURVE_SAMPLES; i++) {
            const t = i / CURVE_SAMPLES
            const yv = evalCurve(sorted, t)
            const px = t * w
            const py = (1 - yv) * h
            d += (i === 0 ? "M " : " L ") + px.toFixed(2) + " " + py.toFixed(2)
        }
        return d
    }, [livePoints, plotSize])

    const diagonalD = useMemo(() => {
        const { w, h } = plotSize
        if (w <= 0 || h <= 0) return ""
        return `M 0 ${h.toFixed(2)} L ${w.toFixed(2)} 0`
    }, [plotSize])

    return (
        <View
            testID={testID}
            style={{ marginBottom: 8 }}
            onLayout={onLayout}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {label !== undefined && (
                <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg, marginBottom: 4 }}>
                    {label}
                </Text>
            )}

            {/* Plot; children are pass-through */}
            <View
                testID={`${testID}-plot`}
                style={{
                    height,
                    borderRadius: 4,
                    borderWidth: ng.controlBorderWidth || 1,
                    borderColor: ng.controlBorderColor ?? colors.border,
                    backgroundColor: colors.background,
                    overflow: "hidden",
                    position: "relative",
                }}
                onLayout={handlePlotLayout}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={endDrag}
            >
                {/* Quarter grid */}
                {[0.25, 0.5, 0.75].map(f => (
                    <View key={`v-${f}`} style={{
                        position: "absolute", top: 0, bottom: 0,
                        left: `${f * 100}%` as `${number}%`, width: 1,
                        backgroundColor: colors.border, opacity: 0.4, pointerEvents: "none",
                    }} />
                ))}
                {[0.25, 0.5, 0.75].map(f => (
                    <View key={`h-${f}`} style={{
                        position: "absolute", left: 0, right: 0,
                        top: `${f * 100}%` as `${number}%`, height: 1,
                        backgroundColor: colors.border, opacity: 0.4, pointerEvents: "none",
                    }} />
                ))}

                {/* Identity diagonal */}
                {diagonalD !== "" && (
                    <Path d={diagonalD} style={{
                        position: "absolute", left: 0, top: 0,
                        stroke: colors.textSecondary, strokeWidth: 1, fill: "none",
                        strokeDasharray: [3, 3], opacity: 0.5, pointerEvents: "none",
                    }} />
                )}

                {/* Curve */}
                {curveD !== "" && (
                    <Path testID={`${testID}-curve`} d={curveD} style={{
                        position: "absolute", left: 0, top: 0,
                        stroke: colors.accent, strokeWidth: 2, fill: "none",
                        strokeCap: "round", strokeJoin: "round", pointerEvents: "none",
                    }} />
                )}

                {/* Percentage-positioned so they render before the first
                    measure */}
                {livePoints.map((p, i) => (
                    <View
                        key={`handle-${i}`}
                        testID={`${testID}-handle-${i}`}
                        style={{
                            position: "absolute",
                            left: `${p.x * 100}%` as `${number}%`,
                            top: `${(1 - p.y) * 100}%` as `${number}%`,
                            marginLeft: -HANDLE_R,
                            marginTop: -HANDLE_R,
                            width: HANDLE_R * 2,
                            height: HANDLE_R * 2,
                            borderRadius: HANDLE_R,
                            backgroundColor: i === selected ? colors.accent : colors.background,
                            borderWidth: 2,
                            borderColor: colors.accent,
                            pointerEvents: "none",
                        }}
                    />
                ))}
            </View>

            {/* Debug mirror for tests */}
            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                <Text testID={`${testID}-debug-points`}>
                    {livePoints.map(p => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(";")}
                </Text>
            </View>
        </View>
    )
}
