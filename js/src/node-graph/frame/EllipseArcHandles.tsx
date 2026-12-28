// Ellipse arcs on the board (Figma's arc handles, vector/arc.ts): on the one
// selected ellipse, a dot at each end of the arc drags Start or Sweep (the
// other end stays), and a dot along the arc's middle drags Ratio. In
// Keyframes they key the arc at the playhead, and hide while a transform key
// moves the path. A drag previews on the board and lands one undo entry. Shift steps
// 15°; an end near a quarter turn or the other end snaps to it. The dots read
// the Arc fields' target (useMemberFields), so the two always agree.
//
// After the member box in FrameMemberLayers, so a dot wins a press over the
// box; the end dots sit inside the outline, clear of the box's edges.

import React from "react"
import { View, Keycap } from "../../components"
import type { SharedValue } from "../../animation"
import type { PointerEvent } from "../../styles"
import type { EllipseArc } from "../../graph-model"
import { affineApply, affineInvert, affineMultiply, pathRestAffine, type Affine } from "../../pipeline-core"
import { arcForDisplay, arcRatioAt, arcWithEnd, ellipseAngleAt, ellipsePoint, type EllipseFrame } from "../../vector"
import { useColors } from "../../theme"
import { useWorldScale } from "../hooks"
import type { MemberFieldsChannel } from "./types"

const DOT = 8
const DOT_HIT = 18
/** The end dots sit this far inside the outline (screen px). */
const INSET = 10
/** An end this close to a quarter turn or the other end, along the rim
 *  (screen px), snaps to it. */
const SNAP_PX = 6
/** Shift's step (degrees). */
const STEP = 15
const PILL_GAP = 16
const WHITE = "#ffffff" // eslint-disable-line magerie/no-raw-hex-colors -- handle knob for contrast over any board content, as the anchor handles

// Translate-only: pan moves the dots natively, their size stays in screen px.
const LAYER = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "box-none" as const }

type Part = "start" | "end" | "ratio"

interface Drag {
    part: Part
    frame: EllipseFrame
    M: Affine
    arc: EllipseArc
    moved: boolean
    /** The press, on screen and in the world: a move is the screen delta
     *  over the zoom (the dot's own containerX/Y is its box, not the board). */
    downScreen: { x: number; y: number }
    startWorld: { x: number; y: number }
}

const mod360 = (d: number) => ((d % 360) + 360) % 360
const round1 = (v: number) => Math.round(v * 10) / 10

/** `t` on Shift's step, or on the nearest of `targets` within `tol` degrees. */
function snapAngle(t: number, shift: boolean, targets: number[], tol: number): number {
    if (shift) return mod360(Math.round(t / STEP) * STEP)
    let best = t, gap = tol
    for (const g of targets) {
        const d = Math.abs(((t - g + 540) % 360) - 180)
        if (d <= gap) { best = mod360(g); gap = d }
    }
    return best
}

export interface EllipseArcHandlesProps {
    fields: MemberFieldsChannel
    /** The Pointer tool, selecting. */
    enabled: boolean
    /** Whose points are open: its outline is being edited, so no dots. */
    pointsOpenId: string | null
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
}

