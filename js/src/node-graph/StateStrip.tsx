// The shared thumbnail strip for a node's ordered state sequence: the
// Flipbook's frame strip and the Frame node's state strip are the SAME surface.
// The Flipbook's testIDs, gesture thresholds, transitions, menu and scroll
// behaviour are the contract.
//
// - Domain-free: pixels arrive through `getThumbTexture`, every gesture
//   leaves through `onAction`.
// - testIDs are namespaced: `<testIDPrefix>-strip-<nodeId>`,
//   `<testIDPrefix>-thumb-<nodeId>-<i>`, `-thumb-paper-`, `-hold-chip-`,
//   `-add-`, `-insert-slot-`.
// - One gesture, three ways: press = select; horizontal past
//   REORDER_DRAG_THRESHOLD = reorder (bystanders glide aside over 120 ms, the
//   dragged cell tracks the pointer raw); vertical past
//   EXTRACT_DRAG_THRESHOLD = extract (alt = copy), only with `onExtractDrag`.
// - Thresholds are screen px; offsets handed back are screen deltas /
//   `getScale()`, so nothing drifts at zoom != 1.
// - Scrolling is NATIVE: the wheel moves the element's own scroll offset with
//   no React re-render.
//
// The extract GHOST is the parent's: it must escape the strip's
// `overflow: "hidden"` clip, sit in node coordinates, and look like consumer
// content. `onExtractDrag` / `extractDrop` report strip-local layout coords;
// the parent adds the strip origin and decides "dropped back inside = cancel".

import React, { memo, useCallback, useEffect, useRef, useState } from "react"
import { View, Text, Image, Pressable, useContextMenuOptional } from "../components"
import { useColors, useTypography } from "../theme"
import type { ViewStyle } from "../styles"

/** px */
const REORDER_DRAG_THRESHOLD = 4

/** Screen px. One-way: an extract never falls back to a reorder. */
const EXTRACT_DRAG_THRESHOLD = 24

/** Cell 0 starts here. */
const STRIP_PADDING_X = 8

/** Cell stride = thumbSize + this. */
const STRIP_GAP = 6

/** `id` is the React key AND the identity echoed in every action. */
export interface StateStripEntry {
    id: string
    /** > 1 draws an "xN" chip (the flipbook hold). */
    holdChip?: number
}

/** Strip-LOCAL layout coords (already / board scale); `x`/`y` are the
 *  ghost's top-left. */
export interface StateStripExtractDrag {
    index: number
    id: string
    x: number
    y: number
    /** Copy. */
    alt: boolean
}

export type StateStripAction =
    | { type: "select"; index: number; id: string }
    | { type: "add" }
    /** Copy this entry in place. */
    | { type: "duplicate"; index: number; id: string }
    /** An empty entry after this one. */
    | { type: "addBlank"; index: number; id: string }
    | { type: "delete"; index: number; id: string }
    | { type: "reorder"; from: number; to: number }
    | { type: "setHold"; index: number; id: string; hold: number }
    /** Coords as StateStripExtractDrag; the parent judges the landing. */
    | { type: "extractDrop"; index: number; id: string; x: number; y: number; alt: boolean }

type StripMenuRow = { label: string; onSelect: () => void; checked?: boolean; disabled?: boolean }

/** Every row is opt-in: omit a label and the row isn't built. Groups:
 *  [duplicate, addBlank] | [holds] | [delete]. */
export interface StateStripMenuConfig {
    duplicateLabel?: string
    addBlankLabel?: string
    /** Rows "x1".."xN", the current hold checked. 0 / omitted = none. */
    maxHold?: number
    deleteLabel?: string
    /** Delete is disabled at or below this many entries. Default 1. */
    minEntries?: number
}

