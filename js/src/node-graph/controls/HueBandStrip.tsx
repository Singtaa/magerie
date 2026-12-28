// Hue/Saturation targeting strip for hslAdjust: a hue spectrum (36 solid
// segments: multi-stop gradients are not a guaranteed engine capability) with
// the selected band drawn the way the KERNEL applies it (MetalRenderer
// hslAdjust): full weight within targetHue +- targetRange, cosine falloff over
// targetRange * targetFalloff degrees beyond, wrap-aware distance, and range
// >= 180 = no targeting (no overlay). The complement arc dims; the falloff
// zones feather via 2-stop gradients.
//
// Handles (lane below): the centre triangle drags targetHue (wraps 0..360),
// either edge triangle targetRange (1..179). Writes go through the param
// onChange (interim/final; capture loss commits final), so wired params are
// read-only and history merge gestures always close. Drag mechanics mirror
// HistogramStrip: screen rect at pointer-down, ratio math (zoom-safe), pointer
// capture.

import React, { useMemo, useRef, useState } from "react"
import { View, Path } from "../../components"
import { useColors } from "../../theme"
import { PathBuilder, hslToRgb } from "../../utils"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { HueBandBinding, HueBandRole } from "./types"

export const HUE_BAND_HEIGHT = 24
export const HUE_BAND_LANE_HEIGHT = 14

const SEGMENTS = 36
const HANDLE_HALF_W = 5
const PICKUP_THRESHOLD = 0.07

export interface HueBandStripProps {
    nodeId: string
    /** Inner content width in layout px. */
    width: number
    hue: HueBandBinding
    range: HueBandBinding
    /** Falloff fraction (0..1 of range) - visualization only, no handle. */
    falloff: number
    onHandleChange: (role: HueBandRole, value: number, phase: ChangePhase) => void
}

/** Wrapped hue distance in FRACTIONS of the band (0..0.5). */
export function hueFracDistance(a: number, b: number): number {
    const d = Math.abs(a - b) % 1
    return d > 0.5 ? 1 - d : d
}

const SEGMENT_COLORS = Array.from({ length: SEGMENTS }, (_, i) => {
    const { r, g, b } = hslToRgb((i + 0.5) / SEGMENTS, 1, 0.5)
    const to2 = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0")
    return `#${to2(r)}${to2(g)}${to2(b)}`
})

