// Inline keyframe editor for the `curve` param: HOLD segments to both edges,
// a press on empty canvas inserts a point and drags it, right-click deletes
// (one point always stays). Release sorts and dedupes; one history entry.
//
// Zoom: gesture start captures the screen rect, placement uses rect
// FRACTIONS, drags divide screen deltas by rect.width / layout width.

import React, { useEffect, useRef, useState } from "react"
import { View, Text, Path } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import type { PointerEvent, LayoutEvent } from "../../styles"
import type { PlaybackStore } from "../../pipeline"
import type { ChangePhase } from "../../utils"

export interface CurvePoint {
    t: number
    v: number
}

export interface CurvePointsEditorProps {
    label: string
    hideLabel?: boolean
    value: CurvePoint[]
    /** Time window in seconds (X axis). */
    duration: number
    /** Value window (Y axis). */
    vMin: number
    vMax: number
    /** Draws the playhead, where THE RULE's writes land. */
    playbackStore?: PlaybackStore
    onChange: (value: CurvePoint[], phase?: ChangePhase) => void
    onLayout?: (e: LayoutEvent) => void
    /** Base for testIDs: `<testID>-canvas`, `<testID>-point-<i>`. */
    testID?: string
}

/** Explicit so calculateNodeMinSize can add it exactly. */
export const CURVE_EDITOR_CANVAS_HEIGHT = 80
const CANVAS_HEIGHT = CURVE_EDITOR_CANVAS_HEIGHT
const PAD_Y = 4
const HANDLE_SIZE = 12
const DOT_SIZE = 7
const EPS = 1e-6

/** Last write wins on duplicate t. */
function sanitize(pts: CurvePoint[]): CurvePoint[] {
    const sorted = [...pts].sort((a, b) => a.t - b.t)
    const out: CurvePoint[] = []
    for (const p of sorted) {
        if (out.length > 0 && Math.abs(out[out.length - 1].t - p.t) <= EPS) out[out.length - 1] = p
        else out.push(p)
    }
    return out
}

