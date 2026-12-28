// A node's INPUT luma histogram above its params, with optional black / gamma
// / white handles (Photoshop Levels).
//
// The engine computes 256 bins on the GPU after each run (1 KB, landing a
// frame or so later, #1308) and publishes instance state "histogram". A node
// fed a video runs no executor on the board: its preview probes the input
// (store.getFedInput, #1060) and the store computes the bins from that. The
// strip re-reads whenever either lands (useInputHistogramVersion), and shows
// the last bins until then. Nothing published (no GPU / CPU-handle input) =
// an empty well.
//
// Handles (capabilities.histogramHandles): black/white are 0..1; gamma sits at
// the input that maps to 0.5 output (rel = 0.5^gamma; drag left brightens, as
// in Photoshop). Drags go through the param onChange (interim, then final), so
// curve-driven params keep playhead writes; a non-curve-wired handle is
// read-only. Ratio math on a rect captured at pointer-down, so zoom can't skew
// values.

import React, { useMemo, useRef, useState } from "react"
import { View, Path } from "../../components"
import { useColors } from "../../theme"
import { useFedInput, useInputHistogramVersion, type PlaybackStore } from "../../pipeline"
import { PathBuilder } from "../../utils"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"

export const HISTOGRAM_STRIP_HEIGHT = 56
const HANDLE_LANE_HEIGHT = 14
const PLOT_INSET = 2
const HANDLE_HALF_W = 5
// Fraction of the strip width.
const PICKUP_THRESHOLD = 0.08

export type HistogramHandleRole = "black" | "gamma" | "white"

export interface HistogramHandleBinding {
    value: number
    /** Non-curve wired: upstream drives the param; drags are ignored. */
    disabled?: boolean
}

export interface HistogramStripProps {
    nodeId: string
    playbackStore?: PlaybackStore
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    /** Layout px (node width minus body padding). */
    width: number
    handles?: Partial<Record<HistogramHandleRole, HistogramHandleBinding>>
    onHandleChange?: (role: HistogramHandleRole, value: number, phase: ChangePhase) => void
}

/** 0..1 between the black and white handles: the input that maps to 0.5
 *  output, t^(1/gamma) = 0.5. */
export function gammaToHandleFraction(gamma: number): number {
    return Math.pow(0.5, Math.max(0.1, Math.min(10, gamma)))
}

/** Clamped to the levels range; floored below 0.5^10 so the full gamma
 *  range stays reachable and round-trips. */
export function handleFractionToGamma(frac: number): number {
    const f = Math.max(0.0005, Math.min(0.9985, frac))
    return Math.max(0.1, Math.min(10, Math.log(f) / Math.log(0.5)))
}

const snap01 = (v: number): number => Math.round(v * 100) / 100

