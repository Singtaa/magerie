// Place inside a View whose `sharedTransform` is bound to the viewport, so
// points stay in world space; `viewportScale` keeps the stroke and dash
// screen-constant under zoom.

import React, { useEffect, useState } from "react"
import { Path } from "../components"
import type { SharedValue } from "../animation"
import type { AntsPolyline } from "./types"

export interface MarchingAntsProps {
    polylines: ReadonlyArray<AntsPolyline>
    /** Screen px per world unit. */
    viewportScale: SharedValue<number>
    underlayColor?: string
    dashColor?: string
    /** Screen px. */
    dashSizePx?: number
    /** Screen px per second. */
    speedPxPerSec?: number
    /** Prefix: `${testID}-underlay`, `${testID}-dashed`. */
    testID?: string
}

const DEFAULT_UNDERLAY = "#1a1a1a"
const DEFAULT_DASH = "#ffffff"
const DEFAULT_DASH_SIZE_PX = 4
const DEFAULT_SPEED_PX_PER_SEC = 30
// 20 fps: slow ants, a third of the React commits of 60.
const TICK_INTERVAL_MS = 50

export function polylinesToPathD(polylines: ReadonlyArray<AntsPolyline>): string {
    const parts: string[] = []
    for (const poly of polylines) {
        if (poly.points.length < 2) continue
        const first = poly.points[0]
        parts.push(`M ${first.x} ${first.y}`)
        for (let i = 1; i < poly.points.length; ++i) {
            const p = poly.points[i]
            parts.push(`L ${p.x} ${p.y}`)
        }
        if (poly.closed) parts.push("Z")
    }
    return parts.join(" ")
}

export function MarchingAnts({
    polylines,
    viewportScale,
    underlayColor = DEFAULT_UNDERLAY,
    dashColor = DEFAULT_DASH,
    dashSizePx = DEFAULT_DASH_SIZE_PX,
    speedPxPerSec = DEFAULT_SPEED_PX_PER_SEC,
    testID,
}: MarchingAntsProps) {
    // A tick counter, not Date.now() in render: deterministic under the test
    // harness's advanceTime and inside a recorded take, whose timers run on
    // the take's clock.
    const [tick, setTick] = useState(0)

    useEffect(() => {
        const interval = setInterval(() => setTick(t => t + 1), TICK_INTERVAL_MS)
        return () => clearInterval(interval)
    }, [])

    const d = polylinesToPathD(polylines)
    if (!d) return null

    // Floored: a zero scale would NaN.
    const scale = Math.max((viewportScale.value as number) || 1, 0.0001)
    const strokeWidthWorld = 1 / scale
    const dashWorld = dashSizePx / scale

    // Grows unbounded: the native tessellator wraps the phase with fmod.
    const ageMs = tick * TICK_INTERVAL_MS
    const offsetWorld = ((ageMs * speedPxPerSec) / 1000) / scale

    return (
        <>
            <Path
                testID={testID ? `${testID}-underlay` : undefined}
                d={d}
                style={{
                    fill: "none",
                    stroke: underlayColor,
                    strokeWidth: strokeWidthWorld,
                    strokeCap: "butt",
                    strokeJoin: "miter",
                    pointerEvents: "none",
                }}
            />
            <Path
                testID={testID ? `${testID}-dashed` : undefined}
                d={d}
                style={{
                    fill: "none",
                    stroke: dashColor,
                    strokeWidth: strokeWidthWorld,
                    strokeCap: "butt",
                    strokeJoin: "miter",
                    strokeDasharray: [dashWorld, dashWorld],
                    strokeDashoffset: offsetWorld,
                    pointerEvents: "none",
                }}
            />
        </>
    )
}
