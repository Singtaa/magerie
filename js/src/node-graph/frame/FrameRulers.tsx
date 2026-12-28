// The board's rulers (Shift+R): a strip along the top and the left, in screen
// px over the board. The native RulerElement draws the ticks from the live
// viewport, labelled in the selection's Frame units (board units with no
// member selected), with the selection's extent lit. A drag out of a strip
// and onto a Frame adds a guide there: out of the top ruler a horizontal one,
// out of the left a vertical one. A drop off every Frame, or back on the
// ruler, adds nothing.

import React, { useCallback, useRef, useState } from "react"
import { Ruler, View } from "../../components"
import { useColors, useTypography } from "../../theme"
import type { SharedValue } from "../../animation"
import type { Box } from "../../frame-snap"
import type { PointerEvent } from "../../styles"
import { generateGuid, type GraphNode } from "../../graph-model"
import type { FrameGuide } from "../../node-types"
import { findFrameAtPoint } from "./vectorFrameCapture"
import { GUIDE_COLOR, landGuideAt } from "./frameGuides"
import { hexToRgba, localPointer } from "../../utils"

/** Logical px: the rulers' thickness along the board's top and left. */
export const RULER_SIZE = 20

const LAYER_STYLE = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" as const }

interface FrameRulersProps {
    /** The board's Frames, top-most last. */
    frames: readonly GraphNode[]
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    /** The selection's Frame and joint box (Frame space): the labels' origin
     *  and the lit extent. */
    ruled: { frame: GraphNode; box: Box } | null
    /** Container px the titlebar covers; the top ruler sits under it. */
    topInset: number
    screenToWorld: (sx: number, sy: number) => { x: number; y: number }
    onAddGuide: (frameId: string, guide: FrameGuide) => void
}

/** Which ruler a drag came out of: "x" guides come out of the left one. */
type Pull = { axis: FrameGuide["axis"]; testId: string }

const rulerId = (axis: FrameGuide["axis"]) => (axis === "x" ? "board-ruler-left" : "board-ruler-top")

/** Whether the pointer is over the ruler an `axis` guide comes out of. */
export function overRuler(axis: FrameGuide["axis"], e: PointerEvent): boolean {
    const el = magerie.findElementByTestId(rulerId(axis))
    if (!el) return false
    const p = localPointer(e, el)
    return p.x >= 0 && p.y >= 0 && (axis === "x" ? p.x < RULER_SIZE : p.y < RULER_SIZE)
}

