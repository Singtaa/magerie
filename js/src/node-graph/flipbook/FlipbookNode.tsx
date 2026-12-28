// The canvas area shows the ACTIVE frame (the registered paint session's
// composite, so every tool works on it) with onion-skin ghosts (red =
// previous, green = next; edit-only, never in output), over a transport row
// and the frame strip (<StateStrip>, shared with the Frame node). The extract
// ghost renders HERE, outside the body's clip, from the drag StateStrip
// reports.
//
// Pointer routing: in brush mode the ROOT is `box-none` and the canvas area
// `none`, so strokes reach the board's paint handler while the strip stays
// clickable (flipping frames mid-drawing is the core workflow). In select
// mode the root drags the node; strip chips and transport buttons
// stopPropagation.
//
// Preview playback is a node-local setInterval over the hold-expanded
// sequence: only this component re-renders, no bake, no readback.

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Image, Icon, Pressable, Popover, NodeSliderRow, SectionLabel, Switch, Checkerboard, NODE_SECTION_HEADER_MARGIN_TOP } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { Tooltip } from "../../tooltip"
import { useNodeShell, useResize } from "../hooks"
import type { FlipbookAction } from "../types"
import { activePaintingNodeIds } from "../hooks/usePainting"
import { useScope } from "../../keybindings"
import { useNodeKey } from "../nodeKeys"
import { AnchoredPanel } from "../NodePanelLayer"
import { NodeTitlePill } from "../Node"
import { calculateNodeMinSize } from "../nodeFactory"
import { getFlipbookFrame, getFlipbookSessions, bumpFlipbookRevision } from "../../canvas"
import { FLIPBOOK_MAX_HOLD } from "../../nodes"
import { getOnionGhostTexture, onionGhostOpacity } from "./flipbookOnion"
import { useNodeOutputTexture } from "../../pipeline"
import type { PlaybackStore } from "../../pipeline"
import type { SharedTransform } from "../../styles"
import type { FlipbookParams } from "../../video"
import {
    FLIPBOOK_TRANSPORT_HEIGHT,
    FLIPBOOK_STRIP_HEIGHT,
    FLIPBOOK_CHROME_HEIGHT,
    FLIPBOOK_THUMB_SIZE,
    nodePaintableSize,
} from "../flipbookLayout"
import { computeContainTransform } from "../imageContainTransform"
import { StateStrip } from "../StateStrip"
import type { StateStripAction, StateStripExtractDrag } from "../StateStrip"
import { computeOverlayRect, makeNodeTransform, overlayRectTransform, type FloatingOverlay } from "../../lasso"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "../types"
import { StaleDot } from "../NodeBadges"
import { TransportButton } from "../TransportButton"
import type { ChangePhase } from "../../utils"
import { framesSourceRevision } from "./framesSourceRevision"
import type { NodeBodyProps } from "../graphNodeSlotCtx"

const STRIP_MENU = {
    duplicateLabel: "Duplicate Frame",
    addBlankLabel: "Add Blank Frame",
    maxHold: FLIPBOOK_MAX_HOLD,
    deleteLabel: "Delete Frame",
    minEntries: 1,
}

/** Its paint layer's live texture. */
function frameThumbTexture(nodeId: string, frameId: string): string {
    const entry = getFlipbookFrame(nodeId, frameId)
    return entry ? entry.session.layerTextureId(entry.layerId) : ""
}

/** stopPropagation, so a press never starts a node drag. */
export interface FlipbookNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    disableInteraction?: boolean
    /** A Frame member or group is selected: Enter is the member level's. */
    hasMemberSelection?: () => boolean
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void
    /** Render Video (gear popover) -> useFlipbookBake. */
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    onFlipbookAction?: (nodeId: string, action: FlipbookAction) => void
    playbackStore?: PlaybackStore
    /** The active frame session's composite (resolved in GraphNodeSlot):
     *  display source and re-render signal. */
    paintedTextureId?: string
    /** Single-layer canvases keep compositeTextureId stable across commits,
     *  so THIS is the memo-breaking signal after strokes, and the stale input. */
    flipbookRevision?: number
    /** The strip's re-render signal (FlipbookNodeSessions.thumbRevision). */
    thumbRevision?: number
    /** Rendered under the active frame at reduced opacity as a drawing aid;
     *  never baked. */
    backgroundSourceId?: string
    /** Gates "Import Frames": import is an explicit, undoable REPLACE; wiring
     *  alone never touches frames. */
    framesSourceId?: string
    /** E.g. a Frame Baker's lastBakeAt. The Import cue hides while it equals
     *  params.importedSourceRevision. Undefined = unknown, cue stays. */
    framesSourceRevision?: number
    /** An Image node is alt-dragged over the strip (insert-as-frame). */
    isFrameDropTarget?: boolean
    /** Thumbs at >= this index glide one stride aside and a placeholder marks
     *  the gap. */
    frameInsertIndex?: number
    /** Absent = outline-only placeholder. */
    insertPreviewTextureId?: string
    sharedTransform?: SharedTransform
    shouldYieldOnPointerDown?: (e: import("../../styles").PointerEvent) => boolean
    /** Clipped to the paper rect, as in ImageNode. */
    floatingOverlays?: ReadonlyArray<FloatingOverlay>
    renameTrigger?: number
    /** ms. Given, the preview steps on elapsed time on this clock; omitted,
     *  once per timer fire. */
    previewClock?: () => number
}

/** Under one 60 fps frame, so a host advancing its clock a frame at a time
 *  sees each flip land on its frame. */
const PREVIEW_SAMPLE_MS = 16

/** The settings panel with a Background wired, its tallest (598). */
export const FLIPBOOK_SETTINGS_MAX_HEIGHT = 600

