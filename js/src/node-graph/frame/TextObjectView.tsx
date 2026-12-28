// One committed text object, for both hosts: TextToolOverlay (wild text) and
// VectorPenOverlay's per-frame lists (a Frame MEMBER, so it interleaves by
// tree order and clips to the frame).
//
// A member's override mirrors the raster exactly (`paintTextMember`): the
// block ORIGIN maps through the state TRS, then rotation+scale apply about
// that mapped origin (transformOrigin [0,0]). Written out, the ctx does
// `translate(pivot+t) * R * S * translate(-pivot)` and draws the block at its
// local origin, so a glyph at origin+e lands at M(origin) + R*S*e - which is
// "place at M(origin), then R*S about that point". Keep the two in step: if
// this drifts, baked video stops matching the board preview.

import React, { useRef, useState } from "react"
import { View, Text, isPrimaryPress, isContextClick } from "../../components"
import type { PointerEvent, FontWeight } from "../../styles"
import type { SharedValue } from "../../animation"
import type { TextObject } from "../../graph-model"
import { textMemberPlacement } from "./frameMemberPlacement"
import { pressTime, isDoublePress } from "../../utils"
import type { PressTime, ChangePhase } from "../../utils"
import { useFrameSnapApi, dragSnap, type DragSnap, type GroupDragMembers } from "./useFrameSnap"
import { MemberBox } from "./MemberChrome"
import { useFrameHovered, type FrameHover } from "./frameHover"

/** Screen px. */
export const TEXT_DRAG_THRESHOLD_PX = 3
export const TEXT_OBJECT_TEST_ID_PREFIX = "text-object-"
const DOUBLE_PRESS_MS = 350

/** Shared with the edit input, so the field lines up with the glyphs. */
export function textStyleOf(t: Pick<TextObject, "fontFamily" | "fontSize" | "color" | "fontWeight" | "italic" | "align">) {
    return {
        fontFamily: t.fontFamily,
        fontSize: t.fontSize,
        color: t.color,
        fontWeight: (t.fontWeight ?? 400) as FontWeight,
        fontStyle: (t.italic ? "italic" : "normal") as "italic" | "normal",
        textAlign: (t.align ?? "left") as "left" | "center" | "right",
        // Multi-line text must reserve descenders (the BodyText rule).
        textBoxTrim: "none" as const,
    }
}

export interface TextStateOverride {
    transform?: {
        pivot: { x: number; y: number }
        translate: { x: number; y: number }
        scale: { x: number; y: number }
        rotation: number
    }
    opacity?: number
    visible?: boolean
}

export interface TextObjectViewProps {
    t: TextObject
    interactive: boolean
    selected: boolean
    accentColor: string
    /** Read at EVENT time. Absent = 1 (no viewport). */
    viewportScale?: SharedValue<number>
    /** additive: Shift held. */
    /** `deep`: Cmd/Ctrl, which picks a grouped text itself (#993). */
    onSelect: (id: string, additive?: boolean, deep?: boolean, at?: PressTime) => void
    onBeginEdit: (id: string) => void
    /** "live" previews each move; "commit" records one undo entry. */
    /** `deep`: Cmd/Ctrl held at the press, which moves a grouped text alone (#993). */
    onMove: (id: string, x: number, y: number, phase: ChangePhase, deep?: boolean) => void
    /** A grouped text's drag snaps its group's box (#993); absent for wild text. */
    groupDragMembers?: GroupDragMembers
    onLayout?: (id: string, rect: { x: number; y: number; width: number; height: number }) => void
    /** Absent: wild text at its world x/y. `localX/localY` are the block origin in the space the override lives in
     *  (frame-local); `offsetX/offsetY` are added AFTER the TRS maps it - 0
     *  inside a clip box (already at the frame rect), the frame origin in the
     *  flat world-space branch. */
    localX?: number
    localY?: number
    offsetX?: number
    offsetY?: number
    override?: TextStateOverride
    keepMounted?: boolean
    /** A Frame member's hover outline (frameHover); absent for wild text. */
    hover?: FrameHover
}

