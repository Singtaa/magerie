// usePainting — Brush painting state and stroke handling for the node graph.
//
// #147 R5 (BrushEngine retirement, done): every paintable canvas (image-node
// main canvases AND brush-node previews) routes through `NativeStrokeSession`.
// No JS BrushEngine remains; the C++ canvas owns pixels, layers, and undo/redo.
//
// Structure:
//   • Per paintable node: one `NativeStrokeSession` in `nativeSessionsRef`
//     (keyed by raw node id), wrapping a native `CanvasHandle`. Brush nodes
//     use one layer; image nodes mirror their JS layer list via `layerMap`.
//   • Native session owns per-layer textures, composite, undo/redo stack.
//   • ImageNode/BrushNode bind <Image> to `session.compositeTextureId` directly.
//
// Stroke routing:
//   • `beginStroke`/`continueStroke` drive `StrokeCoordinator` → `handleWorldDab`.
//   • Each dab routes to `stampDabOnImageNode` / `stampDabOnBrushNode` (same
//     native API; the wrappers differ only in lasso/recorder concerns).

import { useState, useCallback, useRef, useMemo, useEffect, useLayoutEffect } from "react"
import { createNodePaintSignal } from "./nodePaintSignal"
import { createStrokeCoordinator, generateStrokeId, hashStrokeId, applyTiltToStrokeSettings, calibratePressure, shouldCalibrateStroke, scaleWetTerms, createBrushSettingsSource } from "../../brush"
import type { ActionLog, Action, ActionKind, Scope } from "../../actions"
import type { DocumentHandle, BrushNodeParams } from "../../document"
import type { BrushSettings, BrushSettingsSource, Dab, DeviceClass, StrokeCoordinatorLike } from "../../brush"
import type { GraphNode, ImageAction, Connection } from "../types"
import { NODE_WIDTH, NODE_HEIGHT, HEADER_HEIGHT, BRUSH_PREVIEW_HEIGHT } from "../types"
import { soloNodeHasOverlappers, buildStrokeWalkList, dabOverlapsNode, dabTexSize, type StrokeWalkCache, type ImageStampPlan } from "./dabRouting"
import { useNativeDabRouter } from "./nativeDabRouter"
import { ActiveStrokes } from "./activeStrokes"
import { brushNodeParamsToBrushSettings } from "../../brush-library"
import { setRecordedBrushPath } from "../brushAutoPreview"
import { deferStrokeEndUpdate, flushStrokeEndUpdates } from "../strokeEndUpdates"
import { computeContainTransform } from "../imageContainTransform"
import { runSpotHeal } from "./spotHeal"
import { runPickColor, type PickedColor } from "./pickColor"
import { strokeDiag } from "./paintStrokeDiag"
import { livePointerCatchup } from "./paintLivePointer"
import { getActiveLayer, activePaintingNodeIds } from "./paintingLayerState"
import { usePaintingLassoMask } from "./usePaintingLassoMask"
import { usePaintingLayerOps } from "./usePaintingLayerOps"
import { usePaintingImageActions } from "./usePaintingImageActions"
import { resolveNodeTexture as resolveNodeTextureImpl, imageSessionDims, seedNativeLayerBootstrap, letterboxThumbnail, timelapseSourceIds } from "./imageCanvasDims"
import { useUnloadedArtGate } from "./unloadedArt"
import { isImageUpstreamDriven, dropNodeScopeFamily } from "../imageNodeMode"
import { nodePaintableSize } from "../flipbookLayout"
import { NODE_PREVIEW_PADDING_H, NODE_PREVIEW_PADDING_TOP } from "../nodePreviewLayout"
import type { PlaybackStore } from "../../pipeline"
import type { Layer } from "../../nodes"
import { createLiveFilterController, type LiveFilterController } from "./liveFilterStroke"
import { syncLayerFilterTextures } from "./layerFilterSync"
import { findPlaybackImage, engineKey } from "./paintCompositing"
import type { Selection } from "../../lasso"
import { useSettingsOptional } from "../../settings"
import { usePaintingQuickShape } from "./usePaintingQuickShape"
import { usePaintGroup } from "./usePaintGroup"
import { HeldStroke } from "./paintHeldStroke"
import { usePaintSessionAdoption } from "./usePaintSessionAdoption"
import { usePaintingColorDrop } from "./usePaintingColorDrop"
import {
    createNativeStrokeSession,
    brushSettingsToCanvasStrokeOpts,
    registerPaintSession,
    timelapseDocumentEpoch,
    getFlipbookSessions,
    settleFlipbookFrameLoads,
    bumpFlipbookRevision,
    armTimelapseRecording,
    offerTimelapseSources,
    acquirePaintEntry,
    parkPaintEntry,
    retirePaintEntries,
    releasePaintEntry,
    type PaintSessionEntry,
    type NativeStrokeSession,
} from "../../canvas"
import { deletedNodeUndoDepth } from "../../pipeline"
import type { CanvasStrokeOpts } from "../../magerie"
import { ProjectedStrokeSession } from "../../canvas"
import { boardNow, forgetPaintVersion, nextPaintVersion } from "../../determinism"
import type { UsePaintingOptions, UsePaintingResult, NodePaintSignal, BuildLayerOpActionArgs, UsePaintingLayerOpsResult, SurfaceStrokeSpec } from "./types"

// Re-export so existing imports of `brushSettingsToCanvasStrokeOpts` from
// usePainting continue to resolve.
export { brushSettingsToCanvasStrokeOpts }

/** Per-paintable-node native session entry ("" in layerMap aliases the first
 *  native layer). The paint-session directory owns it; a board's
 *  nativeSessionsRef is its borrowed view of the entries it paints with. */
export type NativeSessionEntry = PaintSessionEntry

export { getActiveLayer, activePaintingNodeIds, clearTransitionStorage } from "./paintingLayerState"