export interface StateStripProps {
    /** E.g. "flipbook". */
    testIDPrefix: string
    nodeId: string
    entries: ReadonlyArray<StateStripEntry>
    /** Accent border. */
    activeIndex: number
    /** Defaults to `activeIndex`; the flipbook splits them so playback (which
     *  moves the highlight every tick) never scrolls the strip. */
    scrollToIndex?: number
    /** Layout px: drives max scroll and the keep-in-view clamp. */
    viewportWidth: number
    height: number
    thumbSize: number
    getScale: () => number
    /** Wins over `getThumbTexture` / `thumbFallback`; rendered pointer-inert
     *  inside the cell's clip. */
    renderThumb?: (id: string, index: number) => React.ReactNode
    /** Falsy draws the fallback. */
    getThumbTexture?: (id: string, index: number) => string | null
    /** Default "none": a blank frame reads as blank paper. */
    thumbFallback?: "none" | "index"
    /** Underlay so thumbs read like the canvas. */
    paperColor?: string
    paperOpacity?: number
    /** Bump when texture content changed under stable ids (single-layer
     *  canvases keep the id across commits). Never READ in render: it exists so
     *  the memo comparison re-runs `getThumbTexture`. Not unused. */
    revision?: number
    /** Absent = no menu; right-click still never starts a drag. */
    menu?: StateStripMenuConfig
    /** External drop target: accent border on the row. */
    isDropTarget?: boolean
    /** Cells at >= this index glide one stride aside; a placeholder marks the
     *  gap. */
    insertIndex?: number
    insertPreviewTextureId?: string
    onAction: (action: StateStripAction) => void
    /** Called on every move and with null at the end. Absent = no extract. */
    onExtractDrag?: (drag: StateStripExtractDrag | null) => void
    /** Merged over the default: pinned to the parent's bottom, full width. */
    containerStyle?: ViewStyle
}

