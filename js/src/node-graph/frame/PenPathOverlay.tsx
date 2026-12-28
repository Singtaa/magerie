// The Pen tool's capture surface: click for a corner, drag for a curve, a
// press on the first point closes (vector/penDraft). It draws only the path
// in progress, its points and the rubber band to the pointer; the committed
// path goes to BoardVectorContent like every drawn shape, as ONE
// addVectorPath when the path is done.
//
// Points snap inside the Frame under the first press, through the same point
// session the shape tools use.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Path } from "../../components"
import type { PointerEvent } from "../../styles"
import type { SharedValue } from "../../animation"
import { generateGuid, paintToSolid } from "../../graph-model"
import type { VectorPathStyle } from "../../graph-model"
import { EMPTY_PEN_DRAFT, penBack, penClose, penPath, penPlace, penPull, stepTo45, vectorPathToSvgPath, type PenDraft, type Point } from "../../vector"
import type { VectorPath } from "../../vector"
import { useColors } from "../../theme"
import { useScope } from "../../keybindings"
import { useMemberKey } from "../nodeKeys"
import { useWorldScale } from "../hooks"
import { useFrameSnapApi } from "./useFrameSnap"
import { DEFAULT_VECTOR_STROKE, DEFAULT_VECTOR_WIDTH } from "./VectorPenOverlay"
import type { PointSnapSession } from "./types"

/** Screen px a press must travel before it pulls handles. */
const PULL_START_PX = 3
/** Screen px from the first point within which a press closes. */
const CLOSE_RADIUS_PX = 8
const POINT_SIZE_PX = 7
const CHROME_WIDTH_PX = 1

const INPUT_LAYER_TEST_ID = "pen-path-input-layer"

export interface PenPathOverlayProps {
    active: boolean
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    onPathCommit: (path: VectorPath) => void
    /** Default: white stroke, no fill. */
    pathStyle?: VectorPathStyle
}

const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
}

const FILL_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
}

function squareD(p: Point, half: number): string {
    return `M ${p.x - half} ${p.y - half} L ${p.x + half} ${p.y - half} L ${p.x + half} ${p.y + half} L ${p.x - half} ${p.y + half} Z`
}

function circleD(p: Point, r: number): string {
    return `M ${p.x - r} ${p.y} A ${r} ${r} 0 1 0 ${p.x + r} ${p.y} A ${r} ${r} 0 1 0 ${p.x - r} ${p.y} Z`
}

interface Press {
    pointerId: number
    screen: Point
    /** The pressed point, to pull from: the new one, or the first on a close. */
    closing: boolean
    pulling: boolean
}