export const FlipbookNode = memo(function FlipbookNode({
    node, getScale, isSelected, isDragging: isDraggingProp, isHidden,
    disableInteraction,
    hasMemberSelection,
    chrome,
    onParamChange, onButtonPress, onFlipbookAction,
    playbackStore, paintedTextureId, flipbookRevision, thumbRevision,
    backgroundSourceId, framesSourceId, framesSourceRevision, isFrameDropTarget, frameInsertIndex, insertPreviewTextureId,
    sharedTransform, shouldYieldOnPointerDown, floatingOverlays, renameTrigger,
    previewClock,
}: FlipbookNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onCaptureLost, onClickEnd, onContextMenu,
        onResize, onResizeEnd, onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()

    const params = (node.params ?? {}) as unknown as FlipbookParams
    const frames = params.frames ?? []
    const activeFrame = Math.max(0, Math.min(frames.length - 1, params.activeFrame ?? 0))
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    const backgroundTexture = useNodeOutputTexture(playbackStore, backgroundSourceId ?? "")

    // A x3 hold occupies three consecutive ticks.
    const [playing, setPlaying] = useState(false)
    const [previewFrame, setPreviewFrame] = useState<number | null>(null)
    const fps = Math.max(1, Math.min(60, params.fps ?? 12))
    const loop = params.loop ?? true
    const holdSeqKey = frames.map(f => `${f.id}:${f.hold}`).join(",")
    const holdSeq = useMemo(() => {
        const seq: number[] = []
        frames.forEach((f, i) => {
            const h = Math.max(1, Math.min(FLIPBOOK_MAX_HOLD, f.hold || 1))
            for (let k = 0; k < h; k++) seq.push(i)
        })
        return seq
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [holdSeqKey])
    const clockRef = useRef(previewClock)
    clockRef.current = previewClock
    useEffect(() => {
        if (!playing || holdSeq.length === 0) {
            setPreviewFrame(null)
            return
        }
        // Without a clock: one step per timer fire. With one (a host on its
        // own clock, e.g. the demo recorder): ELAPSED TIME, because a recorded
        // take pumps timers with both its virtual and the wall clock, so a
        // fire count depends on render speed. The tick then only samples.
        const clockNow = clockRef.current
        let last = clockNow ? clockNow() : 0
        let elapsed = 0
        let fires = 0
        let shown = 0
        setPreviewFrame(holdSeq[0])
        const timer = setInterval(() => {
            // Painting mid-playback holds the frame rather than racing the
            // paint session; held time doesn't count toward the next flip.
            const painting = activePaintingNodeIds.has(node.id)
            let step: number
            if (clockNow) {
                const t = clockNow()
                if (!painting) elapsed += t - last
                last = t
                step = Math.floor(elapsed * fps / 1000)
            } else {
                if (painting) return
                step = ++fires
            }
            if (step >= holdSeq.length && !loop) {
                setPlaying(false)
                return
            }
            const pos = step % holdSeq.length
            if (pos === shown) return
            shown = pos
            setPreviewFrame(holdSeq[pos])
        }, clockNow ? PREVIEW_SAMPLE_MS : Math.round(1000 / fps))
        return () => clearInterval(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playing, fps, loop, holdSeq, node.id])

    // Playing: the ticker's frame. Otherwise the slot's session composite
    // (refreshes in place per dab), or a store read for the first render
    // after a flip.
    const activeFrameId = frames[activeFrame]?.id
    const shownFrame = playing && previewFrame !== null
        ? Math.max(0, Math.min(frames.length - 1, previewFrame))
        : activeFrame
    let displayTextureId: string | undefined
    if (playing && previewFrame !== null) {
        const entry = frames[shownFrame] ? getFlipbookFrame(node.id, frames[shownFrame].id) : undefined
        if (entry) displayTextureId = entry.session.layerTextureId(entry.layerId) || undefined
    } else {
        displayTextureId = paintedTextureId
        if (!displayTextureId && activeFrameId) {
            const entry = getFlipbookFrame(node.id, activeFrameId)
            if (entry) displayTextureId = entry.session.compositeTextureId || undefined
        }
    }

    // Opacity halves per step; hidden during playback. Ghost textures are
    // cached (flipbookOnion.ts) and regenerate only when a frame's layer
    // texture id changes, so this read is cheap.
    const onionEnabled = params.onionEnabled ?? true
    const onionBefore = Math.max(0, Math.min(4, params.onionBefore ?? 2))
    const onionAfter = Math.max(0, Math.min(4, params.onionAfter ?? 1))
    const onionOpacity = Math.max(0, Math.min(1, params.onionOpacity ?? 0.35))
    const onionGhosts: Array<{ key: string; tex: string; opacity: number }> = []
    if (onionEnabled && !playing && frames.length > 1) {
        for (let k = onionBefore; k >= 1; k--) {
            const idx = activeFrame - k
            if (idx < 0) continue
            const tex = getOnionGhostTexture(node.id, frames[idx].id, "prev")
            if (tex) onionGhosts.push({ key: `prev-${frames[idx].id}`, tex, opacity: onionGhostOpacity(onionOpacity, k) })
        }
        for (let k = onionAfter; k >= 1; k--) {
            const idx = activeFrame + k
            if (idx >= frames.length) continue
            const tex = getOnionGhostTexture(node.id, frames[idx].id, "next")
            if (tex) onionGhosts.push({ key: `next-${frames[idx].id}`, tex, opacity: onionGhostOpacity(onionOpacity, k) })
        }
    }

    // Positioned in WORLD space by the parent, as LayersPopover does:
    // `position: fixed` can't be trusted to escape the world transform.
    const [gearOpen, setGearOpen] = useState(false)

    const minSize = useMemo(() => calculateNodeMinSize(node.type), [node.type])

    const { dragHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd,
        onCaptureLost,
        onClickEnd, onContextMenu, isDragging: isDraggingProp, shouldYieldOnPointerDown,
    })

    const resizeBR = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        rotation: 0,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        corner: "br",
        // No x/y forwarding: handleNodeResize writes x/y onto `node-<id>` as
        // WORLD Left/Top, but our testID element sits at 0,0 inside a
        // world-positioned wrapper, so it would shove the body by the node's
        // position. BR resize never moves the origin anyway.
        onResize: (_x, _y, width, height) => onResize?.(node.id, width, height),
        onResizeEnd: (_x, _y, width, height) => onResizeEnd?.(node.id, width, height),
    })
    const effectiveWidth = resizeBR.isResizing ? resizeBR.currentWidth : nodeWidth
    const effectiveHeight = resizeBR.isResizing ? resizeBR.currentHeight : nodeHeight

    // Only the drawable letterbox gets the paper colour; the bars stay dark so
    // the canvas bounds read. Same contain math (never upscale) as the frame
    // <Image>, so paper and pixels align.
    // eslint-disable-next-line magerie/no-raw-hex-colors -- user-content paper default, not theme chrome
    const paperColor = params.backgroundColor ?? "#ffffff"
    // Below 1 the paper is translucent over a checkerboard, and Render Video
    // bakes a two-stream alpha pair instead of opaque H.264.
    const paperOpacity = Math.max(0, Math.min(1, params.paperOpacity ?? 1))

    // Stale = the live revision moved past the one recorded at bake. A doc
    // load seeds the revision from params.bakeRevision, so an untouched
    // reload reads fresh.
    const baked = !!params.assetRef && (params.bakeFrameCount ?? 0) > 0
    const liveRevision = flipbookRevision ?? getFlipbookSessions(node.id)?.contentRevision ?? 0
    const bakeStale = baked && liveRevision !== (params.bakeRevision ?? 0)
    const paperArea = nodePaintableSize("flipbook", effectiveWidth, effectiveHeight)
    const paperTx = computeContainTransform(
        paperArea.w,
        paperArea.h,
        params.width || 1024,
        params.height || 1024,
    )

    // makeNodeTransform is chrome-aware for flipbook, so rects land in the
    // paper letterbox.
    const floatingOverlayData = useMemo(() => {
        if (!floatingOverlays || floatingOverlays.length === 0) return null
        const destTransform = makeNodeTransform(node, {
            w: (node.params as { width?: number } | undefined)?.width || 1024,
            h: (node.params as { height?: number } | undefined)?.height || 1024,
        })
        return floatingOverlays.map(overlay => ({
            overlay,
            rect: computeOverlayRect(overlay, destTransform),
        }))
    }, [floatingOverlays, node])

    // Active while selected. N/O shadow the Path/Ellipse tool keys only then
    // (callback shortcuts beat command shortcuts; printable keys yield to a
    // focused TextInput).
    const stateRef = useRef({ nodeId: node.id, frames, activeFrame, onionEnabled: params.onionEnabled ?? true, newFrameDuplicates: params.newFrameDuplicates === true, nodeX: node.x, nodeY: node.y })
    stateRef.current = { nodeId: node.id, frames, activeFrame, onionEnabled: params.onionEnabled ?? true, newFrameDuplicates: params.newFrameDuplicates === true, nodeX: node.x, nodeY: node.y }
    const onFlipbookActionRef = useRef(onFlipbookAction)
    onFlipbookActionRef.current = onFlipbookAction
    const onParamChangeRef = useRef(onParamChange)
    onParamChangeRef.current = onParamChange

    const playingRef = useRef(playing)
    playingRef.current = playing
    const flipPrev = useCallback(() => {
        if (playingRef.current) return
        const s = stateRef.current
        onFlipbookActionRef.current?.(s.nodeId, { type: "selectFrame", index: Math.max(0, s.activeFrame - 1) })
    }, [])
    const flipNextFrom = useCallback((implicit: boolean) => {
        if (playingRef.current) return
        const s = stateRef.current
        // Past the LAST frame, "next" ADDS one (draw -> next -> draw). The
        // KEYBOARD `.` is suppressed by useFlipbookFrames while redo is
        // non-empty, so stepping through undos can't destroy the redo path.
        // The BUTTON adds anyway: a visible button that silently no-ops is
        // worse.
        if (s.activeFrame >= s.frames.length - 1) {
            onFlipbookActionRef.current?.(s.nodeId, { type: "addFrame", implicit })
            return
        }
        onFlipbookActionRef.current?.(s.nodeId, { type: "selectFrame", index: s.activeFrame + 1 })
    }, [])
    const flipNext = useCallback(() => flipNextFrom(true), [flipNextFrom])
    const flipNextButton = useCallback(() => flipNextFrom(false), [flipNextFrom])
    const firstFrame = useCallback(() => {
        if (playingRef.current) return
        onFlipbookActionRef.current?.(stateRef.current.nodeId, { type: "selectFrame", index: 0 })
    }, [])
    const lastFrame = useCallback(() => {
        if (playingRef.current) return
        const s = stateRef.current
        onFlipbookActionRef.current?.(s.nodeId, { type: "selectFrame", index: s.frames.length - 1 })
    }, [])
    const adjustHold = useCallback((delta: number) => {
        const s = stateRef.current
        const frame = s.frames[s.activeFrame]
        if (!frame) return
        onFlipbookActionRef.current?.(s.nodeId, {
            type: "setHold", frameId: frame.id,
            hold: Math.max(1, Math.min(FLIPBOOK_MAX_HOLD, Math.max(1, frame.hold || 1) + delta)),
        })
    }, [])
    const holdUp = useCallback(() => adjustHold(1), [adjustHold])
    const holdDown = useCallback(() => adjustHold(-1), [adjustHold])
    const addFrameShortcut = useCallback(() => {
        const s = stateRef.current
        onFlipbookActionRef.current?.(s.nodeId, { type: "addFrame" })
    }, [])
    const toggleOnion = useCallback(() => {
        const s = stateRef.current
        onParamChangeRef.current?.(s.nodeId, "onionEnabled", !s.onionEnabled)
    }, [])
    const addFrameInverse = useCallback(() => {
        // Shift+N: the OTHER add mode (duplicate vs blank).
        const s = stateRef.current
        onFlipbookActionRef.current?.(s.nodeId, { type: "addFrame", mode: s.newFrameDuplicates ? "blank" : "duplicate" })
    }, [])
    const deleteCurrentFrame = useCallback(() => {
        const s = stateRef.current
        const frameId = s.frames[s.activeFrame]?.id
        if (frameId && s.frames.length > 1) {
            onFlipbookActionRef.current?.(s.nodeId, { type: "deleteFrame", frameId })
        }
    }, [])
    // A selected Flipbook is the node:flipbook scope: its keys (declared on
    // the definition, remappable) rank above the board's, and each runs on
    // every selected Flipbook as one undo step.
    useScope("node:flipbook", isSelected)
    useNodeKey("flipbook", "flipbook.prevFrame", flipPrev, { enabled: isSelected })
    useNodeKey("flipbook", "flipbook.nextFrame", flipNext, { enabled: isSelected })
    useNodeKey("flipbook", "flipbook.addFrame", addFrameShortcut, { enabled: isSelected })
    useNodeKey("flipbook", "flipbook.addFrameOther", addFrameInverse, { enabled: isSelected })
    useNodeKey("flipbook", "flipbook.toggleOnion", toggleOnion, { enabled: isSelected })
    useNodeKey("flipbook", "flipbook.deleteFrame", deleteCurrentFrame, { enabled: isSelected })
    // Real keyboards report Shift+, as "<"; the parser derives the base key
    // from event.code under Shift, so the chord matches both.
    useNodeKey("flipbook", "flipbook.firstFrame", firstFrame, { enabled: isSelected })
    useNodeKey("flipbook", "flipbook.lastFrame", lastFrame, { enabled: isSelected })
    // SELECT mode only: in brush mode the brackets are brush size.
    useNodeKey("flipbook", "flipbook.holdShorter", holdDown, { enabled: isSelected && !disableInteraction })
    useNodeKey("flipbook", "flipbook.holdLonger", holdUp, { enabled: isSelected && !disableInteraction })

    // The strip owns select / reorder / extract, scrolling and the menu.
    const stripEntries = useMemo(
        () => frames.map(f => ({ id: f.id, holdChip: f.hold })),
        // holdSeqKey folds frame ids, their order and holds: exactly what an
        // entry carries.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [holdSeqKey],
    )
    const getThumbTexture = useCallback((id: string) => frameThumbTexture(stateRef.current.nodeId, id), [])
    const effectiveWidthRef = useRef(effectiveWidth)
    effectiveWidthRef.current = effectiveWidth
    const effectiveHeightRef = useRef(effectiveHeight)
    effectiveHeightRef.current = effectiveHeight
    /** Strip-local coords: the strip's top (effectiveHeight -
     *  FLIPBOOK_STRIP_HEIGHT) is added back for the ghost. */
    const [extractDrag, setExtractDrag] = useState<StateStripExtractDrag | null>(null)

    const handleStripAction = useCallback((action: StateStripAction) => {
        const s = stateRef.current
        switch (action.type) {
            case "select":
                onFlipbookActionRef.current?.(s.nodeId, { type: "selectFrame", index: action.index })
                return
            case "add":
                onFlipbookActionRef.current?.(s.nodeId, { type: "addFrame" })
                return
            case "duplicate":
                onFlipbookActionRef.current?.(s.nodeId, { type: "addFrame", afterFrameId: action.id, mode: "duplicate" })
                return
            case "addBlank":
                onFlipbookActionRef.current?.(s.nodeId, { type: "addFrame", afterFrameId: action.id, mode: "blank" })
                return
            case "delete":
                onFlipbookActionRef.current?.(s.nodeId, { type: "deleteFrame", frameId: action.id })
                return
            case "setHold":
                onFlipbookActionRef.current?.(s.nodeId, { type: "setHold", frameId: action.id, hold: action.hold })
                return
            case "reorder":
                onFlipbookActionRef.current?.(s.nodeId, { type: "reorderFrame", from: action.from, to: action.to })
                return
            case "extractDrop": {
                // NODE-local; a drop back inside the body cancels.
                const localX = action.x + FLIPBOOK_THUMB_SIZE / 2
                const localY = effectiveHeightRef.current - FLIPBOOK_STRIP_HEIGHT
                    + action.y + FLIPBOOK_THUMB_SIZE / 2
                const insideNode = localX >= 0 && localX <= effectiveWidthRef.current
                    && localY >= 0 && localY <= effectiveHeightRef.current
                if (insideNode) return
                onFlipbookActionRef.current?.(s.nodeId, {
                    type: "extractFrame",
                    frameId: action.id,
                    worldX: s.nodeX + localX,
                    worldY: s.nodeY + localY,
                    keepOriginal: action.alt,
                })
                return
            }
        }
    }, [])

    const togglePlay = useCallback(() => {
        if (stateRef.current.frames.length <= 1) return
        setPlaying(p => !p)
    }, [])
    // Lasso-transform commit and path bake (edit scopes) win in their modes;
    // with a Frame member or group selected, the key passes.
    useNodeKey("flipbook", "flipbook.play", togglePlay, { enabled: isSelected, when: () => !hasMemberSelection?.() })

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: effectiveWidth, height: effectiveHeight, pointerEvents: "box-none" }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute", top: 0, left: 0, width: effectiveWidth, height: effectiveHeight,
                    backgroundColor: colors.nodeBackground,
                    // Square like ImageNode: a canvas surface, not a card.
                    borderRadius: 0,
                    // Selected, the outline is outside the body, so the body's
                    // clip leaves it alone and it follows a native resize.
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    overflow: "hidden",
                    // Strokes reach the board; chrome children still get events.
                    pointerEvents: disableInteraction ? "box-none" : "auto",
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={disableInteraction ? undefined : dragHandlers.onPointerDown}
                onPointerMove={disableInteraction ? undefined : dragHandlers.onPointerMove}
                onPointerUp={disableInteraction ? undefined : dragHandlers.onPointerUp}
                onLostPointerCapture={disableInteraction ? undefined : dragHandlers.onLostPointerCapture}
            >
                {/* Canvas area: background aid under the active frame. In
                    brush mode it ignores events so strokes fall through to
                    the board's paint handler; in select mode it stays
                    hit-testable (bubbles to the root drag handlers).
                    INSET-anchored (not computed px): handleNodeResize grows
                    the body natively mid-gesture, and only inset/bottom
                    anchoring lets Yoga carry the chrome rows along. */}
                <View
                    testID={`flipbook-canvas-${node.id}`}
                    style={{
                        position: "absolute", left: 0, top: 0, right: 0,
                        bottom: FLIPBOOK_CHROME_HEIGHT,
                        backgroundColor: colors.imageNodeBackground,
                        pointerEvents: disableInteraction ? "none" : "auto",
                    }}
                >
                    {/* Paper: white by default, user-set via right-click
                        "Background Color"; fills the empty pixels of the
                        baked video. Translucent paper (#476) shows the
                        checkerboard through — the WYSIWYG cue that the
                        render will carry alpha. */}
                    {paperOpacity < 1 && (
                        <Checkerboard
                            testID={`flipbook-paper-checker-${node.id}`}
                            style={{
                                position: "absolute",
                                left: paperTx.offsetX, top: paperTx.offsetY,
                                width: paperTx.visibleWidth, height: paperTx.visibleHeight,
                                pointerEvents: "none",
                            }}
                        />
                    )}
                    <View
                        testID={`flipbook-paper-${node.id}`}
                        style={{
                            position: "absolute",
                            left: paperTx.offsetX, top: paperTx.offsetY,
                            width: paperTx.visibleWidth, height: paperTx.visibleHeight,
                            backgroundColor: paperColor,
                            opacity: paperOpacity,
                            pointerEvents: "none",
                        }}
                    />
                    {backgroundTexture && (
                        <Image
                            testID={`flipbook-background-${node.id}`}
                            textureId={backgroundTexture}
                            // STRETCH: a drawing aid fills the paper rect
                            // rather than letterboxing.
                            resizeMode="stretch"
                            // Opacity default 1, so a painted background reads
                            // verbatim; rotoscopers lower it.
                            style={{ position: "absolute", left: paperTx.offsetX, top: paperTx.offsetY, width: paperTx.visibleWidth, height: paperTx.visibleHeight, opacity: Math.max(0, Math.min(1, params.backgroundOpacity ?? 1)), pointerEvents: "none" }}
                        />
                    )}
                    {/* Onion ghosts under the active frame: farthest first so
                        nearer ghosts paint on top. */}
                    {onionGhosts.map(g => (
                        <Image
                            key={g.key}
                            testID={`flipbook-onion-${node.id}-${g.key}`}
                            textureId={g.tex}
                            resizeMode="contain"
                            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, opacity: g.opacity, pointerEvents: "none" }}
                        />
                    ))}
                    {displayTextureId && (
                        <Image
                            testID={`flipbook-frame-image-${node.id}`}
                            textureId={displayTextureId}
                            resizeMode="contain"
                            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
                        />
                    )}
                    {/* #474: lasso V-drag / Transform floating pieces, clipped
                        to the PAPER rect so the drag preview never spills onto
                        the letterbox (pixels there can't commit) or the chrome.
                        Overlay rects are node-local (makeNodeTransform's
                        offsets are chrome-aware); subtract the paper origin to
                        position inside this clip wrapper. */}
                    {floatingOverlayData && (
                        <View
                            testID={`floating-overlay-clip-${node.id}`}
                            style={{
                                position: "absolute",
                                left: paperTx.offsetX, top: paperTx.offsetY,
                                width: paperTx.visibleWidth, height: paperTx.visibleHeight,
                                overflow: "hidden",
                                pointerEvents: "none",
                            }}
                        >
                            {floatingOverlayData.map(({ rect, overlay }, i) => (
                                <Image
                                    key={`floating-overlay-${i}`}
                                    testID={`floating-overlay-${node.id}-${i}`}
                                    textureId={overlay.liftedTextureId}
                                    resizeMode="stretch"
                                    style={{
                                        position: "absolute",
                                        left: rect.left - paperTx.offsetX,
                                        top: rect.top - paperTx.offsetY,
                                        width: rect.width,
                                        height: rect.height,
                                        transform: overlayRectTransform(rect),
                                        transformOrigin: "center",
                                        pointerEvents: "none",
                                    }}
                                />
                            ))}
                        </View>
                    )}
                </View>

                {/* Transport row: flip / play / counter | loop / onion / gear.
                    fps + onion settings live in the gear popover (no room in
                    a 220px-min row). Counter uses colors.text: secondary gray
                    lands under WCAG AA on nodeBackground at this size. */}
                <View
                    testID={`flipbook-transport-${node.id}`}
                    style={{
                        position: "absolute", left: 0, right: 0,
                        bottom: FLIPBOOK_STRIP_HEIGHT, height: FLIPBOOK_TRANSPORT_HEIGHT,
                        flexDirection: "row", alignItems: "center", gap: 2,
                        paddingHorizontal: 6,
                        backgroundColor: colors.nodeBackground,
                    }}
                >
                    <TransportButton
                        testID={`flipbook-prev-${node.id}`}
                        icon="ui-skip-back"
                        tip="flipbook.prev"
                        onPress={flipPrev}
                        disabled={playing}
                    />
                    <TransportButton
                        testID={`flipbook-play-${node.id}`}
                        icon={playing ? "ui-pause" : "ui-play"}
                        tip="flipbook.play"
                        active={playing}
                        onPress={togglePlay}
                        disabled={frames.length <= 1}
                    />
                    <TransportButton
                        testID={`flipbook-next-${node.id}`}
                        icon="ui-skip-forward"
                        tip="flipbook.next"
                        onPress={flipNextButton}
                        disabled={playing}
                    />
                    <View style={{ flex: 1, alignItems: "center", pointerEvents: "none" }}>
                        <Text testID={`flipbook-counter-${node.id}`} style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "medium" }}>
                            {`${shownFrame + 1}/${frames.length}`}
                        </Text>
                    </View>
                    <TransportButton
                        testID={`flipbook-loop-${node.id}`}
                        icon="ui-rotate-cw"
                        tip="flipbook.loop"
                        active={loop}
                        onPress={() => onParamChangeRef.current?.(node.id, "loop", !loop)}
                    />
                    <TransportButton
                        testID={`flipbook-onion-${node.id}`}
                        icon="ui-copy"
                        tip="flipbook.onion"
                        active={onionEnabled}
                        onPress={toggleOnion}
                    />
                    <TransportButton
                        testID={`flipbook-gear-${node.id}`}
                        icon="ui-gear"
                        tip="flipbook.settings"
                        active={gearOpen}
                        onPress={() => setGearOpen(open => !open)}
                    />
                </View>

                {/* Frames-input cue: a wired imageArray input gets a visible
                    Import affordance on the node face (the gear popover's
                    button alone proved undiscoverable). Pristine flipbooks
                    auto-import on wire/bake; this pill is the explicit path
                    for flipbooks that already hold painted frames - and it
                    HIDES once the source's content marker matches the last
                    import (field: "the button is always stuck there"). */}
                {framesSourceId && (framesSourceRevision === undefined || framesSourceRevision !== params.importedSourceRevision) && (
                    <Pressable
                        testID={`flipbook-import-cue-${node.id}`}
                        onPress={() => onButtonPress?.(node.id, "flipbook", "importFramesButton")}
                        onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
                        style={({ hovered }) => ({
                            position: "absolute", right: 6,
                            bottom: FLIPBOOK_STRIP_HEIGHT + FLIPBOOK_TRANSPORT_HEIGHT + 6,
                            height: 22, paddingHorizontal: 8, borderRadius: 6,
                            alignItems: "center", justifyContent: "center",
                            backgroundColor: hovered ? colors.accentFillHover : colors.accentFill,
                        })}
                    >
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "semibold" }}>
                            Import Frames
                        </Text>
                    </Pressable>
                )}

                {/* Frame strip: thumbnails + add. The shared StateStrip
                    (#537) — same testIDs, gestures and menu as before, with
                    the flipbook's paper underlay, session thumbnails and
                    extract-to-Image gesture injected. Scrolls natively past
                    the node width (wheel here, auto-scroll on flip).
                    HIGHLIGHT follows shownFrame (so preview playback lights
                    up each frame in turn) while AUTO-SCROLL follows
                    activeFrame — playback must never scroll the strip. */}
                <StateStrip
                    testIDPrefix="flipbook"
                    nodeId={node.id}
                    entries={stripEntries}
                    activeIndex={shownFrame}
                    scrollToIndex={activeFrame}
                    viewportWidth={effectiveWidth}
                    height={FLIPBOOK_STRIP_HEIGHT}
                    thumbSize={FLIPBOOK_THUMB_SIZE}
                    getScale={getScale}
                    getThumbTexture={getThumbTexture}
                    paperColor={paperColor}
                    paperOpacity={paperOpacity}
                    revision={thumbRevision}
                    menu={STRIP_MENU}
                    isDropTarget={isFrameDropTarget}
                    insertIndex={frameInsertIndex}
                    insertPreviewTextureId={insertPreviewTextureId}
                    onAction={handleStripAction}
                    onExtractDrag={setExtractDrag}
                />

                {/* Stale-bake dot (the Timelapse cue): the baked video no
                    longer matches the frames. Re-render via the gear. */}
                <StaleDot testID={`flipbook-stale-dot-${node.id}`} clearedBy={bakeStale ? "render" : undefined} disabled={disableInteraction} />

                {/* Bottom-right resize handle — INSIDE the body (the
                    `node-<id>` element handleNodeResize grows natively), so
                    it tracks the live corner mid-gesture like ImageNode's. */}
                {isSelected && onResize && !disableInteraction && (
                    <View
                        testID={`resize-handle-${node.id}`}
                        style={{
                            position: "absolute",
                            // Overlap the border: abutting leaves a subpixel
                            // seam under fractional zoom.
                            right: 0,
                            bottom: 0,
                            width: RESIZE_HANDLE_SIZE,
                            height: RESIZE_HANDLE_SIZE,
                            backgroundColor: colors.nodeSelected,
                        }}
                        onPointerDown={resizeBR.handlers.onPointerDown}
                        onPointerMove={resizeBR.handlers.onPointerMove}
                        onPointerUp={resizeBR.handlers.onPointerUp}
                        onLostPointerCapture={resizeBR.handlers.onLostPointerCapture}
                    />
                )}
            </View>

            {/* Extract-drag ghost: the dragged frame following the pointer
                OUTSIDE the strip's clip (body + strip are overflow-hidden;
                this outer wrapper isn't). StateStrip reports the drag in
                STRIP-local coords, so the strip's own top edge is added
                back. Alt shows the copy badge — the cue that the original
                frame stays. */}
            {extractDrag && (() => {
                const gTex = frameThumbTexture(node.id, extractDrag.id)
                return (
                    <View
                        testID={`flipbook-extract-ghost-${node.id}`}
                        style={{
                            position: "absolute",
                            left: extractDrag.x,
                            top: effectiveHeight - FLIPBOOK_STRIP_HEIGHT + extractDrag.y,
                            width: FLIPBOOK_THUMB_SIZE, height: FLIPBOOK_THUMB_SIZE,
                            borderRadius: 4,
                            borderWidth: 2,
                            borderColor: colors.accent,
                            overflow: "hidden",
                            backgroundColor: colors.nodeBackground,
                            pointerEvents: "none",
                            zIndex: 20,
                        }}
                    >
                        <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: paperColor, opacity: paperOpacity }} />
                        {gTex ? (
                            <Image
                                textureId={gTex}
                                resizeMode="contain"
                                style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
                            />
                        ) : null}
                        {extractDrag.alt && (
                            <View
                                testID={`flipbook-extract-copy-badge-${node.id}`}
                                style={{ position: "absolute", right: 1, top: 1, width: 14, height: 14, borderRadius: 7, backgroundColor: colors.accentFill, alignItems: "center", justifyContent: "center" }}
                            >
                                <Text style={{ fontSize: 10, color: colors.text, fontWeight: "semibold" }}>+</Text>
                            </View>
                        )}
                    </View>
                )
            })()}

            <View style={{ position: "absolute", left: 0, top: effectiveHeight, width: effectiveWidth, pointerEvents: "box-none" }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
            </View>

            {/* Gear popover: onion + playback settings, anchored under the
                transport row's right end. Escape or the gear toggle closes
                it. Canvas size is read-only until #470. Rendered above the
                board (#750), not inside this node's slot. */}
            {gearOpen && (
                <AnchoredPanel
                    node={{ x: node.x, y: node.y, width: effectiveWidth, height: effectiveHeight }}
                    sharedTransform={sharedTransform}
                    anchorTestId={`flipbook-transport-${node.id}`}
                    anchorTop={effectiveHeight - FLIPBOOK_STRIP_HEIGHT - FLIPBOOK_TRANSPORT_HEIGHT}
                    anchorHeight={FLIPBOOK_TRANSPORT_HEIGHT}
                    gap={4}
                    getScale={getScale}
                    align="end"
                    width={264}
                    maxHeight={FLIPBOOK_SETTINGS_MAX_HEIGHT}
                    alignItems="stretch"
                >
                <Popover
                    testID={`flipbook-settings-${node.id}`}
                    onClose={() => setGearOpen(false)}
                    minWidth={248}
                    paddingVertical={14}
                >
                    {/* Section headers after the first carry the canonical
                        NodeSection top margin so each group visually detaches
                        from the previous group's content (gap 8 + margin 10
                        = 18 above a header vs 8 within a group). */}
                    <View style={{ paddingHorizontal: 16, gap: 8 }} onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}>
                        <SectionLabel>Onion Skin</SectionLabel>
                        <NodeSliderRow
                            label="Before"
                            value={onionBefore}
                            min={0} max={4} step={1}
                            valueTestID={`flipbook-onion-before-${node.id}`}
                            onChange={(v, phase) => onParamChangeRef.current?.(node.id, "onionBefore", Math.round(v), phase)}
                        />
                        <NodeSliderRow
                            label="After"
                            value={onionAfter}
                            min={0} max={4} step={1}
                            valueTestID={`flipbook-onion-after-${node.id}`}
                            onChange={(v, phase) => onParamChangeRef.current?.(node.id, "onionAfter", Math.round(v), phase)}
                        />
                        <NodeSliderRow
                            label="Opacity"
                            value={onionOpacity}
                            min={0.05} max={1} step={0.05}
                            valueTestID={`flipbook-onion-opacity-${node.id}`}
                            onChange={(v, phase) => onParamChangeRef.current?.(node.id, "onionOpacity", v, phase)}
                        />
                        <SectionLabel style={{ marginTop: NODE_SECTION_HEADER_MARGIN_TOP }}>Playback</SectionLabel>
                        <NodeSliderRow
                            label="FPS"
                            value={fps}
                            min={1} max={30} step={1}
                            valueTestID={`flipbook-fps-${node.id}`}
                            onChange={(v, phase) => onParamChangeRef.current?.(node.id, "fps", Math.round(v), phase)}
                        />
                        <SectionLabel style={{ marginTop: NODE_SECTION_HEADER_MARGIN_TOP }}>New Frame</SectionLabel>
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 24 }}>
                            <Text style={{ fontSize: typo.fontSizeSm, color: colors.text }}>Duplicate current</Text>
                            <Switch
                                testID={`flipbook-newframe-dup-${node.id}`}
                                value={params.newFrameDuplicates === true}
                                onChange={(v: boolean) => onParamChangeRef.current?.(node.id, "newFrameDuplicates", v)}
                                onPressSelf
                            />
                        </View>
                        <SectionLabel style={{ marginTop: NODE_SECTION_HEADER_MARGIN_TOP }}>Paper</SectionLabel>
                        <NodeSliderRow
                            label="Opacity"
                            value={paperOpacity}
                            min={0} max={1} step={0.05}
                            valueTestID={`flipbook-paper-opacity-${node.id}`}
                            onChange={(v, phase) => {
                                onParamChangeRef.current?.(node.id, "paperOpacity", v, phase)
                                // The paper is baked, so a change marks the
                                // bake stale.
                                if (phase !== "live") bumpFlipbookRevision(node.id)
                            }}
                        />
                        {paperOpacity < 1 && (
                            <Text testID={`flipbook-alpha-hint-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                                Renders with transparency
                            </Text>
                        )}
                        <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                            {`Canvas ${params.width || 1024} x ${params.height || 1024}`}
                        </Text>
                        {/* Background INPUT section: display opacity of the
                            wired rotoscoping/reference feed. Only rendered
                            when something IS wired — an unwired slider next
                            to Paper's read as a duplicate opacity control
                            (#476 field report). */}
                        {backgroundSourceId && (
                            <>
                                <SectionLabel style={{ marginTop: NODE_SECTION_HEADER_MARGIN_TOP }}>Background Input</SectionLabel>
                                <NodeSliderRow
                                    label="Opacity"
                                    value={Math.max(0, Math.min(1, params.backgroundOpacity ?? 1))}
                                    min={0} max={1} step={0.05}
                                    valueTestID={`flipbook-bg-opacity-${node.id}`}
                                    onChange={(v, phase) => onParamChangeRef.current?.(node.id, "backgroundOpacity", v, phase)}
                                />
                                <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                                    Display opacity of the wired reference. Never rendered.
                                </Text>
                            </>
                        )}
                        {/* Frames INPUT (imageArray Phase 3): replace the
                            flipbook's frames with the wired array. Only
                            rendered when something IS wired — a bare button
                            with nothing to import reads as broken. */}
                        {framesSourceId && (
                            <>
                                <SectionLabel style={{ marginTop: NODE_SECTION_HEADER_MARGIN_TOP }}>Frames Input</SectionLabel>
                                <Pressable
                                    testID={`flipbook-import-frames-${node.id}`}
                                    onPress={() => onButtonPress?.(node.id, "flipbook", "importFramesButton")}
                                    onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
                                    style={({ hovered, pressed }) => ({
                                        height: 28, alignSelf: "stretch", alignItems: "center", justifyContent: "center",
                                        borderRadius: 6,
                                        borderWidth: 1,
                                        borderColor: colors.border,
                                        backgroundColor: pressed ? colors.surfacePressed : hovered ? colors.surfaceHover : "transparent",
                                    })}
                                >
                                    <Text style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "semibold" }}>
                                        Import Frames
                                    </Text>
                                </Pressable>
                                <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                                    Replaces all frames with the wired array. Undoable.
                                </Text>
                            </>
                        )}
                        <SectionLabel style={{ marginTop: NODE_SECTION_HEADER_MARGIN_TOP }}>Video Out</SectionLabel>
                        <Tooltip id="render.flipbook" testID={`flipbook-render-tip-${node.id}`} style={{ alignSelf: "stretch" }}>
                            <Pressable
                                testID={`flipbook-render-${node.id}`}
                                onPress={() => onButtonPress?.(node.id, "flipbook", "renderButton")}
                                onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
                                style={({ hovered, pressed }) => ({
                                    height: 28, alignSelf: "stretch", alignItems: "center", justifyContent: "center",
                                    borderRadius: 6,
                                    backgroundColor: pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill,
                                })}
                            >
                                {/* The stale dot says when the render is out of date. */}
                                <Text testID={`flipbook-render-${node.id}-label`} style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "semibold" }}>
                                    {baked ? "Render again" : "Render"}
                                </Text>
                            </Pressable>
                        </Tooltip>
                        {baked && (
                            <Text testID={`flipbook-bake-info-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, textAlign: "center" }}>
                                {`${(params.bakeDurationSec ?? 0).toFixed(1)}s · ${params.bakeFrameCount} frames @ ${params.bakeFps} fps${params.bakeMatteRef ? " · alpha" : ""}`}
                            </Text>
                        )}
                    </View>
                </Popover>
                </AnchoredPanel>
            )}
        </View>
    )
})