export const StateStrip = memo(function StateStrip({
    testIDPrefix, nodeId, entries, activeIndex, scrollToIndex, viewportWidth,
    height, thumbSize, getScale, renderThumb, getThumbTexture, thumbFallback = "none",
    paperColor, paperOpacity, menu, isDropTarget, insertIndex,
    insertPreviewTextureId, onAction, onExtractDrag, containerStyle,
}: StateStripProps) {
    const colors = useColors()
    const typo = useTypography()
    const ctxMenu = useContextMenuOptional()

    const cellStride = thumbSize + STRIP_GAP
    const stripTestID = `${testIDPrefix}-strip-${nodeId}`
    const scrollIndex = scrollToIndex ?? activeIndex

    // Gesture handlers read refs, never render-time captures.
    const stateRef = useRef({ entries, stripTestID, cellStride, thumbSize, height })
    stateRef.current = { entries, stripTestID, cellStride, thumbSize, height }
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction
    const onExtractDragRef = useRef(onExtractDrag)
    onExtractDragRef.current = onExtractDrag

    // Horizontal reorder here because ReorderableList is vertical-only.
    const [dragState, setDragState] = useState<{ index: number; dx: number; dy: number; extract: boolean; alt: boolean } | null>(null)
    const dragRef = useRef<{ index: number; startX: number; startY: number; moved: boolean; extract: boolean } | null>(null)
    const stripScrollRef = useRef(0)

    const ghostPos = useCallback((index: number, dx: number, dy: number) => {
        const s = stateRef.current
        return {
            x: STRIP_PADDING_X + index * s.cellStride - stripScrollRef.current + dx,
            y: (s.height - s.thumbSize) / 2 + dy,
        }
    }, [])

    const openThumbMenuRef = useRef<(index: number, e: { x: number; y: number; stopPropagation: () => void }) => void>(() => {})
    const thumbPointerDown = useCallback((index: number, e: { x: number; y: number; button: number; stopPropagation: () => void; currentTarget?: unknown }) => {
        e.stopPropagation()
        if (e.button === 2) {
            openThumbMenuRef.current(index, e)
            return
        }
        dragRef.current = { index, startX: e.x, startY: e.y, moved: false, extract: false }
        // Capture: an extract leaves the strip, and uncaptured moves stop
        // reaching the cell at the node edge.
        const target = e.currentTarget as { setPointerCapture?: () => void } | undefined
        target?.setPointerCapture?.()
    }, [])
    const thumbPointerMove = useCallback((e: { x: number; y: number; altKey?: boolean }) => {
        const d = dragRef.current
        if (!d) return
        const screenDx = e.x - d.startX
        const screenDy = e.y - d.startY
        if (!d.extract && onExtractDragRef.current && Math.abs(screenDy) > EXTRACT_DRAG_THRESHOLD) d.extract = true
        if (!d.moved && !d.extract && Math.abs(screenDx) < REORDER_DRAG_THRESHOLD) return
        d.moved = true
        // The strip is inside the world transform: a raw screen dx as
        // translateX would drift off the cursor at zoom != 1.
        const scale = getScale() || 1
        const dx = screenDx / scale
        const dy = d.extract ? screenDy / scale : 0
        const alt = e.altKey === true
        setDragState({ index: d.index, dx, dy, extract: d.extract, alt })
        if (d.extract) {
            const id = stateRef.current.entries[d.index]?.id
            if (id !== undefined) {
                const pos = ghostPos(d.index, dx, dy)
                onExtractDragRef.current?.({ index: d.index, id, x: pos.x, y: pos.y, alt })
            }
        }
    }, [getScale, ghostPos])
    const thumbPointerUp = useCallback((e?: { altKey?: boolean; currentTarget?: unknown }) => {
        const target = e?.currentTarget as { releasePointerCapture?: () => void } | undefined
        target?.releasePointerCapture?.()
        const d = dragRef.current
        dragRef.current = null
        const s = stateRef.current
        if (!d) return
        if (!d.moved) {
            setDragState(null)
            const id = s.entries[d.index]?.id
            if (id !== undefined) onActionRef.current({ type: "select", index: d.index, id })
            return
        }
        const drag = dragState
        setDragState(null)
        if (!drag) return
        if (drag.extract) {
            onExtractDragRef.current?.(null)
            const entry = s.entries[d.index]
            if (!entry) return
            const pos = ghostPos(d.index, drag.dx, drag.dy)
            onActionRef.current({
                type: "extractDrop",
                index: d.index,
                id: entry.id,
                x: pos.x,
                y: pos.y,
                alt: (e?.altKey ?? drag.alt) === true,
            })
            return
        }
        const to = Math.max(0, Math.min(s.entries.length - 1, d.index + Math.round(drag.dx / s.cellStride)))
        if (to !== d.index) onActionRef.current({ type: "reorder", from: d.index, to })
    }, [dragState, ghostPos])
    /** Capture revoked mid-drag: abandon, so no ghost strands. */
    const thumbCaptureLost = useCallback(() => {
        dragRef.current = null
        setDragState(null)
        onExtractDragRef.current?.(null)
    }, [])

    // Hit-testing follows the scroll offset in the parent chain.
    const viewportWidthRef = useRef(viewportWidth)
    viewportWidthRef.current = viewportWidth
    const applyStripScroll = useCallback((x: number) => {
        stripScrollRef.current = x
        magerie.findElementByTestId(stateRef.current.stripTestID)?.setScrollOffset?.(x, 0)
    }, [])
    /** Content (padding + cells + add button) minus viewport. */
    const stripMaxScroll = useCallback((viewportW: number) => {
        const s = stateRef.current
        const contentW = STRIP_PADDING_X * 2 + s.entries.length * s.cellStride + s.thumbSize
        return Math.max(0, contentW - viewportW)
    }, [])
    const onStripScroll = useCallback((e: { deltaX: number; deltaY: number }) => {
        // Dominant axis, inverted (natural scrolling); vertical wheel also
        // drives it so single-axis mice reach every cell.
        const delta = Math.abs(e.deltaX) >= Math.abs(e.deltaY) ? e.deltaX : e.deltaY
        const max = stripMaxScroll(viewportWidthRef.current)
        applyStripScroll(Math.max(0, Math.min(max, stripScrollRef.current - delta)))
    }, [applyStripScroll, stripMaxScroll])
    useEffect(() => {
        const left = STRIP_PADDING_X + scrollIndex * cellStride
        // On the LAST cell keep "+" in view too, or the add-draw-add loop
        // pushes it off-screen on every add.
        const right = left + thumbSize
            + (scrollIndex === entries.length - 1 ? cellStride : 0)
        const viewportW = viewportWidth
        const max = stripMaxScroll(viewportW)
        let next = Math.min(stripScrollRef.current, max)
        if (left - next < STRIP_PADDING_X) next = Math.max(0, left - STRIP_PADDING_X)
        else if (right - next > viewportW - STRIP_PADDING_X) next = Math.min(max, right - (viewportW - STRIP_PADDING_X))
        if (next !== stripScrollRef.current) applyStripScroll(next)
    }, [scrollIndex, entries.length, viewportWidth, cellStride, thumbSize, applyStripScroll, stripMaxScroll])

    const openThumbMenu = useCallback((index: number, e: { x: number; y: number; stopPropagation: () => void }) => {
        e.stopPropagation()
        if (!ctxMenu || !menu) return
        const s = stateRef.current
        const entry = s.entries[index]
        if (!entry) return
        const id = entry.id
        const currentHold = Math.max(1, entry.holdChip ?? 1)
        const groups: StripMenuRow[][] = []
        const head: StripMenuRow[] = []
        if (menu.duplicateLabel) head.push({ label: menu.duplicateLabel, onSelect: () => onActionRef.current({ type: "duplicate", index, id }) })
        if (menu.addBlankLabel) head.push({ label: menu.addBlankLabel, onSelect: () => onActionRef.current({ type: "addBlank", index, id }) })
        if (head.length > 0) groups.push(head)
        if (menu.maxHold && menu.maxHold > 0) {
            groups.push(Array.from({ length: menu.maxHold }, (_, i) => ({
                label: `Hold x${i + 1}`,
                checked: currentHold === i + 1,
                onSelect: () => onActionRef.current({ type: "setHold", index, id, hold: i + 1 }),
            })))
        }
        if (menu.deleteLabel) {
            groups.push([{
                label: menu.deleteLabel,
                disabled: s.entries.length <= (menu.minEntries ?? 1),
                onSelect: () => onActionRef.current({ type: "delete", index, id }),
            }])
        }
        if (groups.length === 0) return
        const items: Array<StripMenuRow | { separator: true }> = []
        groups.forEach((group, gi) => {
            if (gi > 0) items.push({ separator: true as const })
            items.push(...group)
        })
        ctxMenu.openContextMenu(items, { x: e.x, y: e.y })
    }, [ctxMenu, menu])
    openThumbMenuRef.current = openThumbMenu

    // The drop commit's formula, so the gap shows where the cell lands.
    const dragTo = dragState && !dragState.extract
        ? Math.max(0, Math.min(entries.length - 1, dragState.index + Math.round(dragState.dx / cellStride)))
        : -1

    return (
        <View
            testID={stripTestID}
            onScroll={onStripScroll}
            style={{
                position: "absolute", left: 0, right: 0,
                bottom: 0, height,
                flexDirection: "row", alignItems: "center", gap: STRIP_GAP,
                paddingHorizontal: STRIP_PADDING_X,
                backgroundColor: colors.nodeBackground,
                overflow: "hidden",
                borderWidth: isDropTarget ? 2 : 0,
                borderColor: isDropTarget ? colors.accent : undefined,
                ...containerStyle,
            }}
        >
            {entries.map((entry, i) => {
                const thumbTex = getThumbTexture?.(entry.id, i)
                const isActive = i === activeIndex
                // The in-strip cell dims; the parent's ghost tracks the pointer.
                const isExtracting = dragState?.extract === true && dragState.index === i
                const dragOffset = dragState?.index === i && !dragState.extract ? dragState.dx : 0
                const reorderShift = dragState && !dragState.extract && dragState.index !== i
                    ? (i > dragState.index && i <= dragTo ? -cellStride
                        : i < dragState.index && i >= dragTo ? cellStride : 0)
                    : 0
                const insertShift = insertIndex !== undefined && i >= insertIndex ? cellStride : 0
                const hold = Math.max(1, entry.holdChip || 1)
                return (
                    <View
                        key={entry.id}
                        testID={`${testIDPrefix}-thumb-${nodeId}-${i}`}
                        style={{
                            width: thumbSize, height: thumbSize,
                            borderRadius: 4,
                            borderWidth: isActive ? 2 : 1,
                            borderColor: isActive ? colors.accent : colors.border,
                            overflow: "hidden",
                            opacity: isExtracting ? 0.3 : 1,
                            transform: dragOffset !== 0 ? [{ translateX: dragOffset }]
                                : reorderShift !== 0 ? [{ translateX: reorderShift }]
                                    : insertShift !== 0 ? [{ translateX: insertShift }] : undefined,
                            // No transition on the dragged cell (it would lag)
                            // or when idle, so the post-drop reset is instant.
                            transition: (dragState && dragState.index !== i) || insertIndex !== undefined
                                ? "transform 120ms ease-out" : undefined,
                            zIndex: dragOffset !== 0 ? 5 : 0,
                        }}
                        onPointerDown={(e) => thumbPointerDown(i, e)}
                        onPointerMove={thumbPointerMove}
                        onPointerUp={thumbPointerUp}
                        onLostPointerCapture={thumbCaptureLost}
                    >
                        {/* Underlay at its live opacity, so thumbs read like
                            the canvas (no checkerboard at 40px — too noisy). */}
                        {paperColor !== undefined && (
                            <View testID={`${testIDPrefix}-thumb-paper-${nodeId}-${i}`} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: paperColor, opacity: paperOpacity, pointerEvents: "none" }} />
                        )}
                        {renderThumb ? (
                            <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}>
                                {renderThumb(entry.id, i)}
                            </View>
                        ) : thumbTex ? (
                            <Image
                                textureId={thumbTex}
                                resizeMode="contain"
                                style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
                            />
                        ) : thumbFallback === "index" ? (
                            <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                                <Text
                                    testID={`${testIDPrefix}-thumb-label-${nodeId}-${i}`}
                                    style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, fontWeight: "semibold" }}
                                >
                                    {`${i + 1}`}
                                </Text>
                            </View>
                        ) : null}
                        {hold > 1 && (
                            <View
                                testID={`${testIDPrefix}-hold-chip-${nodeId}-${i}`}
                                // eslint-disable-next-line magerie/no-raw-hex-colors -- legibility chip over arbitrary thumb pixels, theme-independent
                                style={{ position: "absolute", right: 1, bottom: 1, paddingHorizontal: 4, height: 16, borderRadius: 4, backgroundColor: "rgba(0, 0, 0, 0.65)", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}
                            >
                                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- chip text over the black legibility pill */}
                                <Text style={{ fontSize: 12, color: "#ffffff", fontWeight: "semibold" }}>{`x${hold}`}</Text>
                            </View>
                        )}
                    </View>
                )
            })}
            <Pressable
                testID={`${testIDPrefix}-add-${nodeId}`}
                onPress={() => onActionRef.current({ type: "add" })}
                onPointerDown={(e) => e.stopPropagation()}
                style={({ hovered, pressed }) => ({
                    width: thumbSize, height: thumbSize,
                    borderRadius: 4,
                    borderWidth: 1,
                    borderColor: colors.border,
                    alignItems: "center", justifyContent: "center",
                    backgroundColor: pressed ? colors.surfacePressed : hovered ? colors.surfaceHover : "transparent",
                    // The add button glides with the cells.
                    transform: insertIndex !== undefined ? [{ translateX: cellStride }] : undefined,
                    transition: insertIndex !== undefined ? "transform 120ms ease-out" : undefined,
                })}
            >
                <Text style={{ fontSize: typo.fontSizeLg, color: colors.textSecondary }}>+</Text>
            </Pressable>
            {/* Insert gap placeholder: marks the slot an external drag will
                land in, previewing its pixels when the caller has them.
                Content-space absolute, so it rides the native scroll with
                the cells. */}
            {insertIndex !== undefined && (
                <View
                    testID={`${testIDPrefix}-insert-slot-${nodeId}`}
                    style={{
                        position: "absolute",
                        left: STRIP_PADDING_X + insertIndex * cellStride,
                        top: (height - thumbSize) / 2,
                        width: thumbSize, height: thumbSize,
                        borderRadius: 4,
                        borderWidth: 2,
                        borderColor: colors.accent,
                        overflow: "hidden",
                        backgroundColor: colors.surfaceHover,
                        pointerEvents: "none",
                    }}
                >
                    {insertPreviewTextureId ? (
                        <Image
                            textureId={insertPreviewTextureId}
                            resizeMode="contain"
                            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, opacity: 0.85, pointerEvents: "none" }}
                        />
                    ) : null}
                </View>
            )}
        </View>
    )
})
