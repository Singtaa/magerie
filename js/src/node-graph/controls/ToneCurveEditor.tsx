// Inline editor for the `toneCurve` param type (Photoshop-style Curves).
// Unlike CurvePointsEditor ({t, v} keyframes over a time window), this edits
// [[x, y]] points over the FIXED 0..1 tone square and draws the exact monotone
// spline the executor's LUT applies (shared sampler in
// nodes/filters/curves/toneCurve.ts).
//
// - Handles drag with pointer capture; x clamps between neighbours, y to 0..1.
// - Pressing empty canvas inserts a point and drags it in the same gesture;
//   right-click deletes one (2 points minimum: the spline needs a segment).
// - Drags commit interim; release commits final with the shared sanitize
//   (sort + dedupe); capture loss commits final so the history merge gesture
//   always closes.
//
// Zoom safety: the canvas screen rect is captured per gesture, placement uses
// rect FRACTIONS, and drags divide screen deltas by the derived board scale.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Path } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import type { PointerEvent, LayoutEvent } from "../../styles"
import { sanitizeTonePoints, createToneCurveSampler } from "../../nodes"
import type { ChangePhase } from "../../utils"
import type { BoxElement, PathElement } from "../../magerie"
import { createLiveCell, useLiveValue, type LiveCell } from "../../live"

export interface ToneCurveEditorProps {
    label: string
    hideLabel?: boolean
    value: number[][]
    onChange: (value: number[][], phase?: ChangePhase) => void
    onLayout?: (e: LayoutEvent) => void
    /** Base for testIDs: `<testID>-canvas`, `<testID>-point-<i>`. */
    testID?: string
}

const CANVAS_HEIGHT = 150
const PAD = 6
const HANDLE_SIZE = 12
const DOT_SIZE = 7
const EPS = 1e-4
const CURVE_SAMPLES = 64
const MAX_POINTS = 16

/** The curve through `pts` as a path: the SAME spline the LUT samples. */
function curvePathOf(pts: number[][], layoutW: number): string {
    const innerW = Math.max(1, layoutW - 2 * PAD)
    const innerH = CANVAS_HEIGHT - 2 * PAD
    const sample = createToneCurveSampler(pts)
    const seg: string[] = []
    for (let i = 0; i <= CURVE_SAMPLES; i++) {
        const t = i / CURVE_SAMPLES
        seg.push(`${i === 0 ? "M" : "L"} ${PAD + t * innerW} ${PAD + (1 - sample(t)) * innerH}`)
    }
    return seg.join(" ")
}

