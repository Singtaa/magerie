// The per-Image-node layer + history UI: Layers/History popovers,
// `handleLayerAction` (every mutation goes through buildLayerOpAction), the
// history scrubber, the layer-row context menu and the thumbnail drag-out.
//
// Ordering contract (pinned by layer-op-duplicate-thumbnail.test.tsx):
// buildLayerOpAction.pushSnapshot() runs syncNativeLayersForNode →
// forwardSideEffect → applyLayerSnapshot → setPaintOverlayVersion. The
// side-effect closures here (duplicate/mergeDown/compositeImage) rely on it.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import { LayersPopover } from "../LayersPopover"
import type { ActionLog } from "../../actions"
import { sameLevel } from "../../actions"
import type { GraphNode, ImageAction, ContextMenuItem } from "../types"
import type { Layer, LayerAction, MergeDownBlocker } from "../../nodes"
import { composeLayerRange, createDefaultLayer, mergeDownBlocker, MAX_LAYERS, isInpaintAvailable } from "../../nodes"
import type { PlaybackStore } from "../../pipeline"
import { hasSelection, type Selection } from "../../lasso"
import { imagePaintScope } from "../imageNodeMode"
import { PAINT_SCOPE_CAP } from "../../document"
import { useNodePaintSignal } from "./nodePaintSignal"
import type { LayersPopoverProps } from "../LayersPopover"
import { useLogBound } from "./useLogBound"
import { layerCommand, noteBoardCommand } from "../boardCommands"
import type { ThumbnailDragState, UseImageLayerSessionOptions, UseImageLayerSessionResult, UsePaintingResult, NodePaintSignal } from "./types"

/** Shown once the history budget dropped a canvas's oldest steps. */
const HISTORY_LIMIT_NOTE = "Older steps were dropped to make room."

/** Merge Down's label where the merge would change the picture. */
const MERGE_DOWN_BLOCKED_LABEL: Record<MergeDownBlocker, string> = {
    bottom: "Merge Down",
    hidden: "Merge Down (hidden layer)",
    guide: "Merge Down (guide layer)",
    clipped: "Merge Down (clipping mask)",
    blendModeBelow: "Merge Down (needs Normal below)",
    blendMode: "Merge Down (needs Normal mode)",
}