export function HistogramStrip({ nodeId, playbackStore, getNodeInstanceState, width, handles, onHandleChange }: HistogramStripProps) {
    const colors = useColors()
    // Changes whenever the node's bins land: the refresh key below.
    const histogramVersion = useInputHistogramVersion(playbackStore, nodeId)
    const fedInput = useFedInput(playbackStore, nodeId)

    const bins = useMemo(() => {
        void histogramVersion
        const b = fedInput ? playbackStore?.getFedHistogram(nodeId) : getNodeInstanceState?.<number[]>(nodeId, "histogram")
        return Array.isArray(b) && b.length === 256 ? b : null
    }, [nodeId, getNodeInstanceState, histogramVersion, fedInput, playbackStore])

    const hasHandles = !!handles && !!onHandleChange
    const plotHeight = HISTOGRAM_STRIP_HEIGHT - (hasHandles ? HANDLE_LANE_HEIGHT : 0)

    // The handle tracks the pointer even when the interim write round-trips a
    // frame late (as NodeSliderRow's dragValue).
    const [, setDragTick] = useState(0)
    const dragRef = useRef<{ role: HistogramHandleRole; value: number } | null>(null)
    const laneRectRef = useRef<{ x: number; width: number }>({ x: 0, width: 0 })

    const valueOf = (role: HistogramHandleRole): number => {
        if (dragRef.current?.role === role) return dragRef.current.value
        return handles?.[role]?.value ?? (role === "black" ? 0 : 1)
    }
    const black = valueOf("black")
    const white = valueOf("white")
    const gamma = valueOf("gamma")

    const fracOf = (role: HistogramHandleRole): number => {
        if (role === "black") return black
        if (role === "white") return white
        return black + (white - black) * gammaToHandleFraction(gamma)
    }

    const plotPath = useMemo(() => {
        if (!bins) return null
        let max = 0
        for (let i = 0; i < 256; i++) if (bins[i] > max) max = bins[i]
        if (max <= 0) return null
        const w = Math.max(1, width)
        const h = plotHeight - PLOT_INSET * 2
        const pb = new PathBuilder()
        pb.moveTo(0, PLOT_INSET + h)
        for (let i = 0; i < 256; i++) {
            const x = (i / 255) * w
            // sqrt: linear scaling hides everything next to a dominant bin (a
            // flat background); the black/white handles need sparse detail.
            const y = PLOT_INSET + h - Math.sqrt(bins[i] / max) * h
            pb.lineTo(x, y)
        }
        pb.lineTo(w, PLOT_INSET + h)
        pb.close()
        return pb.build()
    }, [bins, width, plotHeight])

    const applyDrag = (role: HistogramHandleRole, frac: number, phase: ChangePhase) => {
        let next: number
        if (role === "black") {
            next = snap01(Math.max(0, Math.min(valueOf("white") - 0.01, frac)))
        } else if (role === "white") {
            next = snap01(Math.max(valueOf("black") + 0.01, Math.min(1, frac)))
        } else {
            const b = valueOf("black")
            const w = valueOf("white")
            const rel = w - b > 1e-6 ? (frac - b) / (w - b) : 0.5
            next = snap01(handleFractionToGamma(rel))
        }
        dragRef.current = { role, value: next }
        setDragTick(t => t + 1)
        onHandleChange?.(role, next, phase)
    }

    const fracFromScreenX = (screenX: number): number => {
        const rect = laneRectRef.current
        if (rect.width <= 0) return 0
        return Math.max(0, Math.min(1, (screenX - rect.x) / rect.width))
    }

    const handleLaneDown = (e: PointerEvent) => {
        e.stopPropagation()
        if (!hasHandles) return
        if (e.currentTarget?.getScreenRect) {
            const rect = e.currentTarget.getScreenRect()
            laneRectRef.current = { x: rect.x, width: rect.width }
        }
        const frac = fracFromScreenX(e.x)
        let best: HistogramHandleRole | null = null
        let bestDist = PICKUP_THRESHOLD
        for (const role of ["black", "gamma", "white"] as const) {
            const binding = handles?.[role]
            if (!binding || binding.disabled) continue
            const d = Math.abs(frac - fracOf(role))
            if (d <= bestDist) { best = role; bestDist = d }
        }
        if (!best) return
        applyDrag(best, frac, "live")
        e.currentTarget?.setPointerCapture?.()
    }

    const handleLaneMove = (e: PointerEvent) => {
        if (!dragRef.current) return
        e.stopPropagation()
        applyDrag(dragRef.current.role, fracFromScreenX(e.x), "live")
    }

    const endDrag = () => {
        const drag = dragRef.current
        if (!drag) return
        dragRef.current = null
        setDragTick(t => t + 1)
        // A FINAL commit closes the interim stream (capture loss included): a
        // dangling merge gesture corrupts the next history entry.
        onHandleChange?.(drag.role, drag.value, "commit")
    }

    const handleLaneUp = (e: PointerEvent) => {
        if (!dragRef.current) return
        e.stopPropagation()
        endDrag()
    }

    const handleGlyph = (role: HistogramHandleRole, fill: string): React.ReactNode => {
        const binding = handles?.[role]
        if (!binding) return null
        const cx = fracOf(role) * Math.max(1, width)
        const p = new PathBuilder()
            .moveTo(cx, 2)
            .lineTo(cx + HANDLE_HALF_W, HANDLE_LANE_HEIGHT - 2)
            .lineTo(cx - HANDLE_HALF_W, HANDLE_LANE_HEIGHT - 2)
            .close()
            .build()
        return (
            <Path
                testID={`histogram-handle-${role}-${nodeId}`}
                d={p}
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    fill,
                    stroke: colors.border,
                    strokeWidth: 1,
                    opacity: binding.disabled ? 0.4 : 1,
                }}
            />
        )
    }

    return (
        <View
            testID={`histogram-strip-${nodeId}`}
            style={{ height: HISTOGRAM_STRIP_HEIGHT, marginBottom: 6 }}
        >
            <View
                style={{
                    height: plotHeight,
                    borderRadius: 4,
                    backgroundColor: colors.backgroundTertiary,
                    overflow: "hidden",
                }}
            >
                {plotPath && (
                    <Path
                        testID={`histogram-plot-${nodeId}`}
                        d={plotPath}
                        style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            fill: colors.textSecondary,
                        }}
                    />
                )}
            </View>
            {hasHandles && (
                <View
                    testID={`histogram-lane-${nodeId}`}
                    style={{ height: HANDLE_LANE_HEIGHT }}
                    onPointerDown={handleLaneDown}
                    onPointerMove={handleLaneMove}
                    onPointerUp={handleLaneUp}
                    onLostPointerCapture={endDrag}
                >
                    {/* Photoshop's handle triad: black / mid-gray / white triangles. */}
                    {/* eslint-disable-next-line magerie/no-raw-hex-colors -- handle glyphs ARE the tonal values they control, not theme chrome */}
                    {handleGlyph("black", "#1a1a1a")}
                    {handleGlyph("gamma", "#8a8a8a")}
                    {handleGlyph("white", "#f0f0f0")}
                </View>
            )}
        </View>
    )
}
