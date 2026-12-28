// The painting surface's action builders: layer-op actions (the canonical
// undo record for layer mutations), paint-stroke actions, and the Lasso V-tool
// texture-swap adapters. The refs are usePainting's; several are late-bound
// there.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { Action, ActionKind, ActionLog, Scope } from "../../actions"
import type { Layer } from "../../nodes"
import { nextPaintVersion } from "../../determinism"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { imagePaintScope } from "../imageNodeMode"
import { getActiveLayer } from "./usePainting"
import type { NativeSessionEntry } from "./usePainting"
import {
    getFlipbookSessions,
    getActiveFlipbookFrame,
    bumpFlipbookRevision,
    requestFlipbookFrameActivation,
    getPaintSession,
} from "../../canvas"
import { invalidateOnionGhosts } from "../flipbook"
import { useLogBound } from "./useLogBound"
import type { ChangePhase } from "../../utils"
import type { BuildLayerOpActionArgs, UsePaintingLayerOpsOptions, UsePaintingLayerOpsResult, UsePaintingOptions } from "./types"

// Module-level so remounts can't collide within one millisecond.
let nextLayerOpActionId = 1

let nextPaintActionId = 1

/** A step applies to the board mounted on its ActionLog now, not the mount
 *  that made it (useLogBound). */