export function useImageLayerSession(options: UseImageLayerSessionOptions): UseImageLayerSessionResult {
    const {
        nodes,
        latestNodesRef,
        actionLog,
        selectedNodeIdsRef,
        playbackStore,
        isStroking,
        applyLayerSnapshot,
        buildLayerOpAction,
        updateLayerThumbnail,
        disposeLayerEngine,
        recompositeNode,
        getLayerThumbnailTextureId,
        paintOverlayVersion,
        paintSignal,
        nativeSessionsRef,
        resolveSession,
        getOrCreateBrushEngine,
        getFilteredTexture,
        onRegisterPaintCanvas,
        onClearPaintCanvas,
        setFillPicker,
        setLassoSelection,
        lassoSelectionRef,
        onOpenContextMenuRef,
        openDropdownRef,
        filterDropTarget,
        layersPopoverNodeIdsRef,
        handleLayerActionRef,
        dispatchImageAction,
        commitThumbnailDropRef,
        containerBounds,
        updateContainerBounds,
    } = options

    // A filter change recomposites its node once the pipeline has cached the
    // filtered textures (~200 ms). The timer belongs to the board live when
    // the step applied: its unmount clears it, and a board that is gone
    // schedules none, since the next board to show the node syncs its layers
    // on adopt (usePaintSessionAdoption). No timer outlives a board (#897).
    const recompositeNodeRef = useRef(recompositeNode)
    recompositeNodeRef.current = recompositeNode
    const recompositeTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>())
    const boardGoneRef = useRef(false)
    const deferRecomposite = useCallback((nodeId: string, layers: ReadonlyArray<Layer>) => {
        if (boardGoneRef.current) return
        const timers = recompositeTimersRef.current
        const timer = setTimeout(() => {
            timers.delete(timer)
            recompositeNodeRef.current(nodeId, layers)
        }, 250)
        timers.add(timer)
    }, [])
    useEffect(() => () => {
        boardGoneRef.current = true
        for (const timer of recompositeTimersRef.current) clearTimeout(timer)
        recompositeTimersRef.current.clear()
    }, [])

    // A layer step's side effects act on the board mounted on the log when it
    // is applied, not this one.
    const live = useLogBound(actionLog, "imageLayers", {
        resolveSession, updateLayerThumbnail, disposeLayerEngine, recompositeNode,
        getFilteredTexture, onRegisterPaintCanvas, onClearPaintCanvas, playbackStore,
        deferRecomposite,
    })

    // One per node; several can be open.
    const [layersPopoverNodeIds, setLayersPopoverNodeIds] = useState<Set<string>>(() => new Set())
    layersPopoverNodeIdsRef.current = layersPopoverNodeIds

    // One at a time, exclusive with the same node's Layers popover.
    const [historyPopoverNodeId, setHistoryPopoverNodeId] = useState<string | null>(null)
    const historyPopoverNodeIdRef = useRef<string | null>(null)
    historyPopoverNodeIdRef.current = historyPopoverNodeId

    // The scrubber drives the ActionLog's scope-filtered cursor: walking back
    // undoes through scope actions (layer ops revert via setNodes, paint via
    // session.undo()), so the composite always shows the state at the cursor.
    // The walk also crosses other-scope actions in between, the same trade-off
    // Cmd+Z makes.
    //
    // restorableWindow: the part of the ledger the canvas can restore, shared
    // by the scrub, the preview and the after-append reconcile so all three
    // agree on where history starts.
    const restorableWindow = useCallback((nodeId: string) => {
        const scrubNode = latestNodesRef.current.find(n => n.id === nodeId)
        const scope = scrubNode ? imagePaintScope(scrubNode) : `node:${nodeId}` as const
        const scopeActions = actionLog.getActionsByScope(scope)
        const scopeCursor = actionLog.getCursorByScope(scope)
        // The canvas bounds its snapshots by a byte/count budget
        // (Canvas.cpp kMaxHistory*), so the ledger can hold more paint records
        // than the canvas has pixels for; past that the slider would move
        // without the pixels. Only some actions cost a canvas entry
        // (`canvasHistoryCost`: strokes, color drops, V-drags, merges); layer-
        // prop ops restore via setNodes and cost 0. So accumulate costs and stop
        // where the budget runs out.
        const entry = nativeSessionsRef.current.get(nodeId)
        let floor = 0
        let ceil = scopeActions.length
        if (entry) {
            let undoBudget = entry.session.historyCursor()
            for (let i = scopeCursor - 1; i >= 0; i--) {
                const cost = scopeActions[i].canvasHistoryCost ?? 0
                if (cost > undoBudget) {
                    floor = i + 1
                    break
                }
                undoBudget -= cost
            }
            let redoBudget = entry.session.historySize() - entry.session.historyCursor()
            for (let i = scopeCursor; i < scopeActions.length; i++) {
                const cost = scopeActions[i].canvasHistoryCost ?? 0
                if (cost > redoBudget) {
                    ceil = i
                    break
                }
                redoBudget -= cost
            }
        }
        // Nor past a step made at another level: the walk runs on the board on
        // screen; only Cmd+Z / Cmd+Shift+Z go there (useHistoryWalk).
        const all = actionLog.getActions()
        const here = actionLog.currentLevel()
        let below = scopeCursor
        for (let g = Math.min(actionLog.getCursor(), all.length) - 1; g >= 0; g--) {
            if (!sameLevel(actionLog.levelOf(all[g]), here)) {
                floor = Math.max(floor, below)
                break
            }
            if (all[g].scope === scope) below--
        }
        let above = scopeCursor
        for (let g = actionLog.getCursor(); g < all.length; g++) {
            if (!sameLevel(actionLog.levelOf(all[g]), here)) {
                ceil = Math.min(ceil, above)
                break
            }
            if (all[g].scope === scope) above++
        }
        return { scope, scopeActions, scopeCursor, floor, ceil }
    }, [actionLog])

    const handleHistoryScrub = useCallback((nodeId: string, target: number) => {
        const { scope, floor, ceil } = restorableWindow(nodeId)
        let scopeCursor = actionLog.getCursorByScope(scope)
        const targetClamped = Math.max(floor, Math.min(target, ceil))
        let safety = actionLog.getActions().length * 2  // hard cap against runaway loops
        // One event in each canvas's recording, not one patch per step: a
        // global walk can step other canvases too.
        const walked = [...nativeSessionsRef.current.values()].map(e => e.session)
        for (const s of walked) s.beginTimelapseSeek()
        try {
            while (scopeCursor > targetClamped && safety-- > 0) {
                if (!actionLog.undo()) break
                scopeCursor = actionLog.getCursorByScope(scope)
            }
            while (scopeCursor < targetClamped && safety-- > 0) {
                if (!actionLog.redo()) break
                scopeCursor = actionLog.getCursorByScope(scope)
            }
        } finally {
            for (const s of walked) s.endTimelapseSeek()
        }
        setHistoryPreview(null)
        // Replayed V-drag actions restore the marching ants; scrubbing browses
        // pixels only.
        setLassoSelection(null)
    }, [actionLog, restorableWindow, nativeSessionsRef])

    // Scrub preview, per slider move: maps the ledger cursor to a canvas index
    // (same cost accumulation) and asks native for a READ-ONLY composite
    // (`renderHistoryFrame`): no walk, no cursor move. The texture id is
    // stable (recomposited in place), so after the first move the setState
    // bails and drags cost zero renders. Release commits via handleHistoryScrub.
    const [historyPreview, setHistoryPreview] = useState<{
        nodeId: string
        textureId: string
    } | null>(null)
    const handleHistoryPreview = useCallback((nodeId: string, target: number | null) => {
        if (target === null) {
            setHistoryPreview(prev => (prev === null ? prev : null))
            return
        }
        const entry = nativeSessionsRef.current.get(nodeId)
        if (!entry) return
        const { scopeActions, scopeCursor, floor, ceil } = restorableWindow(nodeId)
        // The release would land on the floor, so the preview does too.
        target = Math.max(floor, Math.min(target, ceil))
        // Cost-0 actions (layer-prop ops) preview as held frames.
        let canvasTarget = entry.session.historyCursor()
        if (target < scopeCursor) {
            for (let i = target; i < scopeCursor; i++) {
                canvasTarget -= scopeActions[i]?.canvasHistoryCost ?? 0
            }
        } else {
            for (let i = scopeCursor; i < target && i < scopeActions.length; i++) {
                canvasTarget += scopeActions[i]?.canvasHistoryCost ?? 0
            }
        }
        canvasTarget = Math.max(0, Math.min(canvasTarget, entry.session.historySize()))
        const textureId = entry.session.renderHistoryFrame(canvasTarget)
        if (!textureId) {
            setHistoryPreview(prev => (prev === null ? prev : null))
            return
        }
        setHistoryPreview(prev =>
            prev && prev.nodeId === nodeId && prev.textureId === textureId
                ? prev
                : { nodeId, textureId })
    }, [restorableWindow])

    // When the canvas trims snapshots for memory, drop the matching oldest
    // ledger steps right after an append, so "N / M" counts only steps that
    // undo. Outside the native mutation, so the truncate is safe.
    const restorableWindowRef = useRef(restorableWindow)
    restorableWindowRef.current = restorableWindow
    useEffect(() => actionLog.onAfterAppend((action) => {
        const node = latestNodesRef.current.find(n => n.type === "image" && imagePaintScope(n) === action.scope)
        if (!node) return
        const { scopeActions, floor } = restorableWindowRef.current(node.id)
        if (floor <= 0) return
        const drop = new Set(scopeActions.slice(0, floor).map(a => a.id))
        actionLog.truncate(a => drop.has(a.id))
    }), [actionLog])

    // Any ledger change invalidates the previewed frame. The log's readers
    // re-render themselves (useActionLogTick): an append renders no board (#943).
    const historyPreviewRef = useRef(historyPreview)
    historyPreviewRef.current = historyPreview
    useEffect(() => {
        return actionLog.subscribe((e) => {
            if (e.type === "stateChanged" && historyPreviewRef.current !== null) setHistoryPreview(null)
        })
    }, [actionLog])

    useEffect(() => {
        setHistoryPreview(prev =>
            prev && prev.nodeId !== historyPopoverNodeId ? null : prev)
    }, [historyPopoverNodeId])

    const getHistoryLimitNote = useCallback((nodeId: string): string | null => {
        const session = nativeSessionsRef.current.get(nodeId)?.session
        if (session && session.historyDroppedForMemory() > 0) return HISTORY_LIMIT_NOTE
        return null
    }, [])
    // Paint scopes are uncapped (native default is 20): the native history
    // tiers' budget bounds paint undo (src/core/canvas/HistoryStore.h), and
    // the reconcile above drops the ledger steps it evicts. Idempotent.
    useEffect(() => {
        for (const node of nodes) {
            if (node.type === "image") {
                actionLog.setScopeCap(imagePaintScope(node), PAINT_SCOPE_CAP)
            } else if (node.type === "flipbook" && !node.instanceOf) {
                // One scope holds every frame's strokes and frame ops, so the
                // default 20 left under two undos per frame. Flipbook scopes
                // are un-epoched `node:<id>`.
                actionLog.setScopeCap(`node:${node.id}`, PAINT_SCOPE_CAP)
            }
        }
    }, [nodes, actionLog])

    // Drop popover IDs whose nodes are gone.
    useEffect(() => {
        setLayersPopoverNodeIds(prev => {
            if (prev.size === 0) return prev
            const liveIds = new Set(nodes.map(n => n.id))
            let changed = false
            const next = new Set<string>()
            for (const id of prev) {
                if (liveIds.has(id)) next.add(id)
                else changed = true
            }
            return changed ? next : prev
        })
    }, [nodes])

    const toggleLayersPopover = useCallback((nodeId: string) => {
        if (layersPopoverNodeIdsRef.current.has(nodeId)) {
            setLayersPopoverNodeIds(prev => {
                if (!prev.has(nodeId)) return prev
                const next = new Set(prev)
                next.delete(nodeId)
                return next
            })
            return
        }

        // Layer initialization waits for the first "+" (the `add` case), so
        // opening has no side effect and Cmd+Z reaches addNode directly.
        setLayersPopoverNodeIds(prev => {
            if (prev.has(nodeId)) return prev
            const next = new Set(prev)
            next.add(nodeId)
            return next
        })
    }, [])

    // Reached via the graph.toggleHistory command (GraphCommandBridge).
    // No-op unless exactly one Image node is selected.
    const handleToggleHistoryPopover = useCallback(() => {
        const sel = selectedNodeIdsRef.current
        if (sel.size !== 1) return
        const id = Array.from(sel)[0]
        const node = latestNodesRef.current.find(n => n.id === id)
        if (node?.type !== "image") return
        const wasOpen = historyPopoverNodeIdRef.current === id
        if (wasOpen) {
            setHistoryPopoverNodeId(null)
        } else {
            if (layersPopoverNodeIdsRef.current.has(id)) {
                setLayersPopoverNodeIds(prev => {
                    if (!prev.has(id)) return prev
                    const next = new Set(prev)
                    next.delete(id)
                    return next
                })
            }
            setHistoryPopoverNodeId(id)
        }
    }, [])

    const handleTogglePillLayers = useCallback((nodeId: string) => {
        // One inline popover per node.
        if (!layersPopoverNodeIdsRef.current.has(nodeId)
            && historyPopoverNodeIdRef.current === nodeId) {
            setHistoryPopoverNodeId(null)
        }
        dispatchImageAction(nodeId, { type: "toggleLayers" })
    }, [dispatchImageAction])

    const handleTogglePillTimelapse = useCallback((nodeId: string) => {
        const wasOpen = historyPopoverNodeIdRef.current === nodeId
        if (wasOpen) {
            setHistoryPopoverNodeId(null)
            return
        }
        if (layersPopoverNodeIdsRef.current.has(nodeId)) {
            setLayersPopoverNodeIds(prev => {
                if (!prev.has(nodeId)) return prev
                const next = new Set(prev)
                next.delete(nodeId)
                return next
            })
        }
        setHistoryPopoverNodeId(nodeId)
    }, [])

    const runLayerAction = useCallback((nodeId: string, action: LayerAction) => {
        // addPicture owns its texture: a dropped one is released.
        const drop = () => {
            if (action.type === "addPicture" && magerie.gpu?.hasTexture(action.textureId)) magerie.gpu.releaseTexture(action.textureId)
        }
        if (isStroking()) return drop()

        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return drop()
        const params = node.params as Record<string, unknown>

        const currentLayers = (params.layers as Layer[] | undefined) ?? []
        const currentActiveId = params.activeLayerId as string | undefined

        switch (action.type) {
            case "select": {
                // UI state: no history entry.
                applyLayerSnapshot(nodeId, currentLayers, action.layerId)
                const sessionEntry = nativeSessionsRef.current.get(nodeId)
                if (sessionEntry && action.layerId) {
                    const nativeId = sessionEntry.layerMap.get(action.layerId)
                    if (nativeId) sessionEntry.session.setActiveLayer(nativeId)
                }
                break
            }

            case "add": {
                const newLayer = createDefaultLayer(`Layer ${currentLayers.length + 1}`)
                const activeIdx = currentLayers.findIndex(l => l.id === currentActiveId)
                const insertIdx = activeIdx >= 0 ? activeIdx + 1 : currentLayers.length
                const newLayers = [...currentLayers]
                newLayers.splice(insertIdx, 0, newLayer)
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Add layer",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: newLayer.id,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "duplicate": {
                if (currentLayers.length >= MAX_LAYERS) break
                const srcIdx = currentLayers.findIndex(l => l.id === action.layerId)
                if (srcIdx < 0) break
                const srcLayer = currentLayers[srcIdx]
                // With no session yet the clone would copy nothing: materialize
                // it (sized from the node's output; these dims are a fallback).
                const dupW = (params.canvasWidth as number) || 1024
                const dupH = (params.canvasHeight as number) || 1024
                getOrCreateBrushEngine(nodeId, undefined, dupW, dupH)
                const newLayer = {
                    ...createDefaultLayer(`${srcLayer.name} copy`),
                    visible: srcLayer.visible,
                    opacity: srcLayer.opacity,
                    blendMode: srcLayer.blendMode,
                    alphaLock: srcLayer.alphaLock,
                    clippingMask: srcLayer.clippingMask,
                }
                const newLayers = [...currentLayers]
                newLayers.splice(srcIdx + 1, 0, newLayer)

                // The snapshot push has created the destination layer; native
                // soft-hide keeps pixels across undo/redo, so redo is idempotent.
                const forwardSideEffect = () => {
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    if (!sessionEntry || !magerie.canvas) return
                    const srcNativeLayerId = sessionEntry.layerMap.get(srcLayer.id)
                    const dstNativeLayerId = sessionEntry.layerMap.get(newLayer.id)
                    if (srcNativeLayerId && dstNativeLayerId) {
                        magerie.canvas.clonePixels(
                            sessionEntry.session.canvasId, srcNativeLayerId,
                            sessionEntry.session.canvasId, dstNativeLayerId,
                        )
                        const dstTex = sessionEntry.session.layerTextureId(dstNativeLayerId)
                        if (dstTex) {
                            fx.onRegisterPaintCanvas?.(nodeId, dstTex, `paintCanvasTextureId:${newLayer.id}`)
                        }
                        fx.updateLayerThumbnail(nodeId, newLayer.id)
                    }
                }

                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Duplicate layer",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: newLayer.id,
                    forwardSideEffect,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "delete": {
                if (currentLayers.length <= 1) break
                const idx = currentLayers.findIndex(l => l.id === action.layerId)
                if (idx < 0) break
                const newLayers = currentLayers.filter(l => l.id !== action.layerId)
                let newActiveId = currentActiveId
                if (currentActiveId === action.layerId) {
                    const newActiveIdx = Math.min(idx, newLayers.length - 1)
                    newActiveId = newLayers[newActiveIdx].id
                }
                // Native soft-hide keeps the layer's pixels for undo. The revert
                // must re-register the layer texture, or the node's output kept
                // compositing it as empty until its next paint.
                const forwardSideEffect = () => {
                    const fx = live()
                    fx.disposeLayerEngine(nodeId, action.layerId)
                    fx.onClearPaintCanvas?.(nodeId, `paintCanvasTextureId:${action.layerId}`)
                    fx.onClearPaintCanvas?.(nodeId, `filterGraph:${action.layerId}`)
                }
                const revertSideEffect = () => {
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    const nid = sessionEntry?.layerMap.get(action.layerId)
                    const tex = nid ? sessionEntry!.session.layerTextureId(nid) : undefined
                    if (tex) fx.onRegisterPaintCanvas?.(nodeId, tex, `paintCanvasTextureId:${action.layerId}`)
                }
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Delete layer",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: newActiveId,
                    forwardSideEffect,
                    revertSideEffect,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "reorder": {
                const newLayers = [...currentLayers]
                const [moved] = newLayers.splice(action.fromIndex, 1)
                newLayers.splice(action.toIndex, 0, moved)
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Reorder layer",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "rename": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, name: action.name } : l
                )
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Rename layer",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "toggleVisible": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, visible: !l.visible } : l
                )
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Toggle visibility",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "toggleLocked": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, locked: !l.locked } : l
                )
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Toggle locked",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "toggleAlphaLock": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, alphaLock: !l.alphaLock } : l
                )
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Toggle alpha lock",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "toggleClippingMask": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, clippingMask: !l.clippingMask } : l
                )
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Toggle clipping mask",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "setOpacity": {
                if (action.interim) {
                    // A drag's move (#967): the native layer and its node's
                    // slot only, so the pixels follow with no board render
                    // (the popover shows its own live value). The moves leave
                    // the JS layers alone, so the release below commits one
                    // op from the pre-drag opacity.
                    const entry = nativeSessionsRef.current.get(nodeId)
                    const nativeId = entry?.layerMap.get(action.layerId)
                    const handle = entry && nativeId && typeof magerie !== "undefined" && magerie.canvas
                        ? magerie.canvas.get(entry.session.canvasId)
                        : null
                    if (handle && nativeId) {
                        handle.setLayerProps(nativeId, { opacity: action.opacity })
                        paintSignal.notify(nodeId)
                    }
                    break
                }
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, opacity: action.opacity } : l
                )
                // Appended with `merge: true` and a per-layer mergeKey, so
                // back-to-back opacity changes on one layer undo as one step.
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Set opacity",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                    mergeKey: `setOpacity:${action.layerId}`,
                })
                op.apply()
                actionLog.append(op, { merge: true })
                break
            }

            case "setBlendMode": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId ? { ...l, blendMode: action.blendMode } : l
                )
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Change blend mode",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "setFilter": {
                const newLayers = currentLayers.map(l =>
                    l.id === action.layerId
                        ? { ...l, filterNodeId: action.filterNodeId }
                        : l
                )
                // `graph` scope: the filter is its own node, so Cmd+Z reverts it
                // but the per-node scrubber ignores it, as it ignores filter
                // param tuning.
                //
                // The pipeline needs ~200 ms to cache the filtered textures, so
                // recomposite after a delay (the live board's deferRecomposite);
                // on undo, clear the filtered cache.
                const scheduleRecomposite = (layers: ReadonlyArray<Layer>) => {
                    live().deferRecomposite(nodeId, layers)
                }
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Set filter",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: currentActiveId,
                    scope: "graph",
                    forwardSideEffect: () => {
                        const fx = live()
                        if (!action.filterNodeId) {
                            fx.onClearPaintCanvas?.(nodeId, `filteredTextureId:${action.layerId}`)
                        }
                        scheduleRecomposite(newLayers)
                    },
                    revertSideEffect: () => {
                        const fx = live()
                        fx.onClearPaintCanvas?.(nodeId, `filteredTextureId:${action.layerId}`)
                        scheduleRecomposite(currentLayers)
                    },
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "mergeDown": {
                const idx = currentLayers.findIndex(l => l.id === action.layerId)
                if (mergeDownBlocker(currentLayers, idx)) break
                const topLayer = currentLayers[idx]
                const bottomLayer = currentLayers[idx - 1]

                // The merged layer holds the pair as composited, filter baked in.
                const mergedLayer: Layer = { ...bottomLayer, opacity: 1, blendMode: "normal" }
                delete mergedLayer.filterNodeId
                const newLayers = currentLayers
                    .filter((_, i) => i !== idx)
                    .map(l => l.id === bottomLayer.id ? mergedLayer : l)
                const newActiveId = (currentActiveId === action.layerId)
                    ? bottomLayer.id
                    : currentActiveId

                // With no session yet the merge would clone nothing and drop the
                // upper layer (sized from the node's output; these dims are a fallback).
                getOrCreateBrushEngine(nodeId, undefined,
                    (params.canvasWidth as number) || 1024, (params.canvasHeight as number) || 1024)

                // The first apply clonePixels into the bottom canvas, recording
                // an entry and clearing its redo stack. Redo must replay it with
                // handle.redo() instead: a second clonePixels would clear the
                // redo entries of later strokes on that canvas.
                let mergeCommitted = false
                const forwardSideEffect = () => {
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    const gpu = magerie.gpu
                    if (!gpu || !sessionEntry || !magerie.canvas) return
                    const topNativeLayerId = sessionEntry.layerMap.get(topLayer.id)
                    const bottomNativeLayerId = sessionEntry.layerMap.get(bottomLayer.id)
                    if (!topNativeLayerId || !bottomNativeLayerId) return
                    const handle = magerie.canvas.get(sessionEntry.session.canvasId)

                    if (!mergeCommitted) {
                        const w = handle?.width ?? 1024
                        const h = handle?.height ?? 1024
                        // What the node composites: a filtered layer's output, else its pixels.
                        const textureOf = (layerId: string): string | undefined => {
                            const layer = currentLayers.find(l => l.id === layerId)
                            const filtered = layer?.filterNodeId ? fx.getFilteredTexture(nodeId, layerId) : undefined
                            const nid = sessionEntry.layerMap.get(layerId)
                            return filtered ?? (nid ? sessionEntry.session.layerTextureId(nid) : undefined)
                        }
                        const merged = composeLayerRange(currentLayers, idx - 1, idx + 1, textureOf, gpu, w, h)
                            ?? gpu.createBlankTexture(w, h, 0, 0, 0, 0)
                        if (!merged) return
                        const temp = magerie.canvas.create(w, h)
                        if (temp) {
                            const tempLayer = temp.addLayer()
                            const tempTex = temp.layerTextureId(tempLayer)
                            gpu.blitTexture(tempTex, merged, 0, 0, 0, 0, w, h, 0, 1.0)
                            magerie.canvas.clonePixels(temp.id, tempLayer, sessionEntry.session.canvasId, bottomNativeLayerId)
                            temp.release()
                        }
                        gpu.releaseTexture(merged)
                        mergeCommitted = true
                    } else {
                        handle?.redo()
                    }

                    const refreshedBottom = sessionEntry.session.layerTextureId(bottomNativeLayerId)
                    if (refreshedBottom) {
                        fx.onRegisterPaintCanvas?.(nodeId, refreshedBottom, `paintCanvasTextureId:${bottomLayer.id}`)
                    }
                    fx.updateLayerThumbnail(nodeId, bottomLayer.id)

                    fx.disposeLayerEngine(nodeId, topLayer.id)
                    fx.onClearPaintCanvas?.(nodeId, `paintCanvasTextureId:${topLayer.id}`)
                    fx.onClearPaintCanvas?.(nodeId, `filterGraph:${topLayer.id}`)
                }

                const revertSideEffect = () => {
                    const fx = live()
                    // The layer state was already restored by the snapshot push.
                    const sessionEntry = fx.resolveSession(nodeId)
                    if (!sessionEntry || !magerie.canvas) return
                    const bottomNativeLayerId = sessionEntry.layerMap.get(bottomLayer.id)
                    if (!bottomNativeLayerId) return
                    const handle = magerie.canvas.get(sessionEntry.session.canvasId)
                    handle?.undo()
                    // The forward step cleared the upper layer's texture: without
                    // it the node's output left that layer out until reopen.
                    for (const layer of [bottomLayer, topLayer]) {
                        const nid = sessionEntry.layerMap.get(layer.id)
                        const tex = nid ? sessionEntry.session.layerTextureId(nid) : undefined
                        if (tex) fx.onRegisterPaintCanvas?.(nodeId, tex, `paintCanvasTextureId:${layer.id}`)
                        fx.updateLayerThumbnail(nodeId, layer.id)
                    }
                }

                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Merge down",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: newActiveId,
                    forwardSideEffect,
                    revertSideEffect,
                    // revert walks handle.undo(), redo walks handle.redo()
                    canvasHistoryCost: 1,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "compositeImage": {
                // Alt-drop: paint the source's composited output, centred at
                // natural size, onto the target layer (active layer, or the
                // Layers row it was dropped on).
                //
                // Bails with no action when the target layer is locked or
                // alpha-locked, or the source has no output yet: an action with
                // no forward effect would make Cmd+Z undo the wrong native entry.
                {
                    const targetLayer = currentLayers.find(l => l.id === action.layerId)
                    if (targetLayer?.locked || targetLayer?.alphaLock) break
                    // An unpainted target has no session yet and the check below
                    // would drop the drop silently.
                    getOrCreateBrushEngine(nodeId, undefined,
                        (params.canvasWidth as number) || 1024, (params.canvasHeight as number) || 1024)
                    const preflightTexId = playbackStore?.getSnapshot().nodeOutputTextures.get(action.sourceNodeId)
                    if (!preflightTexId || !magerie.gpu?.hasTexture(preflightTexId)) break
                    const preflightSession = nativeSessionsRef.current.get(nodeId)
                    if (!preflightSession || !preflightSession.layerMap.get(action.layerId)) break
                }
                // Redo via handle.redo(), as mergeDown.
                let compositeCommitted = false
                const forwardSideEffect = () => {
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    const gpu = magerie.gpu
                    if (!gpu || !sessionEntry || !magerie.canvas) return
                    const targetNativeLayerId = sessionEntry.layerMap.get(action.layerId)
                    if (!targetNativeLayerId) return
                    const handle = magerie.canvas.get(sessionEntry.session.canvasId)

                    if (compositeCommitted) {
                        handle?.redo()
                        const replayedTex = sessionEntry.session.layerTextureId(targetNativeLayerId)
                        if (replayedTex) {
                            fx.onRegisterPaintCanvas?.(nodeId, replayedTex, `paintCanvasTextureId:${action.layerId}`)
                        }
                        fx.updateLayerThumbnail(nodeId, action.layerId)
                        return
                    }

                    const sourceTexId = fx.playbackStore?.getSnapshot().nodeOutputTextures.get(action.sourceNodeId)
                    if (!sourceTexId || !gpu.hasTexture(sourceTexId)) return
                    const sourceSize = gpu.getTextureSize(sourceTexId)
                    if (!sourceSize) return

                    const targetW = handle?.width ?? 1024
                    const targetH = handle?.height ?? 1024

                    // Negative when the source is larger: blitTexture clips.
                    const dx = Math.round((targetW - sourceSize.width) / 2)
                    const dy = Math.round((targetH - sourceSize.height) / 2)

                    const targetTex = sessionEntry.session.layerTextureId(targetNativeLayerId)
                    if (!targetTex) return

                    // Stage at target size so clonePixels records one entry.
                    const temp = magerie.canvas.create(targetW, targetH)
                    if (!temp) return
                    const tempLayer = temp.addLayer()
                    const tempTex = temp.layerTextureId(tempLayer)
                    gpu.blitTexture(tempTex, targetTex, 0, 0, 0, 0, targetW, targetH, 0, 1.0)
                    gpu.blitTexture(tempTex, sourceTexId, dx, dy, 0, 0, sourceSize.width, sourceSize.height, 0, 1.0)
                    magerie.canvas.clonePixels(temp.id, tempLayer, sessionEntry.session.canvasId, targetNativeLayerId)
                    temp.release()
                    compositeCommitted = true

                    const refreshedTex = sessionEntry.session.layerTextureId(targetNativeLayerId)
                    if (refreshedTex) {
                        fx.onRegisterPaintCanvas?.(nodeId, refreshedTex, `paintCanvasTextureId:${action.layerId}`)
                    }
                    fx.updateLayerThumbnail(nodeId, action.layerId)
                }

                const revertSideEffect = () => {
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    if (!sessionEntry || !magerie.canvas) return
                    const targetNativeLayerId = sessionEntry.layerMap.get(action.layerId)
                    if (!targetNativeLayerId) return
                    const handle = magerie.canvas.get(sessionEntry.session.canvasId)
                    handle?.undo()
                    const refreshedTex = sessionEntry.session.layerTextureId(targetNativeLayerId)
                    if (refreshedTex) {
                        fx.onRegisterPaintCanvas?.(nodeId, refreshedTex, `paintCanvasTextureId:${action.layerId}`)
                    }
                    fx.updateLayerThumbnail(nodeId, action.layerId)
                }

                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: "Composite image",
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: currentLayers,
                    afterActiveId: currentActiveId,
                    forwardSideEffect,
                    revertSideEffect,
                    // revert walks handle.undo(), redo walks handle.redo()
                    canvasHistoryCost: 1,
                })
                op.apply()
                actionLog.append(op)
                break
            }

            case "addPicture": {
                // A new layer above the active one with the picture at the
                // canvas's top left (the 3D editor's Add Layout to Picture):
                // one step, the layer's add and its pixels together. Its
                // pixels come in by one clonePixels, so revert walks
                // handle.undo() and redo handle.redo(), as compositeImage.
                // A guide goes on top, locked, and leaves the active layer
                // alone (strokes stay on a layer that reaches the output); a
                // guide of that name already there takes the new pixels.
                const existing = action.guide ? currentLayers.find(l => l.guide && l.name === action.name) : undefined
                if (!existing && currentLayers.length >= MAX_LAYERS) return drop()
                getOrCreateBrushEngine(nodeId, undefined,
                    (params.canvasWidth as number) || 1024, (params.canvasHeight as number) || 1024)
                if (!magerie.gpu?.hasTexture(action.textureId) || !nativeSessionsRef.current.get(nodeId)) return drop()
                const newLayer: Layer = existing
                    ?? (action.guide ? { ...createDefaultLayer(action.name), guide: true, locked: true } : createDefaultLayer(action.name))
                const activeIdx = currentLayers.findIndex(l => l.id === currentActiveId)
                const insertIdx = action.guide ? currentLayers.length : activeIdx >= 0 ? activeIdx + 1 : currentLayers.length
                const newLayers = [...currentLayers]
                if (!existing) newLayers.splice(insertIdx, 0, newLayer)
                let committed = false
                const refresh = (fx: ReturnType<typeof live>, nativeLayerId: string, canvas: { layerTextureId(id: string): string | undefined }) => {
                    const tex = canvas.layerTextureId(nativeLayerId)
                    if (tex) fx.onRegisterPaintCanvas?.(nodeId, tex, `paintCanvasTextureId:${newLayer.id}`)
                    fx.updateLayerThumbnail(nodeId, newLayer.id)
                }
                const forwardSideEffect = () => {
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    const gpu = magerie.gpu
                    if (!gpu || !sessionEntry || !magerie.canvas) return
                    const dst = sessionEntry.layerMap.get(newLayer.id)
                    if (!dst) return
                    const handle = magerie.canvas.get(sessionEntry.session.canvasId)
                    if (committed) {
                        handle?.redo()
                        refresh(fx, dst, sessionEntry.session)
                        return
                    }
                    const size = gpu.getTextureSize(action.textureId)
                    const w = handle?.width ?? 1024
                    const h = handle?.height ?? 1024
                    const temp = size ? magerie.canvas.create(w, h) : null
                    if (size && temp) {
                        const tempLayer = temp.addLayer()
                        gpu.blitTexture(temp.layerTextureId(tempLayer), action.textureId, 0, 0, 0, 0, size.width, size.height, 0, 1.0)
                        magerie.canvas.clonePixels(temp.id, tempLayer, sessionEntry.session.canvasId, dst)
                        temp.release()
                        committed = true
                    }
                    drop()
                    refresh(fx, dst, sessionEntry.session)
                }
                const revertSideEffect = () => {
                    if (!committed) return
                    const fx = live()
                    const sessionEntry = fx.resolveSession(nodeId)
                    if (!sessionEntry || !magerie.canvas) return
                    const dst = sessionEntry.layerMap.get(newLayer.id)
                    magerie.canvas.get(sessionEntry.session.canvasId)?.undo()
                    if (dst) refresh(fx, dst, sessionEntry.session)
                }
                const op = buildLayerOpAction({
                    rawNodeId: nodeId,
                    label: `${existing ? "Replace" : "Add"} ${action.name}`,
                    beforeLayers: currentLayers,
                    beforeActiveId: currentActiveId,
                    afterLayers: newLayers,
                    afterActiveId: action.guide ? currentActiveId : newLayer.id,
                    forwardSideEffect,
                    revertSideEffect,
                    canvasHistoryCost: 1,
                })
                op.apply()
                actionLog.append(op)
                break
            }
        }
    }, [latestNodesRef, isStroking, actionLog, applyLayerSnapshot, buildLayerOpAction, playbackStore, getOrCreateBrushEngine, nativeSessionsRef, paintSignal, live])

    // Every entry (the Layers panel, a row menu, the bridge, a replay) comes
    // here: blend, a committed opacity, duplicate and merge down are Action
    // Bar commands.
    const handleLayerAction = useCallback((nodeId: string, action: LayerAction) => {
        noteBoardCommand(actionLog, layerCommand(action), () => runLayerAction(nodeId, action))
    }, [runLayerAction, actionLog])

    handleLayerActionRef.current = handleLayerAction

    const handleLayerRowContextMenu = useCallback((nodeId: string, layerId: string, position: { x: number; y: number }) => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        const params = node.params as Record<string, unknown>
        const layers = (params.layers as Layer[] | undefined) ?? []
        const idx = layers.findIndex(l => l.id === layerId)
        if (idx < 0) return

        handleLayerAction(nodeId, { type: "select", layerId })

        const canDuplicate = layers.length < MAX_LAYERS
        const mergeBlocker = mergeDownBlocker(layers, idx)
        const canDelete = layers.length > 1

        // Only with the inpaint addon enabled and a selection; without the
        // addon the item is absent, not disabled.
        const canContentAwareFill = isInpaintAvailable() && hasSelection(lassoSelectionRef.current)

        const items: ContextMenuItem[] = [
            {
                id: "fill-layer",
                label: "Fill Layer…",
                onSelect: () => setFillPicker({ nodeId, layerId }),
            },
            ...(canContentAwareFill
                ? [{
                    id: "content-aware-fill",
                    label: "Content-Aware Fill",
                    onSelect: () => dispatchImageAction(nodeId, { type: "contentAwareFill" as const }),
                }]
                : []),
            { separator: true },
            {
                id: "duplicate",
                label: "Duplicate",
                disabled: !canDuplicate,
                onSelect: () => handleLayerAction(nodeId, { type: "duplicate", layerId }),
            },
            {
                id: "merge-down",
                label: mergeBlocker ? MERGE_DOWN_BLOCKED_LABEL[mergeBlocker] : "Merge Down",
                disabled: mergeBlocker !== null,
                onSelect: () => handleLayerAction(nodeId, { type: "mergeDown", layerId }),
            },
            { separator: true },
            {
                id: "delete",
                label: "Delete",
                disabled: !canDelete,
                onSelect: () => handleLayerAction(nodeId, { type: "delete", layerId }),
            },
        ]
        onOpenContextMenuRef.current?.(items, position)
    }, [latestNodesRef, handleLayerAction, setFillPicker, dispatchImageAction, lassoSelectionRef])

    // A layer thumbnail dragged onto the board spawns an Image node whose
    // Layer 1 clones it. LayerRow owns capture and threshold; NodeGraph draws
    // the ghost and commitThumbnailDrop clones through `clonePaintedTextures`,
    // as paste does.
    const [thumbnailDrag, setThumbnailDrag] = useState<ThumbnailDragState | null>(null)
    const thumbnailDragRef = useRef<ThumbnailDragState | null>(null)
    thumbnailDragRef.current = thumbnailDrag

    const handleThumbnailDrag = useCallback((
        sourceNodeId: string,
        phase: "begin" | "move" | "end" | "cancel",
        layerId: string,
        screenX: number,
        screenY: number,
    ) => {
        if (phase === "begin") {
            updateContainerBounds()
            const sourceNode = latestNodesRef.current.find(n => n.id === sourceNodeId)
            if (!sourceNode) return
            const sourceParams = (sourceNode.params ?? {}) as Record<string, unknown>
            const layers = (sourceParams.layers as Layer[] | undefined) ?? []
            const sourceLayer = layers.find(l => l.id === layerId)
            if (!sourceLayer) return
            setThumbnailDrag({
                sourceNodeId,
                sourceLayerId: layerId,
                sourceLayerName: sourceLayer.name,
                thumbnailTextureId: getLayerThumbnailTextureId(sourceNodeId, layerId),
                containerX: screenX - containerBounds.current.x,
                containerY: screenY - containerBounds.current.y,
            })
        } else if (phase === "move") {
            setThumbnailDrag(prev => prev ? {
                ...prev,
                containerX: screenX - containerBounds.current.x,
                containerY: screenY - containerBounds.current.y,
            } : null)
        } else if (phase === "end") {
            const drag = thumbnailDragRef.current
            setThumbnailDrag(null)
            if (drag) commitThumbnailDropRef.current(drag, screenX, screenY)
        } else {
            setThumbnailDrag(null)
        }
    }, [getLayerThumbnailTextureId, updateContainerBounds])

    // Memoized so drag ticks don't defeat LayersPopover's React.memo.
    const memoizedLayersPopovers = useMemo(() => {
        const map = new Map<string, React.ReactElement>()
        // A layer's filter resolves against the nodes beside it (#1062).
        const levelIds = new Set(latestNodesRef.current.map(n => n.id))
        for (const popNodeId of layersPopoverNodeIds) {
            const node = latestNodesRef.current.find(n => n.id === popNodeId)
            if (!node) continue
            const params = node.params as Record<string, unknown>
            const nodeLayers = (params.layers as Layer[] | undefined) ?? []
            const nodeActiveLayerId = params.activeLayerId as string | undefined
            const myNodeId = popNodeId
            const dropTargetForThisNode =
                filterDropTarget?.nodeId === myNodeId ? filterDropTarget.layerId : null
            const missingFilterLayerIds = new Set(nodeLayers
                .filter(l => l.filterNodeId && !levelIds.has(l.filterNodeId))
                .map(l => l.id))
            map.set(popNodeId, (
                <PaintLiveLayersPopover
                    paintSignal={paintSignal}
                    nodeId={myNodeId}
                    layers={nodeLayers}
                    activeLayerId={nodeActiveLayerId ?? nodeLayers[0]?.id}
                    getLayerTextureId={(layerId: string) => {
                        return getLayerThumbnailTextureId(myNodeId, layerId)
                    }}
                    onAction={(action) => handleLayerAction(myNodeId, action)}
                    onRowContextMenu={(layerId, position) => handleLayerRowContextMenu(myNodeId, layerId, position)}
                    filterDropTarget={dropTargetForThisNode}
                    missingFilterLayerIds={missingFilterLayerIds}
                    popoverTestId={`layers-popover-${myNodeId}`}
                    onThumbnailDragOut={(phase, layerId, sx, sy) =>
                        handleThumbnailDrag(myNodeId, phase, layerId, sx, sy)
                    }
                    onOpenDropdown={(position, width, options, currentValue, onSelect) =>
                        openDropdownRef.current?.(myNodeId, "blendMode", position, width, options, currentValue, undefined, onSelect)
                    }
                />
            ))
        }
        return map
        // paintOverlayVersion refreshes thumbnails after strokes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layersPopoverNodeIds, nodes, handleLayerAction, handleLayerRowContextMenu, getLayerThumbnailTextureId, paintOverlayVersion, paintSignal, filterDropTarget, handleThumbnailDrag])

    return {
        layersPopoverNodeIds,
        historyPopoverNodeId,
        historyPreview,
        handleLayerAction,
        handleLayerRowContextMenu,
        handleHistoryScrub,
        handleHistoryPreview,
        getHistoryLimitNote,
        handleToggleHistoryPopover,
        toggleLayersPopover,
        handleTogglePillLayers,
        handleTogglePillTimelapse,
        handleThumbnailDrag,
        thumbnailDrag,
        memoizedLayersPopovers,
    }
}

/** A stroke's commit re-reads this node's thumbnails here, not by a board
 *  render (#784): a fresh reader per paint revision breaks LayersPopover's memo. */
function PaintLiveLayersPopover({ paintSignal, nodeId, getLayerTextureId, ...props }: LayersPopoverProps & { paintSignal: NodePaintSignal; nodeId: string }) {
    const revision = useNodePaintSignal(paintSignal, nodeId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const read = useMemo(() => getLayerTextureId && ((layerId: string) => getLayerTextureId(layerId)), [getLayerTextureId, revision])
    return <LayersPopover {...props} getLayerTextureId={read} />
}
