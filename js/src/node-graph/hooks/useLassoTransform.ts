// Lasso Transform sub-mode: lift / cancel / commit, and the user
// transformation (translate / scale / rotation around a pivot locked at lift)
// that handle drags update.
//
//   enter()             buildPerNodeMasks + liftFromNodes + cutFromSources.
//                       The cut is HISTORY-FREE: no canvas entry, no
//                       redo-stack clear, no swap count.
//   cancel()            restoreSources (history-free; the canvas stacks come
//                       out as they were) + releaseLiftedSources, through
//                       the unwrapped setter: cancel pushes no undo entry.
//   commit()            per-piece gpu.blitTextureAffine under the
//                       transformation. The install records ONE
//                       history-carrying swap per touched node (pre-cut
//                       snapshot restored first on sources), so the swap
//                       counts are exactly the canvas entries undo walks.
//   setTransformation() TRS during a handle drag; the overlays follow.
//
// markMutation is false on cut and cancel-restore (intermediate states must
// not dirty the doc); commit's bake is the user's real edit.
//
// NodeGraph blocks V-drag while transform is active, so the floating overlay
// map is a plain "transform overrides V-drag" choice.

import { useState, useRef, useMemo, useCallback } from "react"
import {
    buildPerNodeMasks,
    makeNodeTransform,
    liftFromNodes,
    cutFromSources,
    restoreSources,
    releaseLiftedSources,
    commitFloatingBufferWithTransform,
    computeOpsBbox,
    transformationFromPivot,
    applyTransformation,
    canvasToWorld,
    isLassoPixelNodeType,
    type Selection,
    type LiftedSource,
    type FloatingOverlay,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type OpsBbox,
    type Transformation,
    type CommitChange,
} from "../../lasso"
import type { GetNodeCanvasDims, NodeTransform } from "../../lasso"
import type { GraphNode } from "../types"
import type { UseLassoTransformDeps, UseLassoTransformResult } from "./types"

export interface CommitResult {
    /** Kept on the caller's undo stack so Cmd+Z reverts the bake. */
    changes: CommitChange[]
    /** For the caller to apply to the selection polygon. */
    transformation: Transformation
    /** Always 1 per node (the history-free cut doesn't count). As in V-drag,
     *  Cmd+Z calls engine.undo() that many times per node. */
    swapCountsByNodeId: ReadonlyMap<string, number>
}

const EMPTY_OVERLAYS_MAP: ReadonlyMap<string, FloatingOverlay[]> = new Map()
const ZERO_DELTA = { x: 0, y: 0 } as const