export interface PaintingBoard {
    latestNodesRef: MutableRefObject<GraphNode[]>
    /** Adopts a handed-over or parked session; never creates one, since a
     *  step only walks pixels it made. */
    resolveSession: (rawNodeId: string) => NativeSessionEntry | undefined
    syncNativeLayersForNodeRef: MutableRefObject<(nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void>
    applyLayerSnapshotRef: MutableRefObject<(nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void>
    onRegisterPaintCanvasRef: MutableRefObject<UsePaintingOptions["onRegisterPaintCanvas"]>
    onPaintStrokeRef: MutableRefObject<UsePaintingOptions["onPaintStroke"]>
    getPipelineRegistrationTextureId: (nodeId: string, layerId: string | null) => string | undefined
    updateLayerThumbnail: (nodeId: string, layerId: string) => void
    setPaintOverlayVersion: Dispatch<SetStateAction<number>>
    handleParamChange: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void
}

export interface LayerStackEntry {
    /** Null for a legacy node with no `params.layers`. */
    layerId: string | null
    textureId: string
    layer: Layer | null
    nativeLayerId: string
}

export interface LayerStack {
    canvasId: string
    width: number
    height: number
    /** Top first. */
    layers: LayerStackEntry[]
}

// A paint action names the canvas history entries it owns by the serial of
// the newest one (read right after its edit pushed) and the canvas it lives
// on. Serials restart per canvas, so a recreated canvas never matches.
interface HistorySessionLike {
    readonly canvasId: string
    historyCursor(): number
    historySize(): number
    historyTopSerial(): number
    discardHistoryThrough(serial: number): number
}
interface OwnedHistory { canvasId: string; serial: number }

function ownedHistoryOf(session: HistorySessionLike): OwnedHistory {
    return { canvasId: session.canvasId, serial: session.historyTopSerial() }
}

function discardOwnedHistory(session: HistorySessionLike, owned: OwnedHistory): void {
    if (owned.serial > 0 && session.canvasId === owned.canvasId) {
        session.discardHistoryThrough(owned.serial)
    }
}

function canWalkHistory(session: HistorySessionLike, direction: "undo" | "redo", steps: number): boolean {
    const available = direction === "undo"
        ? session.historyCursor()
        : session.historySize() - session.historyCursor()
    return available >= steps
}

export function usePaintingLayerOps(options: UsePaintingLayerOpsOptions): UsePaintingLayerOpsResult {
    const {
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
        actionLog,
        resolveSession,
        handleParamChange,
    } = options

    const board = useLogBound<PaintingBoard>(actionLog, "painting", {
        latestNodesRef, resolveSession, syncNativeLayersForNodeRef, applyLayerSnapshotRef,
        onRegisterPaintCanvasRef, onPaintStrokeRef,
        getPipelineRegistrationTextureId, updateLayerThumbnail, setPaintOverlayVersion, handleParamChange,
    })

    // One action per stroke. `nativeSteps`: entries the op pushed on the
    // canvas (1 per stroke, one per layer for an op that clones every layer),
    // so one Cmd+Z restores every layer it changed.
    const buildPaintAction = useCallback((
        rawNodeId: string,
        keys: ReadonlyArray<string>,
        label: string,
        kind: ActionKind,
        nativeSteps = 1,
    ): Action => {
        const capturedKeys = [...keys]
        const rawIds = [...new Set(capturedKeys.map(k => {
            const colonIdx = k.indexOf(":")
            return colonIdx >= 0 ? k.slice(0, colonIdx) : k
        }))]
        // Read right after the edit: eviction trims the canvas through it, so
        // native keeps exactly what the log can reach.
        const owned = rawIds.flatMap(rawId => {
            const s = nativeSessionsRef.current.get(rawId)?.session
            return s ? [{ rawId, history: ownedHistoryOf(s) }] : []
        })

        const performSwap = (direction: "undo" | "redo"): boolean => {
            const b = board()
            // Refuse BEFORE touching anything if the budget trimmed the
            // entries: the log drops the steps instead of moving the cursor
            // over pixels that can't move.
            for (const rawId of rawIds) {
                const s = b.resolveSession(rawId)?.session
                if (s && !canWalkHistory(s, direction, nativeSteps)) return false
            }
            // One stack per RAW canvas: walk once per node.
            const nativeWalked = new Set<string>()
            for (const key of capturedKeys) {
                const colonIdx = key.indexOf(":")
                const rawId = colonIdx >= 0 ? key.slice(0, colonIdx) : key
                const layerId: string | null = colonIdx >= 0 ? key.slice(colonIdx + 1) : null

                let sessionWalked = false
                if (!nativeWalked.has(rawId)) {
                    const nativeEntry = b.resolveSession(rawId)
                    if (nativeEntry) {
                        for (let i = 0; i < nativeSteps; i++) {
                            const ok = direction === "undo"
                                ? nativeEntry.session.undo()
                                : nativeEntry.session.redo()
                            if (!ok) break
                            sessionWalked = true
                        }
                        nativeWalked.add(rawId)
                    }
                }

                if (sessionWalked) {
                    const stateKey = layerId ? `paintCanvasTextureId:${layerId}` : undefined
                    const registerTex = b.getPipelineRegistrationTextureId(rawId, layerId)
                    if (registerTex) {
                        b.onRegisterPaintCanvasRef.current?.(rawId, registerTex, stateKey)
                    }
                    if (layerId) b.updateLayerThumbnail(rawId, layerId)

                    const version = nextPaintVersion(rawId)
                    b.onPaintStrokeRef.current?.(rawId, version)
                }
            }
            b.setPaintOverlayVersion(v => v + 1)
            return true
        }

        const ownerNode = latestNodesRef.current.find(n => n.id === rawNodeId)

        // The user may flip away before undoing: capture the frame's session
        // and id at build time; undo/redo flips back first, then walks it.
        // Never nativeSessionsRef, which holds the frame active at swap time.
        if (ownerNode?.type === "flipbook") {
            const frameEntry = getActiveFlipbookFrame(rawNodeId)
            const frameId = getFlipbookSessions(rawNodeId)?.activeFrameId
            if (frameEntry && frameId) {
                const frameSession = frameEntry.session
                const frameOwned = ownedHistoryOf(frameSession)
                const performFlipbookSwap = (direction: "undo" | "redo"): boolean => {
                    if (!canWalkHistory(frameSession, direction, nativeSteps)) return false
                    requestFlipbookFrameActivation(rawNodeId, frameId)
                    let ok = false
                    for (let i = 0; i < nativeSteps; i++) {
                        if (!(direction === "undo" ? frameSession.undo() : frameSession.redo())) break
                        ok = true
                    }
                    const b = board()
                    if (ok) {
                        bumpFlipbookRevision(rawNodeId)
                        const version = nextPaintVersion(rawNodeId)
                        b.onPaintStrokeRef.current?.(rawNodeId, version)
                    }
                    b.setPaintOverlayVersion(v => v + 1)
                    return true
                }
                return {
                    id: `paint-${Date.now()}-${nextPaintActionId++}`,
                    scope: `node:${rawNodeId}`,
                    kind,
                    label,
                    timestamp: Date.now(),
                    canvasHistoryCost: nativeSteps,
                    apply() { return performFlipbookSwap("redo") },
                    revert() { return performFlipbookSwap("undo") },
                    onEvict(reason) {
                        if (reason === "capacity") discardOwnedHistory(frameSession, frameOwned)
                    },
                }
            }
        }

        return {
            id: `paint-${Date.now()}-${nextPaintActionId++}`,
            scope: ownerNode ? imagePaintScope(ownerNode) : `node:${rawNodeId}`,
            kind,
            label,
            timestamp: Date.now(),
            canvasHistoryCost: nativeSteps,
            apply() { return performSwap("redo") },
            revert() { return performSwap("undo") },
            // A scope cap dropped this: drop its snapshots too (paint scopes
            // are uncapped today; a guard). Other reasons need nothing.
            onEvict(reason) {
                if (reason !== "capacity") return
                for (const o of owned) {
                    const s = getPaintSession(o.rawId)
                    if (s) discardOwnedHistory(s, o.history)
                }
            },
        }
    }, [latestNodesRef, nativeSessionsRef, board])

    // A before/after layer snapshot in the node's scope: apply/revert push it
    // to native and emit `layerOp` so useGraphActions updates the graph. The
    // caller usually runs the forward native primitives before building, so a
    // redo replays them through the same snapshot push.
    const buildLayerOpAction = useCallback((args: BuildLayerOpActionArgs): Action => {
        const {
            rawNodeId,
            label,
            beforeLayers,
            beforeActiveId,
            afterLayers,
            afterActiveId,
            forwardSideEffect,
            revertSideEffect,
            mergeKey,
            scope,
            canvasHistoryCost,
        } = args
        const layerOpNode = latestNodesRef.current.find(n => n.id === rawNodeId)
        const actionScope: Scope = scope ?? (layerOpNode ? imagePaintScope(layerOpNode) : `node:${rawNodeId}`)

        // Three stages, so a side effect's thumbnail capture lands BEFORE React
        // re-renders the LayersPopover (or it caches an empty thumb):
        //   1. sync native layers (the side effect needs their ids)
        //   2. the side effect (clonePixels, updateLayerThumbnail)
        //   3. applyLayerSnapshot + paintOverlay bump: the render
        const pushSnapshot = (
            layers: ReadonlyArray<Layer>,
            activeId: string | undefined,
            sideEffect?: () => void,
        ) => {
            const b = board()
            b.resolveSession(rawNodeId)
            b.syncNativeLayersForNodeRef.current(rawNodeId, layers, activeId)
            if (sideEffect) sideEffect()
            b.applyLayerSnapshotRef.current(rawNodeId, layers, activeId)
            b.setPaintOverlayVersion(v => v + 1)
        }

        const id = `layer-${Date.now()}-${nextLayerOpActionId++}`
        const kind: ActionKind = "layer-op"

        // Ops that walk canvas history get paint actions' guard and eviction.
        const historyCost = canvasHistoryCost ?? 0
        const opSession = () => board().resolveSession(rawNodeId)?.session
        // They rewrite pixels in place (same texture id), so bump paintVersion:
        // the layer filter sub-cache keys on it.
        const markPixelsChanged = () => {
            if (historyCost <= 0) return
            const { onPaintStrokeRef } = board()
            const version = nextPaintVersion(rawNodeId)
            onPaintStrokeRef.current?.(rawNodeId, version)
        }
        let opOwned: OwnedHistory | null = null
        let applied = false

        const action: Action = {
            id,
            scope: actionScope,
            kind,
            ...(mergeKey !== undefined ? { mergeKey } : {}),
            label,
            timestamp: Date.now(),
            ...(canvasHistoryCost !== undefined ? { canvasHistoryCost } : {}),
            apply() {
                const s = historyCost > 0 ? opSession() : undefined
                if (applied && s && !canWalkHistory(s, "redo", historyCost)) return false
                pushSnapshot(afterLayers, afterActiveId, forwardSideEffect)
                markPixelsChanged()
                if (!applied && s) opOwned = ownedHistoryOf(s)
                applied = true
                return true
            },
            revert() {
                const s = historyCost > 0 ? opSession() : undefined
                if (s && !canWalkHistory(s, "undo", historyCost)) return false
                pushSnapshot(beforeLayers, beforeActiveId, revertSideEffect)
                markPixelsChanged()
                return true
            },
            ...(historyCost > 0 ? {
                onEvict(reason?: string) {
                    const s = getPaintSession(rawNodeId)
                    if (reason === "capacity" && s && opOwned) discardOwnedHistory(s, opOwned)
                },
            } : {}),
        }

        if (mergeKey !== undefined) {
            action.canMerge = (other: Action) => other.kind === kind && other.mergeKey === mergeKey
            action.merge = (other: Action) => {
                // prev.before and other.after; ours are the older side effects.
                const otherAction = other as Action & {
                    _layerOpAfterLayers?: ReadonlyArray<Layer>
                    _layerOpAfterActiveId?: string | undefined
                    _layerOpForwardSideEffect?: () => void
                    _layerOpRevertSideEffect?: () => void
                }
                return buildLayerOpAction({
                    rawNodeId,
                    label,
                    beforeLayers,
                    beforeActiveId,
                    afterLayers:
                        otherAction._layerOpAfterLayers ?? afterLayers,
                    afterActiveId:
                        "_layerOpAfterActiveId" in otherAction
                            ? otherAction._layerOpAfterActiveId
                            : afterActiveId,
                    forwardSideEffect:
                        otherAction._layerOpForwardSideEffect ?? forwardSideEffect,
                    revertSideEffect,
                    mergeKey,
                    scope,
                    canvasHistoryCost,
                })
            }
        }

        // merge() runs from prev's side and needs the new action's `after`.
        ;(action as Action & {
            _layerOpAfterLayers: ReadonlyArray<Layer>
            _layerOpAfterActiveId: string | undefined
            _layerOpForwardSideEffect: (() => void) | undefined
            _layerOpRevertSideEffect: (() => void) | undefined
        })._layerOpAfterLayers = afterLayers
        ;(action as Action & {
            _layerOpAfterActiveId: string | undefined
        })._layerOpAfterActiveId = afterActiveId
        ;(action as Action & {
            _layerOpForwardSideEffect: (() => void) | undefined
        })._layerOpForwardSideEffect = forwardSideEffect
        ;(action as Action & {
            _layerOpRevertSideEffect: (() => void) | undefined
        })._layerOpRevertSideEffect = revertSideEffect

        return action
    }, [latestNodesRef, board])

    const getLayerStack = useCallback((nodeId: string): LayerStack | null => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "image" || node.instanceOf) return null
        const layerInfo = getActiveLayer(node)
        const params = (node.params ?? {}) as Record<string, unknown>
        const canvasW = (params.canvasWidth as number) ?? (node.width ?? NODE_WIDTH)
        const canvasH = (params.canvasHeight as number) ?? (node.height ?? NODE_HEIGHT)
        const entry = ensureNativeSessionRef.current(nodeId, canvasW, canvasH, layerInfo?.layerId ?? "")
        if (!entry) return null
        const handle = magerie.canvas?.get(entry.session.canvasId)
        if (!handle) return null
        const layers: LayerStackEntry[] = []
        const jsLayers = layerInfo?.layers ?? []
        if (jsLayers.length === 0) {
            const nativeLayerId = entry.layerMap.get("")
            const textureId = nativeLayerId ? entry.session.layerTextureId(nativeLayerId) : ""
            if (textureId && nativeLayerId) layers.push({ layerId: null, textureId, layer: null, nativeLayerId })
        }
        for (let i = jsLayers.length - 1; i >= 0; i--) {
            const layer = jsLayers[i]
            const nativeLayerId = entry.layerMap.get(layer.id)
            const textureId = nativeLayerId ? entry.session.layerTextureId(nativeLayerId) : ""
            if (textureId && nativeLayerId) layers.push({ layerId: layer.id, textureId, layer, nativeLayerId })
        }
        return { canvasId: entry.session.canvasId, width: handle.width, height: handle.height, layers }
    }, [latestNodesRef, ensureNativeSessionRef])

