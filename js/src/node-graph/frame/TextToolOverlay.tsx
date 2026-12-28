// The Text tool's capture, render and inline-edit surface, structured like
// VectorPenOverlay. Committed texts render in a sharedTransform world layer,
// so pan/zoom is GPU-only.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, TextInput } from "../../components"
import type { PointerEvent, FontWeight, CursorStyle } from "../../styles"
import type { SharedValue } from "../../animation"
import { generateGuid } from "../../graph-model"
import type { TextObject } from "../../graph-model"
import type { TextToolDefaults } from "../types"
import { useWorldScale, type TextStylePatch } from "../hooks"
import { useFrameMeasureShown } from "./useFrameSnap"
import { TextFormatToolbar, FontDropdownPanel, ColorPopoverPanel, TEXT_TOOLBAR_BAR_HEIGHT, type ToolbarPanel } from "./TextFormatToolbar"
import { useColors } from "../../theme"
import { TextObjectView, textStyleOf, TEXT_OBJECT_TEST_ID_PREFIX } from "./TextObjectView"
import type { ChangePhase } from "../../utils"

/** Screen px, constant at any zoom. */
const TOOLBAR_OFFSET_PX = 42
/** Clears the transform box's rotate handle and stem (28 + 6 + slop). Same as
 *  VECTOR_TOOLBAR_TRANSFORM_CLEARANCE_PX. */
const TOOLBAR_TRANSFORM_CLEARANCE_PX = 38

/** The toolbar centres in this box: wider than the bar, and a REAL size (a
 *  zero-size anchor stops its children getting pointer events). Same contract
 *  as VECTOR_TOOLBAR_ANCHOR_WIDTH. */
const TOOLBAR_ANCHOR_WIDTH = 460

const PLACEMENT_LAYER_TEST_ID = "text-input-layer"
const COMMIT_CATCHER_TEST_ID = "text-commit-catcher"
const TEXT_EDIT_INPUT_TEST_ID = "text-edit-input"

/** Screen px. */
const DRAG_THRESHOLD_PX = 3

export interface TextToolOverlayProps {
    active: boolean
    /** Pointer tool: committed texts are pickable. */
    interactive: boolean
    texts: TextObject[]
    selectedTextIds: Set<string>
    /** Its static <Text> is hidden. */
    editingTextId: string | null
    defaults: TextToolDefaults
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    /** This overlay is memoized, so a render-time `viewportScale.value` read
     *  would freeze; `useWorldScale` re-renders only this overlay per zoom
     *  tick. */
    subscribeScale: (listener: () => void) => () => void
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    /** Created locally and in edit; not yet committed. */
    onCreate: (text: TextObject) => void
    onSelect: (id: string) => void
    onBeginEdit: (id: string) => void
    /** Blur, Escape or click-away. Empty text deletes. */
    onCommitText: (id: string, text: string) => void
    /** "live" previews. */
    onMove: (id: string, x: number, y: number, phase: ChangePhase) => void
    /** "live" previews. */
    onResize: (id: string, patch: { x?: number; y?: number; maxWidth?: number; boxHeight?: number }, phase: ChangePhase) => void
    /** "live" previews; "commit" records and updates the defaults. */
    onStyle: (id: string, patch: TextStylePatch, phase: ChangePhase) => void
    /** For the transform handles. Wild text only: frame members report from
     *  the vector overlay's mounts. */
    onObjectLayoutExternal?: (id: string, rect: { x: number; y: number; width: number; height: number }) => void
    /** Its selection border yields to the transform box. */
    boxTargetTextId?: string | null
    /** THE STATES RULE: a non-base state is active, and the box writes base
     *  geometry, so it must not mount (as anchor editing for paths). */
    suppressResizeBox?: boolean
    /** The toolbar lifts clear of the transform box's rotate handle. */
    transformChromeUp?: boolean
}

const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
}

/** World units, in the render style, so the edit input and resize box track
 *  the committed <Text>. Counts explicit newlines only; area text wraps at its
 *  fixed width. */