export function FlipbookBody({ node, facts, ctx, connections, nodeMap, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const { filterDropTarget } = facts
    const playbackStore = ctx.playbackStore
    // #469: the active frame's session. A single-layer compositeTextureId stays
    // stable across commits, so the revision is the re-render signal.
    const paintedTextureId = ctx.nativeSessionsRef.current.get(node.id)?.session.compositeTextureId || undefined
    const sessions = getFlipbookSessions(node.id)
    const flipbookRevision = sessions?.contentRevision ?? 0
    const thumbRevision = sessions?.thumbRevision ?? 0
    return (
        <FlipbookNode
            node={node}
            getScale={ctx.getScale}
            isSelected={!ctx.hideBrushNodes && isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            disableInteraction={ctx.isBrushMode}
            hasMemberSelection={ctx.hasMemberSelection}
            playbackStore={playbackStore}
            paintedTextureId={paintedTextureId}
            flipbookRevision={flipbookRevision}
            thumbRevision={thumbRevision}
            floatingOverlays={facts.floatingOverlays}
            backgroundSourceId={connections.find(c => c.toNodeId === node.id && c.toPortId.includes("in-background"))?.fromNodeId}
            framesSourceId={connections.find(c => c.toNodeId === node.id && c.toPortId.includes("in-frames"))?.fromNodeId}
            framesSourceRevision={framesSourceRevision(node.id, connections, nodeMap)}
            previewClock={ctx.previewClock}
            isFrameDropTarget={filterDropTarget?.nodeId === node.id && filterDropTarget?.kind === "flipbookStrip"}
            frameInsertIndex={filterDropTarget?.nodeId === node.id && filterDropTarget?.kind === "flipbookStrip" ? filterDropTarget.insertIndex : undefined}
            insertPreviewTextureId={filterDropTarget?.nodeId === node.id && filterDropTarget?.kind === "flipbookStrip" && filterDropTarget.sourceNodeId
                ? playbackStore?.getSnapshot().nodeOutputTextures.get(filterDropTarget.sourceNodeId) : undefined}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            onButtonPress={ctx.onButtonPress}
            onFlipbookAction={ctx.onFlipbookAction}
            sharedTransform={sharedTransform}
            shouldYieldOnPointerDown={ctx.shouldYieldOnPointerDown}
            renameTrigger={renameTrigger}
        />
    )
}