export function CurvePointsEditor({
    label,
    hideLabel,
    value,
    duration,
    vMin,
    vMax,
    playbackStore,
    onChange,
    onLayout,
    testID,
}: CurvePointsEditorProps) {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()

    const [layoutW, setLayoutW] = useState(0)
    const layoutWRef = useRef(0)
    // Interim commits never reach the `value` prop, so mid-gesture the editor
    // renders its own working copy (the sliders' dragValue).
    const [dragPoints, setDragPoints] = useState<CurvePoint[] | null>(null)
    const [playheadT, setPlayheadT] = useState<number | null>(
        () => playbackStore ? playbackStore.getSnapshot().currentTime : null,
    )
    useEffect(() => {
        if (!playbackStore) return
        setPlayheadT(playbackStore.getSnapshot().currentTime)
        return playbackStore.subscribe(() => {
            const t = playbackStore.getSnapshot().currentTime
            setPlayheadT(prev => (prev === t ? prev : t))
        })
    }, [playbackStore])
    // `points` is the WORKING COPY: deriving from `value` races the interim
    // re-render, and an early pointer-up after an insert would finalize the
    // stale array and clobber a neighbor.
    const dragRef = useRef<{
        index: number
        points: CurvePoint[]
        t0: number
        v0: number
        x0: number
        y0: number
        scale: number
        /** What a capture loss commits as final. */
        streamed: CurvePoint[] | null
    } | null>(null)

    const timeWindow = Math.max(0.001, duration)
    const span = vMax - vMin
    const vSpan = Math.abs(span) > 1e-12 ? span : 1
    const innerH = CANVAS_HEIGHT - 2 * PAD_Y

    const X = (t: number) => (t / timeWindow) * layoutW
    const Y = (v: number) => PAD_Y + (1 - (v - vMin) / vSpan) * innerH

    const clampT = (pts: CurvePoint[], index: number, t: number) => {
        const lo = index > 0 ? pts[index - 1].t + EPS : 0
        const hi = index + 1 < pts.length ? pts[index + 1].t - EPS : timeWindow
        return Math.max(lo, Math.min(hi, t))
    }
    const clampV = (v: number) =>
        Math.max(Math.min(vMin, vMax), Math.min(Math.max(vMin, vMax), v))

    const dragTV = (e: PointerEvent) => {
        const d = dragRef.current!
        const w = layoutWRef.current || 1
        const dt = (((e.x - d.x0) / d.scale) / w) * timeWindow
        const dv = -(((e.y - d.y0) / d.scale) / innerH) * vSpan
        return { t: d.t0 + dt, v: clampV(d.v0 + dv) }
    }

    const beginDrag = (e: PointerEvent, index: number, p: CurvePoint) => {
        const rect = e.currentTarget?.getScreenRect?.()
        // 1 when rects are unavailable (tests).
        const scale = rect && rect.width > 0 ? rect.width / HANDLE_SIZE : 1
        dragRef.current = { index, points: dragPoints ?? value, t0: p.t, v0: p.v, x0: e.x, y0: e.y, scale, streamed: null }
        e.currentTarget?.setPointerCapture?.()
    }

    const moveDrag = (e: PointerEvent, phase: ChangePhase) => {
        const d = dragRef.current
        if (!d) return
        const { t, v } = dragTV(e)
        const next = d.points.map((p, i) => (i === d.index ? { t: clampT(d.points, d.index, t), v } : p))
        if (phase === "commit") {
            dragRef.current = null
            setDragPoints(null)
            onChange(sanitize(next), "commit")
        } else {
            d.streamed = next
            setDragPoints(next)
            onChange(next, "live")
        }
    }

    // No pointer-up will come (alt-tab, modal): close the interim stream.
    const endDragOnCaptureLoss = () => {
        const d = dragRef.current
        if (!d) return
        dragRef.current = null
        setDragPoints(null)
        if (d.streamed) onChange(sanitize(d.streamed), "commit")
    }

    const pts = dragPoints ?? value
    const path = layoutW > 0 && pts.length > 0
        ? [`M 0 ${Y(pts[0].v)}`,
            ...pts.map(p => `L ${X(p.t)} ${Y(p.v)}`),
            `L ${layoutW} ${Y(pts[pts.length - 1].v)}`].join(" ")
        : ""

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
                    const rect = e.currentTarget?.getScreenRect?.()
                    if (!rect || rect.width <= 0 || rect.height <= 0) return
                    const fx = Math.max(0, Math.min(1, (e.x - rect.x) / rect.width))
                    const yLayout = ((e.y - rect.y) / rect.height) * CANVAS_HEIGHT
                    const fy = Math.max(0, Math.min(1, (yLayout - PAD_Y) / innerH))
                    const p = { t: fx * timeWindow, v: vMin + (1 - fy) * vSpan }
                    const next = sanitize([...value, p])
                    const index = next.findIndex(q => Math.abs(q.t - p.t) <= EPS)
                    const scale = rect.width / (layoutWRef.current || rect.width)
                    dragRef.current = { index: index < 0 ? next.length - 1 : index, points: next, t0: p.t, v0: p.v, x0: e.x, y0: e.y, scale, streamed: next }
                    e.currentTarget?.setPointerCapture?.()
                    setDragPoints(next)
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
                onLostPointerCapture={endDragOnCaptureLoss}
            >
                {path !== "" && (
                    <Path
                        d={path}
                        style={{
                            stroke: colors.accent,
                            strokeWidth: 1.5,
                            width: layoutW,
                            height: CANVAS_HEIGHT,
                            pointerEvents: "none",
                        }}
                    />
                )}
                {/* Warning-yellow: accent would merge with the polyline. */}
                {layoutW > 0 && playheadT !== null && playheadT >= 0 && playheadT <= timeWindow && (
                    <View
                        testID={testID ? `${testID}-playhead` : undefined}
                        style={{
                            position: "absolute",
                            left: X(playheadT),
                            top: 0,
                            width: 1,
                            height: CANVAS_HEIGHT,
                            backgroundColor: colors.warning,
                            pointerEvents: "none",
                        }}
                    />
                )}
                {layoutW > 0 && pts.map((p, i) => (
                    <View
                        key={`cp-${i}`}
                        testID={testID ? `${testID}-point-${i}` : undefined}
                        style={{
                            position: "absolute",
                            left: X(p.t) - HANDLE_SIZE / 2,
                            top: Y(p.v) - HANDLE_SIZE / 2,
                            width: HANDLE_SIZE,
                            height: HANDLE_SIZE,
                            alignItems: "center",
                            justifyContent: "center",
                        }}
                        onPointerDown={(e: PointerEvent) => {
                            e.stopPropagation()
                            if (e.button === 2) {
                                // An empty curve samples the fallback and
                                // reads as a broken node.
                                if (value.length > 1) {
                                    onChange(value.filter((_, j) => j !== i), "commit")
                                }
                                return
                            }
                            beginDrag(e, i, p)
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
                        onLostPointerCapture={endDragOnCaptureLoss}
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