function measureBlock(t: { text: string; fontFamily: string; fontSize: number; fontWeight?: number; italic?: boolean }): { width: number; lineHeight: number; height: number } {
    const style = {
        fontFamily: t.fontFamily,
        fontSize: t.fontSize,
        fontWeight: (t.fontWeight ?? 400) >= 600 ? magerie.FontWeight.Bold : magerie.FontWeight.Regular,
        fontStyle: t.italic ? 1 : 0,
        osTextScale: false,
    }
    const lines = t.text.length ? t.text.split("\n") : [" "]
    let width = 0
    let lineHeight = t.fontSize * 1.2
    for (const line of lines) {
        const m = magerie.measureText(line.length ? line : " ", style)
        if (m) { width = Math.max(width, m.width); lineHeight = Math.max(lineHeight, m.height) }
    }
    return { width, lineHeight, height: lineHeight * lines.length }
}

/** The edit input's fallback. */
function measureTextWidth(text: string, t: Pick<TextObject, "fontFamily" | "fontSize" | "fontWeight" | "italic">): number {
    return measureBlock({ text, fontFamily: t.fontFamily, fontSize: t.fontSize, fontWeight: t.fontWeight, italic: t.italic }).width
}

const RESIZE_HANDLE_PX = 9
const MIN_TEXT_BOX = 16

/** fx/fy: position fraction (0, 0.5, 1); the flags: edges it drives. */
interface ResizeSpec { key: string; fx: number; fy: number; l?: boolean; r?: boolean; tp?: boolean; bt?: boolean; cursor: CursorStyle }
const RESIZE_HANDLES: ResizeSpec[] = [
    { key: "tl", fx: 0, fy: 0, l: true, tp: true, cursor: "move" },
    { key: "tm", fx: 0.5, fy: 0, tp: true, cursor: "ns-resize" },
    { key: "tr", fx: 1, fy: 0, r: true, tp: true, cursor: "move" },
    { key: "ml", fx: 0, fy: 0.5, l: true, cursor: "ew-resize" },
    { key: "mr", fx: 1, fy: 0.5, r: true, cursor: "ew-resize" },
    { key: "bl", fx: 0, fy: 1, l: true, bt: true, cursor: "move" },
    { key: "bm", fx: 0.5, fy: 1, bt: true, cursor: "ns-resize" },
    { key: "br", fx: 1, fy: 1, r: true, bt: true, cursor: "move" },
]

/** Moves only the handle's edges; the opposite edge stays. */
function applyBoxResize(spec: ResizeSpec, box: { x: number; y: number; w: number; h: number }, dx: number, dy: number): { x: number; y: number; maxWidth: number; boxHeight: number } {
    let x = box.x
    let y = box.y
    let w = box.w
    let h = box.h
    if (spec.l) { w = Math.max(MIN_TEXT_BOX, box.w - dx); x = box.x + (box.w - w) }
    if (spec.r) { w = Math.max(MIN_TEXT_BOX, box.w + dx) }
    if (spec.tp) { h = Math.max(MIN_TEXT_BOX, box.h - dy); y = box.y + (box.h - h) }
    if (spec.bt) { h = Math.max(MIN_TEXT_BOX, box.h + dy) }
    return { x, y, maxWidth: w, boxHeight: h }
}

interface CommittedTextsLayerProps {
    texts: TextObject[]
    interactive: boolean
    skipId: string | null
    selectedIds: Set<string>
    boxTargetTextId?: string | null
    accentColor: string
    viewportScale: SharedValue<number>
    onSelect: (id: string) => void
    onBeginEdit: (id: string) => void
    onMove: (id: string, x: number, y: number, phase: ChangePhase) => void
    onObjectLayout?: (id: string, rect: { x: number; y: number; width: number; height: number }) => void
}

const CommittedTextsLayer = React.memo(function CommittedTextsLayer({
    texts,
    interactive,
    skipId,
    selectedIds,
    boxTargetTextId,
    accentColor,
    viewportScale,
    onSelect,
    onBeginEdit,
    onMove,
    onObjectLayout,
}: CommittedTextsLayerProps) {
    return (
        <>
            {texts.map(t => {
                if (t.id === skipId) return null
                // Frame members render in the vector overlay, in their clip box
                // and tree order.
                if (t.frameId) return null
                return (
                    <TextObjectView
                        key={t.id}
                        t={t}
                        interactive={interactive}
                        selected={interactive && selectedIds.has(t.id) && t.id !== boxTargetTextId}
                        accentColor={accentColor}
                        viewportScale={viewportScale}
                        onSelect={onSelect}
                        onBeginEdit={onBeginEdit}
                        onMove={onMove}
                        onLayout={onObjectLayout}
                    />
                )
            })}
        </>
    )
})

