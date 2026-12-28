// The points box (docs/frame-points-box-design.md): with two or more points
// selected in points mode, a box around them scales and turns them together,
// as the joint box does members. It is the board's TransformOverlay, not
// modal, so only its handles take a press; VectorEditOverlay mounts it over
// the path's body and under the points, so a point wins a press over a
// handle on it. A gesture is one affine from its start, applied to the drawn
// points (pointsBoxGeometry.ts) and written as a points drag is: "live" per move,
// one "commit". The dragged edge or corner snaps as a point does, the
// selected points kept out of the targets. After a turn the box stays turned
// while the points stay as the turn left them.

import React, { useEffect, useRef, useState } from "react"
import { View } from "../../components"
import type { SharedValue } from "../../animation"
import type { VectorAnchor } from "../../graph-model"
import type { ChangePhase } from "../../utils"
import { TransformOverlay, type Transformation, type TransformGestureKind } from "../../lasso"
import { affineInvert, affineMultiply, trsAffine } from "../../pipeline-core"
import type { Bounds } from "../../frame-hierarchy"
import { memberBoxLabel } from "./FrameSnapGuides"
import { useFrameSnapApi, type AnchorSnapSession } from "./useFrameSnap"
import { pointsBoxRect, transformPoints } from "./pointsBoxGeometry"
import type { SizeLabel } from "./types"

export interface PointsBoxProps {
    pathId: string
    /** The path's points as drawn (world, through its chain and turn). */
    anchors: readonly VectorAnchor[]
    selected: ReadonlySet<number>
    /** The drawn points after a gesture, to the path's writer. */
    write: (drawn: VectorAnchor[], phase: ChangePhase) => void
    /** The box's W x H, or its angle while it turns; null when it goes. */
    onLabel: (label: SizeLabel | null) => void
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    worldScale: number
    screenToWorld: (containerX: number, containerY: number) => { x: number; y: number }
}

/** A turned box, kept while the same points stay as its commit left them. */
interface Hold {
    key: string
    points: string
    localRect: Bounds
    t: Transformation
}

const pointsKey = (anchors: readonly VectorAnchor[], selected: Iterable<number>) =>
    [...selected].sort((a, b) => a - b).map(i => anchors[i] ? `${i}:${anchors[i].x.toFixed(6)},${anchors[i].y.toFixed(6)}` : "").join(" ")

export function PointsBox({ pathId, anchors, selected, write, onLabel, viewportX, viewportY, viewportScale, worldScale, screenToWorld }: PointsBoxProps) {
    const frameSnap = useFrameSnapApi()
    const [live, setLive] = useState<Transformation | null>(null)
    // The latest live step, for the commit: a pointer-up may beat the render.
    const liveRef = useRef<Transformation | null>(null)
    const [gesture, setGesture] = useState<TransformGestureKind | null>(null)
    const holdRef = useRef<Hold | null>(null)
    // A gesture's start: its points and box, which the live writes move away
    // from (the points are redrawn moved, the box is drawn through `live`).
    const startRef = useRef<{ anchors: VectorAnchor[]; rect: Bounds; t0: Transformation } | null>(null)
    const snapRef = useRef<AnchorSnapSession | null | undefined>(undefined)

    const key = `${pathId}|${[...selected].sort((a, b) => a - b).join(",")}`
    const h = holdRef.current
    const held = h && h.key === key && h.points === pointsKey(anchors, selected) ? h : null
    const start = startRef.current
    const rect = start ? start.rect : held ? held.localRect : pointsBoxRect(anchors, selected)
    const t0: Transformation | null = start ? start.t0 : held ? held.t : rect
        ? { pivot: { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }
        : null
    const t = live ?? t0

    const labelKey = rect && t ? JSON.stringify([rect, t, gesture === "rotate"]) : ""
    const onLabelRef = useRef(onLabel)
    onLabelRef.current = onLabel
    useEffect(() => {
        onLabelRef.current(rect && t ? memberBoxLabel(rect, t, gesture === "rotate") : null)
    // labelKey stands in for rect, t and the gesture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [labelKey])
    useEffect(() => () => onLabelRef.current(null), [])

    if (!rect || !t0 || !t) return null

    const apply = (next: Transformation, phase: ChangePhase) => {
        const s = startRef.current ?? (startRef.current = { anchors: anchors.map(a => ({ ...a })), rect, t0 })
        const m = affineMultiply(trsAffine(next), affineInvert(trsAffine(s.t0)))
        const drawn = transformPoints(s.anchors, selected, m)
        write(drawn, phase)
        if (phase === "live") { liveRef.current = next; setLive(next); return }
        startRef.current = null
        liveRef.current = null
        setLive(null)
        holdRef.current = { key, points: pointsKey(drawn, selected), localRect: s.rect, t: next }
    }

    return (
        <View testID="vector-points-box" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "box-none" }}>
            <TransformOverlay
                active
                modal={false}
                allowFlip
                handleMode="full"
                pivotHandle={false}
                localRect={rect}
                transformation={t}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                worldScale={worldScale}
                screenToWorld={screenToWorld}
                onTransformationChange={(next) => apply(typeof next === "function" ? next(liveRef.current ?? t0) : next, "live")}
                onGestureCommit={() => { if (liveRef.current) apply(liveRef.current, "commit") }}
                snapPoint={frameSnap ? (wx, wy, ctrl, axes) => {
                    if (snapRef.current === undefined) snapRef.current = frameSnap.beginAnchor(pathId, [...selected]) ?? null
                    return snapRef.current ? snapRef.current.snap(wx, wy, ctrl, axes) : { x: wx, y: wy }
                } : undefined}
                onSnapEnd={() => {
                    snapRef.current?.end()
                    snapRef.current = undefined
                    setGesture(null)
                }}
                onGestureStart={setGesture}
            />
        </View>
    )
}
