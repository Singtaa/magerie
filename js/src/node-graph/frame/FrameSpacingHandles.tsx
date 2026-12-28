// Smart selection (Figma): 3+ evenly spaced Frame members get a pink handle
// in every gap. Dragging one sets every gap on its axis at once; the gaps
// tint and a pill reads the value. A dot at each member's centre drags it to
// another's place (swap). SCREEN space, like the snap guides.

import React from "react"
import { View, Keycap, isPrimaryPress } from "../../components"
import type { SharedValue } from "../../animation"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { IdBox } from "../../frame-snap"
import { useWorldScale } from "../hooks"
import type { FrameSpacing } from "./useMemberAlign"
import type { FrameSnapApi } from "./types"

// Figma's spacing pink, dark enough for white pill text (4.9:1).
export const PINK = "#d4237a" // eslint-disable-line magerie/no-raw-hex-colors -- spacing colour is theme-independent, as in Figma
const PINK_TINT = "rgba(212, 35, 122, 0.16)"
const WHITE = "#ffffff" // eslint-disable-line magerie/no-raw-hex-colors -- on PINK in both themes
const BAR_W = 2
const BAR_L = 14
const HIT_W = 12
const HIT_L = 24
const PILL_GAP = 16
const DOT = 8
const DOT_HIT = 18

const LAYER = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "box-none" as const }
// Hidden, not unmounted, mid-gesture: a remount picks up a stale hover.
const HIDDEN = { opacity: 0, pointerEvents: "none" as const }

type Axis = "x" | "y"

/** One gap, Frame space: `x` gaps run between columns, `y` between rows. */
interface Gap { key: string; axis: Axis; minX: number; minY: number; maxX: number; maxY: number }

/** The overlap of two spans, or their joint span when they miss. */
function across(a0: number, a1: number, b0: number, b1: number): [number, number] {
    const lo = Math.max(a0, b0), hi = Math.min(a1, b1)
    return hi > lo ? [lo, hi] : [Math.min(a0, b0), Math.max(a1, b1)]
}

function gapsOf(rows: readonly IdBox[][], withX: boolean, withY: boolean): Gap[] {
    const out: Gap[] = []
    rows.forEach((row, r) => row.forEach((cell, j) => {
        const right = row[j + 1]
        if (withX && right) {
            const [y0, y1] = across(cell.box.minY, cell.box.maxY, right.box.minY, right.box.maxY)
            out.push({ key: `x-${r}-${j}`, axis: "x", minX: cell.box.maxX, maxX: right.box.minX, minY: y0, maxY: y1 })
        }
        const below = rows[r + 1]?.[j]
        if (withY && below) {
            const [x0, x1] = across(cell.box.minX, cell.box.maxX, below.box.minX, below.box.maxX)
            out.push({ key: `y-${r}-${j}`, axis: "y", minY: cell.box.maxY, maxY: below.box.minY, minX: x0, maxX: x1 })
        }
    }))
    return out
}

export interface FrameSpacingHandlesProps {
    spacing: FrameSpacing | null
    /** Its gestures hide the handles (a drag shows its own guides). */
    api: FrameSnapApi
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
    onRespace: (gapX: number | null, gapY: number | null, phase: ChangePhase) => void
    /** (dx, dy): Frame space, from the press. */
    onSwap: (id: string, dx: number, dy: number, phase: ChangePhase) => void
}

