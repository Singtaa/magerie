// Brush Node Component
// Renders a brush configuration node with a built-in paintable preview canvas.
// The preview acts as a "brush test pad" — strokes use the node's own brush params.

import React, { memo, useMemo, useRef, useCallback, useState, useEffect } from "react"
import { View, Text, Image, Pressable, Icon, stopUnlessContextClick } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { useNodeShell } from "../hooks"
import { NodeTitlePill } from "../Node"
import { BrushSlider, BrushRangeSlider, SelectControl, ToggleControl, BrushCurveEditor, BrushBackdropControl } from "../controls"
import type { SharedTransform, PointerEvent } from "../../styles"
import type { PlaybackStore } from "../../pipeline"
import { useNodeOutputTexture } from "../../pipeline"
import { subscribeBrushTextureRecoveries } from "../../canvas"
import type { BrushNodeParams } from "../../document"
import { isPersistenceOnlyDiff, PERSISTENCE_ONLY_BRUSH_PARAMS } from "../../node-types"
import { brushNodeParamsToBrushSettings } from "../../brush-library"
import { generateAutoPreview, acquirePreviewCanvas, setRecordedBrushPath, previewBackdropFor, type PreviewCanvasCache, type StrokePoint } from "../brushAutoPreview"
import { BrushSimpleControls, BrushUiModeToggle } from "./BrushNodeSimple"
import { BrushPortsSection } from "./BrushNodePorts"
import { SHAPE_TEXTURE_OPTIONS, GRAIN_TEXTURE_OPTIONS, PIXEL_SHAPE_OPTIONS, RENDERING_MODE_OPTIONS, BURNT_EDGES_MODE_OPTIONS, GRAIN_MODE_OPTIONS, GRAIN_APPLY_OPTIONS, parseTextureValue, textureOptionsFor } from "./brushTextureOptions"
import { useBrushThumbnailCapture } from "./useBrushThumbnailCapture"
import { useBrushSimpleMode } from "./useBrushSimpleMode"
import { BRUSH_SECTIONS, BrushSectionHeader } from "./BrushSectionHeader"
import { getBrushSectionStatus } from "./brushSectionStatus"
import { enqueueBrushRegen, cancelBrushRegen, hasBrushRegenPending } from "./brushRegenQueue"
import { NODE_PREVIEW_PADDING_H, NODE_PREVIEW_PADDING_TOP, BRUSH_PREVIEW_PADDING_BOTTOM } from "../nodePreviewLayout"
import { pressTime, isDoublePress } from "../../utils"
import type { PressTime } from "../../utils"
import { StaleDot } from "../NodeBadges"
import {
    NODE_WIDTH,
    HEADER_HEIGHT,
    PILL_ICON_SIZE,
    BRUSH_PREVIEW_HEIGHT,
    type GraphNode,
    type NodeChromeHandlers,
    type Port,
} from "../types"
import type { ChangePhase } from "../../utils"
import type { NodeBodyProps } from "../graphNodeSlotCtx"

const DOUBLE_CLICK_MS = 350

/** Every param a regen reads, bar the stroke, is equal (the stroke is
 *  compared as the one it replays). */
function sameRegenParams(prev: Record<string, unknown>, cur: Record<string, unknown>): boolean {
    for (const k of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
        if (prev[k] !== cur[k] && k !== "previewStroke" && !PERSISTENCE_ONLY_BRUSH_PARAMS.has(k)) return false
    }
    return true
}

// BrushNode Component

export interface BrushNodeProps {
    node: GraphNode
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    playbackStore?: PlaybackStore
    onParamPositions?: (nodeId: string, positions: Map<string, number>) => void
    chrome: NodeChromeHandlers
    /** Right-click landed on the PREVIEW area specifically: opens the
     *  preview-stroke menu (Reset / Apply Default / Save as Default) instead
     *  of the generic node menu. */
    onPreviewContextMenu?: (nodeId: string, position: { x: number; y: number }) => void
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void
    /** Multi-key commit: all keys land in one state pass + ONE history entry
     *  (#445). Simple mode's category pick / macro release commit through
     *  this so a single Cmd+Z reverts the whole gesture. */
    onParamsChange?: (nodeId: string, entries: Array<{ paramKey: string; value: unknown }>) => void
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    onOpenDropdown?: (
        nodeId: string,
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => void
    sharedTransform?: SharedTransform
    readOnly?: boolean
    onToggleExport?: (nodeId: string) => void
    /** Toggle minimal (Substance-iconic) mode. Shrinks the node to the preview canvas only. */
    onToggleMinimal?: (nodeId: string) => void
    /** Re-render signal when the native session refreshes the preview composite */
    paintedTextureId?: string
    /** True iff the per-node native session is mid-stroke. Computed by
     *  NodeGraph from `session.isActive`; React.memo picks up
     *  the boolean transition at begin/commit so BrushNode re-renders
     *  and re-evaluates its `previewTextureId` priority. Without this,
     *  the single-layer brush canvas's stable compositeTextureId would
     *  defeat memo and live-stroke pixels would stay hidden under the
     *  previous auto-preview until commit. */
    isStrokeActive?: boolean
    /** Ref to the per-node NativeStrokeSession map. Used to read the
     *  live composite texture during brush-mode painting and to detect
     *  in-flight strokes for display priority. */
    nativeSessionsRef?: React.RefObject<Map<string, import("../hooks/usePainting").NativeSessionEntry>>
    /** When true, the preview canvas allows painting (doesn't block pointer events) */
    isBrushMode?: boolean
    /** Callback to clear the brush preview canvas */
    onClearPreview?: (nodeId: string) => void
    /** GPU texture ID for the brush shape (initial value from upstream in-shape connection) */
    shapeTextureId?: string
    /** Node ID of the upstream shape source (for playback store subscription) */
    shapeSourceNodeId?: string
    /** Upstream node feeding in-grain, so the preview can SUBSCRIBE to its
     *  output texture rather than reading a render-time snapshot (#603). */
    grainSourceNodeId?: string
    /** GPU texture ID for grain/paper texture (from upstream in-grain connection) */
    grainTextureId?: string
    /** Get the recorded stroke for this node (from usePainting) */
    getRecordedStroke?: (nodeId: string) => { points: StrokePoint[]; sizeRatio: number; aspect: number; opacity: number; strokeId: string } | undefined
    /** Reports actual rendered height (from flexbox layout) for accurate box selection */
    onMeasuredHeight?: (nodeId: string, height: number) => void
    /** F2 hotkey trigger — see Node.renameTrigger. */
    renameTrigger?: number
}

export const BrushNode = memo(function BrushNode({
    node,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    playbackStore,
    onParamPositions,
    chrome,
    onPreviewContextMenu,
    onParamChange,
    onParamsChange,
    onButtonPress,
    onOpenDropdown,
    sharedTransform,
    readOnly,
    onToggleExport,
    onToggleMinimal,
    paintedTextureId,
    isStrokeActive: isStrokeActiveProp,
    nativeSessionsRef,
    isBrushMode,
    onClearPreview,
    shapeTextureId: shapeTexProp,
    shapeSourceNodeId,
    grainTextureId: grainTexProp,
    grainSourceNodeId,
    getRecordedStroke,
    onMeasuredHeight,
    renameTrigger,
}: BrushNodeProps) {
    // The title pill is the brush name's single source of truth (MAL, the
    // PaintToolbar and `.mage` read it).
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const nodeWidth = node.width ?? NODE_WIDTH

    // Reactively track upstream shape texture via playback store subscription
    // (the shapeTexProp snapshot doesn't update after async pipeline execution).
    // Pass undefined store when no shape source to avoid subscribing — the callback
    // fires inside flushSync on every pipeline tick, adding overhead during painting.
    const subscribedShapeTex = useNodeOutputTexture(
        shapeSourceNodeId ? playbackStore : undefined,
        shapeSourceNodeId ?? ""
    )
    const liveShapeTex = shapeSourceNodeId ? subscribedShapeTex : shapeTexProp

    // Grain gets the SAME subscription as shape, and the asymmetry it fixes is
    // what made a pasted brush render dark (#603).
    //
    // Both texture ids arrive as props computed from a render-time
    // `playbackStore.getSnapshot()` read. Shape then subscribes and prefers the
    // live value; grain did not, so when an upstream Image node's texture
    // changed - exactly what happens moments after a paste, once the asset
    // fetch lands - nothing told React. The preview kept its render made
    // WITHOUT grain, which is solid rather than broken up, and solid reads
    // darker. Any unrelated click re-rendered the slot, the snapshot was
    // re-read, and it corrected itself: the "click anywhere to fix it"
    // symptom, exactly.
    const subscribedGrainTex = useNodeOutputTexture(
        grainSourceNodeId ? playbackStore : undefined,
        grainSourceNodeId ?? ""
    )
    const liveGrainTex = grainSourceNodeId ? subscribedGrainTex : grainTexProp

    // Stable onToggleMinimal ref so handlePreviewPointerDown stays stable
    // even when the prop identity changes each render.
    const onToggleMinimalRef = useRef(onToggleMinimal)
    onToggleMinimalRef.current = onToggleMinimal

    // Double-click on the preview canvas toggles minimal (Substance-iconic) mode.
    // Skipped while in brush mode so paint strokes don't accidentally collapse
    // the node. Doesn't stopPropagation — the event still bubbles to the body
    // so node selection and drag-from-preview still work.
    const isBrushModeRef = useRef(isBrushMode)
    isBrushModeRef.current = isBrushMode
    const lastPreviewPressRef = useRef<PressTime | null>(null)
    const onPreviewContextMenuRef = useRef(onPreviewContextMenu)
    onPreviewContextMenuRef.current = onPreviewContextMenu
    const handlePreviewPointerDown = useCallback((e: PointerEvent) => {
        // Right-click on the preview gets the preview-stroke menu, not the
        // node menu. stopPropagation keeps the body handler from opening the
        // node menu underneath it.
        if (e.button === 2) {
            if (onPreviewContextMenuRef.current) {
                e.stopPropagation()
                onPreviewContextMenuRef.current(node.id, { x: e.x, y: e.y })
            }
            return
        }
        if (e.button !== 0) return
        if (isBrushModeRef.current) return
        // Judged by the events' own times, not when JS ran (#733).
        const at = pressTime(e)
        const double = isDoublePress(lastPreviewPressRef.current, at, DOUBLE_CLICK_MS)
        lastPreviewPressRef.current = at
        if (double) {
            onToggleMinimalRef.current?.(node.id)
            lastPreviewPressRef.current = null
        }
    }, [node.id])

    // Wrap onMove so a press that becomes a drag stops counting toward
    // double-click detection — without this, drag-from-preview followed by a
    // click within 350ms unintentionally toggles minimal mode. onMove fires
    // only after the drag threshold (5px) is crossed, which is exactly the
    // signal we want; useNodeShell's onDragStart fires on pointer-down before
    // any movement, so it can't distinguish a click from a drag.
    const onMoveRef = useRef(onMove)
    onMoveRef.current = onMove
    const handleMove = useCallback((nodeId: string, dx: number, dy: number, snap: boolean) => {
        lastPreviewPressRef.current = null
        onMoveRef.current(nodeId, dx, dy, snap)
    }, [])

    const { isDragging, dragHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove: handleMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
    })

    const handleBodyPointerDown = dragHandlers.onPointerDown

    const isMinimal = !!node.minimal

    // Collapsible section state — local UI state only (not persisted to document).
    // Each section name (see BRUSH_SECTIONS) is in the set when collapsed.
    // Defaults to all-collapsed so a freshly-created brush node renders compact
    // instead of as a tall wall of sliders; the user expands what they need.
    const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
        () => new Set(BRUSH_SECTIONS)
    )
    // Accordion by default (#552 Phase 3): a plain click opens the clicked
    // section and folds the rest, so the node height stays bounded — one
    // panel at a time, Procreate Brush Studio style. Clicking the open
    // section folds everything. Shift-click keeps the old independent toggle
    // for side-by-side comparison; alt-click (solo) is now equivalent to a
    // plain click on a folded section and stays for muscle memory.
    const toggleSection = useCallback((name: string, accordion: boolean, additive?: boolean) => {
        setCollapsedSections(prev => {
            if (additive) {
                const next = new Set(prev)
                if (next.has(name)) next.delete(name)
                else next.add(name)
                return next
            }
            if (prev.has(name) || accordion) {
                // Folded (or alt-solo): open this one, fold the rest.
                return new Set(BRUSH_SECTIONS.filter(s => s !== name))
            }
            // Open: fold everything.
            return new Set(BRUSH_SECTIONS)
        })
    }, [])

