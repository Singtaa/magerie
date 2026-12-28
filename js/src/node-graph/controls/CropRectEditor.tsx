// The crop window over the INPUT image's contain rect (NodePreview shows the
// upstream's output): drag the body to move (span kept), a corner to resize
// (2% min span); values snap to the params' 0.01 step. Interim writes during
// the drag, FINAL on release and capture loss. Unwired, the contain rect is
// the full square, so the window stays editable.

import React, { useMemo, useRef, useState } from "react"
import { View } from "../../components"
import { useColors } from "../../theme"
import { useNodeOutputTexture, type PlaybackStore } from "../../pipeline"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { CropRectRoles } from "./types"

const HANDLE_SIZE = 8
const HANDLE_HIT = 0.07  // a fraction of the contain rect
const MIN_SPAN = 0.02

export interface CropRectOverlayProps {
    nodeId: string
    /** Layout px. */
    size: number
    playbackStore?: PlaybackStore
    /** Its output is the crop INPUT. */
    sourceNodeId?: string
    values: { left: number; top: number; right: number; bottom: number }
    roles: CropRectRoles
    onParamChange: (key: string, value: number, phase: ChangePhase) => void
}

type CropDragMode = "body" | "corner"

const snap01 = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 100) / 100

export function CropRectOverlay({ nodeId, size, playbackStore, sourceNodeId, values, roles, onParamChange }: CropRectOverlayProps) {
    const colors = useColors()
    const inputTexId = useNodeOutputTexture(playbackStore, sourceNodeId ?? nodeId)

    const contain = useMemo(() => {
        let w = 1, h = 1
        if (inputTexId && typeof magerie !== "undefined" && magerie.gpu?.getTextureSize) {
            const dims = magerie.gpu.getTextureSize(inputTexId)
            if (dims && dims.width > 0 && dims.height > 0) { w = dims.width; h = dims.height }
        }
        const scale = size / Math.max(w, h)
        const cw = w * scale
        const ch = h * scale
        return { x: (size - cw) / 2, y: (size - ch) / 2, w: cw, h: ch }
    }, [inputTexId, size])

    const [, setTick] = useState(0)
    const dragRef = useRef<{
        mode: CropDragMode
        edgesX: "left" | "right"
        edgesY: "top" | "bottom"
        rectX: number
        rectY: number
        scale: number  // screen px per layout px (board zoom)
        startFx: number
        startFy: number
        start: { left: number; top: number; right: number; bottom: number }
        live: { left: number; top: number; right: number; bottom: number }
    } | null>(null)

    const live = dragRef.current?.live
    const left = live?.left ?? values.left
    const top = live?.top ?? values.top
    const right = live?.right ?? values.right
    const bottom = live?.bottom ?? values.bottom

    const commit = (state: { left: number; top: number; right: number; bottom: number }, mode: CropDragMode, d: NonNullable<typeof dragRef.current>, phase: ChangePhase) => {
        if (mode === "body") {
            onParamChange(roles.left, state.left, phase)
            onParamChange(roles.top, state.top, phase)
            onParamChange(roles.right, state.right, phase)
            onParamChange(roles.bottom, state.bottom, phase)
        } else {
            onParamChange(roles[d.edgesX], d.edgesX === "left" ? state.left : state.right, phase)
            onParamChange(roles[d.edgesY], d.edgesY === "top" ? state.top : state.bottom, phase)
        }
    }

    /** Ratio math, so zoom-safe. */
    const fracsFrom = (e: PointerEvent, d: { rectX: number; rectY: number; scale: number }) => {
        const px = (e.x - d.rectX) / d.scale
        const py = (e.y - d.rectY) / d.scale
        return {
            fx: (px - contain.x) / Math.max(1, contain.w),
            fy: (py - contain.y) / Math.max(1, contain.h),
        }
    }

    const handleDown = (e: PointerEvent) => {
        e.stopPropagation()
        if (e.button === 2) return
        const rect = e.currentTarget?.getScreenRect?.()
        if (!rect || rect.width <= 0) return
        const geo = { rectX: rect.x, rectY: rect.y, scale: rect.width / size }
        const { fx, fy } = fracsFrom(e, geo)

        let mode: CropDragMode | null = null
        let edgesX: "left" | "right" = "left"
        let edgesY: "top" | "bottom" = "top"
        let best = HANDLE_HIT
        for (const ex of ["left", "right"] as const) {
            for (const ey of ["top", "bottom"] as const) {
                const cxF = ex === "left" ? left : right
                const cyF = ey === "top" ? top : bottom
                const d = Math.max(Math.abs(fx - cxF), Math.abs(fy - cyF))
                if (d <= best) { best = d; mode = "corner"; edgesX = ex; edgesY = ey }
            }
        }
        if (!mode && fx > left && fx < right && fy > top && fy < bottom) mode = "body"
        if (!mode) return

        dragRef.current = {
            mode, edgesX, edgesY,
            ...geo,
            startFx: fx, startFy: fy,
            start: { left, top, right, bottom },
            live: { left, top, right, bottom },
        }
        e.currentTarget?.setPointerCapture?.()
        setTick(t => t + 1)
        commit(dragRef.current.live, mode, dragRef.current, "live")
    }

    const handleMove = (e: PointerEvent) => {
        const d = dragRef.current
        if (!d) return
        e.stopPropagation()
        const { fx, fy } = fracsFrom(e, d)
        const dx = fx - d.startFx
        const dy = fy - d.startFy
        const next = { ...d.start }
        if (d.mode === "body") {
            const spanX = d.start.right - d.start.left
            const spanY = d.start.bottom - d.start.top
            next.left = snap01(Math.max(0, Math.min(1 - spanX, d.start.left + dx)))
            next.right = snap01(next.left + spanX)
            next.top = snap01(Math.max(0, Math.min(1 - spanY, d.start.top + dy)))
            next.bottom = snap01(next.top + spanY)
        } else {
            if (d.edgesX === "left") next.left = snap01(Math.min(d.start.right - MIN_SPAN, d.start.left + dx))
            else next.right = snap01(Math.max(d.start.left + MIN_SPAN, d.start.right + dx))
            if (d.edgesY === "top") next.top = snap01(Math.min(d.start.bottom - MIN_SPAN, d.start.top + dy))
            else next.bottom = snap01(Math.max(d.start.top + MIN_SPAN, d.start.bottom + dy))
        }
        d.live = next
        setTick(t => t + 1)
        commit(next, d.mode, d, "live")
    }

    const endDrag = () => {
        const d = dragRef.current
        if (!d) return
        dragRef.current = null
        setTick(t => t + 1)
        commit(d.live, d.mode, d, "commit")
    }

    const handleUp = (e: PointerEvent) => {
        if (!dragRef.current) return
        e.stopPropagation()
        endDrag()
    }

    const X = (f: number) => contain.x + f * contain.w
    const Y = (f: number) => contain.y + f * contain.h

    const dims: Array<{ l: number; t: number; w: number; h: number }> = [
        { l: X(0), t: Y(0), w: contain.w, h: (top) * contain.h },
        { l: X(0), t: Y(bottom), w: contain.w, h: (1 - bottom) * contain.h },
        { l: X(0), t: Y(top), w: left * contain.w, h: (bottom - top) * contain.h },
        { l: X(right), t: Y(top), w: (1 - right) * contain.w, h: (bottom - top) * contain.h },
    ]

    return (
        <View
            testID={`crop-rect-${nodeId}`}
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: size,
                height: size,
            }}
            onPointerDown={handleDown}
            onPointerMove={handleMove}
            onPointerUp={handleUp}
            onLostPointerCapture={endDrag}
        >
            {dims.map((r, i) => (
                r.w > 0.5 && r.h > 0.5 ? (
                    <View
                        key={`dim-${i}`}
                        style={{
                            position: "absolute",
                            left: r.l,
                            top: r.t,
                            width: r.w,
                            height: r.h,
                            backgroundColor: "rgba(0,0,0,0.5)",  // eslint-disable-line magerie/no-raw-hex-colors -- crop mask dim, not theme chrome
                            pointerEvents: "none",
                        }}
                    />
                ) : null
            ))}
            <View
                testID={`crop-rect-window-${nodeId}`}
                style={{
                    position: "absolute",
                    left: X(left),
                    top: Y(top),
                    width: Math.max(1, (right - left) * contain.w),
                    height: Math.max(1, (bottom - top) * contain.h),
                    borderWidth: 1,
                    borderColor: colors.accent,
                    pointerEvents: "none",
                }}
            />
            {(["left", "right"] as const).map(ex => (["top", "bottom"] as const).map(ey => {
                const cxF = ex === "left" ? left : right
                const cyF = ey === "top" ? top : bottom
                return (
                    <View
                        key={`h-${ex}-${ey}`}
                        testID={ex === "left" && ey === "top" ? `crop-rect-corner-${nodeId}` : undefined}
                        style={{
                            position: "absolute",
                            left: X(cxF) - HANDLE_SIZE / 2,
                            top: Y(cyF) - HANDLE_SIZE / 2,
                            width: HANDLE_SIZE,
                            height: HANDLE_SIZE,
                            backgroundColor: colors.accent,
                            borderWidth: 1,
                            borderColor: colors.background,
                            pointerEvents: "none",
                        }}
                    />
                )
            }))}
        </View>
    )
}
