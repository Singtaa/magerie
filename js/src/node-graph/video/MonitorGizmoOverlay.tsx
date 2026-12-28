// Transform gizmo over the Video Monitor's picture, shown while the upstream
// Timeline has a video clip SELECTED and the playhead is inside it. Body drag
// moves, corners scale uniformly about the centre, the rotation handle rotates
// (Shift = 15° snap). Moves are interim (the Timeline's workingTracks), release
// commits once, Esc restores. Every edit goes through ctx.onTransformChange.
//
// Where another clip draws on top of the selected one, a CLICK on the body
// picks that clip and a DRAG still moves the selected one (Figma's drag inside
// a selection).

import React, { useRef, useState } from "react"
import { View, useContextMenuOptional } from "../../components"
import { useColors } from "../../theme"
import { useScope, useShortcut } from "../../keybindings"
import { computeContainTransform } from "../../graph-model"
import { clipRectInRaster } from "../../video"
import type { VideoGizmoContext } from "../../pipeline"
import type { ClipTransform, ClipFitMode } from "../../video"
import type { PointerEvent } from "../../styles"
import { localPointer } from "../../utils"

const HANDLE = 10        // screen-constant handle size (px)
const ROT_DIST = 24      // rotation handle distance above the top edge (px)
const PICK_SLOP = 5      // screen px a held pick may wander before it becomes a move (useDrag's dead zone)

type Region = "move" | "scale" | "rotate"

/** A move with NO buttons during a gesture means the pointerup was lost
 *  (released off-window, a same-frame race): end it so the handle never stays
 *  glued. Pure so it is unit-pinnable. */
export function gestureEndsOnButtonlessMove(buttons: number): boolean {
    return buttons === 0
}

interface DragState {
    region: Region
    startX: number
    startY: number
    start: Required<Pick<ClipTransform, "x" | "y" | "scale" | "rotation">>
    cx: number
    cy: number
    startDist: number
    startAngle: number   // degrees
    visibleWidth: number
    visibleHeight: number
    last: Partial<ClipTransform>
    /** Set while a press on the selected body that another clip covers is still
     *  undecided: released in place it picks the clip on top, moved past
     *  PICK_SLOP it moves the selected clip. Screen px of the press. */
    pendingPick?: { sx: number; sy: number }
}

/** Rotate (px, py) about the origin by `deg` (clockwise, y-down). */
function rot(px: number, py: number, deg: number): [number, number] {
    const r = (deg * Math.PI) / 180
    const c = Math.cos(r), s = Math.sin(r)
    return [px * c - py * s, px * s + py * c]
}