export function HueBandStrip({ nodeId, width, hue, range, falloff, onHandleChange }: HueBandStripProps) {
    const colors = useColors()

    const [, setDragTick] = useState(0)
    const dragRef = useRef<{ role: HueBandRole; value: number } | null>(null)
    const laneRectRef = useRef<{ x: number; width: number }>({ x: 0, width: 0 })

    const valueOf = (role: HueBandRole): number =>
        dragRef.current?.role === role ? dragRef.current.value : (role === "hue" ? hue.value : range.value)

    const centerFrac = ((valueOf("hue") % 360) + 360) % 360 / 360
    const rangeFrac = Math.max(0, Math.min(180, valueOf("range"))) / 360
    const falloffFrac = rangeFrac * Math.max(0, Math.min(1, falloff))
    const targetingActive = valueOf("range") < 180

    // Overlay rects in band fractions. The complement arc [C+r+f, C-r-f]
    // (wrapping) dims fully; the falloff zones feather. Emitted as 0..1
    // rect spans, split at the wrap seam.
    const overlays = useMemo(() => {
        if (!targetingActive) return { dims: [] as Array<[number, number]>, feathers: [] as Array<{ span: [number, number]; toRight: boolean }> }
        const wrap = (v: number) => ((v % 1) + 1) % 1
        const dimStart = wrap(centerFrac + rangeFrac + falloffFrac)
        const dimEnd = wrap(centerFrac - rangeFrac - falloffFrac)
        const dims: Array<[number, number]> = []
        if (rangeFrac + falloffFrac >= 0.5) {
            // Selection covers everything: no dim.
        } else if (dimStart <= dimEnd) {
            dims.push([dimStart, dimEnd])
        } else {
            dims.push([dimStart, 1])
            dims.push([0, dimEnd])
        }
        const feathers: Array<{ span: [number, number]; toRight: boolean }> = []
        if (falloffFrac > 0.002 && rangeFrac + falloffFrac < 0.5) {
            const addFeather = (start: number, toRight: boolean) => {
                const a = wrap(start)
                const b = wrap(start + falloffFrac)
                if (a <= b) feathers.push({ span: [a, b], toRight })
                else {
                    feathers.push({ span: [a, 1], toRight })
                    feathers.push({ span: [0, b], toRight })
                }
            }
            // Right feather: from C+r growing dimmer rightward.
            addFeather(centerFrac + rangeFrac, true)
            // Left feather: from C-r-f growing dimmer leftward (brighter toward the band).
            addFeather(centerFrac - rangeFrac - falloffFrac, false)
        }
        return { dims, feathers }
    }, [targetingActive, centerFrac, rangeFrac, falloffFrac])

    const applyDrag = (role: HueBandRole, frac: number, phase: ChangePhase) => {
        let next: number
        if (role === "hue") {
            next = Math.round((((frac % 1) + 1) % 1) * 360)
            if (next === 360) next = 0
        } else {
            next = Math.round(Math.max(1, Math.min(179, hueFracDistance(frac, centerFrac) * 360)))
        }
        dragRef.current = { role, value: next }
        setDragTick(t => t + 1)
        onHandleChange(role, next, phase)
    }

    const fracFromScreenX = (screenX: number): number => {
        const rect = laneRectRef.current
        if (rect.width <= 0) return 0
        return Math.max(0, Math.min(1, (screenX - rect.x) / rect.width))
    }

    const handleLaneDown = (e: PointerEvent) => {
        e.stopPropagation()
        if (e.currentTarget?.getScreenRect) {
            const rect = e.currentTarget.getScreenRect()
            laneRectRef.current = { x: rect.x, width: rect.width }
        }
        const frac = fracFromScreenX(e.x)
        // Nearest enabled handle (wrap-aware) within the pickup threshold.
        const candidates: Array<{ role: HueBandRole; frac: number; disabled: boolean }> = [
            { role: "hue", frac: centerFrac, disabled: !!hue.disabled },
            { role: "range", frac: ((centerFrac + rangeFrac) % 1 + 1) % 1, disabled: !!range.disabled },
            { role: "range", frac: ((centerFrac - rangeFrac) % 1 + 1) % 1, disabled: !!range.disabled },
        ]
        let best: HueBandRole | null = null
        let bestDist = PICKUP_THRESHOLD
        for (const c of candidates) {
            if (c.disabled) continue
            const d = hueFracDistance(frac, c.frac)
            if (d <= bestDist) { best = c.role; bestDist = d }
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
        onHandleChange(drag.role, drag.value, "commit")
    }

    const handleLaneUp = (e: PointerEvent) => {
        if (!dragRef.current) return
        e.stopPropagation()
        endDrag()
    }

    const w = Math.max(1, width)

    const triangle = (cx: number): string => new PathBuilder()
        .moveTo(cx, 2)
        .lineTo(cx + HANDLE_HALF_W, HUE_BAND_LANE_HEIGHT - 2)
        .lineTo(cx - HANDLE_HALF_W, HUE_BAND_LANE_HEIGHT - 2)
        .close()
        .build()

    const edgeFracs = [
        ((centerFrac + rangeFrac) % 1 + 1) % 1,
        ((centerFrac - rangeFrac) % 1 + 1) % 1,
    ]

    return (
        <View testID={`hue-band-${nodeId}`} style={{ marginBottom: 6 }}>
            <View
                style={{
                    height: HUE_BAND_HEIGHT,
                    flexDirection: "row",
                    borderRadius: 4,
                    overflow: "hidden",
                }}
            >
                {SEGMENT_COLORS.map((c, i) => (
                    <View key={`seg-${i}`} style={{ flex: 1, backgroundColor: c }} />
                ))}
                {overlays.dims.map(([a, b], i) => (
                    <View
                        key={`dim-${i}`}
                        testID={i === 0 ? `hue-band-dim-${nodeId}` : undefined}
                        style={{
                            position: "absolute",
                            left: a * w,
                            top: 0,
                            width: Math.max(0, (b - a) * w),
                            height: HUE_BAND_HEIGHT,
                            backgroundColor: "rgba(0,0,0,0.6)",  // eslint-disable-line magerie/no-raw-hex-colors -- spectrum dim mask, not theme chrome
                            pointerEvents: "none",
                        }}
                    />
                ))}
                {/* Feather: stepped solid-rgba slices. The CSS-string gradient
                    path renders rgba transparent stops as white washes, so the
                    feather approximates the kernel's cosine ramp with 6 slices
                    of increasing dim instead. */}
                {overlays.feathers.map(({ span: [a, b], toRight }, i) => {
                    const sliceCount = 6
                    const spanW = Math.max(0, (b - a) * w)
                    return Array.from({ length: sliceCount }, (_, s) => {
                        const frac = (s + 0.5) / sliceCount
                        const dimT = toRight ? frac : 1 - frac
                        // Cosine ramp matching the kernel's falloff weight.
                        const alpha = 0.6 * (1 - 0.5 * (1 + Math.cos(dimT * Math.PI)))
                        return (
                            <View
                                key={`feather-${i}-${s}`}
                                style={{
                                    position: "absolute",
                                    left: a * w + (s / sliceCount) * spanW,
                                    top: 0,
                                    width: spanW / sliceCount + 0.5,
                                    height: HUE_BAND_HEIGHT,
                                    backgroundColor: `rgba(0,0,0,${alpha.toFixed(3)})`,
                                    pointerEvents: "none",
                                }}
                            />
                        )
                    })
                })}
            </View>
            <View
                testID={`hue-band-lane-${nodeId}`}
                style={{ height: HUE_BAND_LANE_HEIGHT }}
                onPointerDown={handleLaneDown}
                onPointerMove={handleLaneMove}
                onPointerUp={handleLaneUp}
                onLostPointerCapture={endDrag}
            >
                {targetingActive && edgeFracs.map((f, i) => (
                    <Path
                        key={`edge-${i}`}
                        testID={`hue-band-edge-${i}-${nodeId}`}
                        d={triangle(f * w)}
                        style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            fill: colors.textSecondary,
                            stroke: colors.border,
                            strokeWidth: 1,
                            opacity: range.disabled ? 0.4 : 1,
                        }}
                    />
                ))}
                <Path
                    testID={`hue-band-center-${nodeId}`}
                    d={triangle(centerFrac * w)}
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        fill: colors.accent,
                        stroke: colors.border,
                        strokeWidth: 1,
                        opacity: hue.disabled ? 0.4 : 1,
                    }}
                />
            </View>
        </View>
    )
}