/** A basic procedural brush, for a board given no brush settings. */
export const DEFAULT_BRUSH_SETTINGS: BrushSettings = {
    size: 12,
    color: { r: 0, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.15,
    blendMode: "normal",
    dynamics: { size: { min: 0.3, max: 1.0, curve: 1.0 } },
    smoothing: 0.3,
}
const DEFAULT_BRUSH_SOURCE = createBrushSettingsSource(DEFAULT_BRUSH_SETTINGS)

export function usePainting(options: UsePaintingOptions): UsePaintingResult {
    const {
        latestNodesRef,
        latestConnectionsRef,
        playbackStore,
        brushSettings = DEFAULT_BRUSH_SOURCE,
        paintClock,
        onPaintStroke,
        onRegisterPaintCanvas,
        onClearPaintCanvas,
        docContext,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        lassoSelectionRef,
        actionLog,
    } = options

    // Stable refs for callbacks
    const onPaintStrokeRef = useRef(onPaintStroke)
    onPaintStrokeRef.current = onPaintStroke
    const onRegisterPaintCanvasRef = useRef(onRegisterPaintCanvas)
    onRegisterPaintCanvasRef.current = onRegisterPaintCanvas
    const onClearPaintCanvasRef = useRef(onClearPaintCanvas)
    onClearPaintCanvasRef.current = onClearPaintCanvas
    const applyLayerSnapshotRef = useRef(applyLayerSnapshot)
    applyLayerSnapshotRef.current = applyLayerSnapshot
    const getNodeInstanceStateRef = useRef(options.getNodeInstanceState)
    getNodeInstanceStateRef.current = options.getNodeInstanceState
    const suspendTickRef = useRef(options.suspendTick)
    suspendTickRef.current = options.suspendTick
    const resumeTickRef = useRef(options.resumeTick)
    resumeTickRef.current = options.resumeTick
    const onScrubConfirmRequestedRef = useRef(options.onScrubConfirmRequested)
    onScrubConfirmRequestedRef.current = options.onScrubConfirmRequested
    const onScrubConfirmResolvedRef = useRef(options.onScrubConfirmResolved)
    onScrubConfirmResolvedRef.current = options.onScrubConfirmResolved
    const heldStroke = useRef(new HeldStroke()).current   // behind the scrub-confirm dialog (#767)
    // #511 physical-lift force-end: supplemental caller cleanup + late-bound
    // endStroke (defined below; the strokeFrame closure needs it earlier).
    const onStrokeEndedRef = useRef(options.onStrokeEnded)
    onStrokeEndedRef.current = options.onStrokeEnded
    const endStrokeRef = useRef<() => void>(() => {})
    // Taper settle (#552 flick-pop): after endStroke, the coordinator may keep
    // converging its tail over the following frames (StrokeCoordinator
    // settleTick). While it does, the stroke's COMMIT (session.commit + undo
    // action + pipeline/thumbnail fan-out — the whole endStroke tail) is held
    // here and runs at settle end. finishPendingSettle fast-forwards: called
    // before a new stroke, undo/redo (via the command bridge), and unmount.
    const settlingRef = useRef<{ coordinator: StrokeCoordinatorLike; complete: () => void } | null>(null)
    const finishPendingSettleRef = useRef<() => void>(() => {})
    const strokeSettleEnabledRef = useRef(options.strokeSettleEnabled)
    strokeSettleEnabledRef.current = options.strokeSettleEnabled
    const onPaintSessionBeginRef = useRef(options.onPaintSessionBegin)
    onPaintSessionBeginRef.current = options.onPaintSessionBegin
    const onPaintSessionEndRef = useRef(options.onPaintSessionEnd)
    onPaintSessionEndRef.current = options.onPaintSessionEnd
    const isPlayingRefOpt = options.isPlayingRef
    const playbackPausedByStrokeRef = useRef(false)
    const recompositeNodeRef = useRef<(nodeId: string, layers: ReadonlyArray<Layer>) => void>(() => {})

    const nodeOutputTexturesRef = useRef<Map<string, string> | undefined>(
        playbackStore?.getSnapshot().nodeOutputTextures
    )

    const screenToWorldRef = useRef(screenToWorld)
    screenToWorldRef.current = screenToWorld
    // A surface stroke (beginSurfaceStroke, painting on a 3D model): its
    // points map onto its screen canvas, not the board, and its dabs go to
    // its own session. `pending` is the one beginStroke is about to take.
    const surfaceStrokeRef = useRef<{ spec: SurfaceStrokeSpec; sink: (dab: Dab) => void } | null>(null)
    const pendingSurfaceStrokeRef = useRef<{ spec: SurfaceStrokeSpec; sink: (dab: Dab) => void } | null>(null)
    const strokePoint = useCallback((x: number, y: number): { x: number; y: number } => {
        const surface = surfaceStrokeRef.current
        return surface ? surface.spec.toCanvas(x, y) : screenToWorldRef.current(x, y)
    }, [])

    const docContextRef = useRef(docContext)
    docContextRef.current = docContext
    // No stroke lands on pixels that have not loaded (#935).
    const artGate = useUnloadedArtGate({ getState: getNodeInstanceStateRef, register: onRegisterPaintCanvasRef, clear: onClearPaintCanvasRef, docContext: docContextRef }, options.onPaintRefused)

    // Storage
    // Per-RAW-node native session entries — image AND brush nodes alike —
    // that this board paints with: a view. The paint-session directory
    // (canvas/paintSessionDirectory) owns each one, live here, and holds it
    // after a delete (for the undo) or this board's unmount (for the next).
    // A flipbook's entry is an alias of its active frame (useFlipbookFrames).
    const nativeSessionsRef = useRef(new Map<string, NativeSessionEntry>())
    // The strokes in flight on this board: one map, tracking key to node and
    // session (activeStrokes.ts). It drives the begin / commit / cancel
    // bookkeeping and is mirrored into the native dab router (#770 P1.4).
    const [activeStrokes] = useState(() => new ActiveStrokes())

    // Lasso clip mask cache (extracted hook, #315)
    const { getOrBuildLassoMask, clearLassoMaskCache } = usePaintingLassoMask({ nativeSessionsRef })

    // Settings
    const settingsCtx = useSettingsOptional()
    const userSettingsRef = useRef(settingsCtx?.settings)
    userSettingsRef.current = settingsCtx?.settings

    // World-space stroke coordinator
    const strokeCoordinatorRef = useRef<StrokeCoordinatorLike | null>(null)

    // Stable ID for the in-flight stroke (StrokeCoordinator rng seed +
    // recorder strokeId so randomness replays bit-identically).
    const currentStrokeIdRef = useRef<string>("")
    // Device class + calibration opt-in for the in-flight stroke (#395 P1c,
    // #399 R1d), captured at beginStroke and read by continueStroke (which
    // gets no pointerType of its own). Two SEPARATE questions - see
    // shouldCalibrateStroke for why. "pen" = the no-policy device class.
    const strokeDeviceClassRef = useRef<DeviceClass>("pen")
    const strokeCalibrateRef = useRef(false)
    // An agent's stroke (the bridge begins it "scripted") takes samples only
    // from the agent: a pointer move fed into it, a hover included, joins the
    // person's cursor to the agent's line and arms the live-pointer catch-up,
    // which then follows the cursor every frame.
    const strokeByAgentRef = useRef(false)

    // Trigger re-render for stroke overlays
    const [paintOverlayVersion, setPaintOverlayVersion] = useState(0)

    const brushSettingsRef = useRef<BrushSettings | null>(null)

    // A session that begins mid-stroke re-renders its own slot, not the board (#784 option 2).
    const paintSignal = useMemo(createNodePaintSignal, [])

    // QuickShape onSnap calls `handleWorldDab` + `flushPaintDisplay`,
    // defined below — they're routed through late-bound refs.
    const flushPaintDisplayRef = useRef<() => void>(() => {})
    const handleWorldDabRef = useRef<(dab: Dab) => void>(() => {})

    // QuickShape (extracted seam — see usePaintingQuickShape for how a
    // snapped shape takes ownership of the in-flight stroke layer).
    // The board's clock by default: a replay sets the take's (determinism).
    const paintClockRef = useRef(paintClock ?? boardNow); paintClockRef.current = paintClock ?? boardNow
    const quickShape = usePaintingQuickShape({
        userSettingsRef, brushSettingsRef, strokeCoordinatorRef,
        activeStrokes,
        handleWorldDabRef, flushPaintDisplayRef, nowRef: paintClockRef, strokeIdRef: currentStrokeIdRef,
    })

    // requestAnimationFrame id of the per-frame stroke grow loop (see beginStroke).
    const paintDisplayTimerRef = useRef<number | null>(null)
    // #488 P2a queue: drained per frame + at endStroke; `ts` for #488 P3.
    // `arrived`: the stroke clock (s) when the sample came in. A sample with
    // no event time (an agent's input; Windows test injection) is born then,
    // not at the frame that drains it, so frame pacing cannot move a dab.
    const pendingStrokeSamplesRef = useRef<Array<{ wx: number, wy: number, pressure: number, tiltX: number, tiltY: number, ts?: number, arrived: number }>>([])

    // Stroke recording for brush node preview replay
    const recordingBrushNodeRef = useRef<{ nodeId: string; nodeX: number; nodeY: number; previewW: number; previewH: number; sizeRatio: number; opacity: number } | null>(null)
    const recordingPointsRef = useRef<Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>>([])

    // Clone-stamp source anchor (world coords), set by alt-click in clone
    // mode. The texture-space offset is locked at the first dab on a node in
    // handleWorldDab (the contain transform is a uniform scale).
    const cloneSourceAnchorRef = useRef<{ x: number; y: number } | null>(null)
    const setCloneSource = useCallback((worldX: number, worldY: number) => {
        cloneSourceAnchorRef.current = { x: worldX, y: worldY }
    }, [])
    const recordedStrokesRef = useRef(new Map<string, { points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId: string }>())
    const getRecordedStroke = useCallback(
        (nodeId: string) => recordedStrokesRef.current.get(nodeId),
        []
    )

    /** Overwrite (or clear) a brush node's recorded preview stroke. This map
     *  OUTRANKS `params.previewStroke` in the regen, so anything changing a
     *  preview from outside painting must write here too (#546). */
    const setRecordedStroke = useCallback(
        (nodeId: string, stroke: { points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId: string } | undefined) => {
            if (stroke) recordedStrokesRef.current.set(nodeId, stroke)
            else recordedStrokesRef.current.delete(nodeId)
        },
        []
    )

    // Layer thumbnail GPU textures (key = `${nodeId}:${layerId}`).
    const layerThumbnailsRef = useRef(new Map<string, string>())

    // Forward declarations for funcs used inside getOrCreateBrushEngine.
    const syncNativeLayersForNodeRef = useRef<(nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void>(() => {})

    // Helper: read the current JS layer state for a node from the
    // latestNodesRef (the most-recent setNodes commit). Used by the
    // native-session bring-up paths where we need to seed native with
    // whatever JS state currently exists. Distinct from the explicit-
    // params API of `syncNativeLayersForNode` itself — this helper
    // lives at the bring-up boundary because there's no "before" state
    // to capture there.
    const readCurrentLayers = useCallback((nodeId: string): { layers: ReadonlyArray<Layer>; activeId?: string } => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        const params = node?.params as Record<string, unknown> | undefined
        return {
            layers: (params?.layers as Layer[] | undefined) ?? [],
            activeId: params?.activeLayerId as string | undefined,
        }
    }, [])

    // Adopting a session this board does not hold (the directory's seam).
    const { adoptParkedSession, resolveSession } = usePaintSessionAdoption({
        nativeSessionsRef, latestNodesRef, readCurrentLayers, syncNativeLayersForNodeRef,
    })
    const adoptParkedSessionRef = useRef(adoptParkedSession)
    adoptParkedSessionRef.current = adoptParkedSession

    /**
     * Ensure a NativeStrokeSession exists for the given node id (image
     * or brush — both share the same storage now). Returns the entry
     * so tests can inspect; production callsites use it for side-
     * effects only.
     */
    const getOrCreateBrushEngine = useCallback((
        nodeId: string,
        _existingTextureId: string | undefined,
        texW: number,
        texH: number,
    ): NativeSessionEntry | undefined => {
        const colonIdx = nodeId.indexOf(":")
        const rawNodeId = colonIdx >= 0 ? nodeId.slice(0, colonIdx) : nodeId
        const jsLayerKey = colonIdx >= 0 ? nodeId.slice(colonIdx + 1) : ""
        return ensureNativeSession(rawNodeId, texW, texH, jsLayerKey)
    }, [])

    /**
     * Ensure a NativeStrokeSession exists for an image node and that the
     * given jsLayerKey is mapped to a native layer.
     */
    const ensureNativeSession = useCallback((
        rawNodeId: string,
        texW: number,
        texH: number,
        jsLayerKey: string,
    ): NativeSessionEntry | undefined => {
        if (typeof magerie === "undefined" || !magerie.canvas) return undefined
        let entry = nativeSessionsRef.current.get(rawNodeId)
        if (!entry) {
            // #469: flipbook sessions are owned by the flipbook frame store
            // (one canvas PER FRAME; useFlipbookFrames swaps the active
            // frame's entry into nativeSessionsRef). Never auto-create here —
            // a fresh session would shadow the real frame canvas.
            const maybeFlipbook = latestNodesRef.current.find(n => n.id === rawNodeId)
            if (maybeFlipbook?.type === "flipbook") return undefined
            // A recently deleted node's session, one this document's previous
            // board handed over, or one the eviction policy has not written
            // yet, before minting one.
            entry = adoptParkedSessionRef.current(rawNodeId)
            if (!entry) {
                const sessNode = latestNodesRef.current.find(n => n.id === rawNodeId)
                // None while a saved layer is unread: it would take edits its save drops.
                if (artGate.settle(sessNode).length > 0) return undefined
                // Size the session from the node's REAL composited output when
                // available, not the caller's (possibly stale-square) dims, so
                // every session-creating path (paint, lasso, spot, duplicate)
                // agrees on a non-square image's true aspect.
                const { w: sessW, h: sessH } = imageSessionDims(sessNode, texW, texH, nodeOutputTexturesRef.current)
                const minted = acquirePaintEntry(rawNodeId, () => {
                    const session = createNativeStrokeSession(sessW, sessH)
                    return session ? { session, layerMap: new Map<string, string>() } : undefined
                })
                if (!minted) return undefined
                entry = minted.entry
                const created = entry.session
                nativeSessionsRef.current.set(rawNodeId, entry)
                // Applies any pending .mage recording bytes (#461) before
                // the arming below, so a loaded log resumes appending.
                registerPaintSession(rawNodeId, created)
                // Timelapse recording (#461): armed by default for Image-
                // node paint sessions (scratch canvases never record);
                // brush-motion capture is opt-IN (#554 C). Contract on the
                // helper.
                armTimelapseRecording(created, sessNode?.params as { timelapseRecording?: boolean; timelapseDabRecording?: boolean } | undefined)
                offerTimelapseSources(created, timelapseSourceIds(sessNode), docContextRef.current?.handle)
                {
                    const cur = readCurrentLayers(rawNodeId)
                    syncNativeLayersForNodeRef.current(rawNodeId, cur.layers, cur.activeId)
                }
                // Legacy non-layered fallback: if no JS layers (or sync
                // didn't add any), add a single layer that doubles as
                // the "" alias.
                if (entry.layerMap.size === 0) {
                    const firstLayer = created.addLayer()
                    entry.layerMap.set("", firstLayer)
                    if (jsLayerKey) entry.layerMap.set(jsLayerKey, firstLayer)
                } else if (!entry.layerMap.has("")) {
                    const first = entry.layerMap.values().next().value
                    if (first) entry.layerMap.set("", first)
                }
            }
        }
        // Ensure the layer mapping for the requested jsLayerKey exists.
        if (jsLayerKey && entry && !entry.layerMap.has(jsLayerKey)) {
            const newLayer = entry.session.addLayer()
            entry.layerMap.set(jsLayerKey, newLayer)
        }
        return entry
    }, [artGate])

    const ensureNativeSessionRef = useRef(ensureNativeSession)
    ensureNativeSessionRef.current = ensureNativeSession

    // Dab-routing helpers (dabOverlapsNode: dabRouting.ts) ──────────────
    // Resolve a texture & dimensions for a node (or specific layer). The dim
    // sourcing (real texture over stale-square params) lives in imageCanvasDims;
    // this wrapper just threads the live refs in.
    const resolveNodeTexture = useCallback((node: GraphNode, layerId?: string): { texId: string | undefined; texW: number; texH: number } => {
        return resolveNodeTextureImpl(node, layerId, {
            getNodeInstanceState: getNodeInstanceStateRef.current,
            nodeOutputTextures: nodeOutputTexturesRef.current,
            readAsset: (ref: string) => docContextRef.current?.readAsset(ref) ?? null,
        })
    }, [])

    /** The one stroke begin for both stamp paths (#820 item 4). The first
     *  dab on a tracking key begins the session's stroke on `layerId`,
     *  cancelling one the board lost track of, and records it in
     *  activeStrokes; `onBegun` runs then, before playback pauses. Returns
     *  "begun" on that dab, "running" after, null when the session refused. */
    const beginNativeStroke = useCallback((
        key: string,
        nodeId: string,
        session: NativeStrokeSession,
        layerId: string,
        settings: BrushSettings,
        lassoMaskId?: string,
        onBegun?: () => void,
    ): "begun" | "running" | null => {
        if (activeStrokes.has(key)) return "running"
        if (session.isActive) session.cancel()
        session.setActiveLayer(layerId)
        if (lassoMaskId !== undefined) session.setSelectionMask(lassoMaskId)
        if (!session.begin(layerId, { ...brushSettingsToCanvasStrokeOpts(settings), grainSeed: hashStrokeId(currentStrokeIdRef.current) })) return null
        activeStrokes.add(key, nodeId, session)
        paintSignal.markBegun(nodeId)
        onBegun?.()
        if (isPlayingRefOpt?.current && !playbackPausedByStrokeRef.current) {
            playbackPausedByStrokeRef.current = true
            suspendTickRef.current?.()
        }
        return "begun"
    }, [activeStrokes, paintSignal])

    /** Drive a single dab onto an IMAGE node's native session. */
    const stampDabOnImageNode = useCallback((
        rawNodeId: string,
        jsLayerKey: string,
        texW: number,
        texH: number,
        texX: number,
        texY: number,
        texSize: number,
        dab: Dab,
        settings: BrushSettings,
        lassoMaskId: string,
        plan?: NonNullable<ImageStampPlan>,
    ) => {
        // #503 brush P1: plan carries the resolved session after dab one.
        const fast = plan?.fast
        if (fast && activeStrokes.has(fast.trackingKey)) {
            fast.session.dab(texX, texY, texSize, dab.dabOpacity, dab.rotation, dab.final !== false, scaleWetTerms(dab.wet, dab.size > 0 ? texSize / dab.size : 1), dab.roundness)
            return
        }

        const trackingKey = engineKey(rawNodeId, jsLayerKey || undefined)
        // No pre-stroke alignment dance: the scrubber drives ActionLog, and a
        // new stroke naturally truncates both redo branches.
        const entry = ensureNativeSessionRef.current(rawNodeId, texW, texH, jsLayerKey)
        if (!entry) return

        const nativeLayerId =
            entry.layerMap.get(jsLayerKey) ??
            entry.layerMap.get("")
        if (!nativeLayerId) return

        const began = beginNativeStroke(trackingKey, rawNodeId, entry.session, nativeLayerId, settings, lassoMaskId, () => {
            activePaintingNodeIds.add(rawNodeId)
            onPaintSessionBeginRef.current?.(rawNodeId)
        })
        if (!began) return

        if (plan) plan.fast = { trackingKey, session: entry.session }
        entry.session.dab(texX, texY, texSize, dab.dabOpacity, dab.rotation, dab.final !== false, scaleWetTerms(dab.wet, dab.size > 0 ? texSize / dab.size : 1), dab.roundness)
    }, [activeStrokes, beginNativeStroke])

    /** Drive a single dab onto a BRUSH node's preview session. Mirrors
     *  `stampDabOnImageNode` minus the lasso clip (previews have none). */
    const stampDabOnBrushNode = useCallback((
        nodeId: string,
        _texId: string | undefined,
        texW: number,
        texH: number,
        texX: number,
        texY: number,
        texSize: number,
        dab: Dab,
        settings: BrushSettings,
        _lassoMaskId: string,
    ) => {
        const entry = ensureNativeSessionRef.current(nodeId, texW, texH, "")
        if (!entry) return

        const nativeLayerId = entry.layerMap.get("")
        if (!nativeLayerId) return

        if (!beginNativeStroke(nodeId, nodeId, entry.session, nativeLayerId, settings)) return

        entry.session.dab(texX, texY, texSize, dab.dabOpacity, dab.rotation, dab.final !== false, scaleWetTerms(dab.wet, dab.size > 0 ? texSize / dab.size : 1), dab.roundness)
    }, [beginNativeStroke])

    // #39 perf: paintable image-node ids for the current stroke (image,
    // not an instance, not upstream-driven), computed once in beginStroke
    // so handleWorldDab skips a per-dab O(connections) isImageUpstreamDriven
    // walk on every node. Stroke-invariant; repopulated each beginStroke.
    const strokePaintableImageNodeIdsRef = useRef<Set<string>>(new Set())

    // #248 perf: per-stroke resolved stamp plan per image node. Everything a
    // dab needs besides its own (x, y, size, opacity, rotation) is STROKE-
    // INVARIANT per node — active layer, lock/alphaLock, canvas dims, the
    // contain transform, the lasso mask. The MAL-doc profile showed the live
    // emit + catch-up re-fires (~20k dab fires/s) re-deriving all of it per
    // fire, which saturated the main thread in node-heavy docs (FPS dip +
    // coalesced input = polygonal strokes). A plan is built on the node's
    // first overlapped dab and reused for the rest of the stroke; `null`
    // means "skip this node for this stroke" (locked layer / masked out).
    // Nothing a plan caches can change mid-stroke (pointer is captured; the
    // canvas session begins on the same first dab; node geometry, layers and
    // the selection are frozen while painting). Cleared in begin/endStroke.
    const strokeStampPlansRef = useRef<Map<string, ImageStampPlan>>(new Map())
    // Solo-node fast path: when the previous dab hit exactly ONE image node
    // and no other paintable node's bounds can reach it, a dab that lands
    // fully INSIDE that node (inset by its radius) provably hits it alone —
    // skip the whole node walk. Any boundary/multi-node dab falls back to
    // the exact walk, so behavior is identical.
    const strokeSoloNodeRef = useRef<{ node: GraphNode; nodeW: number; nodeH: number; hasOverlappers: boolean } | null>(null)
    // #503 P0-B: the fallback walk's iteration list (see dabRouting.ts).
    // Keyed on source array / paintable set / recording target identities so
    // mid-stroke rebuilds re-derive it from the live node objects.
    const strokeWalkCacheRef = useRef<StrokeWalkCache>({ src: null, paintable: null, recordingId: null, walk: [] })

    const buildImageStampPlan = useCallback((node: GraphNode): ImageStampPlan => {
        const settings = brushSettingsRef.current
        if (!settings || artGate.refuses(node)) return null
        const layerInfo = getActiveLayer(node)
        const activeLayerId = layerInfo?.layerId ?? undefined
        let layerAlphaLock = false
        if (layerInfo) {
            const activeLayer = layerInfo.layers.find(l => l.id === layerInfo.layerId)
            if (activeLayer?.locked) return null
            layerAlphaLock = activeLayer?.alphaLock ?? false
        }
        const effSettings = layerAlphaLock ? { ...settings, alphaLock: true } : settings
        const { texW, texH } = resolveNodeTexture(node, activeLayerId)
        const sessionEntry = nativeSessionsRef.current.get(node.id)
        const handle = sessionEntry
            ? magerie.canvas?.get(sessionEntry.session.canvasId) ?? null
            : null
        const canvasW = handle?.width ?? texW
        const canvasH = handle?.height ?? texH
        const nodeW = node.width ?? NODE_WIDTH
        const nodeH = node.height ?? NODE_HEIGHT
        // #469: a flipbook's paintable canvas area is the node MINUS the
        // fixed transport + strip chrome at the bottom; dabs over the chrome
        // map past canvasH and the native canvas clips them (same as
        // painting off an image node's edge). Since #474 the lasso mask
        // applies to flipbook frames too — the shared paintable-area helper
        // keeps the stamp plan and the mask geometry in agreement.
        const area = nodePaintableSize(node.type, nodeW, nodeH)
        const tx = computeContainTransform(area.w, area.h, canvasW, canvasH)
        const lassoMaskId = getOrBuildLassoMask(node, lassoSelectionRef?.current ?? null, canvasW, canvasH)
        if (lassoMaskId === null) return null
        return { activeLayerKey: activeLayerId ?? "", canvasW, canvasH, tx, effSettings, lassoMaskId }
    }, [artGate, getOrBuildLassoMask, lassoSelectionRef, resolveNodeTexture])

    /** Rotation-safe AABB overlap pre-check for the solo fast path; pure
     *  logic lives in dabRouting.ts. Computed once per solo switch. */
    const soloHasOverlappers = useCallback((node: GraphNode): boolean => {
        return soloNodeHasOverlappers(node, latestNodesRef.current, strokePaintableImageNodeIdsRef.current)
    }, [latestNodesRef])

    /** The node's stamp plan for this stroke, built on its first overlapped
     *  dab (#248 perf: stroke-invariant per-node resolution, see
     *  strokeStampPlansRef). */
    const stampPlanFor = useCallback((node: GraphNode, dab: Dab, settings: BrushSettings): ImageStampPlan => {
        let plan = strokeStampPlansRef.current.get(node.id)
        if (plan === undefined) {
            plan = buildImageStampPlan(node)
            // Clone: lock the source offset (texture space) at the first
            // dab; fresh effSettings copy so per-node offsets don't alias.
            if (plan && (settings.blendMode === "clone" || settings.blendMode === "heal") && cloneSourceAnchorRef.current) {
                const s = plan.tx.containerSizeToTexture(1)
                plan.effSettings = {
                    ...plan.effSettings,
                    cloneOffsetX: (dab.x - cloneSourceAnchorRef.current.x) * s,
                    cloneOffsetY: (dab.y - cloneSourceAnchorRef.current.y) * s,
                }
            }
            strokeStampPlansRef.current.set(node.id, plan)
        }
        return plan
    }, [buildImageStampPlan])

    /** A dab inside a recording brush node's preview pad (`localX/Y` from
     *  the pad's top-left, `previewW` its width). */
    const stampBrushPreview = useCallback((node: GraphNode, previewW: number, localX: number, localY: number, dab: Dab, settings: BrushSettings) => {
        const { texId, texW, texH } = resolveNodeTexture(node)
        const key = node.id
        // Read existing native canvas dims if a session already
        // exists; else fall back to the resolved texture size.
        const existingEntry = nativeSessionsRef.current.get(key)
        const handle = existingEntry
            ? magerie.canvas?.get(existingEntry.session.canvasId) ?? null
            : null
        const canvasW = handle?.width ?? texW
        const canvasH = handle?.height ?? texH
        const tx = computeContainTransform(previewW, BRUSH_PREVIEW_HEIGHT, canvasW, canvasH)
        const { x: texX, y: texY } = tx.toTexture(localX, localY)
        const texSize = dabTexSize(tx, dab, settings)

        stampDabOnBrushNode(key, texId, texW, texH, texX, texY, texSize, dab, settings, "")
    }, [resolveNodeTexture, stampDabOnBrushNode])

    // #770 P1.4: handleWorldDab's per-dab work in C++ behind
    // setNativeDabRouter (nativeDabRouter.ts, src/core/stroke/DabRouter.h).
    const nativeRouter = useNativeDabRouter({
        latestNodesRef, strokePaintableImageNodeIdsRef, recordingBrushNodeRef, brushSettingsRef,
        strokeStampPlansRef, activeStrokes,
        stampPlanFor, stampBrushPreview, stampDabOnImage: stampDabOnImageNode,
    })

    /** Fresh stamp plans and solo state, in JS and in the router. */
    const resetStrokeRouting = useCallback(() => {
        strokeStampPlansRef.current.clear()
        strokeSoloNodeRef.current = null
        nativeRouter.resetStroke()
    }, [nativeRouter])

    /** A node deleted mid-stroke takes no more of the stroke (#842). The
     *  stroke's routing outlives the board's node list: the paintable set,
     *  the node's stamp plan, the solo fast path, and the native router's
     *  mirrors of them. A late dab (pending samples, the lift's tail, a
     *  settle) routed by any of them reached stampDabOnImageNode, whose
     *  ensureNativeSession took the session back out of the zombie pool and
     *  began a new stroke the lift then committed. Here the node leaves all
     *  of them: the walks (JS and native) rebuild from the new paintable set,
     *  and the router drops its plans and solo, re-mirroring the JS plans
     *  (with their locked clone offsets) on demand. */
    const dropNodeFromStroke = useCallback((nodeId: string) => {
        const paintable = strokePaintableImageNodeIdsRef.current
        if (paintable.has(nodeId)) {
            const next = new Set(paintable)
            next.delete(nodeId)
            strokePaintableImageNodeIdsRef.current = next
        }
        strokeStampPlansRef.current.delete(nodeId)
        if (strokeSoloNodeRef.current?.node.id === nodeId) strokeSoloNodeRef.current = null
        nativeRouter.resetStroke()
    }, [nativeRouter])

    // Core dab callback — invoked by StrokeCoordinator per interpolated dab
    const handleWorldDab = useCallback((dab: Dab) => {
        if (nativeRouter.routes()) {
            nativeRouter.routeDab(dab)
            return
        }
        const currentNodes = latestNodesRef.current
        const settings = brushSettingsRef.current
        if (!settings) return

        // Solo-node fast path (#248 perf): identical result to the walk when
        // the dab is provably contained in the one node the stroke is on.
        if (!recordingBrushNodeRef.current) {
            const solo = strokeSoloNodeRef.current
            if (solo && !solo.hasOverlappers) {
                const ov = dabOverlapsNode(dab.x, dab.y, dab.size, solo.node)
                if (ov &&
                    ov.localX >= dab.size && ov.localY >= dab.size &&
                    ov.localX <= solo.nodeW - dab.size && ov.localY <= solo.nodeH - dab.size) {
                    const plan = strokeStampPlansRef.current.get(solo.node.id)
                    if (plan) {
                        const { x: texX, y: texY } = plan.tx.toTexture(ov.localX, ov.localY)
                        stampDabOnImageNode(
                            solo.node.id, plan.activeLayerKey,
                            plan.canvasW, plan.canvasH,
                            texX, texY, dabTexSize(plan.tx, dab, settings),
                            dab, plan.effSettings, plan.lassoMaskId, plan,
                        )
                        return
                    }
                    if (plan === null) return // solo node unpaintable this stroke
                    // plan undefined (not yet built) → fall through to the walk
                }
            }
        }

        // Paint history is captured by the per-Image-node native canvas
        // via begin/dab/commit (issue #147 R8). No JS-side op log.

        let hitImageNode: GraphNode | null = null
        let hitImageCount = 0

        // #503 P0-B: iterate only nodes a dab can land on (strokeWalkCacheRef).
        const recordingId = recordingBrushNodeRef.current?.nodeId ?? null
        const walkCache = strokeWalkCacheRef.current
        if (walkCache.src !== currentNodes
            || walkCache.paintable !== strokePaintableImageNodeIdsRef.current
            || walkCache.recordingId !== recordingId) {
            walkCache.walk = buildStrokeWalkList(currentNodes, strokePaintableImageNodeIdsRef.current, recordingId)
            walkCache.src = currentNodes
            walkCache.paintable = strokePaintableImageNodeIdsRef.current
            walkCache.recordingId = recordingId
        }

        for (const node of walkCache.walk) {
            // Brush node preview canvas
            if (node.type === "brush") {
                if (recordingBrushNodeRef.current?.nodeId !== node.id) continue
                const nodeW = node.width ?? NODE_WIDTH
                const isMinimal = !!node.minimal
                const previewPad = isMinimal ? 0 : NODE_PREVIEW_PADDING_H
                const headerOffset = isMinimal ? 0 : HEADER_HEIGHT + NODE_PREVIEW_PADDING_TOP
                const previewW = nodeW - previewPad * 2
                const localX = dab.x - node.x - previewPad
                const localY = dab.y - node.y - headerOffset
                const dabR = dab.size
                if (localX < -dabR || localX > previewW + dabR ||
                    localY < -dabR || localY > BRUSH_PREVIEW_HEIGHT + dabR) continue

                stampBrushPreview(node, previewW, localX, localY, dab, settings)
                return
            }

            // Image node painting
            // #39 perf: paintability (image, not instance, not upstream-
            // driven) is resolved once per stroke in beginStroke; the walk
            // list above contains only paintable nodes, so no per-dab
            // membership check is needed.
            const overlap = dabOverlapsNode(dab.x, dab.y, dab.size, node)
            if (!overlap) continue

            hitImageCount++
            hitImageNode = node

            // #248 perf: stroke-invariant per-node resolution — see
            // strokeStampPlansRef.
            const plan = stampPlanFor(node, dab, settings)
            if (plan === null) continue

            const { x: texX, y: texY } = plan.tx.toTexture(overlap.localX, overlap.localY)
            stampDabOnImageNode(
                node.id, plan.activeLayerKey,
                plan.canvasW, plan.canvasH,
                texX, texY, dabTexSize(plan.tx, dab, settings),
                dab, plan.effSettings, plan.lassoMaskId, plan,
            )
        }

        // Solo-node bookkeeping for the fast path: promote when this dab hit
        // exactly one image node; demote on multi-node hits. A zero-hit dab
        // (off-canvas) keeps the current solo so re-entry stays fast.
        if (!recordingBrushNodeRef.current) {
            if (hitImageCount === 1 && hitImageNode) {
                const cur = strokeSoloNodeRef.current
                if (!cur || cur.node.id !== hitImageNode.id) {
                    strokeSoloNodeRef.current = {
                        node: hitImageNode,
                        nodeW: hitImageNode.width ?? NODE_WIDTH,
                        nodeH: hitImageNode.height ?? NODE_HEIGHT,
                        hasOverlappers: soloHasOverlappers(hitImageNode),
                    }
                }
            } else if (hitImageCount > 1) {
                strokeSoloNodeRef.current = null
            }
        }
    }, [stampPlanFor, stampBrushPreview, soloHasOverlappers, latestNodesRef, stampDabOnImageNode, nativeRouter])

    handleWorldDabRef.current = handleWorldDab

    // Filtered texture cache + thumbnails
    const getFilteredTexture = useCallback((nodeId: string, layerId: string): string | undefined => {
        const fn = getNodeInstanceStateRef.current
        if (!fn) return undefined
        const texId = fn<string>(nodeId, `filteredTextureId:${layerId}`)
        const valid = texId ? magerie.gpu?.hasTexture(texId) : false
        if (texId && valid) return texId
        return undefined
    }, [])

    const updateLayerThumbnail = useCallback((nodeId: string, layerId: string) => {
        const key = engineKey(nodeId, layerId)
        let sourceTex: string | undefined

        // Native source: per-layer texture from the session. NEW layers
        // legitimately have no entry in `layerMap` yet — fall through
        // to instance-state lookup, then to nothing rather than aliasing
        // to layer 0's pixels (issue surfaced as "new layer thumbnail
        // looks identical to Layer 1").
        const nativeEntry = nativeSessionsRef.current.get(nodeId)
        if (nativeEntry) {
            const nativeLayerId = nativeEntry.layerMap.get(layerId)
            if (nativeLayerId) {
                const nativeTex = nativeEntry.session.layerTextureId(nativeLayerId)
                if (nativeTex && magerie.gpu?.hasTexture(nativeTex)) {
                    sourceTex = nativeTex
                }
            }
        }
        if (!sourceTex) {
            const stateTex = getNodeInstanceStateRef.current?.<string>(nodeId, `paintCanvasTextureId:${layerId}`)
            if (stateTex && magerie.gpu?.hasTexture(stateTex)) sourceTex = stateTex
        }
        if (!sourceTex) return
        const thumbId = letterboxThumbnail(sourceTex, 64) // contain-fit, not squish
        if (!thumbId) return
        const prev = layerThumbnailsRef.current.get(key)
        if (prev) magerie.gpu?.releaseTexture(prev)
        layerThumbnailsRef.current.set(key, thumbId)
    }, [])

    const getLayerThumbnailTextureId = useCallback((nodeId: string, layerId: string): string | undefined => {
        const key = engineKey(nodeId, layerId)
        const cached = layerThumbnailsRef.current.get(key)
        if (cached && magerie.gpu?.hasTexture(cached)) return cached
        updateLayerThumbnail(nodeId, layerId)
        return layerThumbnailsRef.current.get(key)
    }, [updateLayerThumbnail])

    /** Pipeline registration texture: native per-layer texture preferred. */
    const getPipelineRegistrationTextureId = useCallback((
        nodeId: string,
        layerId: string | null,
    ): string | undefined => {
        const layerKey = layerId ?? ""
        const nativeEntry = nativeSessionsRef.current.get(nodeId)
        if (nativeEntry) {
            const nativeLayerId =
                nativeEntry.layerMap.get(layerKey) ??
                nativeEntry.layerMap.get("")
            if (nativeLayerId) {
                const tex = nativeEntry.session.layerTextureId(nativeLayerId)
                if (tex && magerie.gpu?.hasTexture(tex)) return tex
            }
        }
        return undefined
    }, [])

    // Stale actions are gated per action (#154): `NodeGraph.emitAction`
    // stamps each with the documentKey it was created against, and the App
    // rejects mismatches in `handleAction` / `handleActionApplied`.

    // A stroke live or settling at unmount commits in a LAYOUT cleanup: on a
    // removal React runs the parents' passive cleanups before the children's,
    // and the board's history (useGraphHistory) releases its ActionLog in
    // one, so a commit left for the passive cleanup below appended to a
    // released log. Layout cleanups all run before any passive one.
    useLayoutEffect(() => () => {
        if (strokeCoordinatorRef.current) endStrokeRef.current()
        finishPendingSettleRef.current()
    }, [])

    // Cleanup on unmount
    useEffect(() => {
        const mountEpoch = timelapseDocumentEpoch()   // this board's document (#766 P2-6)
        return () => {
            // A stroke live at unmount ends here, keeping its paint (else the
            // process-global coalescing stays off, #767).
            if (strokeCoordinatorRef.current) endStrokeRef.current()
            heldStroke.keep()
            // Resolve any in-flight taper settle first (#552): fires the
            // final dabs and runs the held commit while the sessions still
            // exist, so a document close mid-settle never loses the stroke.
            finishPendingSettleRef.current()
            // What the stroke ends above (and any earlier one this tick)
            // deferred runs now, not on a timer that outlives the board (#897).
            flushStrokeEndUpdates()
            // A live filter's stroke-end release (its override, its outputs)
            // runs now, while the sessions' canvases are still here.
            liveFilterRef.current?.dispose()
            if (paintDisplayTimerRef.current) {
                cancelAnimationFrame(paintDisplayTimerRef.current)
                paintDisplayTimerRef.current = null
            }
            for (const [, texId] of layerThumbnailsRef.current) {
                magerie.gpu?.releaseTexture(texId)
            }
            layerThumbnailsRef.current.clear()

            // Handed over in the directory for the next board to adopt, or
            // released with the document on a switch.
            retirePaintEntries(nativeSessionsRef.current, timelapseDocumentEpoch() !== mountEpoch)
            nativeSessionsRef.current.clear()
        }
    }, [])

    // Subscribe to playbackStore for nodeOutputTextures ref updates. No
    // stale-engine check: native sessions own the canvas pixels, the
    // pipeline output texture is separate, and the two are never diffed.
    useEffect(() => {
        if (!playbackStore) return
        nodeOutputTexturesRef.current = playbackStore.getSnapshot().nodeOutputTextures
        return playbackStore.subscribe(() => {
            nodeOutputTexturesRef.current = playbackStore.getSnapshot().nodeOutputTextures
        })
    }, [playbackStore])

    // Paint + layer-op Action builders + V-tool texture-swap adapters
    // (extracted hook, #315; buildPaintAction moved there with the
    // flipbook branch, #469)
    const {
        buildPaintAction,
        buildLayerOpAction,
        getActiveLayerTexture,
        setActiveLayerTexture, setLayerTexture, getLayerStack,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps, board,
    } = usePaintingLayerOps({
        actionLog, resolveSession, handleParamChange,
        latestNodesRef,
        nativeSessionsRef,
        ensureNativeSessionRef,
        syncNativeLayersForNodeRef,
        applyLayerSnapshotRef,
        onRegisterPaintCanvasRef,
        onPaintStrokeRef,
        getPipelineRegistrationTextureId,
        updateLayerThumbnail,
        setPaintOverlayVersion,
    })

    // Image-node control bar actions (extracted hook, #315)
    const { handleImageAction } = usePaintingImageActions({
        board,
        latestNodesRef,
        activeStrokes,
        nativeSessionsRef,
        ensureNativeSessionRef,
        onRegisterPaintCanvasRef,
        onPaintStrokeRef,
        handleParamChange,
        getPipelineRegistrationTextureId,
        updateLayerThumbnail,
        buildPaintAction,
        actionLog,
        setPaintOverlayVersion, lassoSelectionRef,
    })

    // Live filter during stroke — the controller owns its own texture/throttle
    // state; we just wire call sites (refresh per move; flush on commit/dispose).
    const liveFilterRef = useRef<LiveFilterController | null>(null)
    liveFilterRef.current ??= createLiveFilterController(() => ({
        activePaintingNodeIds, nodes: latestNodesRef.current, sessions: nativeSessionsRef.current,
        getNodeInstanceState: getNodeInstanceStateRef.current, playbackStore, getActiveLayer,
    }))

    // #488 P2a: stamp queued samples in order, inside the CALLER'S dab
    // batch. Snapped QuickShape abandons them (shape owns the layer).
    const drainPendingStrokeSamples = useCallback(() => {
        const pending = pendingStrokeSamplesRef.current
        if (pending.length === 0) return
        pendingStrokeSamplesRef.current = []
        const coordinator = strokeCoordinatorRef.current
        const drop = !coordinator || quickShape.actions.isSnapped()
        strokeDiag.drain(pending.length, drop)
        if (drop) return
        for (const s of pending) {
            coordinator.strokeTo(s.wx, s.wy, s.pressure, undefined, s.tiltX, s.tiltY, livePointerCatchup.sampleTime(s.ts) ?? s.arrived)  // births age on the stroke clock (#395); the filter reads the sample's time (#767)
        }
    }, [quickShape])

    // beginStroke / continueStroke / endStroke
    const beginStroke = useCallback((containerX: number, containerY: number, rawPressure: number, viewportScale: number, tiltX: number = 0, tiltY: number = 0, timestamp?: number, pointerType?: string, settingsOverride?: BrushSettings) => {
        // A new stroke cannot start while the previous one is still settling:
        // fast-forward it to final and run its held commit NOW, so history
        // ordering and the fresh clearStrokeLayer below see a resolved world.
        finishPendingSettleRef.current()
        heldStroke.keep()   // a stroke on screen behind the dialog stays (#767)
        const surface = pendingSurfaceStrokeRef.current
        pendingSurfaceStrokeRef.current = null
        // Device class from the event's pointerType (#395 P1c). Real pointer
        // events always carry a type (native sets mouse/pen/touch), so absent
        // = a programmatic caller (spot heal, test harnesses) and maps to
        // "pen", the no-policy class - only explicit "mouse" opts into reshaping.
        const deviceClass = pointerType === "mouse" ? "mouse" : pointerType === "touch" ? "touch" : "pen"
        strokeDeviceClassRef.current = deviceClass
        strokeByAgentRef.current = pointerType === "scripted"
        // R1d: calibration applies HERE, at the input boundary, so everything
        // downstream (recording, live-pointer catch-up, coordinator) sees one
        // already-calibrated value and preview replay matches live for free.
        const calibrate = shouldCalibrateStroke(pointerType)
        strokeCalibrateRef.current = calibrate
        const pressure = calibrate ? calibratePressure(rawPressure) : rawPressure
        if (strokeCoordinatorRef.current) {
            if (paintDisplayTimerRef.current) {
                cancelAnimationFrame(paintDisplayTimerRef.current)
                paintDisplayTimerRef.current = null
            }
            // Abandoned stroke (second pointer-down, no pointer-up): reset
            // QuickShape too, or a surviving `snapped` phase makes the next
            // stroke's drain drop every sample. cancel, not end: discarded.
            quickShape.actions.cancel()
            strokeCoordinatorRef.current.endStroke()
            strokeCoordinatorRef.current = null
            // Cancel any in-flight image-node strokes.
            for (const { session } of activeStrokes.nodes()) {
                if (session.isActive) session.cancel()
            }
            activeStrokes.clear()
            for (const rawId of activePaintingNodeIds) {
                onPaintSessionEndRef.current?.(rawId)
                liveFilterRef.current?.flushNode(rawId, 0)
            }
            activePaintingNodeIds.clear()
            if (playbackPausedByStrokeRef.current) {
                playbackPausedByStrokeRef.current = false
                resumeTickRef.current?.()
            }
        }

        surfaceStrokeRef.current = surface
        const worldPos = strokePoint(containerX, containerY)

        const activeBrushSettings = brushSettings.get()
        let baseSettings = settingsOverride ?? activeBrushSettings
        const currentNodes = latestNodesRef.current
        // #39 perf: resolve paintable image nodes ONCE per stroke so
        // handleWorldDab skips the per-dab isImageUpstreamDriven walk.
        {
            const conns = latestConnectionsRef.current
            const paintable = new Set<string>()
            for (const n of currentNodes) {
                if (n.type === "image" && !n.instanceOf && !isImageUpstreamDriven(n, conns)) {
                    paintable.add(n.id)
                }
                // #469: flipbook nodes paint onto their ACTIVE frame's canvas.
                // The Background input never disables painting (it's a
                // drawing aid rendered under the frames, not a feed).
                if (n.type === "flipbook" && !n.instanceOf && getFlipbookSessions(n.id)) {
                    // Its frame still loading from the document is read now,
                    // so the stroke lands on its pixels.
                    settleFlipbookFrameLoads(n.id)
                    paintable.add(n.id)
                }
            }
            strokePaintableImageNodeIdsRef.current = paintable
        }
        // #248 perf: fresh stroke = fresh stamp plans + solo fast-path state.
        // #770 P1.4: the stroke latches the dab router it routes through.
        nativeRouter.beginStroke()
        resetStrokeRouting()
        // A surface stroke's points are not on the board: no brush pad takes it.
        for (let i = surface ? -1 : currentNodes.length - 1; i >= 0; i--) {
            const node = currentNodes[i]
            if (node.type === "brush") {
                const isMinimal = !!node.minimal
                const previewPad = isMinimal ? 0 : NODE_PREVIEW_PADDING_H
                const headerOffset = isMinimal ? 0 : HEADER_HEIGHT + NODE_PREVIEW_PADDING_TOP
                const nodeW = node.width ?? NODE_WIDTH
                const localX = worldPos.x - node.x - previewPad
                const localY = worldPos.y - node.y - headerOffset
                const previewW = nodeW - previewPad * 2
                if (localX >= 0 && localX <= previewW &&
                    localY >= 0 && localY <= BRUSH_PREVIEW_HEIGHT) {
                    baseSettings = {
                        ...brushNodeParamsToBrushSettings(node.params as unknown as BrushNodeParams),
                        size: activeBrushSettings.size,
                        opacity: activeBrushSettings.opacity,
                    }
                    // Clear the brush-node's existing preview pixels so
                    // each new paint-mode stroke starts on a blank
                    // canvas (matches the previous JS-engine behavior).
                    const existing = nativeSessionsRef.current.get(node.id)
                    if (existing) existing.session.clear()
                    const conns = latestConnectionsRef.current
                    const shapeConn = conns.find(c =>
                        c.toNodeId === node.id &&
                        (c.toPortId === "in-shape" || c.toPortId === `${node.id}-in-shape`)
                    )
                    if (shapeConn) {
                        const shapeTexId = nodeOutputTexturesRef.current?.get(shapeConn.fromNodeId)
                        if (shapeTexId) baseSettings = { ...baseSettings, shapeTextureId: shapeTexId }
                    }
                    const grainConn = conns.find(c =>
                        c.toNodeId === node.id &&
                        (c.toPortId === "in-grain" || c.toPortId === `${node.id}-in-grain`)
                    )
                    if (grainConn) {
                        const grainTexId = nodeOutputTexturesRef.current?.get(grainConn.fromNodeId)
                        if (grainTexId) baseSettings = { ...baseSettings, grainTextureId: grainTexId }
                    }
                    recordingBrushNodeRef.current = {
                        nodeId: node.id,
                        nodeX: node.x + previewPad,
                        nodeY: node.y + headerOffset,
                        previewW,
                        previewH: BRUSH_PREVIEW_HEIGHT,
                        sizeRatio: activeBrushSettings.size / previewW,
                        opacity: activeBrushSettings.opacity,
                    }
                    recordingPointsRef.current = [{
                        x: localX / previewW,
                        y: localY / BRUSH_PREVIEW_HEIGHT,
                        pressure,
                        t: timestamp ? timestamp * 1000 : boardNow(), tiltX, tiltY,  // V1 velocity + PEN tilt for preview replay (precise NSEvent time when present, #395)
                    }]
                    break
                }
            }
            if (node.type === "image") {
                const nodeW = node.width ?? NODE_WIDTH
                const nodeH = node.height ?? NODE_HEIGHT
                if (worldPos.x >= node.x && worldPos.x <= node.x + nodeW &&
                    worldPos.y >= node.y && worldPos.y <= node.y + nodeH) break
            }
        }

        // PEN tilt → Gradation boosts grainDepth by the touch-down tilt (native
        // grain is per-stroke); no-op when tiltGradation is 0.
        const settings = applyTiltToStrokeSettings(
            // The Pixel brush's size counts canvas pixels, whatever the zoom.
            { ...baseSettings, size: baseSettings.pixelShape ? baseSettings.size : baseSettings.size / viewportScale },
            tiltX, tiltY)
        brushSettingsRef.current = settings

        activeStrokes.clear()
        pendingStrokeSamplesRef.current = []
        strokeDiag.begin()
        currentStrokeIdRef.current = generateStrokeId()
        livePointerCatchup.beginStroke(timestamp, paintClockRef.current(), currentStrokeIdRef.current)

        // Image-node stroke recording happens via the native canvas's
        // begin/dab/commit lifecycle (issue #147 R8) — no JS-side
        // Recorder setup is needed here.

        const coordinator = createStrokeCoordinator(surface ? surface.sink : handleWorldDabRef.current, () => {  // JS or native (#770 setNativeStrokeCoordinator)
            // End-taper re-stamp hook (taperEndLength > 0 strokes): the
            // coordinator calls this from `renderResolved` — once, at lift —
            // before re-firing the whole buffer with the final taper
            // envelope. Reset every active session's in-flight stroke layer
            // so the re-fired dabs fully replace what the incremental path
            // left rather than compositing on top.
            for (const { session } of activeStrokes.nodes()) session.clearStrokeLayer()
        }, paintClockRef.current, surface ? undefined : nativeRouter)   // one clock ages the whole stroke (#672); a native coordinator routes through the native router in C++ (#770 P1.4)
        // Width catch-up taper (#248/#276): enabled for all live strokes (brush
        // preview + image-node painting). Only activates when the brush has taper
        // params set (catchupActive), so it's a no-op for the current taper-off
        // brushes. Replay/auto-preview uses its own coordinator. The lift freeze
        // grows only the unconverged tip-zone (grow-only; see freezeCatchup),
        // and the tick batches its restamps via begin/endDabBatch, so long
        // strokes can't hitch on a big canvas.
        coordinator.setCatchupEnabled(true)
        // Post-lift taper settle (#552): live app path only (opt-in prop).
        coordinator.setSettleEnabled(strokeSettleEnabledRef.current === true)
        // deviceClass resolved at the top of beginStroke (the calibration gate
        // needs it first). First policy consumer: the R1c synthetic mouse
        // taper. Recording note: previews replay as "pen" (authored character
        // only), so the synthetic taper is deliberately NOT captured.
        coordinator.beginStroke(worldPos.x, worldPos.y, pressure, settings, currentStrokeIdRef.current, undefined, tiltX, tiltY, deviceClass)  // no per-sample time: births age on the STROKE clock (constructor arg), the one the catch-up tick also reads - NSEvent's since-boot epoch broke that pairing into a needle tail (#395); precise time is kept for replay (recording below)
        strokeCoordinatorRef.current = coordinator

        // Coalescing OFF for the stroke (full device-rate stream; NOT a
        // mac no-op - see ElementBindings). Paired with endStroke's false.
        magerie.window?.setLowLatencyInput?.(true)

        // QuickShape replays a snapped shape through the board's dabs.
        if (!recordingBrushNodeRef.current && !surface) {
            quickShape.actions.begin()
            quickShape.actions.addSample(worldPos.x, worldPos.y, containerX, containerY, pressure)
        }

        // Stroke grow loop, display-synced via requestAnimationFrame (#394):
        // QuickShape tick + P2a sample drain + live-pointer catch-up + width
        // catch-up + live-filter refresh, once per display frame; #39: the
        // re-stamps batch into ONE stamp + composite per session.
        if (paintDisplayTimerRef.current) cancelAnimationFrame(paintDisplayTimerRef.current)
        const strokeFrame = () => {
            const batch = activeStrokes.nodes()
            for (const { session } of batch) session.beginDabBatch()
            try {
                strokeDiag.frame(pendingStrokeSamplesRef.current.length)
                // Live-pointer catch-up (#488) runs BEFORE the QuickShape
                // tick so a synthesized cursor drives the snapped shape in
                // the same frame it was polled.
                const live = livePointerCatchup.frameSample(paintClockRef.current())
                const liveWorld = live ? strokePoint(live.containerX, live.containerY) : null
                if (live && liveWorld && !surfaceStrokeRef.current) {
                    quickShape.routeLiveSample(liveWorld.x, liveWorld.y, live.containerX, live.containerY, live.pressure)
                }
                // Dwell evaluation, plus the snapped shape's once-per-frame
                // re-replay — inside the batch, so a restamped circle costs
                // one stamp + one composite instead of hundreds (#39).
                quickShape.actions.tick()
                drainPendingStrokeSamples()
                if (live && liveWorld && !quickShape.actions.isSnapped()) {
                    strokeCoordinatorRef.current?.strokeTo(liveWorld.x, liveWorld.y, live.pressure, undefined, live.tiltX, live.tiltY, livePointerCatchup.sampleTime(live.ts) ?? live.at / 1000)
                }
                strokeCoordinatorRef.current?.tickCatchup(paintClockRef.current())
            } finally {
                for (const { session } of batch) session.endDabBatch()
            }
            liveFilterRef.current?.refresh()
            for (const { nodeId } of batch) paintSignal.painted(nodeId)
            // Physical-lift force-end (#511): the live button poll reads UP
            // but the mouse-up EVENT is still queued behind a paced backlog
            // (upAge=1032ms in the field capture) - without this the
            // catch-up above keeps painting the HOVER path after the pen
            // lifts. End the stroke now (endStroke also flips coalescing
            // back on, which collapses the remaining move backlog) and do
            // NOT reschedule. Checked outside the dab batch: endStroke
            // opens its own lift-restamp batch on the same sessions.
            if (livePointerCatchup.frameLift(paintClockRef.current())) {
                endStrokeRef.current()
                return
            }
            paintDisplayTimerRef.current = requestAnimationFrame(strokeFrame)
        }
        paintDisplayTimerRef.current = requestAnimationFrame(strokeFrame)

        flushPaintDisplayRef.current()   // the first dab's sessions re-render their slots; was a board-wide bump (#784)
    }, [brushSettings, quickShape, latestConnectionsRef, resolveNodeTexture, drainPendingStrokeSamples, nativeRouter, resetStrokeRouting, activeStrokes, paintSignal, strokePoint])

    /** No-op for native sessions — the C++ canvas refreshes its
     *  composite synchronously inside `dab()`, so display updates
     *  are already on-screen by the time we'd flush. Kept as a
     *  thin shim because callsites schedule it on a timer; it signals only
     *  the nodes whose session began, never the whole board (#784). */
    const flushPaintDisplay = useCallback(() => { paintSignal.flush() }, [paintSignal])
    flushPaintDisplayRef.current = flushPaintDisplay

    const continueAnyStroke = useCallback((containerX: number, containerY: number, rawPressure: number, modifiers?: { shift: boolean }, tiltX: number = 0, tiltY: number = 0, timestamp?: number, rawX?: number, rawY?: number, injected?: boolean): boolean => {
        if (!strokeCoordinatorRef.current) return false
        // R1d: same input-boundary calibration as beginStroke, on the flag
        // captured there (stroke-invariant). Must precede
        // livePointerCatchup.realSample so synthesized catch-up samples reuse
        // a calibrated pressure too.
        const pressure = strokeCalibrateRef.current ? calibratePressure(rawPressure) : rawPressure

        const worldPos = strokePoint(containerX, containerY)

        // #488: classify EVERY real sample, once, BEFORE any branch can
        // consume it. The artifacts regression was an early return that
        // skipped this and froze the freshness clock (catch-up engaged
        // forever); an unskippable call is what stops the next one.
        const stale = livePointerCatchup.realSample(containerX, containerY, pressure, tiltX, tiltY, rawX, rawY, timestamp, injected)

        if (!recordingBrushNodeRef.current && !surfaceStrokeRef.current) {
            // Snapped: the shape consumes the move; a stale replay is
            // consumed but ignored (its position is the past). Drawing: a
            if (quickShape.handleSnappedPointer(worldPos.x, worldPos.y, containerX, containerY,
                pressure, modifiers?.shift === true, stale)) return true
            // stale sample still feeds the dwell tracker + recognizer (a real
            // drawn position; withholding it looks STILL and snaps early).
            quickShape.actions.addSample(worldPos.x, worldPos.y, containerX, containerY, pressure)
        }

        // Stale backlog replay must not paint: the tip has moved on.
        if (stale) return true
        strokeDiag.sample(timestamp)
        pendingStrokeSamplesRef.current.push({ wx: worldPos.x, wy: worldPos.y, pressure, tiltX, tiltY, ts: timestamp, arrived: paintClockRef.current() / 1000 })

        if (recordingBrushNodeRef.current) {
            const rec = recordingBrushNodeRef.current
            const localX = worldPos.x - rec.nodeX
            const localY = worldPos.y - rec.nodeY
            recordingPointsRef.current.push({
                x: localX / rec.previewW,
                y: localY / rec.previewH,
                pressure,
                t: timestamp ? timestamp * 1000 : boardNow(), tiltX, tiltY,  // V1 velocity + PEN tilt for preview replay (precise NSEvent time when present, #395)
            })
        }

        flushPaintDisplay()
        return true
    }, [flushPaintDisplay, quickShape, strokePoint])

    /** A pointer's sample: false while the stroke is the agent's, so the
     *  move stays a hover. */
    const continueStroke = useCallback((containerX: number, containerY: number, rawPressure: number, modifiers?: { shift: boolean }, tiltX: number = 0, tiltY: number = 0, timestamp?: number, rawX?: number, rawY?: number, injected?: boolean): boolean =>
        !strokeByAgentRef.current && continueAnyStroke(containerX, containerY, rawPressure, modifiers, tiltX, tiltY, timestamp, rawX, rawY, injected),
    [continueAnyStroke])

    /** The agent's sample: only into a stroke the agent began. */
    const continueAgentStroke = useCallback((containerX: number, containerY: number, pressure: number, tiltX?: number, tiltY?: number): boolean =>
        strokeByAgentRef.current && continueAnyStroke(containerX, containerY, pressure, undefined, tiltX, tiltY),
    [continueAnyStroke])

    /** A stroke on a 3D model (UsePaintingResult.beginSurfaceStroke): the
     *  board's stroke machinery, the Image node's own stroke and undo, dabs
     *  on the spec's screen canvas projected onto the active layer. */
    const beginSurfaceStroke = useCallback((spec: SurfaceStrokeSpec, x: number, y: number, pressure: number, tiltX: number = 0, tiltY: number = 0, timestamp?: number, pointerType?: string): { ok: true } | { error: string } => {
        finishPendingSettleRef.current()
        const node = latestNodesRef.current.find(n => n.id === spec.imageNodeId)
        const name = node?.label || "The Image node"
        if (!node || node.type !== "image") return { error: "There is no Image node to paint on." }
        if (node.instanceOf || isImageUpstreamDriven(node, latestConnectionsRef.current)) return { error: `${name} takes its picture from a wire, so it cannot be painted.` }
        const base = brushSettings.get()
        // These brushes read the pixels around each dab, which across a seam
        // are not the ones beside it on the model.
        if (base.blendMode === "smudge" || base.blendMode === "clone" || base.blendMode === "heal" || ((base.pull ?? 0) > 0 && base.blendMode !== "erase") || ((base.wetMixBlur ?? 0) > 0 && base.blendMode !== "erase")) {
            return { error: "Smudge, Clone, Heal and wet brushes paint on the board only, not on the model." }
        }
        brushSettingsRef.current = base
        const plan = buildImageStampPlan(node)
        if (!plan) return { error: `${name}'s active layer is locked, or a selection leaves it out.` }
        const entry = ensureNativeSessionRef.current(node.id, plan.canvasW, plan.canvasH, plan.activeLayerKey)
        const layerId = entry ? entry.layerMap.get(plan.activeLayerKey) ?? entry.layerMap.get("") : undefined
        const handle = entry ? magerie.canvas?.get(entry.session.canvasId) ?? null : null
        if (!entry || !layerId || !handle) return { error: `${name}'s picture is not ready yet.` }
        const projector = spec.projector(handle.width, handle.height, !!base.pixelShape)
        if ("error" in projector) return projector
        const session = new ProjectedStrokeSession(handle, projector)
        const trackingKey = engineKey(node.id, plan.activeLayerKey || undefined)
        const alphaLock = plan.effSettings.alphaLock === true
        const nodeId = node.id
        const sink = (dab: Dab) => {
            const settings = brushSettingsRef.current
            if (!settings) return
            if (!beginNativeStroke(trackingKey, nodeId, session, layerId, alphaLock ? { ...settings, alphaLock: true } : settings, "", () => {
                activePaintingNodeIds.add(nodeId)
                onPaintSessionBeginRef.current?.(nodeId)
            })) return
            // As dabTexSize on a canvas one board unit a pixel.
            session.dab(dab.x, dab.y, settings.pixelShape ? dab.size / 2 : dab.size, dab.dabOpacity, dab.rotation, dab.final !== false, undefined, dab.roundness)
        }
        pendingSurfaceStrokeRef.current = { spec, sink }
        // A board brush's size is points on screen; the Pixel brush's counts
        // picture pixels, which on the model span this many screen pixels:
        // rounded up, so the mark reaches the centre of the texel under the pen.
        const texel = base.pixelShape ? spec.pixelsPerTexel(handle.width, handle.height) : 1
        beginStroke(x, y, pressure, 1 / spec.pixelsPerPoint, tiltX, tiltY, timestamp, pointerType,
            base.pixelShape ? { ...base, size: Math.max(1, Math.ceil(base.size * texel)) } : undefined)
        return { ok: true }
    }, [brushSettings, latestNodesRef, latestConnectionsRef, buildImageStampPlan, beginNativeStroke, beginStroke])

    // Paint grouping (#524 round 2) — see usePaintGroup.
    const { beginPaintGroup, endPaintGroup, captureStrokeAction } = usePaintGroup(actionLog)

    /** True when the stroke touched a canvas, so it commits one undo entry
     *  (now, or when its taper settles); false when no dab landed anywhere. */
    const endStroke = useCallback((): boolean => {
        // Reset the low-latency-input hint unconditionally — even if the
        // coordinator was cleared elsewhere, the platform flag must come back
        // down so drag/pan gestures aren't amplified per call.
        magerie.window?.setLowLatencyInput?.(false)

        if (!strokeCoordinatorRef.current) return false

        if (recordingBrushNodeRef.current && recordingPointsRef.current.length >= 2) {
            const rec = recordingBrushNodeRef.current
            // Capture the live coordinator's seed so subsequent replays
            // (auto-preview regen + thumbnail cache) reproduce identical
            // dabs — without this, scatter / jitter / random-rotation
            // dabs reseed every regen and the preview visually changes
            // 2–3× per stroke commit (live composite → first regen →
            // post-thumbnail-capture regen).
            const strokeId = currentStrokeIdRef.current
            recordedStrokesRef.current.set(
                rec.nodeId,
                { points: recordingPointsRef.current, sizeRatio: rec.sizeRatio, aspect: rec.previewW / rec.previewH, opacity: rec.opacity, strokeId }
            )
            setRecordedBrushPath(rec.nodeId, recordingPointsRef.current, rec.previewW / rec.previewH, rec.sizeRatio, rec.opacity, strokeId)
        }

        if (paintDisplayTimerRef.current) {
            cancelAnimationFrame(paintDisplayTimerRef.current)
            paintDisplayTimerRef.current = null
        }

        // #39: batch freezeCatchup's lift-time tail re-stamp (same as the tick)
        // so the final taper lands as one batched stamp + one composite before
        // commit reads the strokeLayer.
        const endedCoordinator = strokeCoordinatorRef.current
        if (!endedCoordinator) return false
        const batch = activeStrokes.nodes()
        for (const { session } of batch) session.beginDabBatch()
        let touched = false
        try {
            drainPendingStrokeSamples()
            // QuickShape commits at the RELEASE cursor: `end()` flushes the
            // post-tick sample, inside the batch, after the drain.
            quickShape.actions.end()
            endedCoordinator.endStroke()
            touched = activeStrokes.nodes().length > 0
        } finally {
            for (const { session } of batch) session.endDabBatch()
            // Finally-block clears (#498): a teardown throw stranding this ref kills Cmd+Z/redo (isStroking gate).
            recordingBrushNodeRef.current = null
            recordingPointsRef.current = []
            strokeCoordinatorRef.current = null
            surfaceStrokeRef.current = null
            // #248 perf: release per-stroke stamp plans + solo fast path.
            // (A settling coordinator's tail dabs rebuild them lazily.)
            resetStrokeRouting()
            onStrokeEndedRef.current?.()   // every end path, once, even after a throw (#767)
        }

        // Taper settle (#552): when the coordinator kept its tail converging,
        // the ENTIRE commit tail below is deferred to settle end — sessions
        // stay uncommitted (stroke layers keep compositing live), the undo
        // action isn't built, `activePaintingNodeIds` stays populated (so the
        // autosave stroke-in-flight gate keeps deferring), and
        // brushSettingsRef stays set (the settle's dabs flow through
        // handleWorldDab). A settle frame loop drives settleTick; anything
        // that can't wait calls finishPendingSettle (fast-forward).
        const commitStrokeTail = () => {
            commitStrokeTailImpl()
        }
        if (endedCoordinator.isSettling) {
            settlingRef.current = { coordinator: endedCoordinator, complete: commitStrokeTail }
            const settleFrame = () => {
                const s = settlingRef.current
                if (!s || s.coordinator !== endedCoordinator) return
                const settleBatch = activeStrokes.nodes()
                for (const { session } of settleBatch) session.beginDabBatch()
                let remaining = false
                try {
                    remaining = s.coordinator.settleTick(paintClockRef.current())
                } finally {
                    for (const { session } of settleBatch) session.endDabBatch()
                }
                if (!remaining) {
                    settlingRef.current = null
                    s.complete()
                    return
                }
                paintDisplayTimerRef.current = requestAnimationFrame(settleFrame)
            }
            paintDisplayTimerRef.current = requestAnimationFrame(settleFrame)
            return touched
        }
        commitStrokeTail()
        return touched

        function commitStrokeTailImpl() {
        strokeDiag.end()

        const strokeKeys = activeStrokes.keys()

        // Snapshot the active native sessions before we decide whether
        // to commit-now or defer. Each entry's session.commit() pushes
        // the in-progress stroke onto the native undo stack AND eagerly
        // truncates the native redo stack (standard linear-history). If
        // we committed unconditionally and then surfaced a confirm, an
        // "Undo Stroke" choice could only roll the new stroke back —
        // the truncated native redo entries would already be gone,
        // breaking scrub-forward replay. So when the confirm fires we
        // hold the native strokes uncommitted and resolve them inside
        // the dialog handlers (commit on Keep, session.cancel on Undo).
        const activeNativeEntries = activeStrokes.nodes().map(({ nodeId, session }) => ({ rawId: nodeId, session }))
        activeStrokes.clear()

        // Pipeline registration + thumbnail + onPaintStroke per node.
        // Called once the in-progress strokes are committed (either
        // immediately or via the Keep path of the scrub-confirm dialog).
        const finalizeCommittedNodes = (canvasIds: ReadonlySet<string>) => {
            for (const rawId of canvasIds) {
                const node = latestNodesRef.current.find(n => n.id === rawId)
                if (node?.type === "brush") {
                    // Brush nodes don't have layers / pipeline output — just
                    // fan out the paint-version bump so the auto-preview
                    // regen picks up the freshly recorded path.
                    const captured = recordedStrokesRef.current.get(rawId)
                    deferStrokeEndUpdate(() => {
                        const version = nextPaintVersion(rawId)
                        onPaintStrokeRef.current?.(rawId, version, captured)
                    })
                    continue
                }
                if (node?.type === "flipbook") {
                    // #469: frame pixels never feed the pipeline in Phase 1
                    // (video out is empty until baked), so skip the pipeline
                    // texture registration — just bump the content revision
                    // (stale badge source) and the paint version (doc dirty).
                    bumpFlipbookRevision(rawId)
                    deferStrokeEndUpdate(() => {
                        const version = nextPaintVersion(rawId)
                        onPaintStrokeRef.current?.(rawId, version)
                    })
                    continue
                }
                // Image-node path: register per affected layer.
                const affectedLayers = new Set<string | null>()
                for (const key of strokeKeys) {
                    const colonIdx = key.indexOf(":")
                    if (colonIdx < 0) {
                        if (key === rawId) affectedLayers.add(null)
                    } else if (key.slice(0, colonIdx) === rawId) {
                        affectedLayers.add(key.slice(colonIdx + 1))
                    }
                }
                if (affectedLayers.size === 0) affectedLayers.add(null)
                for (const layerId of affectedLayers) {
                    const stateKey = layerId ? `paintCanvasTextureId:${layerId}` : undefined
                    const registerTex = getPipelineRegistrationTextureId(rawId, layerId)
                    if (registerTex) {
                        onRegisterPaintCanvasRef.current?.(rawId, registerTex, stateKey)
                    }
                    if (layerId) updateLayerThumbnail(rawId, layerId)
                }
                deferStrokeEndUpdate(() => {
                    const version = nextPaintVersion(rawId)
                    onPaintStrokeRef.current?.(rawId, version)
                })
            }
        }

        const commitAllNative = (): Set<string> => {
            const committed = new Set<string>()
            for (const { rawId, session } of activeNativeEntries) {
                session.commit()
                committed.add(rawId)
            }
            return committed
        }
        const cancelAllNative = () => {
            for (const { session } of activeNativeEntries) {
                session.cancel()
            }
        }

        // Decide whether to defer based on JS redo land. The cursor sits
        // in redo land when the user has scrubbed back; appending a new
        // Action would truncate `discardCount` entries.
        let paintAction: Action | null = null
        let discardCount = 0
        let willDefer = false
        if (strokeKeys.length > 0) {
            const firstKey = strokeKeys[0]
            const colonIdx = firstKey.indexOf(":")
            const anchorNodeId = colonIdx >= 0 ? firstKey.slice(0, colonIdx) : firstKey
            // A stroke on a BRUSH node is a preview/scratch gesture, not a
            // document edit, and it must not enter the undo stack (#546):
            // its entry could never outlive the preview session anyway -
            // leaving brush mode releases the session and drops this very
            // scope, which would delete the only working entry while the
            // (undoable) previewStroke/previewThumbnail param writes survived
            // as orphans: Cmd+Z goes inert, then consumes unrelated document
            // history. So those two writes are quiet+dirtying, and this one
            // is not appended.
            const isBrushPreviewStroke = latestNodesRef.current.find(n => n.id === anchorNodeId)?.type === "brush"
            if (!isBrushPreviewStroke) {
                paintAction = buildPaintAction(anchorNodeId, strokeKeys, "Paint stroke", "paint-stroke")
            }
            const threshold = userSettingsRef.current?.scrubConfirmThreshold ?? 0
            discardCount = actionLog.getState().redoCount
            willDefer = !!onScrubConfirmRequestedRef.current
                && threshold > 0
                && discardCount >= threshold
        }

        if (willDefer && paintAction) {
            // Hold the native stroke uncommitted; the dab pixels are
            // already baked into the layer texture, so the user sees
            // the new stroke during the dialog. On Keep we commit
            // (truncating native redo the normal way) and append the JS
            // Action (truncating JS redo). On Undo we cancel (which
            // restores the pre-stroke snapshot natively WITHOUT pushing
            // an undo entry, so the existing native redo stack survives)
            // and skip the append entirely.
            const finalAction = paintAction
            heldStroke.hold({
                commit: () => {
                    finalizeCommittedNodes(commitAllNative())
                    actionLog.append(finalAction)
                    setPaintOverlayVersion(v => v + 1)
                },
                cancel: () => {
                    cancelAllNative()
                    setPaintOverlayVersion(v => v + 1)
                },
            }, () => onScrubConfirmResolvedRef.current?.())
            onScrubConfirmRequestedRef.current?.({ discardCount, commit: () => heldStroke.keep(), cancel: () => heldStroke.drop() })
        } else {
            const committedNodes = commitAllNative()
            finalizeCommittedNodes(committedNodes)
            // Inside a paint group (agent fills: one logical fill expands to
            // many engine strokes), hold the per-stroke Actions and append
            // ONE grouped Action at endPaintGroup — a fill is one undo step
            // to the user, and 500+ entries would overrun the Canvas Undo
            // Steps cap, making the fill
            // unrevertable and corrupting timelapse replay (#524 round 2).
            if (paintAction && !captureStrokeAction(paintAction)) actionLog.append(paintAction)
        }

        // Notify paint session end for pipeline deferral (AGR P3.1)
        for (const { rawId } of activeNativeEntries) {
            onPaintSessionEndRef.current?.(rawId)
            // Hold the last live-filtered frame until the post-commit pipeline
            // re-execute rebinds the display, so there's no unfiltered flash.
            liveFilterRef.current?.flushNode(rawId, 400)
        }
        activePaintingNodeIds.clear()
        brushSettingsRef.current = null

        if (playbackPausedByStrokeRef.current) {
            playbackPausedByStrokeRef.current = false
            setTimeout(() => resumeTickRef.current?.(), 200)
        }
        const strokeNodeIds = activeNativeEntries.map(e => e.rawId)
        deferStrokeEndUpdate(() => { for (const id of strokeNodeIds) paintSignal.notify(id) })
        }
    }, [buildPaintAction, actionLog, quickShape, getPipelineRegistrationTextureId, updateLayerThumbnail, drainPendingStrokeSamples, resetStrokeRouting, activeStrokes, paintSignal])
    endStrokeRef.current = endStroke

    // Fast-forward an in-flight taper settle (#552): fire the coordinator's
    // remaining dabs at their exact final targets (batched) and run the held
    // commit tail synchronously. Idempotent. All state through refs, so the
    // identity is stable for the bridge.
    const finishPendingSettle = useCallback(() => {
        const s = settlingRef.current
        if (!s) return
        settlingRef.current = null
        if (paintDisplayTimerRef.current) {
            cancelAnimationFrame(paintDisplayTimerRef.current)
            paintDisplayTimerRef.current = null
        }
        const batch = activeStrokes.nodes()
        for (const { session } of batch) session.beginDabBatch()
        try {
            s.coordinator.finishSettle()
        } finally {
            for (const { session } of batch) session.endDabBatch()
        }
        s.complete()
    }, [activeStrokes])
    finishPendingSettleRef.current = finishPendingSettle

    const isStroking = useCallback((): boolean => {
        return strokeCoordinatorRef.current !== null
    }, [])

    // Node deletion
    const disposeBrushEngines = useCallback((nodeIds: string[]) => {
        for (const nodeId of nodeIds) {
            dropNodeFromStroke(nodeId)
            activeStrokes.deleteNode(nodeId)
            nativeSessionsRef.current.delete(nodeId)
            // A zombie for delete→undo, its session wherever it was (a
            // handed-over one this board never painted with too). Stays
            // registered while parked: saves keep its recording (#766 P2-8).
            // Past the depth the oldest is written to the document (#804).
            // A flipbook parks its whole frame store (#469), at the same
            // depth; the board's view held only its active frame's alias.
            parkPaintEntry(nodeId, deletedNodeUndoDepth())
            forgetPaintVersion(nodeId)
            // A node disposed mid-stroke never reaches endStroke's flush, so
            // release its live-filter textures + clear its painting flags here.
            liveFilterRef.current?.flushNode(nodeId, 0)
            activePaintingNodeIds.delete(nodeId)
        }
        for (const nodeId of nodeIds) {
            dropNodeScopeFamily(actionLog, nodeId)
        }
    }, [actionLog, activeStrokes, dropNodeFromStroke])

    // Native layer mirroring
    //
    // Push the supplied layer state to the native canvas. Callers MUST
    // pass the EXPLICIT `layers` + `activeId` they want native to reflect
    // — no implicit `latestNodesRef` read. This eliminates an entire bug
    // class: prior to the explicit-params version, the post-undo
    // `initialGraph` sync effect could call this with `latestNodesRef`
    // still pointing at the pre-undo state, so opacity scrubs and other
    // layer-prop reverts would apply the WRONG props to native (the
    // user-reported "scrub-back makes the layer go empty" regression).
    //
    // Canvas dims still come from `latestNodesRef` (not layer state); a
    // node gone from the ref falls back to defaults.
    const syncNativeLayersForNode = useCallback((
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeId?: string,
    ): void => {
        const entry = nativeSessionsRef.current.get(nodeId)
        if (!entry) return
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        const params = node?.params as Record<string, unknown> | undefined
        const jsLayers = layers

        const handle = (typeof magerie !== "undefined" && magerie.canvas)
            ? magerie.canvas.get(entry.session.canvasId)
            : null

        const getState = getNodeInstanceStateRef.current
        const canvasW = (params?.canvasWidth as number) ?? 1024
        const canvasH = (params?.canvasHeight as number) ?? 1024

        // (1) Add missing native layers + update props on existing.
        // Bootstrap pre-fill: seed a fresh native layer from the JS-side
        // instance-state bootstrap (white bottom layer / loaded asset bytes,
        // OR — for an image that just had its upstream wire removed — the
        // stashed snapshot of the last upstream output).
        for (let i = 0; i < jsLayers.length; i++) {
            const jsLayer = jsLayers[i]
            const props = {
                name: jsLayer.name,
                visible: jsLayer.visible,
                opacity: jsLayer.opacity,
                blendMode: jsLayer.blendMode as CanvasStrokeOpts["blendMode"],
                locked: jsLayer.locked,
                alphaLock: jsLayer.alphaLock,
                clippingMask: jsLayer.clippingMask,
                guide: jsLayer.guide === true,
                filterNodeId: jsLayer.filterNodeId,
            }
            let nid = entry.layerMap.get(jsLayer.id)
            if (!nid) {
                nid = entry.session.addLayer(props)
                entry.layerMap.set(jsLayer.id, nid)
                // Bootstrap pre-fill: paint state -> bottom-layer snapshot ->
                // synchronous assetRef decode (the P3 late-decode race fix).
                // Full priority chain + ownership rules documented on the
                // helper in imageCanvasDims.
                seedNativeLayerBootstrap({
                    nodeId, layerId: jsLayer.id, isBottomLayer: i === 0,
                    nativeLayerId: nid, handle, canvasW, canvasH,
                    assetRef: params?.assetRef as string | undefined,
                    getState: getState ? (n, k) => getState(n, k) : undefined,
                    readAsset: (ref) => docContextRef.current?.readAsset(ref) ?? null,
                })
            } else if (handle) {
                handle.setLayerProps(nid, props)
            }
        }

        // (2) SOFT-HIDE native layers whose JS counterpart vanished.
        //     We KEEP the map entry + native layer + pixels so a future
        //     re-add (with the same JS layer id — e.g. scrubber drag
        //     forward across an "add layer" action that was just undone)
        //     restores them non-destructively. Hard-deleting would lose
        //     the layer's painted pixels permanently AND invalidate any
        //     paint-history entries referencing the layer's native id.
        //
        //     Trade-off: deleted layers' pixels are kept alive until the
        //     whole canvas (node) is released. For typical usage that's
        //     bounded by the session zombie pool. A future improvement
        //     could prune layers whose "delete" action has been evicted
        //     past the retention cap.
        const jsIds = new Set(jsLayers.map(l => l.id))
        if (handle) {
            for (const [jsLayerId, nid] of entry.layerMap) {
                if (jsLayerId === "") continue
                if (!jsIds.has(jsLayerId)) {
                    handle.setLayerProps(nid, { visible: false })
                }
            }
        }

        // (3) Reorder to match JS order (0 = bottom).
        if (handle) {
            for (let i = 0; i < jsLayers.length; i++) {
                const nid = entry.layerMap.get(jsLayers[i].id)
                if (nid) handle.moveLayer(nid, i)
            }
        }

        // (4) Sync active layer.
        if (activeId) {
            const nativeActive = entry.layerMap.get(activeId)
            if (nativeActive) entry.session.setActiveLayer(nativeActive)
        }
        syncLayerFilterTextures(nodeId, entry, jsLayers, getState, playbackStore)   // (5) filtered layers show their pipeline output (#766)
    }, [])
    syncNativeLayersForNodeRef.current = syncNativeLayersForNode

    // recompositeNode
    // Layer state changes propagate to native via syncNativeLayersForNode
    // (called with the EXPLICIT new layer array — this avoids the stale
    // `latestNodesRef` race that triggered the post-undo "wrong opacity
    // applied to native" regression). The paintOverlayVersion bump drives
    // a React re-render so binding readers (ImageNode) re-pull the
    // (possibly changed) composite id.
    const recompositeNode = useCallback((nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => {
        syncNativeLayersForNode(nodeId, layers, activeId)
        setPaintOverlayVersion(v => v + 1)
    }, [syncNativeLayersForNode])
    recompositeNodeRef.current = recompositeNode

    const disposeLayerEngine = useCallback((nodeId: string, layerId: string) => {
        activeStrokes.delete(engineKey(nodeId, layerId))
        // Keep pipeline instance state alive — the native layer's
        // texture is the source of truth and remains valid. Clearing
        // here would break delete→undo restoration AND drop pipeline
        // references the executor still walks.
        // Native layer + layerMap entry are NOT removed here — symmetric
        // with the soft-hide logic in `syncNativeLayersForNode` (R9 fix
        // for scrub round-tripping). Hard-removing the native layer
        // would destroy pixels that Cmd+Z immediately needs to restore.
        // Subsequent `syncNativeLayersForNode` will soft-hide the layer
        // (visible: false); undo restores it via setLayerProps.
        //
        // Memory recovery: layer pixels stay alive until the node's
        // session is released (via `disposeBrushEngines` → zombie pool
        // → LRU eviction). For long sessions with many deletions, a
        // future pass can prune layers whose ActionLog entries have
        // been evicted past the retention cap (matching the TODO in
        // `syncNativeLayersForNode`).
        // Layer thumbnail also stays alive — `getLayerThumbnailTextureId`
        // remains a valid lookup so undo doesn't have to regenerate from
        // an evicted texture. The layer's pipeline-instance state
        // (`paintCanvasTextureId:<layerId>`) is consequently still
        // pointing at the native layer's texture, which is correct.
    }, [activeStrokes])

    const clearBrushPreview = useCallback((nodeId: string) => {
        const entry = nativeSessionsRef.current.get(nodeId)
        if (entry) {
            nativeSessionsRef.current.delete(nodeId)
            activeStrokes.deleteNode(nodeId)
            releasePaintEntry(nodeId, entry)
        }
        dropNodeScopeFamily(actionLog, nodeId)
        const el = findPlaybackImage(nodeId)
        if (el) el.setTextureId("")
        setPaintOverlayVersion(v => v + 1)
    }, [actionLog, activeStrokes])

    // Color Drop tool entries (extracted: usePaintingColorDrop)
    const { getColorDropTarget, commitColorDropFill } = usePaintingColorDrop({
        latestNodesRef, ensureNativeSessionRef, setActiveLayerTexture,
        buildPaintAction, actionLog, activeStrokes,
    })

    const spotHeal = useCallback((containerX: number, containerY: number, viewportScale: number) => {
        runSpotHeal({
            containerX, containerY, viewportScale, worldPos: screenToWorldRef.current(containerX, containerY),
            brushSize: brushSettings.get().size, nodes: latestNodesRef.current, conns: latestConnectionsRef.current,
            dabOverlapsNode, ensureNativeSession,
            getActiveLayerId: (node) => getActiveLayer(node)?.layerId ?? "",
            cloneSourceAnchorRef, beginStroke, endStroke,
        })
    }, [brushSettings, dabOverlapsNode, ensureNativeSession, beginStroke, endStroke])

    const pickColorAt = useCallback((containerX: number, containerY: number) => runPickColor({
        worldPos: screenToWorldRef.current(containerX, containerY),
        nodes: latestNodesRef.current,
        conns: latestConnectionsRef.current,
        nativeComposite: id => nativeSessionsRef.current.get(id)?.session.compositeTextureId || undefined,
        pipelineTexture: id => playbackStore?.getSnapshot().nodeOutputTextures.get(id),
    }), [playbackStore])

    return {
        paintOverlayVersion, setPaintOverlayVersion,
        paintSignal,
        nativeSessionsRef,
        resolveSession,
        syncNativeLayersForNode,
        activeStrokes,
        brushSettings,
        handleImageAction,
        beginStroke,
        setCloneSource,
        cloneSourceAnchorRef,
        spotHeal,
        pickColorAt,
        continueStroke,
        continueAgentStroke,
        endStroke,
        beginSurfaceStroke,
        beginPaintGroup,
        endPaintGroup,
        isStroking,
        nativeDabRouterStats: () => nativeRouter.stats(),
        finishPendingSettle,
        cancelHeldStroke: () => heldStroke.drop(),
        getOrCreateBrushEngine,
        getOrBuildLassoMask,
        resolveNodeTexture,
        disposeBrushEngines,
        recompositeNode,
        disposeLayerEngine,
        getLayerThumbnailTextureId,
        updateLayerThumbnail,
        buildPaintAction,
        buildLayerOpAction, setLayerTexture, getLayerStack,
        clearBrushPreview,
        getRecordedStroke,
        setRecordedStroke,
        getActiveLayerTexture,
        setActiveLayerTexture,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps,
        clearLassoMaskCache,
        getFilteredTexture,
        getColorDropTarget,
        commitColorDropFill,
    }
}