    const getActiveLayerTexture = useCallback((nodeId: string): { textureId: string; layerId: string | null } | null => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return null
        // The frame store owns a flipbook's session; ensureNativeSession
        // refuses flipbook ids.
        if (node.type === "flipbook") {
            if (node.instanceOf) return null
            const frame = getActiveFlipbookFrame(nodeId)
            if (!frame) return null
            const texId = frame.session.layerTextureId(frame.layerId)
            return texId ? { textureId: texId, layerId: null } : null
        }
        if (node.type !== "image") return null
        const layerInfo = getActiveLayer(node)
        const layerId = layerInfo?.layerId ?? null
        const params = (node.params ?? {}) as Record<string, unknown>
        const canvasW = (params.canvasWidth as number) ?? (node.width ?? NODE_WIDTH)
        const canvasH = (params.canvasHeight as number) ?? (node.height ?? NODE_HEIGHT)
        const entry = ensureNativeSessionRef.current(nodeId, canvasW, canvasH, layerId ?? "")
        if (!entry) return null
        const nativeLayerId = entry.layerMap.get(layerId ?? "") ?? entry.layerMap.get("")
        if (!nativeLayerId) return null
        const texId = entry.session.layerTextureId(nativeLayerId)
        return { textureId: texId, layerId }
    }, [latestNodesRef, ensureNativeSessionRef])

    // The layer-content drag names the layer under the cursor, not
    // necessarily the active one.
    const setLayerTexture = useCallback((nodeId: string, layerId: string | null, newTextureId: string, opts?: { markMutation?: boolean; history?: boolean }): void => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        const entry = nativeSessionsRef.current.get(nodeId)
        if (!entry) return
        const nativeLayerId = entry.layerMap.get(layerId ?? "") ?? entry.layerMap.get("")
        if (!nativeLayerId) return
        const handle = magerie.canvas?.get(entry.session.canvasId)
        if (!handle) return
        // Through a temp canvas so clonePixels records an undo entry.
        // `history: false` (float cut / cancel) skips it: a transient write
        // must not clear the redo stack, or the ActionLog's redo points at
        // entries that no longer exist.
        const w = handle.width
        const h = handle.height
        const temp = magerie.canvas?.create(w, h)
        if (temp) {
            const tempLayer = temp.addLayer()
            const tempTex = temp.layerTextureId(tempLayer)
            magerie.gpu?.blitTexture(tempTex, newTextureId, 0, 0, 0, 0, w, h, 0, 1.0)
            magerie.canvas?.clonePixels(temp.id, tempLayer, entry.session.canvasId, nativeLayerId, opts?.history !== false)
            temp.release()
        }
        // Flipbook frames never feed the pipeline (as finalizeCommittedNodes).
        // The clonePixels was id-stable, so the onion ghost cache must be told;
        // the content revision moves only on real mutations (markMutation
        // false nets out and must not flip the bake-stale badge).
        const isFlipbook = node.type === "flipbook"
        if (isFlipbook) {
            const frameId = getFlipbookSessions(nodeId)?.activeFrameId
            if (frameId) invalidateOnionGhosts(nodeId, frameId)
            if (opts?.markMutation !== false) bumpFlipbookRevision(nodeId)
        } else {
            const stateKey = layerId ? `paintCanvasTextureId:${layerId}` : undefined
            const registerTex = getPipelineRegistrationTextureId(nodeId, layerId)
            if (registerTex) {
                onRegisterPaintCanvasRef.current?.(nodeId, registerTex, stateKey)
            }
        }
        if (opts?.markMutation !== false) {
            const version = nextPaintVersion(nodeId)
            onPaintStrokeRef.current?.(nodeId, version)
        }
        // Non-stroke swaps would otherwise show the old thumb until the next
        // stroke.
        if (layerId) updateLayerThumbnail(nodeId, layerId)
        setPaintOverlayVersion(v => v + 1)
    }, [latestNodesRef, nativeSessionsRef, getPipelineRegistrationTextureId, updateLayerThumbnail,
        onRegisterPaintCanvasRef, onPaintStrokeRef, setPaintOverlayVersion])

    const setActiveLayerTexture = useCallback((nodeId: string, newTextureId: string, opts?: { markMutation?: boolean; history?: boolean }): void => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        setLayerTexture(nodeId, getActiveLayer(node)?.layerId ?? null, newTextureId, opts)
    }, [latestNodesRef, setLayerTexture])

    const applyLayerSwaps = useCallback((
        nodeId: string,
        count: number,
        direction: "undo" | "redo",
    ): void => {
        if (count <= 0) return
        const b = board()
        const entry = b.resolveSession(nodeId)
        if (!entry) return
        let didAny = false
        for (let i = 0; i < count; i++) {
            const ok = direction === "undo" ? entry.session.undo() : entry.session.redo()
            if (!ok) break
            didAny = true
        }
        if (!didAny) return
        const node = b.latestNodesRef.current.find(n => n.id === nodeId)
        const layerInfo = node ? getActiveLayer(node) : null
        const layerId = layerInfo?.layerId ?? null
        if (node?.type === "flipbook") {
            // No pipeline registration; the walk may restore pixels in place,
            // so drop the onion ghost and move the content revision.
            const frameId = getFlipbookSessions(nodeId)?.activeFrameId
            if (frameId) invalidateOnionGhosts(nodeId, frameId)
            bumpFlipbookRevision(nodeId)
        } else {
            const stateKey = layerId ? `paintCanvasTextureId:${layerId}` : undefined
            const registerTex = b.getPipelineRegistrationTextureId(nodeId, layerId)
            if (registerTex) {
                b.onRegisterPaintCanvasRef.current?.(nodeId, registerTex, stateKey)
            }
        }
        const version = nextPaintVersion(nodeId)
        b.onPaintStrokeRef.current?.(nodeId, version)
        if (layerId) b.updateLayerThumbnail(nodeId, layerId)
        b.setPaintOverlayVersion(v => v + 1)
    }, [board])

    const revertLayerSwaps = useCallback((nodeId: string, count: number): void => {
        applyLayerSwaps(nodeId, count, "undo")
    }, [applyLayerSwaps])

    const redoLayerSwaps = useCallback((nodeId: string, count: number): void => {
        applyLayerSwaps(nodeId, count, "redo")
    }, [applyLayerSwaps])

    const discardOldestLayerSwaps = useCallback((
        _nodeId: string,
        _count: number,
        _which: "undo" | "redo",
    ): void => {
        // A no-op: native manages retention; kept so callers don't branch.
    }, [])

    return {
        buildPaintAction,
        buildLayerOpAction,
        getActiveLayerTexture,
        setActiveLayerTexture,
        setLayerTexture,
        getLayerStack,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps,
        board,
    }
}