export const TextToolOverlay = React.memo(function TextToolOverlay({
    active,
    interactive,
    texts,
    selectedTextIds,
    editingTextId,
    defaults,
    viewportX,
    viewportY,
    viewportScale,
    subscribeScale,
    screenToWorld,
    onCreate,
    onSelect,
    onBeginEdit,
    onCommitText,
    onMove,
    onResize,
    onStyle,
    onObjectLayoutExternal,
    boxTargetTextId,
    suppressResizeBox,
    transformChromeUp,
}: TextToolOverlayProps) {
    const colors = useColors()
    const worldScale = useWorldScale(viewportScale, subscribeScale)
    // Alt measure up: the bar steps aside (it would sit on the red runs).
    const measuring = useFrameMeasureShown()
    const fonts = useMemo(() => {
        try { return magerie.getAvailableSystemFonts?.() ?? [] } catch { return [] }
    }, [])
    const defaultsRef = useRef(defaults)
    defaultsRef.current = defaults
    const onCreateRef = useRef(onCreate)
    onCreateRef.current = onCreate
    const onCommitTextRef = useRef(onCommitText)
    onCommitTextRef.current = onCommitText

    const editingObject = editingTextId ? texts.find(t => t.id === editingTextId) ?? null : null

    // Over the edited object, or the single selection. Only while Text or
    // Pointer is up: the selection survives other tools, but the bar takes
    // hits and would eat strokes near the object.
    const toolbarTargetId = (active || interactive)
        ? (editingTextId
            ?? (selectedTextIds.size === 1 ? (selectedTextIds.values().next().value as string) : null))
        : null
    const toolbarObject = toolbarTargetId ? texts.find(t => t.id === toolbarTargetId) ?? null : null
    const onStyleRef = useRef(onStyle)
    onStyleRef.current = onStyle

    // Dragging a handle makes the object explicit area text (maxWidth +
    // boxHeight), which gives alignment room to work.
    const resizeTargetId = interactive && !editingTextId && !suppressResizeBox && selectedTextIds.size === 1
        ? (selectedTextIds.values().next().value as string)
        : null
    const resizeCandidate = resizeTargetId ? texts.find(t => t.id === resizeTargetId) ?? null : null
    // No reflow handles on a rotated block: they're axis-aligned.
    const resizeObject = resizeCandidate && !resizeCandidate.rotation ? resizeCandidate : null
    const resizeDragRef = useRef<{ startX: number; startY: number; box: { x: number; y: number; w: number; h: number } } | null>(null)
    const onResizeRef = useRef(onResize)
    onResizeRef.current = onResize

    // The selection border is this rect, so the handles sit on it:
    // measureBlock is an estimate that drifts a few px.
    const renderedRectsRef = useRef<Map<string, { w: number; h: number }>>(new Map())
    // Measured width (point text has no other source), else the wrap width.
    const toolbarBlockWidth = toolbarObject
        ? (renderedRectsRef.current.get(toolbarObject.id)?.w ?? toolbarObject.maxWidth ?? 0)
        : 0

    const [, setRectVersion] = useState(0)
    const onObjectLayoutExternalRef = useRef(onObjectLayoutExternal)
    onObjectLayoutExternalRef.current = onObjectLayoutExternal
    const handleCommittedLayout = useCallback((id: string, rect: { x: number; y: number; width: number; height: number }) => {
        onObjectLayoutExternalRef.current?.(id, rect)
        const prev = renderedRectsRef.current.get(id)
        if (!prev || Math.abs(prev.w - rect.width) > 0.5 || Math.abs(prev.h - rect.height) > 0.5) {
            renderedRectsRef.current.set(id, { w: rect.width, h: rect.height })
            setRectVersion(v => v + 1)
        }
    }, [])

    useEffect(() => {
        const ids = new Set(texts.map(t => t.id))
        for (const k of Array.from(renderedRectsRef.current.keys())) {
            if (!ids.has(k)) renderedRectsRef.current.delete(k)
        }
    }, [texts])

    // Wrapped area text renders taller than measureBlock's estimate; the
    // commit-catcher hole must cover the real rect.
    const editMeasuredHRef = useRef(0)
    useEffect(() => {
        editMeasuredHRef.current = 0
    }, [editingTextId])
    const handleEditFieldLayout = useCallback((e: { x: number; y: number; width: number; height: number }) => {
        if (Math.abs(e.height - editMeasuredHRef.current) > 0.5) {
            editMeasuredHRef.current = e.height
            setRectVersion(v => v + 1)
        }
    }, [])

    // Closes when the target changes.
    const [toolbarPanel, setToolbarPanel] = useState<ToolbarPanel>(null)
    useEffect(() => {
        setToolbarPanel(null)
    }, [toolbarTargetId])
    const toggleToolbarPanel = useCallback((panel: Exclude<ToolbarPanel, null>) => {
        setToolbarPanel(p => (p === panel ? null : panel))
    }, [])

    // Here so the commit-catcher, Escape and blur commit the same text.
    const [editBuffer, setEditBuffer] = useState("")
    const editBufferRef = useRef(editBuffer)
    editBufferRef.current = editBuffer
    const committedRef = useRef(false)
    const editingIdRef = useRef(editingTextId)
    editingIdRef.current = editingTextId

    useEffect(() => {
        if (editingTextId) {
            const obj = texts.find(t => t.id === editingTextId)
            setEditBuffer(obj?.text ?? "")
            committedRef.current = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editingTextId])

    const commit = useCallback(() => {
        const id = editingIdRef.current
        if (!id || committedRef.current) return
        committedRef.current = true
        onCommitTextRef.current(id, editBufferRef.current)
    }, [])

    // Another tool commits the edit, so the editor never lingers inert.
    useEffect(() => {
        if (editingTextId && !active && !interactive) commit()
    }, [active, interactive, editingTextId, commit])

    const handlePlacementDown = useCallback((e: PointerEvent) => {
        if (!active) return
        if (e.button !== 0) return
        const world = screenToWorld(e.containerX, e.containerY)
        const d = defaultsRef.current
        const obj: TextObject = {
            id: generateGuid(),
            x: world.x,
            y: world.y,
            text: "",
            fontFamily: d.fontFamily,
            fontSize: d.fontSize,
            color: d.color,
            ...(d.fontWeight !== 400 ? { fontWeight: d.fontWeight } : {}),
            ...(d.italic ? { italic: true } : {}),
        }
        onCreateRef.current(obj)
        e.stopPropagation()
    }, [active, screenToWorld])

    const sharedTransform = useMemo(
        () => ({
            translateX: viewportX.id,
            translateY: viewportY.id,
            scale: viewportScale.id,
        }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )

    const placementActive = active && !editingTextId
    const inputLayerStyle = useMemo(
        () => ({
            position: "absolute" as const,
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            pointerEvents: (placementActive ? "auto" : "none") as "auto" | "none",
            cursor: placementActive ? ("text" as const) : undefined,
        }),
        [placementActive],
    )

    const editWidth = editingObject
        ? (editingObject.maxWidth ?? Math.max(editingObject.fontSize, measureTextWidth(editBuffer, editingObject) + editingObject.fontSize * 0.6 + 2))
        : 0
    // The measured block counts a trailing newline, so Enter shows the new line
    // at once.
    const editBlock = editingObject
        ? measureBlock({ text: editBuffer, fontFamily: editingObject.fontFamily, fontSize: editingObject.fontSize, fontWeight: editingObject.fontWeight, italic: editingObject.italic })
        : null
    const editHeight = editingObject && editBlock
        ? Math.max(editingObject.boxHeight ?? 0, editBlock.height, editingObject.fontSize * 1.3)
        : 0

    // Bottom to top: placement catcher, commit-catcher, world container. The
    // input sits above the catcher, so a click in it places the caret.
    return (
        <>
            <View
                testID={PLACEMENT_LAYER_TEST_ID}
                style={inputLayerStyle}
                onPointerDown={handlePlacementDown}
            />
            <View
                testID="text-objects-layer"
                style={{
                    ...LAYER_STYLE,
                    transform: [{ translateX: 0 }],
                    transformOrigin: [0, 0],
                }}
                sharedTransform={sharedTransform}
            >
                <CommittedTextsLayer
                    texts={texts}
                    interactive={interactive}
                    skipId={editingTextId}
                    selectedIds={selectedTextIds}
                    boxTargetTextId={boxTargetTextId}
                    accentColor={colors.accent}
                    viewportScale={viewportScale}
                    onSelect={onSelect}
                    onBeginEdit={onBeginEdit}
                    onMove={onMove}
                    onObjectLayout={handleCommittedLayout}
                />
                {/* Four bands tile the board AROUND the input, so no hit-test
                    z-order is involved: a click elsewhere commits. */}
                {editingObject && (() => {
                    const B = 100000
                    const ix = editingObject.x
                    const iy = editingObject.y
                    const iw = editWidth
                    const ih = Math.max(editHeight, editMeasuredHRef.current)
                    const bands = [
                        { k: "t", left: -B, top: -B, width: 2 * B, height: B + iy },
                        { k: "b", left: -B, top: iy + ih, width: 2 * B, height: B },
                        { k: "l", left: -B, top: iy, width: B + ix, height: ih },
                        { k: "r", left: ix + iw, top: iy, width: B, height: ih },
                    ]
                    return bands.map(b => (
                        <View
                            key={b.k}
                            testID={`${COMMIT_CATCHER_TEST_ID}-${b.k}`}
                            style={{ position: "absolute", left: b.left, top: b.top, width: b.width, height: b.height, pointerEvents: "auto" }}
                            onPointerDown={(e: PointerEvent) => { commit(); e.stopPropagation() }}
                        />
                    ))
                })()}
                {/* Without a handler the click falls through to the commit bands. */}
                {editingObject && (
                    <View
                        style={{ position: "absolute", left: editingObject.x, top: editingObject.y, pointerEvents: "auto" }}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        onLayout={handleEditFieldLayout}
                    >
                        <TextInput
                            testID={TEXT_EDIT_INPUT_TEST_ID}
                            value={editBuffer}
                            multiline
                            autoFocus
                            onChangeText={setEditBuffer}
                            onBlur={commit}
                            onKeyDown={(ev) => {
                                if (ev.key === "Escape") {
                                    ev.preventDefault()
                                    ev.stopPropagation()
                                    commit()
                                }
                            }}
                            style={{
                                width: editWidth,
                                minHeight: editHeight,
                                paddingHorizontal: 0,
                                paddingVertical: 0,
                                backgroundColor: "transparent",
                                ...textStyleOf(editingObject),
                                fontWeight: (editingObject.fontWeight ?? 400),
                                // The native default caret is white, gone on a white frame.
                                cursorColor: editingObject.color,
                            }}
                        />
                    </View>
                )}
                {resizeObject && (() => {
                    const block = measureBlock(resizeObject)
                    const rr = renderedRectsRef.current.get(resizeObject.id)
                    const box = {
                        x: resizeObject.x,
                        y: resizeObject.y,
                        w: resizeObject.maxWidth ?? rr?.w ?? block.width,
                        h: resizeObject.boxHeight ?? rr?.h ?? block.height,
                    }
                    const scale = worldScale || 1
                    const hs = RESIZE_HANDLE_PX / scale
                    const objId = resizeObject.id
                    return RESIZE_HANDLES.map(spec => {
                        const tid = `text-resize-${spec.key}`
                        return (
                            <View
                                key={spec.key}
                                testID={tid}
                                style={{
                                    position: "absolute",
                                    left: box.x + spec.fx * box.w - hs / 2,
                                    top: box.y + spec.fy * box.h - hs / 2,
                                    width: hs,
                                    height: hs,
                                    borderRadius: 2 / scale,
                                    // eslint-disable-next-line magerie/no-raw-hex-colors -- white resize handle for contrast over arbitrary board content
                                    backgroundColor: "#ffffff",
                                    borderWidth: 1 / scale,
                                    borderColor: colors.accent,
                                    pointerEvents: "auto",
                                    cursor: spec.cursor,
                                }}
                                onPointerDown={(e: PointerEvent) => {
                                    resizeDragRef.current = { startX: e.x, startY: e.y, box }
                                    magerie.findElementByTestId(tid)?.setPointerCapture?.()
                                    e.stopPropagation()
                                }}
                                onPointerMove={(e: PointerEvent) => {
                                    const d = resizeDragRef.current
                                    if (!d) return
                                    const s = (viewportScale.value as number) || 1
                                    const patch = applyBoxResize(spec, d.box, (e.x - d.startX) / s, (e.y - d.startY) / s)
                                    onResizeRef.current(objId, patch, "live")
                                    e.stopPropagation()
                                }}
                                onPointerUp={(e: PointerEvent) => {
                                    const d = resizeDragRef.current
                                    resizeDragRef.current = null
                                    magerie.findElementByTestId(tid)?.releasePointerCapture?.()
                                    if (d) {
                                        const s = (viewportScale.value as number) || 1
                                        const patch = applyBoxResize(spec, d.box, (e.x - d.startX) / s, (e.y - d.startY) / s)
                                        onResizeRef.current(objId, patch, "commit")
                                    }
                                    e.stopPropagation()
                                }}
                            />
                        )
                    })
                })()}
            </View>
            {/* Translate-only: follows pan natively; the position is pre-scaled
                by the live zoom, so the bar keeps a constant screen size. */}
            {toolbarObject && !measuring && (
                <View
                    testID="text-format-toolbar-anchor"
                    style={{
                        position: "absolute",
                        // Centred over the block via the wide box, without
                        // measuring the bar.
                        left: (toolbarObject.x + toolbarBlockWidth / 2) * (worldScale || 1) - TOOLBAR_ANCHOR_WIDTH / 2,
                        top: toolbarObject.y * (worldScale || 1) - TOOLBAR_OFFSET_PX
                            - (transformChromeUp ? TOOLBAR_TRANSFORM_CLEARANCE_PX : 0),
                        width: TOOLBAR_ANCHOR_WIDTH,
                        alignItems: "center",
                        // The wide anchor is click-through; the bar sets "auto"
                        // itself.
                        pointerEvents: "none",
                    }}
                    sharedTransform={{ translateX: viewportX.id, translateY: viewportY.id }}
                >
                    <TextFormatToolbar
                        object={toolbarObject}
                        onStyle={(patch, phase) => onStyleRef.current(toolbarObject.id, patch, phase)}
                        openPanel={toolbarPanel}
                        onTogglePanel={toggleToolbarPanel}
                    />
                </View>
            )}
            {/* SCREEN space, so the ScrollView and picker hit-test correctly;
                transient, so they don't track pan. */}
            {toolbarObject && toolbarPanel && (() => {
                const s = worldScale || 1
                const ox = (viewportX.value as number) || 0
                const oy = (viewportY.value as number) || 0
                const left = toolbarObject.x * s + ox
                const top = toolbarObject.y * s + oy - TOOLBAR_OFFSET_PX + TEXT_TOOLBAR_BAR_HEIGHT + 6
                return (
                  <>
                    {/* Outside clicks close the popover instead of deselecting: a
                        ScrollView breaks propagation, so the panel can't guard. */}
                    <View
                        testID="text-fmt-popover-backdrop"
                        style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "auto" }}
                        onPointerDown={(e: PointerEvent) => { setToolbarPanel(null); e.stopPropagation() }}
                    />
                    <View style={{ position: "absolute", left, top, pointerEvents: "box-none" }}>
                        {toolbarPanel === "font" && (
                            <FontDropdownPanel
                                fonts={fonts}
                                current={toolbarObject.fontFamily}
                                onPick={(family) => { onStyleRef.current(toolbarObject.id, { fontFamily: family }, "commit"); setToolbarPanel(null) }}
                            />
                        )}
                        {toolbarPanel === "color" && (
                            <ColorPopoverPanel
                                color={toolbarObject.color}
                                onChange={(hex) => onStyleRef.current(toolbarObject.id, { color: hex }, "live")}
                                onChangeEnd={(hex) => onStyleRef.current(toolbarObject.id, { color: hex }, "commit")}
                                onClose={() => setToolbarPanel(null)}
                            />
                        )}
                    </View>
                  </>
                )
            })()}
        </>
    )
})