export function useLassoTransform(deps: UseLassoTransformDeps): UseLassoTransformResult {
    // Refs keep the callbacks at [] deps.
    const stateRef = useRef<LiftedSource[] | null>(null)
    // React state mirrors expose these to the TransformOverlay.
    const localRectRef = useRef<OpsBbox | null>(null)
    const transformationRef = useRef<Transformation | null>(null)
    // Transformation snapshots BEFORE each handle gesture: while transforming,
    // Cmd+Z walks these, not the global undo (which would corrupt the
    // in-progress transform). Reset on enter/cancel/commit.
    const undoStackRef = useRef<Transformation[]>([])
    const redoStackRef = useRef<Transformation[]>([])
    const [tick, setTick] = useState(0)
    const bumpTick = useCallback(() => setTick(t => t + 1), [])

    const depsRef = useRef(deps)
    depsRef.current = deps

    // Counts only HISTORY-CARRYING swaps through the wrapped setter, so it
    // equals the canvas entries pushed and engine.undo() walks exactly that
    // many. The cut and commit's pre-install restore are history-free; cancel
    // uses the unwrapped setter and discards the map.
    const swapCountsRef = useRef<Map<string, number>>(new Map())
    const wrappedSetActiveLayerTexture = useCallback<SetActiveLayerTexture>((nodeId, newId, opts) => {
        if (opts?.history !== false) {
            swapCountsRef.current.set(nodeId, (swapCountsRef.current.get(nodeId) ?? 0) + 1)
        } else if (!swapCountsRef.current.has(nodeId)) {
            // Seeded at 0 so SOURCE nodes (cut first) stay FIRST in map order:
            // recordVDragUndo anchors the entry's scope and scrubber on the
            // first key.
            swapCountsRef.current.set(nodeId, 0)
        }
        depsRef.current.setActiveLayerTexture(nodeId, newId, opts)
    }, [])

    const enter = useCallback((): boolean => {
        if (stateRef.current) return false
        const d = depsRef.current
        const selection = d.getSelection()
        if (!selection) return false
        // Needs an area-bearing op (>= 3 vertices); the filter matches
        // buildPerNodeMasks / resolveSelectionPolylines.
        const areaOps = selection.ops.filter(op => op.polygon.length >= 3)
        if (areaOps.length === 0) return false
        const bbox = computeOpsBbox(areaOps)
        if (!bbox) return false

        // A selection over empty board lifts nothing and enters MARQUEE-ONLY:
        // commit transforms just the selection polygon.
        const nodes = d.getNodes()
        const perNodeMasks = buildPerNodeMasks(selection, nodes, d.getNodeCanvasDims)
        let sources: LiftedSource[] = []
        if (perNodeMasks.length > 0) {
            const transforms = new Map<string, NodeTransform>()
            for (const m of perNodeMasks) {
                const node = nodes.find(n => n.id === m.nodeId)
                if (!node) continue
                const dims = d.getNodeCanvasDims(node)
                if (!dims) continue
                transforms.set(m.nodeId, makeNodeTransform(node, dims))
            }
            sources = liftFromNodes(perNodeMasks, transforms, d.getActiveLayerTexture)
        }
        // The history-free cut lets commit record the gesture as one entry
        // per node and cancel restore without a history footprint.
        swapCountsRef.current = new Map()
        if (sources.length > 0) {
            cutFromSources(sources, wrappedSetActiveLayerTexture)
        }
        stateRef.current = sources
        // The pivot stays at the bbox centre through scale/rotate.
        localRectRef.current = bbox
        transformationRef.current = transformationFromPivot({
            x: (bbox.minX + bbox.maxX) * 0.5,
            y: (bbox.minY + bbox.maxY) * 0.5,
        })
        undoStackRef.current = []
        redoStackRef.current = []
        bumpTick()
        return true
    }, [bumpTick, wrappedSetActiveLayerTexture])

    // No cut, so no swap count from entry: undo removes the pasted pixels and
    // restores nothing.
    const enterWithSources = useCallback((sources: LiftedSource[], bbox: OpsBbox): boolean => {
        if (stateRef.current) return false
        if (sources.length === 0) return false
        swapCountsRef.current = new Map()
        stateRef.current = sources
        localRectRef.current = bbox
        transformationRef.current = transformationFromPivot({
            x: (bbox.minX + bbox.maxX) * 0.5,
            y: (bbox.minY + bbox.maxY) * 0.5,
        })
        undoStackRef.current = []
        redoStackRef.current = []
        bumpTick()
        return true
    }, [bumpTick])

    const commitGesture = useCallback((before: Transformation) => {
        if (!stateRef.current) return
        undoStackRef.current.push(before)
        redoStackRef.current = []
        // Re-renders debugState readers; no visual change.
        bumpTick()
    }, [bumpTick])

    const undoTransform = useCallback((): boolean => {
        if (!stateRef.current) return false
        const prev = undoStackRef.current.pop()
        if (prev === undefined) return false
        const current = transformationRef.current
        if (current) redoStackRef.current.push(current)
        transformationRef.current = prev
        bumpTick()
        return true
    }, [bumpTick])

    const redoTransform = useCallback((): boolean => {
        if (!stateRef.current) return false
        const next = redoStackRef.current.pop()
        if (next === undefined) return false
        const current = transformationRef.current
        if (current) undoStackRef.current.push(current)
        transformationRef.current = next
        bumpTick()
        return true
    }, [bumpTick])

    const setTransformation = useCallback((
        next: Transformation | ((prev: Transformation) => Transformation),
    ) => {
        const current = transformationRef.current
        if (!current) return
        const updated = typeof next === "function" ? next(current) : next
        transformationRef.current = updated
        bumpTick()
    }, [bumpTick])

    const cancel = useCallback(() => {
        const sources = stateRef.current
        if (!sources) {
            // Defensive: bbox/transformation without sources shouldn't happen.
            if (localRectRef.current || transformationRef.current) {
                localRectRef.current = null
                transformationRef.current = null
                bumpTick()
            }
            return
        }
        const d = depsRef.current
        restoreSources(sources, d.setActiveLayerTexture)
        releaseLiftedSources(sources)
        stateRef.current = null
        localRectRef.current = null
        transformationRef.current = null
        swapCountsRef.current = new Map()
        undoStackRef.current = []
        redoStackRef.current = []
        bumpTick()
    }, [bumpTick])

    const commit = useCallback((): CommitResult | null => {
        const sources = stateRef.current
        const t = transformationRef.current
        if (!sources || !t) return null
        const d = depsRef.current
        // The WRAPPED setter, so blits add to the swap count.
        const changes = commitFloatingBufferWithTransform(
            sources, t,
            d.getNodes(), d.getNodeCanvasDims,
            d.getActiveLayerTexture, wrappedSetActiveLayerTexture,
        )
        releaseLiftedSources(sources)
        stateRef.current = null
        localRectRef.current = null
        transformationRef.current = null
        const swapCountsByNodeId: ReadonlyMap<string, number> = swapCountsRef.current
        swapCountsRef.current = new Map()
        undoStackRef.current = []
        redoStackRef.current = []
        bumpTick()
        return { changes, transformation: t, swapCountsByNodeId }
    }, [bumpTick, wrappedSetActiveLayerTexture])

    // Every Image node gets the same overlay list; ImageNode's overflow:hidden
    // + computeOverlayRect clip per node.
    //
    // sourceTransform stays untouched; the user transformation goes through
    // userScale (non-uniform w/h), a dragWorldDelta correction (so the centre
    // lands at applyTransformation(t, originalCentre)), and userRotation (on
    // top of the lift-time rotation). A corner drag anchored on the opposite
    // corner then yields per-axis scale AND the translate keeping that edge
    // fixed.
    const floatingOverlaysByNodeId = useMemo<ReadonlyMap<string, FloatingOverlay[]>>(() => {
        const sources = stateRef.current
        if (!sources) return EMPTY_OVERLAYS_MAP
        const t = transformationRef.current
        const overlays: FloatingOverlay[] = sources.map(src => {
            if (!t) {
                return {
                    liftedTextureId: src.liftedTextureId,
                    canvasW: src.canvasW,
                    canvasH: src.canvasH,
                    sourceTransform: src.sourceTransform,
                    dragWorldDelta: ZERO_DELTA,
                }
            }
            const cOrig = canvasToWorld(src.canvasW / 2, src.canvasH / 2, src.sourceTransform)
            const desired = applyTransformation(t, cOrig)
            return {
                liftedTextureId: src.liftedTextureId,
                canvasW: src.canvasW,
                canvasH: src.canvasH,
                sourceTransform: src.sourceTransform,
                dragWorldDelta: { x: desired.x - cOrig.x, y: desired.y - cOrig.y },
                userScale: { x: t.scale.x, y: t.scale.y },
                userRotation: t.rotation,
            }
        })
        const map = new Map<string, FloatingOverlay[]>()
        for (const node of depsRef.current.getNodes()) {
            if (!isLassoPixelNodeType(node.type)) continue
            if (node.instanceOf) continue
            if (node.hidden) continue
            map.set(node.id, overlays)
        }
        return map
        // bumpTick is the only React-visible signal that stateRef changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tick])

    const isActive = stateRef.current !== null
    // Read tick so bbox/transformation changes after enter()/cancel() render.
    void tick
    const localRect = localRectRef.current, transformation = transformationRef.current
    const sourceCount = stateRef.current?.length ?? 0, undoDepth = undoStackRef.current.length, redoDepth = redoStackRef.current.length
    // A new object only when what it holds changes: DesignToolOverlays is a
    // memo that takes it, and a new one per board render would render it too.
    return useMemo(() => ({
        isActive,
        floatingOverlaysByNodeId,
        localRect,
        transformation,
        setTransformation,
        enter,
        enterWithSources,
        cancel,
        commit,
        commitGesture,
        undoTransform,
        redoTransform,
        debugState: { isActive, sourceCount, undoDepth, redoDepth },
    }), [
        isActive, floatingOverlaysByNodeId, localRect, transformation, sourceCount, undoDepth, redoDepth,
        setTransformation, enter, enterWithSources, cancel, commit, commitGesture, undoTransform, redoTransform,
    ])
}
