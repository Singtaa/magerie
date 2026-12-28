// A Frame's ruler guides on the board, while the rulers show: one line per
// guide across its Frame, in the world layer (pan rides the GPU), 1 px at any
// zoom (useWorldScale re-renders this layer per zoom tick only). A drag moves
// a guide; dropped on its ruler, or off its Frame, it is deleted. Each is one
// param write, so one undo entry.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { View } from "../../components"
import type { SharedValue } from "../../animation"
import { NODE_WIDTH, NODE_HEIGHT, type GraphNode } from "../../graph-model"
import type { FrameGuide } from "../../node-types"
import { GUIDE_COLOR, landGuideAt, readFrameGuides } from "./frameGuides"
import { overRuler } from "./FrameRulers"
import { useWorldScale } from "../hooks/useViewport"
import type { PointerEvent } from "../../styles"

/** Screen px either side of a guide that still grabs it. */
const GRAB_PX = 4

/** A full-board layer under the viewport's shared transform. */
export const WORLD_LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
    // Identity translate forces transformOrigin (0,0), so the shared scale
    // acts from the world origin (as VectorEditOverlay).
    transform: [{ translateX: 0 }],
    transformOrigin: [0, 0] as [number, number],
}

interface FrameGuidesLayerProps {
    frames: readonly GraphNode[]
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
    /** A Frame on the move draws its guides with it. */
    frameDragOffsets?: Map<string, { dx: number; dy: number; scale?: number }> | null
    /** Guides take presses only with the pointer; other tools draw over them. */
    interactive: boolean
    onMoveGuide: (frameId: string, guideId: string, at: number) => void
    onRemoveGuide: (frameId: string, guideId: string) => void
}

interface Drag { frameId: string; guide: FrameGuide; startScreen: number; testId: string }

// Window px: the hit strip moves under the pointer, so a guide moves by the
// delta from the press, over the board scale.
const along = (axis: FrameGuide["axis"], e: PointerEvent) => (axis === "x" ? e.x : e.y)
const atFor = (d: Drag, e: PointerEvent, scale: SharedValue<number>) =>
    d.guide.at + (along(d.guide.axis, e) - d.startScreen) / ((scale.value as number) || 1)

export const FrameGuidesLayer = React.memo(function FrameGuidesLayer(props: FrameGuidesLayerProps) {
    const { frames, viewportX, viewportY, viewportScale, subscribeScale, frameDragOffsets, interactive } = props
    const scale = useWorldScale(viewportScale, subscribeScale)
    const sharedTransform = useMemo(
        () => ({ translateX: viewportX.id, translateY: viewportY.id, scale: viewportScale.id }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )
    const drag = useRef<Drag | null>(null)
    const [live, setLive] = useState<{ guideId: string; at: number } | null>(null)
    const propsRef = useRef(props)
    propsRef.current = props

    const begin = useCallback((frameId: string, guide: FrameGuide, testId: string) => (e: PointerEvent) => {
        if (e.button !== 0) return
        drag.current = { frameId, guide, startScreen: along(guide.axis, e), testId }
        magerie.findElementByTestId(testId)?.setPointerCapture?.()
        e.stopPropagation()
    }, [])
    const move = useCallback((e: PointerEvent) => {
        const d = drag.current
        if (!d) return
        setLive({ guideId: d.guide.id, at: atFor(d, e, propsRef.current.viewportScale) })
        e.stopPropagation()
    }, [])
    const up = useCallback((e: PointerEvent) => {
        const d = drag.current
        if (!d) return
        drag.current = null
        setLive(null)
        magerie.findElementByTestId(d.testId)?.releasePointerCapture?.()
        e.stopPropagation()
        const p = propsRef.current
        const frame = p.frames.find(f => f.id === d.frameId)
        if (!frame) return
        const size = d.guide.axis === "x" ? (frame.width ?? NODE_WIDTH) : (frame.height ?? NODE_HEIGHT)
        const at = landGuideAt(frame, atFor(d, e, p.viewportScale))
        if (overRuler(d.guide.axis, e) || at < 0 || at > size) p.onRemoveGuide(d.frameId, d.guide.id)
        else if (at !== d.guide.at) p.onMoveGuide(d.frameId, d.guide.id, at)
    }, [])
    const lost = useCallback(() => { drag.current = null; setLive(null) }, [])

    const line = 1 / scale
    const grab = (GRAB_PX * 2) / scale
    return (
        <View testID="frame-guides-layer" style={WORLD_LAYER_STYLE} sharedTransform={sharedTransform}>
            {frames.flatMap(frame => {
                // The corner Scale preview scales about the Frame's origin.
                const off = frameDragOffsets?.get(frame.id)
                const s = off?.scale ?? 1
                const x0 = frame.x + (off?.dx ?? 0), y0 = frame.y + (off?.dy ?? 0)
                const w = (frame.width ?? NODE_WIDTH) * s, h = (frame.height ?? NODE_HEIGHT) * s
                return readFrameGuides(frame.params).map(g => {
                    const at = (live?.guideId === g.id ? live.at : g.at) * s
                    const vertical = g.axis === "x"
                    const hitId = `frame-guide-hit-${frame.id}-${g.id}`
                    const box = (t: number) => vertical
                        ? { left: x0 + at - t / 2, top: y0, width: t, height: h }
                        : { left: x0, top: y0 + at - t / 2, width: w, height: t }
                    return (
                        <React.Fragment key={`${frame.id}:${g.id}`}>
                            <View testID={`frame-guide-${frame.id}-${g.id}`} style={{ position: "absolute", ...box(line), backgroundColor: GUIDE_COLOR, pointerEvents: "none" }} />
                            {interactive && <View
                                testID={hitId}
                                style={{ position: "absolute", ...box(grab), pointerEvents: "auto", cursor: vertical ? "ew-resize" : "ns-resize" }}
                                onPointerDown={begin(frame.id, g, hitId)}
                                onPointerMove={move}
                                onPointerUp={up}
                                onLostPointerCapture={lost}
                            />}
                        </React.Fragment>
                    )
                })
            })}
        </View>
    )
})