export function FrameSpacingHandles({ spacing: current, api, viewportX, viewportY, viewportScale, subscribeScale, onRespace, onSwap }: FrameSpacingHandlesProps) {
    const [guides, setGuides] = React.useState(api.guides() !== null)
    React.useEffect(() => api.subscribeGuides(() => setGuides(api.guides() !== null)), [api])
    useWorldScale(viewportScale, subscribeScale)
    const [hover, setHover] = React.useState<string | null>(null)
    const [drag, setDrag] = React.useState<{ key: string; axis: Axis; gap: number } | null>(null)
    const dragRef = React.useRef<{ key: string; axis: Axis; start: number; gap0: number; gap: number; moved: boolean } | null>(null)
    // Mid-swap the layout is uneven (no `current`): the press's is kept.
    const [swap, setSwap] = React.useState<{ id: string; dx: number; dy: number; spacing: FrameSpacing } | null>(null)
    const swapRef = React.useRef<{ id: string; x0: number; y0: number; dx: number; dy: number; spacing: FrameSpacing; moved: boolean } | null>(null)
    const spacing = swap?.spacing ?? current
    if (!spacing || (guides && !drag && !swap)) return null
    const { layout } = spacing
    const s = (viewportScale.value as number) || 1
    const sx = (fx: number) => (spacing.originX + fx) * s + (viewportX.value as number)
    const sy = (fy: number) => (spacing.originY + fy) * s + (viewportY.value as number)
    const gaps = gapsOf(layout.rows, layout.gapX !== null, layout.gapY !== null)

    const end = (commit: boolean) => {
        const d = dragRef.current
        dragRef.current = null
        setDrag(null)
        if (d?.moved && commit) onRespace(d.axis === "x" ? d.gap : null, d.axis === "y" ? d.gap : null, "commit")
    }

    const endSwap = (commit: boolean) => {
        const w = swapRef.current
        swapRef.current = null
        setSwap(null)
        if (w?.moved && commit) onSwap(w.id, w.dx, w.dy, "commit")
    }

    const dots = layout.rows.flat().map(({ id, box }) => {
        const testID = `frame-spacing-swap-${id}`
        const lift = swap?.id === id ? swap : null
        const d = hover === testID || lift ? DOT + 2 : DOT
        const cx = sx((box.minX + box.maxX) / 2) + (lift ? lift.dx * s : 0)
        const cy = sy((box.minY + box.maxY) / 2) + (lift ? lift.dy * s : 0)
        return (
            <View
                key={testID}
                testID={testID}
                onPointerEnter={() => setHover(testID)}
                onPointerLeave={() => setHover(h => (h === testID ? null : h))}
                onPointerDown={(e: PointerEvent) => {
                    if (!isPrimaryPress(e)) return
                    swapRef.current = { id, x0: e.x, y0: e.y, dx: 0, dy: 0, spacing, moved: false }
                    magerie.findElementByTestId(testID)?.setPointerCapture?.()
                    e.stopPropagation()
                }}
                onPointerMove={(e: PointerEvent) => {
                    const w = swapRef.current
                    if (!w || w.id !== id) return
                    e.stopPropagation()
                    w.dx = (e.x - w.x0) / s
                    w.dy = (e.y - w.y0) / s
                    w.moved = true
                    setSwap({ id, dx: w.dx, dy: w.dy, spacing: w.spacing })
                    onSwap(id, w.dx, w.dy, "live")
                }}
                onPointerUp={(e: PointerEvent) => {
                    magerie.findElementByTestId(testID)?.releasePointerCapture?.()
                    e.stopPropagation()
                    endSwap(true)
                }}
                onLostPointerCapture={() => endSwap(true)}
                style={{
                    position: "absolute", left: cx - DOT_HIT / 2, top: cy - DOT_HIT / 2, width: DOT_HIT, height: DOT_HIT,
                    alignItems: "center", justifyContent: "center", pointerEvents: "auto", cursor: "move",
                    ...(drag || (swap && !lift) ? HIDDEN : null),
                }}
            >
                <View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: WHITE, borderWidth: 2, borderColor: PINK, pointerEvents: "none" }} />
            </View>
        )
    })

    return (
        <View testID="frame-spacing-handles" style={LAYER}>
            {drag && gaps.filter(g => g.axis === drag.axis).map(g => (
                <View key={`t-${g.key}`} style={{ position: "absolute", left: sx(g.minX), top: sy(g.minY), width: Math.max(0, (g.maxX - g.minX) * s), height: Math.max(0, (g.maxY - g.minY) * s), backgroundColor: PINK_TINT, pointerEvents: "none" }} />
            ))}
            {gaps.map(g => {
                const cx = (sx(g.minX) + sx(g.maxX)) / 2
                const cy = (sy(g.minY) + sy(g.maxY)) / 2
                const testID = `frame-spacing-handle-${g.key}`
                const vertical = g.axis === "x"
                const hot = hover === g.key || drag?.key === g.key
                const barW = vertical ? (hot ? BAR_W * 2 : BAR_W) : BAR_L
                const barH = vertical ? BAR_L : (hot ? BAR_W * 2 : BAR_W)
                const hitW = vertical ? HIT_W : HIT_L
                const hitH = vertical ? HIT_L : HIT_W
                const gap0 = (vertical ? layout.gapX : layout.gapY) ?? 0
                return (
                    <View
                        key={g.key}
                        testID={testID}
                        onPointerEnter={() => setHover(g.key)}
                        onPointerLeave={() => setHover(h => (h === g.key ? null : h))}
                        onPointerDown={(e: PointerEvent) => {
                            if (!isPrimaryPress(e)) return
                            dragRef.current = { key: g.key, axis: g.axis, start: vertical ? e.x : e.y, gap0, gap: gap0, moved: false }
                            magerie.findElementByTestId(testID)?.setPointerCapture?.()
                            e.stopPropagation()
                        }}
                        onPointerMove={(e: PointerEvent) => {
                            const d = dragRef.current
                            if (!d || d.key !== g.key) return
                            const gap = Math.max(0, Math.round(d.gap0 + ((vertical ? e.x : e.y) - d.start) / s))
                            e.stopPropagation()
                            if (gap === d.gap && d.moved) return
                            d.moved = true
                            d.gap = gap
                            setDrag({ key: d.key, axis: d.axis, gap })
                            onRespace(vertical ? gap : null, vertical ? null : gap, "live")
                        }}
                        onPointerUp={(e: PointerEvent) => {
                            magerie.findElementByTestId(testID)?.releasePointerCapture?.()
                            e.stopPropagation()
                            end(true)
                        }}
                        onLostPointerCapture={() => end(true)}
                        style={{
                            position: "absolute", left: cx - hitW / 2, top: cy - hitH / 2, width: hitW, height: hitH,
                            alignItems: "center", justifyContent: "center", pointerEvents: "auto",
                            cursor: vertical ? "ew-resize" : "ns-resize",
                            ...(swap ? HIDDEN : null),
                        }}
                    >
                        <View style={{ width: barW, height: barH, borderRadius: BAR_W, backgroundColor: PINK, pointerEvents: "none" }} />
                    </View>
                )
            })}
            {drag && (() => {
                const g = gaps.find(x => x.key === drag.key)
                if (!g) return null
                const cx = (sx(g.minX) + sx(g.maxX)) / 2
                const cy = (sy(g.minY) + sy(g.maxY)) / 2
                const at = g.axis === "x" ? { left: cx - 60, top: sy(g.maxY) + PILL_GAP - 16 } : { left: sx(g.maxX) + PILL_GAP, top: cy - 16 }
                return (
                    <View style={{ position: "absolute", ...at, width: 120, height: 32, alignItems: g.axis === "x" ? "center" : "flex-start", justifyContent: "center", pointerEvents: "none" }}>
                        <Keycap size="xs" label={String(drag.gap)} backgroundColor={PINK} color={WHITE} fontWeight="medium" testID="frame-spacing-pill" textTestID="frame-spacing-pill-label" />
                    </View>
                )
            })()}
            {dots}
        </View>
    )
}