export const PenPathOverlay = React.memo(function PenPathOverlay({
    active,
    viewportX,
    viewportY,
    viewportScale,
    subscribeScale,
    screenToWorld,
    onPathCommit,
    pathStyle,
}: PenPathOverlayProps) {
    const colors = useColors()
    const scale = useWorldScale(viewportScale, subscribeScale)

    const pathStyleRef = useRef(pathStyle)
    pathStyleRef.current = pathStyle
    const onPathCommitRef = useRef(onPathCommit)
    onPathCommitRef.current = onPathCommit

    // The draft in a ref for the handlers, mirrored to state for the render.
    const draftRef = useRef<PenDraft>(EMPTY_PEN_DRAFT)
    const [draft, setDraftState] = useState<PenDraft>(EMPTY_PEN_DRAFT)
    const setDraft = useCallback((d: PenDraft) => {
        draftRef.current = d
        setDraftState(d)
    }, [])
    const [hover, setHover] = useState<Point | null>(null)
    const pressRef = useRef<Press | null>(null)

    const frameSnap = useFrameSnapApi()
    const snapRef = useRef<PointSnapSession | null>(null)

    const newPathStyle = useCallback((): VectorPathStyle => (
        pathStyleRef.current
            ? { ...pathStyleRef.current }
            : { fill: "none", stroke: DEFAULT_VECTOR_STROKE, strokeWidth: DEFAULT_VECTOR_WIDTH }
    ), [])

    /** Commit what was drawn (two points or more) and start over. */
    const finish = useCallback(() => {
        const path = penPath(draftRef.current, generateGuid(), newPathStyle())
        snapRef.current?.end()
        snapRef.current = null
        pressRef.current = null
        setDraft(EMPTY_PEN_DRAFT)
        setHover(null)
        if (path) onPathCommitRef.current(path)
    }, [newPathStyle, setDraft])

    const stepBack = useCallback(() => {
        const back = penBack(draftRef.current)
        setDraft(back)
        if (back.anchors.length === 0) {
            snapRef.current?.end()
            snapRef.current = null
        }
    }, [setDraft])

    // A tool switch keeps what was drawn, as Figma does.
    useEffect(() => {
        if (!active && draftRef.current.anchors.length > 0) finish()
    }, [active, finish])

    // While a pen path is drafting, its keys finish it or step it back: the
    // draft is the edit:pen scope, opened after any path the editor holds, so
    // it is the newer push; any callback beats the Cmd+Z command.
    const draftOpen = active && draft.anchors.length > 0
    useScope("edit:pen", draftOpen)
    useMemberKey("pen.finish", finish, { enabled: draftOpen })
    useMemberKey("pen.stepBack", stepBack, { enabled: draftOpen })

    /** The pointer's world point as a click would place it: Shift's 45° step
     *  from the last point wins over snapping, as in Figma. */
    const placeAt = useCallback((e: PointerEvent, quiet: boolean): Point => {
        const raw = screenToWorld(e.containerX, e.containerY)
        const last = draftRef.current.anchors[draftRef.current.anchors.length - 1]
        if (e.shiftKey && last) return stepTo45(last, raw)
        return snapRef.current ? snapRef.current.snap(raw.x, raw.y, e.ctrlKey, undefined, quiet) : raw
    }, [screenToWorld])

    const nearFirst = useCallback((world: Point): boolean => {
        const d = draftRef.current
        if (d.closed || d.anchors.length < 2) return false
        const first = d.anchors[0]
        const s = (viewportScale.value as number) || 1
        return Math.hypot(world.x - first.x, world.y - first.y) * s <= CLOSE_RADIUS_PX
    }, [viewportScale])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (!active || e.button !== 0 || pressRef.current) return
        const raw = screenToWorld(e.containerX, e.containerY)
        let d = draftRef.current
        const closing = nearFirst(raw)
        if (closing) {
            d = penClose(d)
        } else {
            if (d.anchors.length === 0) {
                const fid = frameSnap?.frameAt(raw.x, raw.y)
                snapRef.current = fid ? frameSnap!.beginPoint(fid) : null
            }
            // placeAt has taken Shift's step already.
            d = penPlace(d, placeAt(e, true), false)
        }
        pressRef.current = { pointerId: e.pointerId, screen: { x: e.containerX, y: e.containerY }, closing, pulling: false }
        setDraft(d)
        setHover(null)
        magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.setPointerCapture?.()
        e.stopPropagation()
    }, [active, screenToWorld, nearFirst, frameSnap, placeAt, setDraft])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (!active) return
        const press = pressRef.current
        if (!press) {
            if (draftRef.current.anchors.length === 0 || draftRef.current.closed) return
            const raw = screenToWorld(e.containerX, e.containerY)
            setHover(nearFirst(raw) ? { ...draftRef.current.anchors[0] } : placeAt(e, false))
            return
        }
        if (press.pointerId !== e.pointerId) return
        if (!press.pulling && Math.hypot(e.containerX - press.screen.x, e.containerY - press.screen.y) < PULL_START_PX) return
        press.pulling = true
        const to = screenToWorld(e.containerX, e.containerY)
        setDraft(penPull(draftRef.current, to, !!e.altKey, !!e.shiftKey))
        e.stopPropagation()
    }, [active, screenToWorld, nearFirst, placeAt, setDraft])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        const press = pressRef.current
        if (!press || press.pointerId !== e.pointerId) return
        pressRef.current = null
        magerie.findElementByTestId(INPUT_LAYER_TEST_ID)?.releasePointerCapture?.()
        if (press.closing) finish()
        e.stopPropagation()
    }, [finish])

    const sharedTransform = useMemo(
        () => ({
            translateX: viewportX.id,
            translateY: viewportY.id,
            scale: viewportScale.id,
        }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )

    const inputLayerStyle = useMemo(
        () => ({
            ...FILL_STYLE,
            pointerEvents: (active ? "auto" : "none") as "auto" | "none",
            cursor: active ? ("crosshair" as const) : undefined,
        }),
        [active],
    )

    const style = newPathStyle()
    const stroke = paintToSolid(style.stroke) === "none" ? DEFAULT_VECTOR_STROKE : paintToSolid(style.stroke)
    const line = CHROME_WIDTH_PX / scale
    const half = (POINT_SIZE_PX / 2) / scale
    const anchors = draft.anchors
    const last = anchors[anchors.length - 1]
    const closeRing = !!hover && anchors.length >= 2 && !draft.closed && hover.x === anchors[0].x && hover.y === anchors[0].y

    let bandD = ""
    if (hover && last && !draft.closed && !pressRef.current) {
        bandD = vectorPathToSvgPath({
            id: "pen-band",
            anchors: [
                { ...last, inDx: 0, inDy: 0 },
                { x: hover.x, y: hover.y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            ],
            closed: false,
            style,
        })
    }

    return (
        <>
            <View
                testID="pen-path-layer"
                style={{ ...LAYER_STYLE, transform: [{ translateX: 0 }], transformOrigin: [0, 0] }}
                sharedTransform={sharedTransform}
            >
                {anchors.length > 0 && (
                    <Path
                        testID="pen-path-preview"
                        d={vectorPathToSvgPath({ id: "pen-draft", anchors: anchors.slice(), closed: draft.closed, style })}
                        style={{ ...FILL_STYLE, fill: "none", stroke, strokeWidth: style.strokeWidth, strokeCap: "round", strokeJoin: "round" }}
                    />
                )}
                {bandD !== "" && (
                    <Path
                        testID="pen-path-rubber-band"
                        d={bandD}
                        style={{ ...FILL_STYLE, fill: "none", stroke: colors.accent, strokeWidth: line }}
                    />
                )}
                {anchors.map((a, i) => (
                    <Path
                        key={i}
                        d={squareD(a, half)}
                        style={{ ...FILL_STYLE, fill: i === anchors.length - 1 ? colors.accent : colors.background, stroke: colors.accent, strokeWidth: line }}
                    />
                ))}
                {closeRing && (
                    <Path
                        testID="pen-path-close-ring"
                        d={circleD(anchors[0], half * 2)}
                        style={{ ...FILL_STYLE, fill: "none", stroke: colors.accent, strokeWidth: line }}
                    />
                )}
            </View>
            <View
                testID={INPUT_LAYER_TEST_ID}
                style={inputLayerStyle}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
            />
        </>
    )
})