export const TextObjectView = React.memo(function TextObjectView({
    t, interactive, selected, accentColor, viewportScale,
    onSelect, onBeginEdit, onMove, onLayout, groupDragMembers,
    localX, localY, offsetX = 0, offsetY = 0, override, keepMounted, hover,
}: TextObjectViewProps) {
    const frameSnap = useFrameSnapApi()
    const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number; moved: boolean; lastX: number; lastY: number; snap: DragSnap } | null>(null)
    const lastTapRef = useRef<PressTime | null>(null)
    const [dragging, setDragging] = useState(false)
    const hovered = useFrameHovered(hover, t.id)
    const testID = TEXT_OBJECT_TEST_ID_PREFIX + t.id

    const handleDown = (e: PointerEvent) => {
        if (!interactive) return
        // Only the left button drags. A right press picks the text when it
        // isn't picked yet and goes on to the board's menu.
        if (!isPrimaryPress(e)) {
            if (isContextClick(e) && !selected) onSelect(t.id, false, e.metaKey || e.ctrlKey, pressTime(e))
            return
        }
        hover?.press()
        dragRef.current = { startX: e.x, startY: e.y, originX: t.x, originY: t.y, moved: false, lastX: t.x, lastY: t.y, snap: dragSnap(frameSnap, t.id, e, groupDragMembers) }
        magerie.findElementByTestId(testID)?.setPointerCapture?.()
        e.stopPropagation()
    }
    const handleMove = (e: PointerEvent) => {
        if (e.buttons === 0) hover?.modifiers(e.metaKey || e.ctrlKey)
        const d = dragRef.current
        if (!d) return
        const scale = (viewportScale?.value as number) || 1
        const dx = (e.x - d.startX) / scale
        const dy = (e.y - d.startY) / scale
        if (!d.moved && dx * dx + dy * dy < TEXT_DRAG_THRESHOLD_PX * TEXT_DRAG_THRESHOLD_PX) return
        if (!d.moved) setDragging(true)
        d.moved = true
        const sn = d.snap.snap(dx, dy, e)
        d.lastX = d.originX + sn.dx
        d.lastY = d.originY + sn.dy
        onMove(t.id, d.lastX, d.lastY, "live", d.snap.deep)
        e.stopPropagation()
    }
    const handleUp = (e: PointerEvent) => {
        const d = dragRef.current
        dragRef.current = null
        setDragging(false)
        magerie.findElementByTestId(testID)?.releasePointerCapture?.()
        if (!d) return
        if (d.moved) {
            onMove(t.id, d.lastX, d.lastY, "commit", d.snap.deep)
            d.snap.end()
            e.stopPropagation()
            return
        }
        d.snap.end()
        // Event times, so a busy main thread can't split a double press.
        const at = pressTime(e)
        if (isDoublePress(lastTapRef.current, at, DOUBLE_PRESS_MS)) {
            lastTapRef.current = null
            onBeginEdit(t.id)
        } else {
            lastTapRef.current = at
            onSelect(t.id, e.shiftKey, e.metaKey || e.ctrlKey, at)
        }
        e.stopPropagation()
    }
    const handleLost = () => {
        const d = dragRef.current
        dragRef.current = null
        setDragging(false)
        if (d?.moved) onMove(t.id, d.lastX, d.lastY, "commit", d.snap.deep)
        d?.snap.end()
    }

    const p = textMemberPlacement(t, localX, localY, offsetX, offsetY, override)
    // In the native playback lane a hidden member still MOUNTS, or the lane
    // has nothing to show when the animation brings it back.
    if (p.hidden && !keepMounted) return null

    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                left: p.left,
                top: p.top,
                // Explicit box: maxWidth => width (wrap), boxHeight => fixed
                // height with the text top-aligned + clipped.
                ...(t.maxWidth ? { width: t.maxWidth } : {}),
                ...(t.boxHeight ? { height: t.boxHeight, overflow: "hidden" as const } : {}),
                opacity: p.hidden ? 0 : p.opacity,
                ...(p.transform ? { transform: p.transform, transformOrigin: p.transformOrigin } : {}),
                pointerEvents: interactive && !p.hidden ? "auto" : "none",
            }}
            onPointerDown={handleDown}
            onPointerMove={handleMove}
            onPointerUp={handleUp}
            onLostPointerCapture={handleLost}
            onPointerEnter={hover ? (e: PointerEvent) => { if (e.buttons === 0) hover.enter(t.id) } : undefined}
            onPointerLeave={hover ? () => hover.leave(t.id) : undefined}
            onLayout={onLayout
                ? (e: { x: number; y: number; width: number; height: number }) =>
                    onLayout(t.id, { x: t.x, y: t.y, width: e.width, height: e.height })
                : undefined}
        >
            {/* A width so area text wraps AND textAlign has a box. */}
            <Text style={{ ...textStyleOf(t), ...(t.maxWidth ? { width: t.maxWidth } : {}) }}>{t.text}</Text>
            {(selected || dragging) && <MemberBox testID={`text-object-bounds-${t.id}`} color={accentColor} />}
            {interactive && hovered && !selected && !dragging && <MemberBox testID={`frame-hover-${t.id}`} color={accentColor} />}
        </View>
    )
})