    // Stable callback refs
    const onParamChangeRef = useRef(onParamChange)
    onParamChangeRef.current = onParamChange
    const onParamsChangeRef = useRef(onParamsChange)
    onParamsChangeRef.current = onParamsChange
    const onButtonPressRef = useRef(onButtonPress)
    onButtonPressRef.current = onButtonPress
    const onOpenDropdownRef = useRef(onOpenDropdown)
    onOpenDropdownRef.current = onOpenDropdown

    // Forward declaration: scheduleAutoPreviewRegen is defined later in the
    // body, but stableOnChange needs to call it during interim slider drags
    // so the preview updates live. A ref breaks the ordering cycle.
    const scheduleAutoPreviewRegenRef = useRef<((params: BrushNodeParams) => void) | null>(null)

    // Mirror node.params in a ref so stableOnChange can read the latest
    // params without taking node.params as a useCallback dep. Without this,
    // every committed param change would re-create stableOnChange and force
    // every memo'd child slider to re-render — defeating React.memo on the
    // entire controls section.
    const paramsRef = useRef(node.params)
    paramsRef.current = node.params

    // Wall-clock of the last interim param change (a slider/toggle drag in
    // flight). The thumbnail PNG capture reschedules past it: that capture is
    // a synchronous readback + encode + disk write, a 100-300 ms freeze when
    // it lands mid-drag (preview diagnosis H1.5).
    const lastInterimAtRef = useRef(0)

    const stableOnChange = useCallback((paramKey: string, value: unknown, phase?: ChangePhase) => {
        onParamChangeRef.current?.(node.id, paramKey, value, phase)
        // A settings edit means the user now wants to see the brush WITH the
        // new params, which only the auto-preview re-render reflects (the live
        // composite is frozen pixels from the old settings). Stop preferring
        // the live composite so the display follows slider changes. Re-enabled
        // when the user paints another live stroke.
        hasLivePaintRef.current = false
        // Live preview update during slider drag.
        // Interim param changes skip setNodes in NodeGraph.handleParamChange
        // (an intentional perf optimization — see the comment there). That
        // means BrushNode never re-renders during the drag, so the auto-
        // preview useEffect that depends on `node.params` doesn't fire and
        // the preview canvas stays frozen until the slider releases. Drive
        // the regen directly from this wrapper instead so each interim tick
        // refreshes the preview with the new value.
        //
        // EXCEPT the pressure curve: dragging a curve point emits an interim
        // every pointer frame, and each regen is a full offscreen GPU stroke
        // render. Sustained curve tweaking saturated the main thread (the
        // "very laggy" report). The curve UI itself updates live (the editor's
        // own livePoints state); the preview just settles on pointer-up via
        // the node.params useEffect commit regen. Slider/toggle drags keep
        // their live preview.
        if (phase === "live") lastInterimAtRef.current = Date.now()
        if (phase === "live" && paramKey !== "pressureCurve") {
            const updated = { ...paramsRef.current, [paramKey]: value } as unknown as BrushNodeParams
            scheduleAutoPreviewRegenRef.current?.(updated)
        }
    }, [node.id])

    // Stable per-param onChange identities (#546 H1.1). A fresh inline arrow
    // per call site defeats the memo() on BrushSlider / BrushRangeSlider: one
    // auto-preview regen (up to ~30/sec during a slider drag) reconciles all
    // 34 controls. Handlers are cached per param key, so each control keeps
    // ONE function for the node's life and only the control whose value
    // actually changed re-renders.
    const stableOnChangeRef = useRef(stableOnChange)
    stableOnChangeRef.current = stableOnChange
    const changeHandlersRef = useRef(new Map<string, (value: never, phase?: ChangePhase) => void>())
    const onChangeFor = useCallback(<T,>(paramKey: string): ((value: T, phase?: ChangePhase) => void) => {
        let handler = changeHandlersRef.current.get(paramKey)
        if (!handler) {
            handler = ((value: unknown, phase?: ChangePhase) => {
                stableOnChangeRef.current(paramKey, value, phase)
            }) as (value: never, phase?: ChangePhase) => void
            changeHandlersRef.current.set(paramKey, handler)
        }
        return handler as unknown as (value: T, phase?: ChangePhase) => void
    }, [])