export function ToneCurveEditor({ label, hideLabel, value, onChange, onLayout, testID }: ToneCurveEditorProps) {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()

    const [layoutW, setLayoutW] = useState(0)
    const layoutWRef = useRef(0)
    // Gesture-local working copy: interim paramChange commits don't rebuild
    // React state mid-gesture. Live while a point is dragged: each move writes
    // the curve and the dragged handle natively and React renders nothing
    // until the drag ends (js/src/live/, #1321). A press on the canvas adds a
    // point, which renders once before the drag goes live.
    const dragCellRef = useRef<LiveCell<number[][] | null> | null>(null)
    if (dragCellRef.current === null) dragCellRef.current = createLiveCell<number[][] | null>(null)
    const dragCell = dragCellRef.current
    const curveRef = useRef<PathElement | null>(null)
    const handleRefs = useRef<Array<BoxElement | null>>([])
    // The dragged point's index, for the writer.
    const liveIndexRef = useRef(-1)
    const latestRef = useRef({ value, layoutW })
    latestRef.current = { value, layoutW }
    const writeDrag = useCallback((held: number[][] | null): boolean => {
        const curve = curveRef.current
        const { value: v, layoutW: w } = latestRef.current
        if (!curve || w <= 0) return false
        const points = held ?? v
        const p = points[liveIndexRef.current]
        const handle = handleRefs.current[liveIndexRef.current]
        // A point the elements do not have (a press that added one and was
        // dropped): React draws it.
        if (!p || !handle) return false
        curve.setPath(curvePathOf(points, w))
        const innerW = Math.max(1, w - 2 * PAD)
        const innerH = CANVAS_HEIGHT - 2 * PAD
        handle.setPositionValue(magerie.Edge.Left, PAD + p[0] * innerW - HANDLE_SIZE / 2)
        handle.setPositionValue(magerie.Edge.Top, PAD + (1 - p[1]) * innerH - HANDLE_SIZE / 2)
        return true
    }, [])
    const dragPoints = useLiveValue(dragCell.subscribe, dragCell.get, writeDrag)
    // An editor unmounted mid-drag ends the drag's live mode with it.
    useEffect(() => () => { dragCell.set(null); dragCell.setLive(false) }, [dragCell])
    const dragRef = useRef<{
        index: number
        points: number[][]
        x0: number
        y0: number
        px0: number
        py0: number
        scale: number
    } | null>(null)

    const innerW = Math.max(1, layoutW - 2 * PAD)
    const innerH = CANVAS_HEIGHT - 2 * PAD

    const X = (t: number) => PAD + t * innerW
    const Y = (v: number) => PAD + (1 - v) * innerH

    const pts = dragPoints ?? value

    const clampX = (points: number[][], index: number, t: number) => {
        const lo = index > 0 ? points[index - 1][0] + EPS : 0
        const hi = index + 1 < points.length ? points[index + 1][0] - EPS : 1
        return Math.max(lo, Math.min(hi, t))
    }
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

    const moveDrag = (e: PointerEvent, phase: ChangePhase) => {
        const d = dragRef.current
        if (!d) return
        const w = layoutWRef.current > 0 ? innerW : 1
        const dx = ((e.x - d.x0) / d.scale) / w
        const dy = -(((e.y - d.y0) / d.scale) / innerH)
        const next = d.points.map((p, i) =>
            i === d.index ? [clampX(d.points, d.index, d.px0 + dx), clamp01(d.py0 + dy)] : p)
        if (phase === "commit") {
            dragRef.current = null
            dragCell.set(null)
            dragCell.setLive(false)
            onChange(sanitizeTonePoints(next), "commit")
        } else {
            dragCell.set(next)
            onChange(next, "live")
        }
    }

    const endDragFromCaptureLoss = () => {
        const d = dragRef.current
        if (!d) return
        const last = (dragCell.get() ?? d.points)
        dragRef.current = null
        dragCell.set(null)
        dragCell.setLive(false)
        onChange(sanitizeTonePoints(last), "commit")
    }

    const curvePath = useMemo(() => layoutW <= 0 ? "" : curvePathOf(pts, layoutW), [pts, layoutW])

    const gridPath = useMemo(() => {
        if (layoutW <= 0) return ""
        const lines: string[] = []
        for (let i = 1; i < 4; i++) {
            const f = i / 4
            lines.push(`M ${X(f)} ${Y(0)} L ${X(f)} ${Y(1)}`)
            lines.push(`M ${X(0)} ${Y(f)} L ${X(1)} ${Y(f)}`)
        }
        return lines.join(" ")
        // eslint-disable-next-line react-hooks/exhaustive-deps -- X/Y derive from layoutW
    }, [layoutW])

    const diagonalPath = layoutW > 0 ? `M ${X(0)} ${Y(0)} L ${X(1)} ${Y(1)}` : ""

    return (
        <View style={{ marginBottom: 8 }} onLayout={onLayout}>
            {!hideLabel && (
                <View style={{ paddingTop: 6, paddingBottom: 2 }}>
                    <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>{label}</Text>
                </View>
            )}
            <View
                testID={testID ? `${testID}-canvas` : undefined}
                style={{
                    height: CANVAS_HEIGHT,
                    backgroundColor: colors.background,
                    borderRadius: 4,
                    borderWidth: ng.controlBorderWidth || undefined,
                    borderColor: ng.controlBorderWidth ? ng.controlBorderColor : undefined,
                }}
                onLayout={(e: LayoutEvent) => {
                    layoutWRef.current = e.width
                    setLayoutW(e.width)
                }}
                onPointerDown={(e: PointerEvent) => {
                    e.stopPropagation()
                    if (e.button === 2) return
                    if (value.length >= MAX_POINTS) return
                    // Insert a point at the pressed position and drag it in
                    // the same gesture. Placement via rect fractions.
                    const rect = e.currentTarget?.getScreenRect?.()
                    if (!rect || rect.width <= 0 || rect.height <= 0) return
                    const layoutWNow = layoutWRef.current || rect.width
                    const xLayout = ((e.x - rect.x) / rect.width) * layoutWNow
                    const yLayout = ((e.y - rect.y) / rect.height) * CANVAS_HEIGHT
                    const t = clamp01((xLayout - PAD) / innerW)
                    const v = clamp01(1 - (yLayout - PAD) / innerH)
                    const next = sanitizeTonePoints([...value, [t, v]])
                    const index = next.findIndex(q => Math.abs(q[0] - t) <= EPS)
                    const scale = rect.width / layoutWNow
                    dragRef.current = {
                        index: index < 0 ? next.length - 1 : index,
                        points: next,
                        x0: e.x, y0: e.y,
                        px0: t, py0: v,
                        scale,
                    }
                    e.currentTarget?.setPointerCapture?.()
                    liveIndexRef.current = dragRef.current.index
                    // The new point renders; then the drag is live.
                    dragCell.set(next)
                    dragCell.setLive(true)
                    onChange(next, "live")
                }}
                onPointerMove={(e: PointerEvent) => {
                    if (!dragRef.current) return
                    e.stopPropagation()
                    moveDrag(e, "live")
                }}
                onPointerUp={(e: PointerEvent) => {
                    if (!dragRef.current) return
                    e.stopPropagation()
                    moveDrag(e, "commit")
                }}
                onLostPointerCapture={endDragFromCaptureLoss}
            >
                {gridPath !== "" && (
                    <Path
                        d={gridPath}
                        style={{ stroke: colors.border, strokeWidth: 1, width: layoutW, height: CANVAS_HEIGHT, pointerEvents: "none" }}
                    />
                )}
                {diagonalPath !== "" && (
                    <Path
                        d={diagonalPath}
                        style={{ stroke: colors.border, strokeWidth: 1, width: layoutW, height: CANVAS_HEIGHT, pointerEvents: "none", opacity: 0.6, position: "absolute", left: 0, top: 0 }}
                    />
                )}
                {curvePath !== "" && (
                    <Path
                        nativeRef={curveRef}
                        testID={testID ? `${testID}-curve` : undefined}
                        d={curvePath}
                        style={{ stroke: colors.accent, strokeWidth: 1.5, width: layoutW, height: CANVAS_HEIGHT, pointerEvents: "none", position: "absolute", left: 0, top: 0 }}
                    />
                )}
                {layoutW > 0 && pts.map((p, i) => (
                    <View
                        key={`tcp-${i}`}
                        nativeRef={(el: BoxElement | null) => { handleRefs.current[i] = el }}
                        testID={testID ? `${testID}-point-${i}` : undefined}
                        style={{
                            position: "absolute",
                            left: X(p[0]) - HANDLE_SIZE / 2,
                            top: Y(p[1]) - HANDLE_SIZE / 2,
                            width: HANDLE_SIZE,
                            height: HANDLE_SIZE,
                            alignItems: "center",
                            justifyContent: "center",
                        }}
                        onPointerDown={(e: PointerEvent) => {
                            e.stopPropagation()
                            if (e.button === 2) {
                                if (value.length > 2) {
                                    onChange(sanitizeTonePoints(value.filter((_, j) => j !== i)), "commit")
                                }
                                return
                            }
                            const rect = e.currentTarget?.getScreenRect?.()
                            const scale = rect && rect.width > 0 ? rect.width / HANDLE_SIZE : 1
                            dragRef.current = {
                                index: i,
                                points: dragPoints ?? value,
                                x0: e.x, y0: e.y,
                                px0: p[0], py0: p[1],
                                scale,
                            }
                            liveIndexRef.current = i
                            dragCell.setLive(true)
                            e.currentTarget?.setPointerCapture?.()
                        }}
                        onPointerMove={(e: PointerEvent) => {
                            if (!dragRef.current) return
                            e.stopPropagation()
                            moveDrag(e, "live")
                        }}
                        onPointerUp={(e: PointerEvent) => {
                            if (!dragRef.current) return
                            e.stopPropagation()
                            moveDrag(e, "commit")
                        }}
                        onLostPointerCapture={endDragFromCaptureLoss}
                    >
                        <View style={{
                            width: DOT_SIZE,
                            height: DOT_SIZE,
                            borderRadius: DOT_SIZE / 2,
                            backgroundColor: colors.accent,
                            borderWidth: 1,
                            borderColor: colors.background,
                        }} />
                    </View>
                ))}
            </View>
        </View>
    )
}