export const FrameRulers = React.memo(function FrameRulers({ frames, viewportX, viewportY, viewportScale, ruled, topInset, screenToWorld, onAddGuide }: FrameRulersProps) {
    const colors = useColors()
    const typo = useTypography()
    const pull = useRef<Pull | null>(null)
    const [preview, setPreview] = useState<{ axis: FrameGuide["axis"]; at: number } | null>(null)
    const live = useRef({ frames, topInset, screenToWorld, onAddGuide })
    live.current = { frames, topInset, screenToWorld, onAddGuide }

    const begin = useCallback((axis: FrameGuide["axis"]) => (e: PointerEvent) => {
        if (e.button !== 0) return
        const testId = rulerId(axis)
        pull.current = { axis, testId }
        magerie.findElementByTestId(testId)?.setPointerCapture?.()
        e.stopPropagation()
    }, [])
    const move = useCallback((e: PointerEvent) => {
        const p = pull.current
        if (!p) return
        // Both strips sit at (0, topInset) on the board, so the board point is
        // the strip's own point moved down by the inset.
        setPreview({ axis: p.axis, at: p.axis === "x" ? e.containerX : e.containerY + live.current.topInset })
        e.stopPropagation()
    }, [])
    const up = useCallback((e: PointerEvent) => {
        const p = pull.current
        if (!p) return
        pull.current = null
        setPreview(null)
        magerie.findElementByTestId(p.testId)?.releasePointerCapture?.()
        e.stopPropagation()
        const { frames: fs, topInset: inset, screenToWorld: toWorld, onAddGuide: add } = live.current
        const bx = e.containerX, by = e.containerY + inset
        if (bx < RULER_SIZE || by < inset + RULER_SIZE) return
        const w = toWorld(bx, by)
        const frameId = findFrameAtPoint(fs, w.x, w.y)
        const frame = frameId ? fs.find(f => f.id === frameId) : undefined
        if (!frame) return
        const at = landGuideAt(frame, p.axis === "x" ? w.x - frame.x : w.y - frame.y)
        add(frame.id, { id: generateGuid(), axis: p.axis, at })
    }, [])
    const lost = useCallback(() => { pull.current = null; setPreview(null) }, [])

    const strip = { position: "absolute" as const, backgroundColor: colors.backgroundSecondary, pointerEvents: "auto" as const }
    const edge = { position: "absolute" as const, backgroundColor: colors.border, pointerEvents: "none" as const }
    const a = hexToRgba(colors.accent)
    const ruler = (vertical: boolean) => {
        const f = ruled?.frame
        const o = f ? (vertical ? f.y : f.x) : 0
        const b = ruled?.box
        return (
            <Ruler
                testID={vertical ? "board-ruler-left-ticks" : "board-ruler-top-ticks"}
                vertical={vertical}
                translateX={viewportX}
                translateY={viewportY}
                scale={viewportScale}
                offsetX={vertical ? 0 : RULER_SIZE}
                offsetY={topInset + (vertical ? RULER_SIZE : 0)}
                origin={o}
                highlight={b ? (vertical ? { from: o + b.minY, to: o + b.maxY } : { from: o + b.minX, to: o + b.maxX }) : null}
                tickColor={colors.textTertiary}
                labelColor={colors.textSecondary}
                highlightColor={`rgba(${Math.round(a.r * 255)}, ${Math.round(a.g * 255)}, ${Math.round(a.b * 255)}, 0.3)`}
                fontSize={Math.max(8, typo.fontSizeXs - 2)}
                // From the corner on, so a label there is drawn whole or not at all.
                style={{ position: "absolute", left: vertical ? 0 : RULER_SIZE, top: vertical ? RULER_SIZE : 0, right: 0, bottom: 0, pointerEvents: "none" }}
            />
        )
    }
    return (
        <View style={LAYER_STYLE}>
            <View
                testID="board-ruler-top"
                style={{ ...strip, left: 0, right: 0, top: topInset, height: RULER_SIZE, cursor: "ns-resize" }}
                onPointerDown={begin("y")}
                onPointerMove={move}
                onPointerUp={up}
                onLostPointerCapture={lost}
            >
                {ruler(false)}
            </View>
            <View
                testID="board-ruler-left"
                style={{ ...strip, left: 0, top: topInset, bottom: 0, width: RULER_SIZE, cursor: "ew-resize" }}
                onPointerDown={begin("x")}
                onPointerMove={move}
                onPointerUp={up}
                onLostPointerCapture={lost}
            >
                {ruler(true)}
            </View>
            {/* The corner both strips share: blank, as in Figma. */}
            <View style={{ ...strip, left: 0, top: topInset, width: RULER_SIZE, height: RULER_SIZE, pointerEvents: "none" }} />
            <View style={{ ...edge, left: 0, right: 0, top: topInset + RULER_SIZE - 1, height: 1 }} />
            <View style={{ ...edge, left: RULER_SIZE - 1, top: topInset, bottom: 0, width: 1 }} />
            {preview && (
                <View
                    testID="board-ruler-preview"
                    style={preview.axis === "x"
                        ? { position: "absolute", left: preview.at, top: topInset, bottom: 0, width: 1, backgroundColor: GUIDE_COLOR, pointerEvents: "none" }
                        : { position: "absolute", left: 0, right: 0, top: preview.at, height: 1, backgroundColor: GUIDE_COLOR, pointerEvents: "none" }}
                />
            )}
        </View>
    )
})