    // The one control whose value needs transforming (the Taper range slider's
    // right handle sits at 1 - endLength), so it can't use the generic
    // factory - but it still needs a stable identity.
    const onTaperEndLengthChange = useCallback((value: number, phase?: ChangePhase) => {
        stableOnChangeRef.current("taperEndLength", 1 - value, phase)
    }, [])

    const stableOnButtonPress = useCallback((paramKey: string) => {
        onButtonPressRef.current?.(node.id, node.type, paramKey)
    }, [node.id, node.type])

    const stableOnOpenDropdown = useCallback((
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => {
        onOpenDropdownRef.current?.(node.id, paramKey, position, width, options, currentValue, parseValue)
    }, [node.id])

    // Port layout measurement
    const paramWorldYsRef = useRef(new Map<string, number>())
    const handleParamLayout = useCallback((paramKey: string, centerY: number) => {
        const prev = paramWorldYsRef.current.get(paramKey)
        if (prev === undefined || Math.abs(prev - centerY) > 0.5) {
            paramWorldYsRef.current.set(paramKey, centerY)
            onParamPositions?.(node.id, paramWorldYsRef.current)
        }
    }, [node.id, onParamPositions])

    const { primaryInputs, primaryOutputs } = useMemo(() => {
        const primaryInputs = node.inputs.filter(p => !p.alignWithParam)
        const primaryOutputs = node.outputs.filter(p => !p.alignWithParam)
        return { primaryInputs, primaryOutputs }
    }, [node.inputs, node.outputs])

    // Texture picker commits ("none" sentinel -> undefined). The inline
    // fallback path only — the portal path parses via parseTextureValue.
    const onShapeTexture = useCallback((v: string) => stableOnChangeRef.current("shapeAssetPath", parseTextureValue(v)), [])
    const onGrainTexture = useCallback((v: string) => stableOnChangeRef.current("grainAssetPath", parseTextureValue(v)), [])
    // Collapsed SHAPE/GRAIN summaries say "input" when a wire overrides the
    // built-in asset at paint time.
    const shapeConnected = !!shapeSourceNodeId || !!shapeTexProp
    const grainConnected = !!liveGrainTex

    // Auto-preview stroke lifecycle
    // The auto-preview texture: the persistent preview canvas's own
    // layer (previewCanvasRef), rendered in place on every regen. Owned by
    // that canvas, never released on its own (#547 item 3).
    const autoPreviewTextureRef = useRef<string | null>(null)
    const autoPreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const [autoPreviewVersion, setAutoPreviewVersion] = useState(0)
    const recordedPathRef = useRef<{ points: StrokePoint[]; sizeRatio: number; opacity: number; strokeId?: string } | undefined>(undefined)
    // Long-lived offscreen canvas for `generateAutoPreview`: no
    // create+addLayer+release storm on every regen.
    // Released on unmount or when preview dimensions change (handled
    // inside `acquirePreviewCanvas`).
    const previewCanvasRef = useRef<PreviewCanvasCache | null>(null)

    // True once the user has painted a stroke LIVE in this brush-mode session
    // (as opposed to a stroke merely restored from persisted params). Gates
    // "keep showing the live composite after release" so we only hold the
    // native composite when it actually contains freshly-painted pixels — a
    // node opened with a persisted stroke but no live paint must still fall to
    // the auto-preview, whose canvas is the only place that stroke is rendered.
    const hasLivePaintRef = useRef(false)
    // The replay is older than the composite: set while a regen waits for the
    // node to stop showing it, cleared when one lands (#922).
    const replayStaleRef = useRef(false)
    // What the node shows: the thumbnail capture saves it.
    const displayedTextureRef = useRef<string | undefined>(undefined)

    // Simple-mode commit wiring (category pick / macro drags / mode toggle).
    // Extracted to useBrushSimpleMode for the max-lines cap.
    const { handlePickCategory, handleMacroChange, handleSetUiMode } = useBrushSimpleMode({
        nodeId: node.id,
        paramsRef,
        onParamChangeRef,
        onParamsChangeRef,
        hasLivePaintRef,
        lastInterimAtRef,
        scheduleAutoPreviewRegenRef,
    })

    // Restore recorded brush preview stroke from persisted params on mount
    useEffect(() => {
        const stroke = (node.params as BrushNodeParams | undefined)?.previewStroke
        if (stroke && stroke.points && stroke.points.length >= 2) {
            recordedPathRef.current = {
                points: stroke.points,
                sizeRatio: stroke.sizeRatio,
                opacity: stroke.opacity ?? 1,
                strokeId: stroke.strokeId,
            }
            setRecordedBrushPath(node.id, stroke.points, stroke.aspect, stroke.sizeRatio, stroke.opacity ?? 1, stroke.strokeId)
        }
    }, [node.id])

    // Extracted to useBrushThumbnailCapture for the max-lines cap.
    useBrushThumbnailCapture({
        nodeId: node.id,
        previewStroke: (node.params as BrushNodeParams | undefined)?.previewStroke,
        nativeSessionsRef, lastInterimAtRef, displayedTextureRef, autoPreviewTextureRef, onParamChangeRef,
    })

    // Compute canvas dimensions (must match resolveNodeTexture in usePainting).
    // In minimal mode nodeWidth already equals the inner canvas width, so the
    // padding drops to zero — the computed previewW stays constant across modes.
    const previewPad = node.minimal ? 0 : NODE_PREVIEW_PADDING_H
    const previewW = nodeWidth - previewPad * 2
    const previewH = BRUSH_PREVIEW_HEIGHT
    const texScale = 1024 / Math.max(previewW, previewH)
    const texW = Math.round(previewW * texScale)
    const texH = Math.round(previewH * texScale)

    // Regenerate the auto-preview from a given params snapshot. Trailing-
    // edge throttled at ~30fps so a fast slider drag still gives live
    // visual feedback without thrashing the GPU on every pointer frame.
    // Each call stores the latest params; the throttle window collapses
    // multiple calls into a single regen and a final regen fires after
    // the drag stops (so the canvas always settles on the released value).
    const pendingParamsRef = useRef<BrushNodeParams | null>(null)
    // Seeded with "now" so the MOUNT-triggered regen rides the throttle
    // timer (~33ms later, off the mount commit) instead of running its
    // GPU stroke render synchronously inside the document-open mount
    // storm: N brush nodes would add N sync offscreen renders to the first
    // frames of a freshly opened document (AGR P1.6, audit B14).
    const lastRegenTimeRef = useRef(Date.now())
    const REGEN_THROTTLE_MS = 33  // ~30 fps

    // The stroke a regen replays: this brush-mode session's recording (the
    // user's actual motion) outranks params. Without one, params are the
    // truth, INCLUDING the absence of a stroke: the preview menu's Reset
    // clears both stores, Apply Default Stroke sets params.
    const strokeToReplay = useCallback((params: BrushNodeParams) => {
        const live = getRecordedStroke?.(node.id)
        if (live && live.points.length >= 2) return live
        const persisted = (params as BrushNodeParams | undefined)?.previewStroke
        return persisted && persisted.points && persisted.points.length >= 2 ? persisted : undefined
    }, [getRecordedStroke, node.id])

    // What the last scheduled regen replays, and with which regen (it closes
    // over the canvas size and the shape and grain textures).
    const lastScheduledStrokeRef = useRef<unknown>(undefined)
    const lastScheduledRegenRef = useRef<((params: BrushNodeParams) => void) | null>(null)

    const runAutoPreviewRegen = useCallback((params: BrushNodeParams) => {
        if (!magerie.gpu) return
        const stroke = strokeToReplay(params)
        recordedPathRef.current = stroke
            ? { points: stroke.points, sizeRatio: stroke.sizeRatio, opacity: stroke.opacity ?? 1, strokeId: stroke.strokeId }
            : undefined

        const settings = brushNodeParamsToBrushSettings(params)
        if (liveShapeTex) {
            settings.shapeTextureId = liveShapeTex
        }
        if (liveGrainTex) {
            settings.grainTextureId = liveGrainTex
        }
        const rec = recordedPathRef.current
        if (rec) {
            settings.size = rec.sizeRatio * texW
            settings.opacity = rec.opacity
        }
        // The preview is the persistent preview canvas's own texture,
        // rendered in place: one id for the canvas's life, nothing copied,
        // allocated or released per regen (#547 item 3). The canvas owns
        // it; acquirePreviewCanvas defers releasing a resized-away canvas a
        // tick, so the Image is never left on a freed texture (#546 H3.2).
        previewCanvasRef.current = acquirePreviewCanvas(texW, texH, previewCanvasRef.current)
        const newTex = previewCanvasRef.current
            ? generateAutoPreview(magerie.gpu, texW, texH, settings, rec?.points, previewCanvasRef.current, rec?.strokeId) ?? null
            : null
        // Keep the last GOOD texture when generation failed (no canvas, or no
        // layer to render into). Installing null would leave the preview
        // permanently blank until something unrelated scheduled another
        // regen - a stale preview beats an empty one, and the next param
        // change regenerates. The same inputs may retry.
        if (!newTex) {
            lastScheduledRegenRef.current = null
            return
        }

        autoPreviewTextureRef.current = newTex
        replayStaleRef.current = false
        // The id is usually unchanged; the bump re-renders the node so the
        // board draws the new pixels.
        setAutoPreviewVersion(v => v + 1)
    }, [texW, texH, liveShapeTex, liveGrainTex, strokeToReplay])

    const showsLiveComposite = useCallback(() => {
        const id = hasLivePaintRef.current ? nativeSessionsRef?.current?.get(node.id)?.session.compositeTextureId : undefined
        return !!id && !!magerie.gpu?.hasTexture?.(id)
    }, [nativeSessionsRef, node.id])

    // Skip calls whose only diff from the last scheduled params is a
    // persistence-only field (see PERSISTENCE_ONLY_BRUSH_PARAMS in
    // node-types/brushDefaults.ts), e.g. `previewThumbnail`, refreshed by the
    // 600 ms post-commit PNG capture and not consumed by the regen.
    // Without this guard, every stroke commit triggers a second regen
    // ~600 ms later when the capture's debounced paramChange lands.
    //
    // Same stroke, regen and params as the last scheduled call: skip too. A
    // pad stroke's end and the previewStroke it writes each call here, and
    // the recording outranks that write (#922). `prev === cur` alone is no
    // reason: a stroke's end keeps the params.
    const lastScheduledParamsRef = useRef<Record<string, unknown> | null>(null)
    const scheduleAutoPreviewRegen = useCallback((params: BrushNodeParams) => {
        // Nothing reads the replay while the node shows the composite.
        if (showsLiveComposite()) {
            replayStaleRef.current = true
            return
        }
        const prev = lastScheduledParamsRef.current
        const cur = params as unknown as Record<string, unknown>
        const stroke = strokeToReplay(params)
        const sameReplay = lastScheduledRegenRef.current === runAutoPreviewRegen
            && lastScheduledStrokeRef.current === stroke
        // Skip only when no regen is in flight. `pendingParamsRef` non-null
        // means a scheduled regen hasn't dispatched yet — and its trailing
        // timer may just have been cleared by the [node.params] effect
        // cleanup. A macro release-commit hits exactly that: the commit's
        // only diff vs the last interim schedule is the persistence-only
        // `simpleMacros` record, but the interim's regen is still owed —
        // skipping here would drop it and freeze the preview mid-value.
        if (prev && pendingParamsRef.current === null
            && (isPersistenceOnlyDiff(prev, cur) || (sameReplay && sameRegenParams(prev, cur)))) {
            lastScheduledParamsRef.current = cur
            if (!hasBrushRegenPending(node.id)) replayStaleRef.current = false
            return
        }
        lastScheduledParamsRef.current = cur
        lastScheduledStrokeRef.current = stroke
        lastScheduledRegenRef.current = runAutoPreviewRegen

        pendingParamsRef.current = params
        const now = Date.now()
        const elapsed = now - lastRegenTimeRef.current
        if (elapsed >= REGEN_THROTTLE_MS) {
            // Throttle window has passed — enqueue on the shared regen
            // queue (one regen per frame, #311). Running inline here is
            // what produced the 330-360 ms pen-lift stall: one stroke
            // commit re-fires this for every brush node fed by the
            // painted image, and all their throttle windows have elapsed.
            if (autoPreviewTimerRef.current !== null) {
                clearTimeout(autoPreviewTimerRef.current)
                autoPreviewTimerRef.current = null
            }
            lastRegenTimeRef.current = now
            const p = pendingParamsRef.current
            pendingParamsRef.current = null
            if (p) enqueueBrushRegen(node.id, () => runAutoPreviewRegen(p))
        } else if (autoPreviewTimerRef.current === null) {
            // Inside the throttle window — schedule a trailing-edge call so
            // the final value still lands once the drag pauses.
            autoPreviewTimerRef.current = setTimeout(() => {
                autoPreviewTimerRef.current = null
                lastRegenTimeRef.current = Date.now()
                const p = pendingParamsRef.current
                pendingParamsRef.current = null
                if (p) enqueueBrushRegen(node.id, () => runAutoPreviewRegen(p))
            }, REGEN_THROTTLE_MS - elapsed)
        }
    }, [runAutoPreviewRegen, strokeToReplay, showsLiveComposite, node.id])
    scheduleAutoPreviewRegenRef.current = scheduleAutoPreviewRegen

    // Drive the regen from prop changes too — handles undo/redo, instance
    // sync, and the final commit at slider release.
    useEffect(() => {
        scheduleAutoPreviewRegen(node.params as unknown as BrushNodeParams)
        return () => {
            if (autoPreviewTimerRef.current !== null) {
                clearTimeout(autoPreviewTimerRef.current)
                autoPreviewTimerRef.current = null
            }
        }
    }, [node.params, scheduleAutoPreviewRegen])

    // A shape or grain that failed to load loaded after all (#901): a preview
    // drawn while it was unread lacks it, and the same params run again.
    useEffect(() => subscribeBrushTextureRecoveries(() => {
        lastScheduledRegenRef.current = null
        scheduleAutoPreviewRegenRef.current?.(paramsRef.current as unknown as BrushNodeParams)
    }), [])

    // A replay put off while the node showed the composite, due now it doesn't.
    useEffect(() => {
        if (!replayStaleRef.current || showsLiveComposite() || pendingParamsRef.current !== null || hasBrushRegenPending(node.id)) return
        scheduleAutoPreviewRegen(node.params as unknown as BrushNodeParams)
    })

    // Hold the composite from a stroke's start (the replay is not
    // byte-identical), so the render at pen-up already shows it: set at the
    // end, that render showed the old auto-preview until the regen landed
    // (a flicker at pen lift). At the end the replay of the recording
    // waits until the node stops showing the composite. Edges only: re-arming
    // on every params change put the old stroke back over a new category or a
    // released slider.
    const wasStrokeActiveRef = useRef(isStrokeActiveProp)
    useEffect(() => {
        const was = wasStrokeActiveRef.current
        wasStrokeActiveRef.current = isStrokeActiveProp
        if (isStrokeActiveProp && !was) hasLivePaintRef.current = true
        else if (was && !isStrokeActiveProp && paintedTextureId) replayStaleRef.current = true
    }, [paintedTextureId, isStrokeActiveProp])

    // Release the cached preview canvas on unmount; the auto-preview
    // texture is its layer, freed with it.
    useEffect(() => {
        return () => {
            cancelBrushRegen(node.id)
            autoPreviewTextureRef.current = null
            if (previewCanvasRef.current) {
                previewCanvasRef.current.handle.release()
                previewCanvasRef.current = null
            }
        }
    }, [node.id])

    // Clear user painting when exiting paint mode, capture recorded stroke
    const wasBrushModeRef = useRef(isBrushMode)
    useEffect(() => {
        if (wasBrushModeRef.current && !isBrushMode) {
            // Grab recorded stroke before clearing
            const recorded = getRecordedStroke?.(node.id)
            if (recorded && recorded.points.length >= 2) {
                recordedPathRef.current = {
                    points: recorded.points,
                    sizeRatio: recorded.sizeRatio,
                    opacity: recorded.opacity ?? 1,
                    strokeId: recorded.strokeId,
                }
                // Generate new auto-preview synchronously BEFORE clearing user painting
                if (magerie.gpu) {
                    const settings = brushNodeParamsToBrushSettings(
                        node.params as unknown as BrushNodeParams
                    )
                    if (liveShapeTex) settings.shapeTextureId = liveShapeTex
                    if (liveGrainTex) settings.grainTextureId = liveGrainTex
                    settings.size = recorded.sizeRatio * texW
                    settings.opacity = recorded.opacity ?? 1
                    previewCanvasRef.current = acquirePreviewCanvas(texW, texH, previewCanvasRef.current)
                    const newTex = previewCanvasRef.current
                        ? generateAutoPreview(magerie.gpu, texW, texH, settings, recorded.points, previewCanvasRef.current, recorded.strokeId) ?? null
                        : null
                    // Same invariants as the hot path above: keep the last
                    // good texture if generation failed. Rendered in place
                    // into the persistent preview canvas, so there is no
                    // previous texture to release: the Image is never left
                    // bound to a freed one (the "preview flashes empty when I
                    // leave paint mode" report cannot recur by construction,
                    // #547 item 3).
                    if (newTex) {
                        autoPreviewTextureRef.current = newTex
                        replayStaleRef.current = false
                        setAutoPreviewVersion(v => v + 1)
                    }
                }
            }
            // Exiting paint mode → clear user painting, auto-preview takes over.
            // The live composite is about to be wiped, so stop preferring it.
            if (nativeSessionsRef?.current?.has(node.id)) {
                onClearPreview?.(node.id)
            }
            hasLivePaintRef.current = false
        }
        wasBrushModeRef.current = isBrushMode
    }, [isBrushMode, node.id, onClearPreview, nativeSessionsRef, getRecordedStroke])

    // Display priority
    // During an ACTIVE stroke (pointer down + dragging in brush mode),
    // show the live native composite — the C++ canvas refreshes it
    // per dab so on-screen feedback is per-frame.
    //
    // AFTER a live stroke (still in brush mode, no param change pending),
    // KEEP showing that live composite. The auto-preview is a separate
    // re-render of the recorded path and is not byte-identical to the live
    // composite (it re-runs the coordinator from the recorded samples and
    // ends one CR segment short), so switching to it on pointer-up produces
    // a visible "snap" where the just-drawn stroke subtly changes shape.
    // The live composite IS what the user drew, so we hold it until there's
    // a real reason to re-render: a settings edit clears hasLivePaintRef (see
    // stableOnChange) so the display follows the auto-preview again, and
    // painting another stroke re-sets it. (This pre-existing swap predates the
    // taper work — see #248 review.)
    //
    // The auto-preview path is still essential for slider drags (it restamps
    // the recorded path with new settings — frozen painted pixels can't do
    // that) and for non-painted / reloaded / instance nodes.
    const sessionEntry = nativeSessionsRef?.current?.get(node.id)
    const isStrokeActive = sessionEntry?.session.isActive ?? false
    let previewTextureId: string | undefined

    // Live composite: during the stroke, AND after it (while the live-painted
    // stroke is the freshest truth and the user hasn't edited a setting since).
    // hasLivePaintRef ensures we only hold the composite when it actually
    // contains painted pixels (not for persisted-stroke-only nodes).
    const preferLiveComposite = isStrokeActive || hasLivePaintRef.current || replayStaleRef.current
    if (preferLiveComposite && sessionEntry) {
        const compositeId = sessionEntry.session.compositeTextureId
        if (compositeId && magerie.gpu?.hasTexture?.(compositeId)) {
            previewTextureId = compositeId
        }
    }

    if (!previewTextureId && autoPreviewTextureRef.current) {
        const autoTexId = autoPreviewTextureRef.current
        if (magerie.gpu?.hasTexture?.(autoTexId)) {
            previewTextureId = autoTexId
        }
    }

    // Final fallback: if the auto-preview hasn't been generated yet (e.g.,
    // briefly on first mount before the regen useEffect fires), fall back
    // to the painted composite so the canvas isn't blank.
    if (!previewTextureId && sessionEntry) {
        const compositeId = sessionEntry.session.compositeTextureId
        if (compositeId && magerie.gpu?.hasTexture?.(compositeId)) {
            previewTextureId = compositeId
        }
    }
    displayedTextureRef.current = previewTextureId
    // autoPreviewVersion is consumed by the hidden debug Text element below;
    // its state bumps drive the re-render that picks up the latest engine.

    // Report actual rendered height for accurate box selection
    const onMeasuredHeightRef = useRef(onMeasuredHeight)
    onMeasuredHeightRef.current = onMeasuredHeight
    const lastMeasuredHeight = useRef(0)
    const handleLayout = useCallback((e: { width: number; height: number }) => {
        if (Math.abs(e.height - lastMeasuredHeight.current) > 0.5) {
            lastMeasuredHeight.current = e.height
            onMeasuredHeightRef.current?.(node.id, e.height)
        }
    }, [node.id])

    return (
        <View
            style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: nodeWidth,
                pointerEvents: isBrushMode ? "none" : "auto",
            }}
            sharedTransform={sharedTransform}
        >
            {/* Hidden debug: tests inspect this to verify auto-preview regens */}
            <Text
                testID={`debug-brush-preview-version-${node.id}`}
                style={{ position: "absolute", left: -9999 }}
            >
                {autoPreviewVersion}
            </Text>
            <Text
                testID={`debug-brush-preview-source-${node.id}`}
                style={{ position: "absolute", left: -9999 }}
            >
                {!previewTextureId ? "none" : previewTextureId === autoPreviewTextureRef.current ? "auto" : "live"}
            </Text>
            <View
                testID={nodeTestId}
                style={{
                    backgroundColor: colors.nodeBackground,
                    borderRadius: ng.nodeBorderRadius,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onLayout={handleLayout}
                onPointerDown={handleBodyPointerDown}
                onPointerMove={dragHandlers.onPointerMove}
                onPointerUp={dragHandlers.onPointerUp}
            >
                {isMinimal ? (
                    /* Minimal (Substance-iconic) mode: the body IS the preview
                       canvas — no header pad, no ports section, no params, no
                       overlay buttons. The outer body's borderRadius + overflow
                       :hidden clip the Image corners, so this inner container
                       stays square-cornered. Ports float on left/right via
                       NodeGraph's port layer (node.minimal path).
                       Explicit height (not flex) drives the body's content
                       height — without it the body collapses to 0.
                       Double-click on the canvas returns the node to normal mode. */
                    <View
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- paper-white canvas behind the brush stroke preview, theme-independent
                        style={{ height: BRUSH_PREVIEW_HEIGHT, backgroundColor: "#ffffff" }}
                        onPointerDown={handlePreviewPointerDown}
                    >
                        <Image
                            testID={`playback-image-${node.id}`}
                            textureId={previewTextureId}
                            style={{
                                position: "absolute",
                                top: 0, left: 0, right: 0, bottom: 0,
                            }}
                            resizeMode="contain"
                        />
                    </View>
                ) : (
                    <>
                {/* Top breathing pad — title now lives in the pill below the node */}
                <View style={{ height: HEADER_HEIGHT }} />

                {/* Preview Canvas. Double-click collapses to minimal (Substance-
                    iconic) mode — skipped while painting (isBrushMode). */}
                <View style={{ paddingHorizontal: NODE_PREVIEW_PADDING_H, paddingTop: NODE_PREVIEW_PADDING_TOP, paddingBottom: BRUSH_PREVIEW_PADDING_BOTTOM }}>
                    <View
                        style={{
                            height: BRUSH_PREVIEW_HEIGHT,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- paper-white canvas behind the brush stroke preview, theme-independent
                            backgroundColor: "#ffffff",
                            borderRadius: 8,
                            overflow: "hidden",
                        }}
                        onPointerDown={handlePreviewPointerDown}
                    >
                        <Image
                            testID={`playback-image-${node.id}`}
                            textureId={previewTextureId}
                            style={{
                                position: "absolute",
                                top: 0, left: 0, right: 0, bottom: 0,
                            }}
                            resizeMode="contain"
                        />
                        {/* Clear button — only for user painting, not auto-preview */}
                        {!!sessionEntry && !isBrushMode && onClearPreview && (
                            <Pressable
                                testID={`brush-clear-${node.id}`}
                                onPress={() => onClearPreview(node.id)}
                                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={({ hovered }) => ({
                                    position: "absolute" as const,
                                    top: 6,
                                    right: 6,
                                    width: 22,
                                    height: 22,
                                    borderRadius: 4,
                                    alignItems: "center" as const,
                                    justifyContent: "center" as const,
                                    backgroundColor: hovered ? "rgba(0,0,0,0.5)" : "rgba(0,0,0,0.3)",
                                })}
                            >
                                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- white icon on the dark overlay button floating over the paper-white canvas */}
                                <Icon name="ui-trash" size={12} color="#ffffff" />
                            </Pressable>
                        )}
                        {/* Dev-only: save recorded stroke as app default */}
                        {__DEV__ && recordedPathRef.current && !isBrushMode && (
                            <Pressable
                                onPress={() => {
                                    const rec = recordedPathRef.current
                                    if (!rec) return
                                    const data = JSON.stringify({
                                        points: rec.points,
                                        aspect: previewW / previewH,
                                        sizeRatio: rec.sizeRatio,
                                    })
                                    const result = magerie.fs.writeFile("_default_stroke.json", data)
                                    if (result.ok) {
                                        console.log("[DEV] Default stroke saved to _default_stroke.json (" + rec.points.length + " points)")
                                    }
                                }}
                                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={({ hovered }) => ({
                                    position: "absolute" as const,
                                    bottom: 6,
                                    right: 6,
                                    paddingHorizontal: 6,
                                    paddingVertical: 3,
                                    borderRadius: 4,
                                    alignItems: "center" as const,
                                    justifyContent: "center" as const,
                                    backgroundColor: hovered ? "rgba(0,0,0,0.6)" : "rgba(0,0,0,0.35)",
                                })}
                            >
                                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- dev-only label on the dark overlay button over the paper-white canvas */}
                                <Text style={{ color: "#ffffff", fontSize: 9, fontWeight: "bold" }}>
                                    Set Default
                                </Text>
                            </Pressable>
                        )}
                    </View>
                </View>

                {/* Primary Ports Section (+ built-in texture badges) */}
                {(primaryInputs.length > 0 || primaryOutputs.length > 0) && (
                    <BrushPortsSection inputs={primaryInputs} outputs={primaryOutputs} />
                )}

                {/* Full-width Simple/Advanced segmented toggle, both modes.
                    Owns its padded wrapper + pointerEvents reset. */}
                {node.params && onParamChange && (
                    <BrushUiModeToggle
                        nodeId={node.id}
                        mode={(node.params as unknown as BrushNodeParams).uiMode === "simple" ? "simple" : "advanced"}
                        nodeWidth={nodeWidth}
                        brushMode={!!isBrushMode}
                        onSetMode={handleSetUiMode}
                    />
                )}

                {/* Custom Brush Controls */}
                {node.params && onParamChange && (() => {
                    const p = node.params as unknown as BrushNodeParams
                    const isSimple = p.uiMode === "simple"
                    // Collapsed-header summary + modified dot (#552 Phase 3).
                    const sectionStatus = (name: string) =>
                        getBrushSectionStatus(name, p, { hasGrainInput: grainConnected, hasShapeInput: shapeConnected })
                    return (
                        <View
                            style={{
                                paddingHorizontal: NODE_PREVIEW_PADDING_H,
                                paddingTop: NODE_PREVIEW_PADDING_TOP,
                                paddingBottom: 8,
                                // Re-enable hit testing in brush mode. The outer wrapper
                                // sets pointerEvents:"none" so canvas clicks bubble to
                                // NodeGraph for painting; CSS-style inheritance flows
                                // that "none" down to every child by default, including
                                // the sliders. Setting "auto" here resets the chain so
                                // the controls section and its descendants are hit
                                // targets again.
                                pointerEvents: isBrushMode ? "auto" : undefined,
                            }}
                            // Stop propagation in brush mode so a click on empty space
                            // between sliders doesn't bubble up to the inner body's
                            // drag handler (which still fires during dispatch even
                            // though the inner View is hit-test transparent — dispatch
                            // bubbles through the React tree regardless of pointerEvents).
                            // Slider clicks already stop propagation themselves, so this
                            // only affects the gaps between controls.
                            onPointerDown={isBrushMode ? (e: PointerEvent) => e.stopPropagation() : undefined}
                        >
                            {/* Simple mode: category chips + physical macro
                                sliders (js/src/brush-simple). Advanced mode:
                                the full param sections below. */}
                            {isSimple && (
                                <BrushSimpleControls
                                    nodeId={node.id}
                                    innerWidth={nodeWidth - NODE_PREVIEW_PADDING_H * 2}
                                    selectedCategoryId={p.simpleCategory}
                                    macroValues={p.simpleMacros}
                                    params={p}
                                    onPickCategory={handlePickCategory}
                                    onMacroChange={handleMacroChange}
                                />
                            )}
                            {!isSimple && (<>
                            {/* Brush name lives on `node.label` (the title pill is the
                                source of truth across MAL, Omni Assets, and the
                                PaintToolbar) — no in-body name input needed. */}
                            <BrushRangeSlider
                                testID={`brush-slider-size-${node.id}`}
                                label="Size"
                                minValue={p.sizeMin}
                                maxValue={p.sizeMax}
                                onChangeMin={onChangeFor("sizeMin")}
                                onChangeMax={onChangeFor("sizeMax")}
                            />
                            <BrushRangeSlider
                                testID={`brush-slider-opacity-${node.id}`}
                                label="Opacity"
                                minValue={p.opacityMin}
                                maxValue={p.opacityMax}
                                onChangeMin={onChangeFor("opacityMin")}
                                onChangeMax={onChangeFor("opacityMax")}
                            />
                            <BrushSlider
                                testID={`brush-slider-flow-${node.id}`}
                                label="Flow"
                                value={p.flow}
                                percent
                                onChange={onChangeFor("flow")}
                            />

                            <BrushSectionHeader
                                label="STROKE"
                                name="stroke"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("stroke")}
                                {...sectionStatus("stroke")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("stroke") && (
                                <>
                                    <BrushSlider testID={`brush-slider-spacing-${node.id}`}
                                        label="Spacing" value={p.spacing} min={0.01} max={1} percent
                                        onChange={onChangeFor("spacing")} />
                                    <BrushSlider testID={`brush-slider-spacing-jitter-${node.id}`}
                                        label="Spacing Jitter" value={p.spacingJitter} percent
                                        onChange={onChangeFor("spacingJitter")} />
                                    <BrushSlider testID={`brush-slider-jitter-lateral-${node.id}`}
                                        label="Jitter Lateral" value={p.jitterLateral} percent
                                        onChange={onChangeFor("jitterLateral")} />
                                    <BrushSlider testID={`brush-slider-jitter-linear-${node.id}`}
                                        label="Jitter Linear" value={p.jitterLinear} percent
                                        onChange={onChangeFor("jitterLinear")} />
                                    <BrushSlider testID={`brush-slider-fall-off-${node.id}`}
                                        label="Fall Off" value={p.fallOff} percent
                                        onChange={onChangeFor("fallOff")} />
                                </>
                            )}

                            <BrushSectionHeader
                                label="SHAPE"
                                name="shape"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("shape")}
                                {...sectionStatus("shape")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("shape") && (
                                <>
                                    <SelectControl
                                        testID={`brush-select-shape-texture-${node.id}`}
                                        label="Texture"
                                        value={p.shapeAssetPath ?? "none"}
                                        options={textureOptionsFor(SHAPE_TEXTURE_OPTIONS, p.shapeAssetPath)}
                                        onChange={onShapeTexture}
                                        onOpenDropdown={onOpenDropdown
                                            ? (position, width, options, currentValue) =>
                                                stableOnOpenDropdown("shapeAssetPath", position, width, options, currentValue, parseTextureValue)
                                            : undefined}
                                    />
                                    <SelectControl
                                        testID={`brush-select-pixel-shape-${node.id}`}
                                        label="Pixel"
                                        value={p.pixelShape ?? "off"}
                                        options={PIXEL_SHAPE_OPTIONS}
                                        onChange={onChangeFor("pixelShape")}
                                        onOpenDropdown={onOpenDropdown
                                            ? (position, width, options, currentValue) =>
                                                stableOnOpenDropdown("pixelShape", position, width, options, currentValue)
                                            : undefined}
                                    />
                                    <BrushBackdropControl
                                        testID={`brush-backdrop-${node.id}`}
                                        value={previewBackdropFor(p)}
                                        onChange={onChangeFor("previewBackdrop")}
                                    />
                                    {/* Rotation / scatter only bite with a shape texture
                                        (in-shape input or shapeAssetPath) — a procedural
                                        circle is rotationally symmetric. */}
                                    <BrushSlider testID={`brush-slider-rotation-${node.id}`}
                                        label="Rotation" value={p.rotation ?? 0} min={0} max={360} step={1}
                                        formatValue={(v) => `${Math.round(v)}°`}
                                        onChange={onChangeFor("rotation")} />
                                    <ToggleControl
                                        label="Follow Stroke"
                                        value={p.rotationFollowStroke ?? false}
                                        onChange={onChangeFor("rotationFollowStroke")} />
                                    <BrushSlider testID={`brush-slider-rotation-scatter-${node.id}`}
                                        label="Scatter" value={p.rotationScatter ?? 1} percent
                                        onChange={onChangeFor("rotationScatter")} />
                                    <BrushSlider testID={`brush-slider-rotation-randomized-${node.id}`}
                                        label="Randomized" value={p.rotationRandomized ?? 0} percent
                                        onChange={onChangeFor("rotationRandomized")} />
                                    <BrushSlider testID={`brush-slider-count-${node.id}`}
                                        label="Count" value={p.count ?? 1} min={1} max={16} step={1}
                                        formatValue={(v) => `${Math.round(v)}`}
                                        onChange={onChangeFor("count")} />
                                    {(p.count ?? 1) > 1 && (
                                        <BrushSlider testID={`brush-slider-count-jitter-${node.id}`}
                                            label="Count Jitter" value={p.countJitter ?? 0} percent
                                            onChange={onChangeFor("countJitter")} />
                                    )}
                                    <BrushSlider testID={`brush-slider-roundness-${node.id}`}
                                        label="Roundness" value={p.roundness ?? 1} min={0.05} max={1} step={0.01}
                                        formatValue={(v) => `${Math.round(v * 100)}%`}
                                        onChange={onChangeFor("roundness")} />
                                    <ToggleControl
                                        label="Flip X"
                                        value={p.flipX ?? false}
                                        onChange={onChangeFor("flipX")} />
                                    <ToggleControl
                                        label="Flip Y"
                                        value={p.flipY ?? false}
                                        onChange={onChangeFor("flipY")} />
                                </>
                            )}

                            <BrushSectionHeader
                                label="GRAIN"
                                name="grain"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("grain")}
                                {...sectionStatus("grain")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("grain") && (
                                <>
                            <SelectControl
                                testID={`brush-select-grain-texture-${node.id}`}
                                label="Texture"
                                value={p.grainAssetPath ?? "none"}
                                options={textureOptionsFor(GRAIN_TEXTURE_OPTIONS, p.grainAssetPath)}
                                onChange={onGrainTexture}
                                onOpenDropdown={onOpenDropdown
                                    ? (position, width, options, currentValue) =>
                                        stableOnOpenDropdown("grainAssetPath", position, width, options, currentValue, parseTextureValue)
                                    : undefined}
                            />
                            <SelectControl
                                testID={`brush-select-grain-mode-${node.id}`}
                                label="Grain Mode"
                                value={p.grainMode ?? "texturized"}
                                options={GRAIN_MODE_OPTIONS}
                                onChange={onChangeFor("grainMode")}
                                onOpenDropdown={onOpenDropdown
                                    ? (position, width, options, currentValue) =>
                                        stableOnOpenDropdown("grainMode", position, width, options, currentValue)
                                    : undefined}
                            />
                            <SelectControl
                                testID={`brush-select-grain-apply-${node.id}`}
                                label="Grain Apply"
                                value={p.grainApply ?? "multiply"}
                                options={GRAIN_APPLY_OPTIONS}
                                onChange={onChangeFor("grainApply")}
                                onOpenDropdown={onOpenDropdown
                                    ? (position, width, options, currentValue) =>
                                        stableOnOpenDropdown("grainApply", position, width, options, currentValue)
                                    : undefined}
                            />
                            <BrushSlider testID={`brush-slider-grain-depth-${node.id}`}
                                label="Depth" value={p.grainDepth ?? 0.5} percent
                                onChange={onChangeFor("grainDepth")} />
                            {(p.grainMode ?? "texturized") === "moving" && (
                                <BrushSlider testID={`brush-slider-grain-movement-${node.id}`}
                                    label="Movement" value={p.grainMovement ?? 0} percent
                                    onChange={onChangeFor("grainMovement")} />
                            )}
                            {/* Pressure-crush floor (height mode): hard press
                                slides depth to this, so max pressure = solid.
                                Unset displays as Depth (= no crush). */}
                            {(p.grainApply ?? "multiply") === "height" && (
                                <BrushSlider testID={`brush-slider-grain-depth-min-${node.id}`}
                                    label="Depth Min" value={p.grainDepthMin ?? p.grainDepth ?? 0.5} percent
                                    onChange={onChangeFor("grainDepthMin")} />
                            )}
                            <BrushSlider testID={`brush-slider-grain-scale-${node.id}`}
                                label="Scale" value={p.grainScale ?? 0.25} percent
                                onChange={onChangeFor("grainScale")} />
                            {/* Grain sharpness: mip bias 0..1 -> 0..-2
                                mips; 50% = the tuned default. Shown for
                                height mode only. */}
                            {(p.grainApply ?? "multiply") === "height" && (
                                <BrushSlider testID={`brush-slider-grain-detail-${node.id}`}
                                    label="Detail" value={p.grainDetail ?? 0.5} percent
                                    onChange={onChangeFor("grainDetail")} />
                            )}
                                </>
                            )}

                            <BrushSectionHeader
                                label="TAPER"
                                name="taper"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("taper")}
                                {...sectionStatus("taper")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("taper") && (
                                <>
                                    {/* Dual-handle range: left handle = start taper length,
                                        right handle position = where the end taper begins, so
                                        end length = 1 - maxValue. Lengths are diameter-relative. */}
                                    <BrushRangeSlider testID={`brush-range-taper-length-${node.id}`}
                                        label="Length"
                                        minValue={p.taperStartLength ?? 0}
                                        maxValue={1 - (p.taperEndLength ?? 0)}
                                        onChangeMin={onChangeFor("taperStartLength")}
                                        onChangeMax={onTaperEndLengthChange} />
                                    <BrushSlider testID={`brush-slider-taper-size-${node.id}`}
                                        label="Size" value={p.taperSize ?? 0} percent
                                        onChange={onChangeFor("taperSize")} />
                                    <BrushSlider testID={`brush-slider-taper-opacity-${node.id}`}
                                        label="Opacity" value={p.taperOpacity ?? 0} percent
                                        onChange={onChangeFor("taperOpacity")} />
                                    <BrushSlider testID={`brush-slider-taper-pressure-${node.id}`}
                                        label="Pressure" value={p.taperPressure ?? 0} percent
                                        onChange={onChangeFor("taperPressure")} />
                                    <BrushSlider testID={`brush-slider-taper-tip-${node.id}`}
                                        label="Tip" value={p.taperTip ?? 0} percent
                                        onChange={onChangeFor("taperTip")} />
                                </>
                            )}

                            <BrushSectionHeader
                                label="RENDERING"
                                name="rendering"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("rendering")}
                                {...sectionStatus("rendering")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("rendering") && (
                                <>
                            <SelectControl
                                testID={`brush-select-rendering-mode-${node.id}`}
                                label="Rendering Mode"
                                value={p.renderingMode ?? "lightGlaze"}
                                options={RENDERING_MODE_OPTIONS}
                                onChange={onChangeFor("renderingMode")}
                                // Match NodeParameters: only pass portal-mode callback when
                                // the parent actually has a dropdown handler; otherwise
                                // SelectControl falls back to its local open state.
                                onOpenDropdown={onOpenDropdown
                                    ? (position, width, options, currentValue) =>
                                        stableOnOpenDropdown("renderingMode", position, width, options, currentValue)
                                    : undefined}
                            />

                            <BrushSlider testID={`brush-slider-buildup-${node.id}`}
                                label="Buildup" value={p.buildup ?? 0}
                                onChange={onChangeFor("buildup")} />
                            <BrushSlider testID={`brush-slider-wet-edges-${node.id}`}
                                label="Wet Edges" value={p.wetEdges ?? 0}
                                onChange={onChangeFor("wetEdges")} />
                            <BrushSlider testID={`brush-slider-burnt-edges-${node.id}`}
                                label="Burnt Edges" value={p.burntEdges ?? 0}
                                onChange={onChangeFor("burntEdges")} />
                            <SelectControl
                                testID={`brush-select-burnt-edges-mode-${node.id}`}
                                label="Burnt Edges Mode"
                                value={p.burntEdgesBlendMode ?? "multiply"}
                                options={BURNT_EDGES_MODE_OPTIONS}
                                onChange={onChangeFor("burntEdgesBlendMode")}
                                onOpenDropdown={onOpenDropdown
                                    ? (position, width, options, currentValue) =>
                                        stableOnOpenDropdown("burntEdgesBlendMode", position, width, options, currentValue)
                                    : undefined}
                            />
                            <BrushSlider testID={`brush-slider-wet-blur-${node.id}`}
                                label="Wash Blur" value={p.wetBlur ?? 0}
                                onChange={onChangeFor("wetBlur")} />
                                </>
                            )}

                            <BrushSectionHeader
                                label="WET MIX"
                                name="wet-mix"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("wet-mix")}
                                {...sectionStatus("wet-mix")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("wet-mix") && (
                                <>
                                    {/* Order = the story: drag, thin, run dry, soften,
                                        jitter. See docs/archive/design/wet-mix-design.md. */}
                                    <BrushSlider testID={`brush-slider-pull-${node.id}`}
                                        label="Pull" value={p.pull ?? 0}
                                        onChange={onChangeFor("pull")} />
                                    <BrushSlider testID={`brush-slider-dilution-${node.id}`}
                                        label="Dilution" value={p.dilution ?? 0}
                                        onChange={onChangeFor("dilution")} />
                                    <BrushSlider testID={`brush-slider-charge-${node.id}`}
                                        label="Charge" value={p.charge ?? 1}
                                        onChange={onChangeFor("charge")} />
                                    <BrushSlider testID={`brush-slider-wet-mix-blur-${node.id}`}
                                        label="Blur" value={p.wetMixBlur ?? 0}
                                        onChange={onChangeFor("wetMixBlur")} />
                                    <BrushSlider testID={`brush-slider-wet-mix-blur-jitter-${node.id}`}
                                        label="Blur Jitter" value={p.wetMixBlurJitter ?? 0}
                                        onChange={onChangeFor("wetMixBlurJitter")} />
                                    <BrushSlider testID={`brush-slider-wetness-jitter-${node.id}`}
                                        label="Wetness Jitter" value={p.wetnessJitter ?? 0}
                                        onChange={onChangeFor("wetnessJitter")} />
                                    <BrushSlider testID={`brush-slider-grade-${node.id}`}
                                        label="Grade" value={p.grade ?? 0}
                                        onChange={onChangeFor("grade")} />
                                </>
                            )}

                            <BrushSectionHeader
                                label="PEN"
                                name="pen"
                                nodeId={node.id}
                                isCollapsed={collapsedSections.has("pen")}
                                {...sectionStatus("pen")}
                                onToggle={toggleSection}
                            />
                            {!collapsedSections.has("pen") && (
                                <>
                                    {/* Pressure response curve (Procreate's pressure graph):
                                        shapes raw pressure → effective before it drives
                                        size/opacity/flow. */}
                                    <BrushCurveEditor
                                        testID={`brush-pressure-curve-${node.id}`}
                                        label="Pressure"
                                        value={p.pressureCurve}
                                        onChange={onChangeFor("pressureCurve")}
                                    />
                                    {/* Tilt: altitude → size (broad-lead contact), azimuth →
                                        dab rotation. Inert without a tilt-reporting pen. */}
                                    <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg, marginBottom: 4 }}>
                                        Tilt
                                    </Text>
                                    <BrushSlider testID={`brush-slider-tilt-angle-${node.id}`}
                                        label="Angle" value={p.tiltAngle ?? 0} min={0} max={90} step={1}
                                        formatValue={(v) => `${Math.round(v)}°`}
                                        onChange={onChangeFor("tiltAngle")} />
                                    <BrushSlider testID={`brush-slider-tilt-size-${node.id}`}
                                        label="Size" value={p.tiltSize ?? 0} percent
                                        onChange={onChangeFor("tiltSize")} />
                                    <BrushSlider testID={`brush-slider-tilt-opacity-${node.id}`}
                                        label="Opacity" value={p.tiltOpacity ?? 0} percent
                                        onChange={onChangeFor("tiltOpacity")} />
                                    <BrushSlider testID={`brush-slider-tilt-gradation-${node.id}`}
                                        label="Gradation" value={p.tiltGradation ?? 0} percent
                                        onChange={onChangeFor("tiltGradation")} />
                                    <BrushSlider testID={`brush-slider-tilt-roundness-${node.id}`}
                                        label="Roundness" value={p.tiltRoundness ?? 0} percent
                                        onChange={onChangeFor("tiltRoundness")} />
                                    <ToggleControl
                                        label="Follow Tilt"
                                        value={p.rotationFollowTilt ?? false}
                                        onChange={onChangeFor("rotationFollowTilt")} />
                                </>
                            )}
                            </>)}
                        </View>
                    )
                })()}
                    </>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            <NodeTitlePill
                nodeId={node.id}
                nodeType={node.type}
                label={node.label}
                dragHandlers={dragHandlers}
                onRename={onRename}
                editTrigger={renameTrigger}
                trailingContent={onToggleExport ? (
                    <Pressable
                        testID={`brush-export-${node.id}`}
                        onPress={() => onToggleExport(node.id)}
                        onPointerDown={stopUnlessContextClick}
                        style={{
                            width: 22,
                            height: 22,
                            borderRadius: 4,
                            alignItems: "center",
                            justifyContent: "center",
                        }}
                    >
                        <Icon
                            name="ui-share"
                            size={PILL_ICON_SIZE}
                            color={node.exported ? colors.accent : colors.textSecondary}
                        />
                    </Pressable>
                ) : undefined}
            />
        </View>
    )
})

