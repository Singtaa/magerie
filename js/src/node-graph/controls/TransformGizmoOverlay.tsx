// Direct manipulation for the Transform node over its output preview: drag
// the body to translate, a corner to scale uniformly from centre (0.1..4), the
// rotate stalk to rotate (-180..180). Writes go through the param onChange
// (interim per move, FINAL on release and capture loss), so wired params stay
// dimmed and inert and curve-driven ones get THE RULE playhead writes.
//
// Zoom safety: the screen rect is captured at pointer-down and screen deltas
// divide by the derived board scale (rect.width / layout size), the
// HistogramStrip recipe. Translate maps preview px to IMAGE px by the output
// texture's contain scale (gpu.getTextureSize); unknown size is 1:1.

import React, { useMemo, useRef, useState } from "react"
import { View, Path } from "../../components"
import { useColors } from "../../theme"
import { useNodeOutputTexture, type PlaybackStore } from "../../pipeline"
import { PathBuilder } from "../../utils"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { GizmoMode, TransformGizmoRoles } from "./types"

export interface TransformGizmoOverlayProps {
    nodeId: string
    /** Preview square side in layout px. */
    size: number
    playbackStore?: PlaybackStore
    values: { translateX: number; translateY: number; scale: number; rotation: number }
    /** Wired non-curve: inert. */
    disabledKeys?: ReadonlySet<string>
    roles: TransformGizmoRoles
    onParamChange: (key: string, value: number, phase: ChangePhase) => void
}

const HANDLE_HIT = 10
const ROTATE_STALK = 16
const CORNER_SIZE = 7

/** Box-LOCAL coords (origin at centre, y down, unrotated). halfX/halfY: the
 *  image's contain rect under the transform, not a square. */
export function gizmoHitTest(localX: number, localY: number, halfX: number, halfY: number): GizmoMode {
    // Rotate handle: a knob ROTATE_STALK above the top edge center.
    const dxRot = localX
    const dyRot = localY - (-halfY - ROTATE_STALK)
    if (Math.sqrt(dxRot * dxRot + dyRot * dyRot) <= HANDLE_HIT) return "rotate"
    for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
            const dx = localX - sx * halfX
            const dy = localY - sy * halfY
            if (Math.abs(dx) <= HANDLE_HIT && Math.abs(dy) <= HANDLE_HIT) return "scale"
        }
    }
    return "translate"
}

/** Rotate a point by -deg (into an unrotated frame). */
export function unrotate(x: number, y: number, deg: number): { x: number; y: number } {
    const r = (-deg * Math.PI) / 180
    return { x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r) }
}

/** Wrap a rotation to the param's -180..180 range. */
export function wrapRotation(deg: number): number {
    let d = ((deg + 180) % 360 + 360) % 360 - 180
    if (d === -180) d = 180
    return d
}