export function MonitorGizmoOverlay({ ctx, currentTime, bodyWidth, bodyHeight, nodeId, onPick }: {
    ctx: VideoGizmoContext
    currentTime: number
    bodyWidth: number
    bodyHeight: number
    nodeId: string
    /** The body's click pick, at a body-local point: what a click on the
     *  selected body runs when another clip is on top there. Without it such a
     *  press bubbles to the body, as before. */
    onPick?: (bodyX: number, bodyY: number) => void
}) {
    const colors = useColors()
    const ctxMenu = useContextMenuOptional()
    const dragRef = useRef<DragState | null>(null)
    const [dragging, setDragging] = useState(false)

    // Esc cancels a drag. The drag is the edit:gizmo scope, registered only
    // mid-drag; the `if (d)` keeps it from swallowing Escape otherwise.
    useScope("edit:gizmo", dragging)
    useShortcut("Escape", () => {
        const d = dragRef.current
        if (d) {
            ctx.onTransformChange({ x: d.start.x, y: d.start.y, scale: d.start.scale, rotation: d.start.rotation }, "commit")
            dragRef.current = null
            setDragging(false)
        }
    }, { enabled: dragging, scope: "edit:gizmo" })

    // Playhead gate + degenerate sizes: render nothing (zero-cost when inert).
    if (currentTime < ctx.clipRange.start || currentTime >= ctx.clipRange.end) return null
    if (bodyWidth <= 0 || bodyHeight <= 0 || ctx.raster.width <= 0 || ctx.raster.height <= 0) return null

    const vt = computeContainTransform(bodyWidth, bodyHeight, ctx.raster.width, ctx.raster.height)
    const rect = clipRectInRaster(ctx.fit, ctx.transform, ctx.sourceSize, ctx.raster)
    // Raster -> monitor body coords.
    const cx = vt.offsetX + rect.cx * vt.scale
    const cy = vt.offsetY + rect.cy * vt.scale
    const bw = rect.width * vt.scale
    const bh = rect.height * vt.scale
    const rotDeg = rect.rotationDeg

    const corners: [number, number][] = ([[-bw / 2, -bh / 2], [bw / 2, -bh / 2], [bw / 2, bh / 2], [-bw / 2, bh / 2]] as [number, number][])
        .map(([x, y]) => { const [rx, ry] = rot(x, y, rotDeg); return [cx + rx, cy + ry] })
    const [rhdx, rhdy] = rot(0, -bh / 2 - ROT_DIST, rotDeg)
    const rotHandle: [number, number] = [cx + rhdx, cy + rhdy]

    const hitRegion = (px: number, py: number): Region | null => {
        if (Math.hypot(px - rotHandle[0], py - rotHandle[1]) <= HANDLE) return "rotate"
        for (const c of corners) if (Math.hypot(px - c[0], py - c[1]) <= HANDLE) return "scale"
        const [lx, ly] = rot(px - cx, py - cy, -rotDeg)   // un-rotate into rect-local
        if (Math.abs(lx) <= bw / 2 && Math.abs(ly) <= bh / 2) return "move"
        return null
    }

    const onDown = (e: PointerEvent) => {
        // Body LAYOUT coords (utils/pointer.ts): the Monitor sits on the zoomed
        // board, and screen-px containerX/Y put every handle at 1/zoom of
        // where it is drawn.
        const { x: px, y: py } = localPointer(e)
        // Self-heal: a press while a gesture is active means the release was
        // lost; commit it, then handle this press.
        if (dragRef.current) endGesture()
        const region = hitRegion(px, py)
        if (!region) {
            // OUTSIDE the clip's rect/handles: no capture, no stopPropagation; the
            // node body routes the click (pick another clip, select or drag the node).
            return
        }
        // Right-click menu: fit/crop VERBS that apply the mode and clear the
        // manual transform ("Fit" doubles as reset).
        if (e.button === 2 && ctxMenu && ctx.onFitChange) {
            e.stopPropagation()
            const fitItem = (label: string, mode: ClipFitMode) => ({
                label, onSelect: () => ctx.onFitChange!(mode),
            })
            ctxMenu.openContextMenu([
                fitItem("Fit", "fit"),
                fitItem("Fill (crop)", "fill"),
                fitItem("Stretch", "stretch"),
                fitItem("Source (1:1)", "source"),
            ], { x: e.x, y: e.y })
            return
        }
        // A CLICK on the body where another clip draws ON TOP picks that clip; a
        // DRAG still moves the selected one (pendingPick decides on release or past
        // PICK_SLOP). Handles keep priority (they may hang outside the rect).
        let pendingPick: DragState["pendingPick"]
        if (region === "move" && ctx.topmostClipIdAt && vt.scale > 0) {
            const fx = (px - vt.offsetX) / (ctx.raster.width * vt.scale)
            const fy = (py - vt.offsetY) / (ctx.raster.height * vt.scale)
            const top = ctx.topmostClipIdAt(fx, fy, currentTime)
            if (top && top !== ctx.selectedClipId) {
                if (!onPick) return
                pendingPick = { sx: e.x, sy: e.y }
            }
        }
        e.stopPropagation()
        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
        dragRef.current = {
            region, startX: px, startY: py,
            start: {
                x: ctx.transform.x ?? 0, y: ctx.transform.y ?? 0,
                scale: ctx.transform.scale ?? 1, rotation: ctx.transform.rotation ?? 0,
            },
            cx, cy,
            startDist: Math.max(1, Math.hypot(px - cx, py - cy)),
            startAngle: (Math.atan2(py - cy, px - cx) * 180) / Math.PI,
            visibleWidth: Math.max(1, vt.visibleWidth),
            visibleHeight: Math.max(1, vt.visibleHeight),
            last: {},
            pendingPick,
        }
        setDragging(true)
    }
    const onMove = (e: PointerEvent) => {
        const d = dragRef.current
        if (!d) return
        // Lost-up catch: see gestureEndsOnButtonlessMove.
        if (gestureEndsOnButtonlessMove(e.buttons)) { endGesture(); return }
        e.stopPropagation()
        if (d.pendingPick) {
            const ddx = e.x - d.pendingPick.sx, ddy = e.y - d.pendingPick.sy
            if (ddx * ddx + ddy * ddy < PICK_SLOP * PICK_SLOP) return
            d.pendingPick = undefined   // a drag: move the selected clip
        }
        const { x: px, y: py } = localPointer(e)
        let partial: Partial<ClipTransform>
        if (d.region === "move") {
            // Raster-fraction deltas = body-px delta / letterbox (visible) size.
            partial = { x: d.start.x + (px - d.startX) / d.visibleWidth, y: d.start.y + (py - d.startY) / d.visibleHeight }
        } else if (d.region === "scale") {
            const ratio = Math.hypot(px - d.cx, py - d.cy) / d.startDist
            partial = { scale: Math.max(0.05, d.start.scale * ratio) }
        } else {
            let next = d.start.rotation + ((Math.atan2(py - d.cy, px - d.cx) * 180) / Math.PI - d.startAngle)
            if (e.shiftKey) next = Math.round(next / 15) * 15
            partial = { rotation: next }
        }
        d.last = partial
        ctx.onTransformChange(partial, "live")
    }
    // Commit once and clear. Also the lost-capture path, so a handle never
    // stays glued if capture is stolen.
    const endGesture = () => {
        const d = dragRef.current
        if (!d) return
        dragRef.current = null
        setDragging(false)
        if (!d.pendingPick) ctx.onTransformChange(d.last, "commit")
    }
    const onUp = (e: PointerEvent) => {
        const d = dragRef.current
        if (!d) return // the body owns non-handle clicks
        e.stopPropagation()
        ;(e.currentTarget as { releasePointerCapture?: () => void } | undefined)?.releasePointerCapture?.()
        endGesture()
        // Released in place over a clip drawn on top: the click picks it.
        if (d.pendingPick) onPick?.(d.startX, d.startY)
    }
    const onLostCapture = () => endGesture()

    return (
        <View
            testID={`video-gizmo-${nodeId}`}
            style={{ position: "absolute", top: 0, left: 0, width: bodyWidth, height: bodyHeight }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onLostPointerCapture={onLostCapture}
        >
            <View
                testID={`video-gizmo-rect-${nodeId}`}
                style={{
                    position: "absolute", left: cx - bw / 2, top: cy - bh / 2, width: bw, height: bh,
                    borderWidth: 1.5, borderColor: colors.accent,
                    transform: [{ rotate: `${rotDeg}deg` }], pointerEvents: "none",
                }}
            />
            {corners.map((c, i) => (
                <View
                    key={i}
                    testID={`video-gizmo-corner-${i}-${nodeId}`}
                    style={{
                        position: "absolute", left: c[0] - HANDLE / 2, top: c[1] - HANDLE / 2, width: HANDLE, height: HANDLE,
                        backgroundColor: colors.accent, borderRadius: 2, pointerEvents: "none",
                    }}
                />
            ))}
            <View
                testID={`video-gizmo-rotate-${nodeId}`}
                style={{
                    position: "absolute", left: rotHandle[0] - HANDLE / 2, top: rotHandle[1] - HANDLE / 2, width: HANDLE, height: HANDLE,
                    backgroundColor: colors.background, borderWidth: 1.5, borderColor: colors.accent, borderRadius: HANDLE / 2,
                    pointerEvents: "none",
                }}
            />
        </View>
    )
}