// compositeTextureId is refreshed in place per dab. The slot re-reads it on a
// stroke commit (facts.paintVersion) and when its own session begins
// (ctx.paintSignal, per node: #784).
export function BrushBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const playbackStore = ctx.playbackStore
    const sessionEntry = ctx.nativeSessionsRef.current.get(node.id)
    const paintedTextureId = sessionEntry ? sessionEntry.session.compositeTextureId || undefined : undefined
    // Single-layer canvas: compositeTextureId is stable across begin / commit,
    // so the memo needs the flag to re-render at a stroke's first dab.
    const brushStrokeActive = sessionEntry ? sessionEntry.session.isActive : false
    return (
        <BrushNode
            node={node}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={playbackStore}
            onParamPositions={ctx.onParamPositions}
            chrome={chrome}
            onPreviewContextMenu={ctx.onPreviewContextMenu}
            onParamChange={ctx.onParamChange}
            onParamsChange={ctx.onParamsChange}
            onButtonPress={ctx.onButtonPress}
            onOpenDropdown={ctx.openDropdown}
            sharedTransform={sharedTransform}
            readOnly={!!node.managedBy}
            paintedTextureId={paintedTextureId}
            isStrokeActive={brushStrokeActive}
            nativeSessionsRef={ctx.nativeSessionsRef}
            isBrushMode={ctx.isBrushMode}
            onClearPreview={ctx.clearBrushPreview}
            shapeTextureId={facts.shapeSourceId
                ? playbackStore?.getSnapshot().nodeOutputTextures.get(facts.shapeSourceId) : undefined}
            shapeSourceNodeId={facts.shapeSourceId}
            grainTextureId={facts.grainSourceId
                ? playbackStore?.getSnapshot().nodeOutputTextures.get(facts.grainSourceId) : undefined}
            grainSourceNodeId={facts.grainSourceId}
            getRecordedStroke={ctx.getRecordedStroke}
            onToggleExport={ctx.onToggleExport}
            onToggleMinimal={ctx.onToggleMinimal}
            onMeasuredHeight={ctx.onMeasuredHeight}
            renameTrigger={renameTrigger}
        />
    )
}