export function TransformGizmoOverlay({ nodeId, size, playbackStore, values, disabledKeys, roles, onParamChange }: TransformGizmoOverlayProps) {
    const colors = useColors()
    const outputTexId = useNodeOutputTexture(playbackStore, nodeId)

    // Output texture dims: preview-to-image mapping and the box ASPECT.
    const imageDims = useMemo(() => {
        if (outputTexId && typeof magerie !== "undefined" && magerie.gpu?.getTextureSize) {
            const dims = magerie.gpu.getTextureSize(outputTexId)
            if (dims && dims.width > 0 && dims.height > 0) return dims
        }
        return { width: 512, height: 512 }
    }, [outputTexId])
    // Image px per preview px: the output texture contain-fits the square.
    const previewScale = size / Math.max(imageDims.width, imageDims.height)

    const [, setTick] = useState(0)
    const dragRef = useRef<{
        mode: GizmoMode
        rectX: number
        rectY: number
        scale: number  // screen px per layout px (board zoom)
        start: { tx: number; ty: number; sc: number; rot: number }
        startPx: number
        startPy: number
        startCx: number
        startCy: number
        startPointerAngle: number
        startPointerDist: number
        live: { tx: number; ty: number; sc: number; rot: number }
    } | null>(null)

    const live = dragRef.current?.live
    const tx = live?.tx ?? values.translateX
    const ty = live?.ty ?? values.translateY
    const sc = live?.sc ?? values.scale
    const rot = live?.rot ?? values.rotation

    const translateDisabled = !!(disabledKeys?.has(roles.translateX) || disabledKeys?.has(roles.translateY))
    const scaleDisabled = !!disabledKeys?.has(roles.scale)
    const rotationDisabled = !!disabledKeys?.has(roles.rotation)

    const cx = size / 2 + tx * previewScale
    const cy = size / 2 + ty * previewScale
    // Box = the image's contain rect under the current transform.
    const halfX = (imageDims.width * previewScale / 2) * sc
    const halfY = (imageDims.height * previewScale / 2) * sc

    // Box + rotate stalk, rotated by rot around (cx, cy).
    const chrome = useMemo(() => {
        const rad = (rot * Math.PI) / 180
        const rotate = (x: number, y: number) => ({
            x: cx + x * Math.cos(rad) - y * Math.sin(rad),
            y: cy + x * Math.sin(rad) + y * Math.cos(rad),
        })
        const corners = [
            rotate(-halfX, -halfY), rotate(halfX, -halfY),
            rotate(halfX, halfY), rotate(-halfX, halfY),
        ]
        const topCenter = rotate(0, -halfY)
        const knob = rotate(0, -halfY - ROTATE_STALK)
        const pb = new PathBuilder()
        pb.moveTo(corners[0].x, corners[0].y)
        for (let i = 1; i < 4; i++) pb.lineTo(corners[i].x, corners[i].y)
        pb.close()
        pb.moveTo(topCenter.x, topCenter.y)
        pb.lineTo(knob.x, knob.y)
        return { path: pb.build(), corners, knob }
    }, [cx, cy, halfX, halfY, rot])

    const commit = (state: { tx: number; ty: number; sc: number; rot: number }, mode: GizmoMode, phase: ChangePhase) => {
        if (mode === "translate") {
            onParamChange(roles.translateX, Math.round(state.tx), phase)
            onParamChange(roles.translateY, Math.round(state.ty), phase)
        } else if (mode === "scale") {
            onParamChange(roles.scale, Math.round(state.sc * 100) / 100, phase)
        } else {
            onParamChange(roles.rotation, Math.round(state.rot), phase)
        }
    }

    const handleDown = (e: PointerEvent) => {
        e.stopPropagation()
        if (e.button === 2) return
        const rect = e.currentTarget?.getScreenRect?.()
        if (!rect || rect.width <= 0) return
        const scale = rect.width / size
        // Pointer in overlay layout coords -> box-local (centered, unrotated).
        const px = (e.x - rect.x) / scale
        const py = (e.y - rect.y) / scale
        const local = unrotate(px - cx, py - cy, rot)
        let mode = gizmoHitTest(local.x, local.y, halfX, halfY)
        if (mode === "rotate" && rotationDisabled) return
        if (mode === "scale" && scaleDisabled) mode = "translate"
        if (mode === "translate" && translateDisabled) return
        const dx0 = px - cx
        const dy0 = py - cy
        dragRef.current = {
            mode,
            rectX: rect.x,
            rectY: rect.y,
            scale,
            start: { tx, ty, sc, rot },
            startPx: px,
            startPy: py,
            startCx: cx,
            startCy: cy,
            startPointerAngle: Math.atan2(dy0, dx0),
            startPointerDist: Math.max(4, Math.sqrt(dx0 * dx0 + dy0 * dy0)),
            live: { tx, ty, sc, rot },
        }
        e.currentTarget?.setPointerCapture?.()
        setTick(t => t + 1)
    }

    const handleMove = (e: PointerEvent) => {
        const d = dragRef.current
        if (!d) return
        e.stopPropagation()
        // Pointer in overlay layout coords (screen -> layout via board scale).
        const px = (e.x - d.rectX) / d.scale
        const py = (e.y - d.rectY) / d.scale
        const next = { ...d.start }
        if (d.mode === "translate") {
            next.tx = d.start.tx + (px - d.startPx) / previewScale
            next.ty = d.start.ty + (py - d.startPy) / previewScale
        } else if (d.mode === "scale") {
            const dist = Math.sqrt((px - d.startCx) ** 2 + (py - d.startCy) ** 2)
            next.sc = Math.max(0.1, Math.min(4, d.start.sc * (dist / d.startPointerDist)))
        } else {
            const angleNow = Math.atan2(py - d.startCy, px - d.startCx)
            next.rot = wrapRotation(d.start.rot + ((angleNow - d.startPointerAngle) * 180) / Math.PI)
        }
        d.live = next
        setTick(t => t + 1)
        commit(next, d.mode, "live")
    }

    const endDrag = () => {
        const d = dragRef.current
        if (!d) return
        dragRef.current = null
        setTick(t => t + 1)
        commit(d.live, d.mode, "commit")
    }

    const handleUp = (e: PointerEvent) => {
        if (!dragRef.current) return
        e.stopPropagation()
        endDrag()
    }

    return (
        <View
            testID={`transform-gizmo-${nodeId}`}
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: size,
                height: size,
                // No overflow clip: at scale 1 the box IS the image rect, so
                // the rotate knob rides above the preview edge. hitSlop keeps
                // it grabbable there.
                hitSlop: 24,
            }}
            onPointerDown={handleDown}
            onPointerMove={handleMove}
            onPointerUp={handleUp}
            onLostPointerCapture={endDrag}
        >
            <Path
                testID={`transform-gizmo-box-${nodeId}`}
                d={chrome.path}
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    stroke: colors.accent,
                    strokeWidth: 1.5,
                    fill: "none",
                    opacity: translateDisabled ? 0.4 : 0.9,
                    pointerEvents: "none",
                }}
            />
            {chrome.corners.map((c, i) => (
                <View
                    key={`corner-${i}`}
                    testID={i === 0 ? `transform-gizmo-corner-${nodeId}` : undefined}
                    style={{
                        position: "absolute",
                        left: c.x - CORNER_SIZE / 2,
                        top: c.y - CORNER_SIZE / 2,
                        width: CORNER_SIZE,
                        height: CORNER_SIZE,
                        backgroundColor: colors.accent,
                        borderWidth: 1,
                        borderColor: colors.background,
                        opacity: scaleDisabled ? 0.4 : 1,
                        pointerEvents: "none",
                    }}
                />
            ))}
            <View
                testID={`transform-gizmo-rotate-${nodeId}`}
                style={{
                    position: "absolute",
                    left: chrome.knob.x - 5,
                    top: chrome.knob.y - 5,
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    backgroundColor: colors.accent,
                    borderWidth: 1,
                    borderColor: colors.background,
                    opacity: rotationDisabled ? 0.4 : 1,
                    pointerEvents: "none",
                }}
            />
        </View>
    )
}