export function EllipseArcHandles({ fields, enabled, pointsOpenId, viewportX, viewportY, viewportScale, subscribeScale }: EllipseArcHandlesProps) {
    const colors = useColors()
    const s = useWorldScale(viewportScale, subscribeScale) || 1
    const [, bump] = React.useReducer((n: number) => n + 1, 0)
    React.useEffect(() => fields.subscribe(bump), [fields])
    const [drag, setDrag] = React.useState<{ part: Part; arc: EllipseArc } | null>(null)
    const dragRef = React.useRef<Drag | null>(null)
    const transform = React.useMemo(() => ({ translateX: viewportX.id, translateY: viewportY.id }), [viewportX.id, viewportY.id])

    const target = fields.arc()
    if (!enabled || !target || !target.onBoard || pointsOpenId === target.path.id) return null
    const { path, frame, arc, chain } = target
    const rest = pathRestAffine(path)
    const M = chain ? affineMultiply(chain, rest) : rest
    const toScreen = (m: Affine, p: { x: number; y: number }) => {
        const w = affineApply(m, p.x, p.y)
        return { x: w.x * s, y: w.y * s }
    }
    const centre = toScreen(M, { x: frame.cx, y: frame.cy })
    // An end's dot: on the rim at `t`, drawn INSET toward the centre.
    const endAt = (t: number) => {
        const r = toScreen(M, ellipsePoint(frame, t))
        const dx = r.x - centre.x, dy = r.y - centre.y
        const len = Math.hypot(dx, dy)
        const k = len > INSET * 2 ? (len - INSET) / len : 0.5
        return { x: centre.x + dx * k, y: centre.y + dy * k }
    }
    const full = Math.abs(arc.sweep) >= 360
    const dots: { part: Part; at: { x: number; y: number } }[] = [
        ...(full ? [] : [{ part: "start" as const, at: endAt(arc.start) }]),
        { part: "ratio", at: toScreen(M, ellipsePoint(frame, arc.start + arc.sweep / 2, arc.ratio)) },
        // Last, so on a full turn the one dot at the start is Sweep's.
        { part: "end", at: endAt(arc.start + arc.sweep) },
    ]

    const finish = () => {
        const d = dragRef.current
        dragRef.current = null
        setDrag(null)
        if (d?.moved) fields.setArc(d.arc, "commit")
    }

    const move = (e: PointerEvent) => {
        const d = dragRef.current
        if (!d) return
        e.stopPropagation()
        const w = { x: d.startWorld.x + (e.x - d.downScreen.x) / s, y: d.startWorld.y + (e.y - d.downScreen.y) / s }
        let next: EllipseArc
        // Ratio's line is taken where it is drawn: under an uneven group the
        // nearest point in the stored space is not the nearest on the board.
        if (d.part === "ratio") next = { ...d.arc, ratio: arcRatioAt(d.frame, d.arc, w.x, w.y, p => affineApply(d.M, p.x, p.y)) }
        else {
            // An end's angle is the same along its drawn ray, so the stored space reads it.
            const l = affineApply(affineInvert(d.M), w.x, w.y)
            const t = ellipseAngleAt(d.frame, l.x, l.y)
            // The snap reach in degrees: SNAP_PX along the rim where the pointer is.
            const rim = toScreen(d.M, ellipsePoint(d.frame, t)), c = toScreen(d.M, { x: d.frame.cx, y: d.frame.cy })
            const tol = SNAP_PX / Math.max(1, Math.hypot(rim.x - c.x, rim.y - c.y)) * 180 / Math.PI
            const other = d.part === "start" ? d.arc.start + d.arc.sweep : d.arc.start
            next = arcWithEnd(d.arc, d.part, snapAngle(t, e.shiftKey, [0, 90, 180, 270, other], tol))
        }
        if (next.start === d.arc.start && next.sweep === d.arc.sweep && next.ratio === d.arc.ratio) return
        d.arc = next
        d.moved = true
        setDrag({ part: d.part, arc: next })
        fields.setArc(next, "live")
    }

    const pill = (() => {
        if (!drag) return null
        const at = dots.find(x => x.part === drag.part)?.at
        if (!at) return null
        const shown = arcForDisplay(frame, drag.arc)
        const label = drag.part === "start" ? `Start ${round1(mod360(shown.start))}°`
            : drag.part === "end" ? `Sweep ${round1(shown.sweep)}°`
            : `Ratio ${round1(shown.ratio * 100)}%`
        return (
            <View style={{ position: "absolute", left: at.x - 60, top: at.y + PILL_GAP, width: 120, height: 24, alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                <Keycap size="xs" label={label} backgroundColor={colors.accent} color={WHITE} fontWeight="medium" testID="frame-arc-pill" textTestID="frame-arc-pill-label" />
            </View>
        )
    })()

    return (
        <View testID="frame-arc-handles" style={LAYER} sharedTransform={transform}>
            {dots.map(({ part, at }) => {
                const testID = `frame-arc-handle-${part}`
                return (
                    <View
                        key={part}
                        testID={testID}
                        onPointerDown={(e: PointerEvent) => {
                            if (e.button !== 0) return
                            // From the true press, not the dot's centre: the hit
                            // area is wider than the dot (as TransformOverlay).
                            const rect = magerie.findElementByTestId(testID)?.getScreenRect?.()
                            const startWorld = rect
                                ? { x: (at.x + e.x - (rect.x + rect.width / 2)) / s, y: (at.y + e.y - (rect.y + rect.height / 2)) / s }
                                : { x: at.x / s, y: at.y / s }
                            dragRef.current = { part, frame, M, arc: { ...arc }, moved: false, downScreen: { x: e.x, y: e.y }, startWorld }
                            magerie.findElementByTestId(testID)?.setPointerCapture?.()
                            e.stopPropagation()
                        }}
                        onPointerMove={move}
                        onPointerUp={(e: PointerEvent) => {
                            magerie.findElementByTestId(testID)?.releasePointerCapture?.()
                            e.stopPropagation()
                            finish()
                        }}
                        onLostPointerCapture={finish}
                        style={{
                            position: "absolute", left: at.x - DOT_HIT / 2, top: at.y - DOT_HIT / 2, width: DOT_HIT, height: DOT_HIT,
                            alignItems: "center", justifyContent: "center", pointerEvents: "auto", cursor: "move",
                        }}
                    >
                        <View style={{ width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: WHITE, borderWidth: 2, borderColor: colors.accent, pointerEvents: "none" }} />
                    </View>
                )
            })}
            {pill}
        </View>
    )
}
