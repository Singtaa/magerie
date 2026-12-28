// Procreate-style Color Drop. Drag the PaintToolbar swatch onto an image
// node, dwell to preview, slide horizontally to tune the threshold, release
// to fill the active layer. Releasing without a dwell acquires the target in
// `end()`. The swatch owns pointer capture and drives `api.begin / move /
// end / cancel`.
//
// Phase machine
//
//   idle
//     │
//     │ begin(color, x, y)
//     ▼
//   drag-noTarget ──move into image node──> drag-hovering (arm dwell timer)
//     ▲                                       │
//     │ move out of node                      │ cursor settles ≥ DWELL_MS within DWELL_RADIUS
//     │                                       ▼
//     │                                     drag-tuning (preview shown, threshold slider live)
//     │                                       │
//     ▼                                       ▼
//     end ─ no target ─ cancel ───────────────┤
//     end ─ target present ─ commit ──────────┘
//
// Dwell is the commit gate (Procreate's pause-in-place): dragging past a
// region fills nothing, and the bottleneck map is computed only on intent.
//
// The map is exact and computed off the main thread (#1392): about 20 ms at
// 1024, 0.1 s at 2048, 0.4 s at 4096. While it is on the worker the chip
// shows at once and the preview joins it when the map lands; a slide in the
// meantime keeps its threshold. A release before then commits when the map
// lands, unless the layer changed first (another layer active, a stroke, an
// undo) or anything was done, undone or redone: then the fill is dropped, so
// no late fill appears on a changed layer. A new drop drops it too.
//
// Threshold slide, in `drag-tuning`:
//   `threshold = clamp(slideAnchorThreshold + (cursor.x − anchorX) * SLIDE_SENSITIVITY, 0, 1)`
// Each change is one mask pass (`computeFillMask`) + one composite.
//
// Per target: layerSnapshot (the active layer at acquisition), bottleneckMap
// (per-pixel min threshold, 16-bit packed) and previewTexture (snapshot +
// color × mask, per slide). Released on target change, end, cancel, unmount;
// a map still on the worker is cancelled with them.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { computeContainTransform } from "../imageContainTransform"
import {
    startBottleneckMap,
    computeFillMask,
} from "../../nodes/_floodFillSeed"
import { composeColorDropFill } from "../colorDropFill"
import type { Selection } from "../../lasso"
import type { ColorDropApi, ColorDropColor, ColorDropDragState, ColorDropTarget, UseColorDropDragOptions, UseColorDropDragResult, UsePaintingResult } from "./types"

const SLIDE_SENSITIVITY = 1 / 400        // 1.0 threshold per 400 cursor px
const DEFAULT_THRESHOLD = 0.15
const FEATHER = 1 / 256
const DWELL_MS = 600
const DWELL_RADIUS = 8                   // px — cursor stays within this to count as settled

// One-shot warn when the gesture produces no fill because the native
// bottleneck compute is unavailable.
let warnedBottleneckUnavailable = false
function warnBottleneckUnavailableOnce(): void {
    if (warnedBottleneckUnavailable) return
    warnedBottleneckUnavailable = true
    console.warn(
        "[useColorDropDrag] gpu.computeBottleneckMapAsync is unavailable " +
        "or failed; Color Drop fills nothing.",
    )
}

/** -1 when unknown: then a change cannot be seen, and is not assumed. */
function layerRevision(textureId: string): number {
    return typeof magerie === "undefined" ? -1 : magerie.canvas?.contentRevisionForTexture?.(textureId) ?? -1
}

/** A fill released before its map landed (#1392). */
interface PendingFill {
    target: ColorDropTarget
    color: ColorDropColor
    /** Something was done, undone or redone since the release. */
    historyMoved: boolean
    unsubscribe: () => void
}

/** World → node-local with rotation applied. */
function worldToNodeLocal(node: GraphNode, wx: number, wy: number): { x: number; y: number } | null {
    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    let lx = wx - node.x
    let ly = wy - node.y
    const rot = node.rotation ?? 0
    if (rot !== 0) {
        const cx = nodeW / 2
        const cy = nodeH / 2
        const dx = lx - cx
        const dy = ly - cy
        const cos = Math.cos(-rot)
        const sin = Math.sin(-rot)
        lx = cx + dx * cos - dy * sin
        ly = cy + dx * sin + dy * cos
    }
    if (lx < 0 || ly < 0 || lx > nodeW || ly > nodeH) return null
    return { x: lx, y: ly }
}

export function useColorDropDrag(opts: UseColorDropDragOptions): UseColorDropDragResult {
    const { nodes, screenToWorld, getColorDropTarget, commitColorDropFill, getOrBuildLassoMask, lassoSelectionRef, history } = opts

    const [state, setState] = useState<ColorDropDragState | null>(null)
    const stateRef = useRef<ColorDropDragState | null>(null)
    stateRef.current = state

    const nodesRef = useRef(nodes)
    nodesRef.current = nodes
    const screenToWorldRef = useRef(screenToWorld)
    screenToWorldRef.current = screenToWorld
    const getTargetRef = useRef(getColorDropTarget)
    getTargetRef.current = getColorDropTarget
    const commitFillRef = useRef(commitColorDropFill)
    commitFillRef.current = commitColorDropFill
    const getOrBuildLassoMaskRef = useRef(getOrBuildLassoMask)
    getOrBuildLassoMaskRef.current = getOrBuildLassoMask
    const historyRef = useRef(history)
    historyRef.current = history

    const pendingFillRef = useRef<PendingFill | null>(null)
    const lastDropIdRef = useRef(0)
    // Set below; a landing map reaches the current closure through it.
    const landMapRef = useRef<(dropId: number, mapId: string | null) => void>(() => {})

    const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const dwellAnchorRef = useRef<{ x: number; y: number } | null>(null)

    // Last slid threshold per node, surviving target disposal so drifting off
    // the edge and back doesn't reset it. Per gesture.
    const thresholdByNodeRef = useRef<Map<string, number>>(new Map())

    const clearDwellTimer = useCallback(() => {
        if (dwellTimerRef.current !== null) {
            clearTimeout(dwellTimerRef.current)
            dwellTimerRef.current = null
        }
        dwellAnchorRef.current = null
    }, [])

    const releaseTex = useCallback((id: string | null | undefined) => {
        if (!id) return
        const gpu = magerie?.gpu
        if (gpu?.releaseTexture && gpu.hasTexture?.(id)) gpu.releaseTexture(id)
    }, [])

    const disposeTargetResources = useCallback((t: ColorDropTarget | null) => {
        if (!t) return
        t.cancelMap?.()
        releaseTex(t.previewTextureId)
        releaseTex(t.layerSnapshotId)
        releaseTex(t.bottleneckTextureId)
    }, [releaseTex])

    // The one implementation, colorDropFill.ts, shared with the headless MCP
    // fill so the two can't drift.
    const composePreview = useCallback((
        layerSnapshotId: string,
        color: ColorDropColor,
        maskId: string,
        w: number,
        h: number,
        alphaLock: boolean,
        lassoMaskId: string | null,
    ): string | null => {
        const gpu = magerie?.gpu
        if (!gpu) return null
        return composeColorDropFill(gpu, layerSnapshotId, color, maskId, w, h, alphaLock, lassoMaskId)
    }, [])

    /** Releases the prior preview. One mask pass on the precomputed
     *  bottleneck + one blend: cheap enough per slide. */
    const refreshPreview = useCallback((t: ColorDropTarget, color: ColorDropColor): ColorDropTarget => {
        const gpu = magerie?.gpu
        if (!gpu || !t.layerSnapshotId || !t.bottleneckTextureId) return t
        const maskId = computeFillMask(
            gpu, t.bottleneckTextureId,
            t.canvasW, t.canvasH,
            t.threshold, FEATHER,
        )
        if (!maskId) return t
        const newPreview = composePreview(t.layerSnapshotId, color, maskId, t.canvasW, t.canvasH, t.alphaLock, t.lassoMaskId)
        releaseTex(maskId)
        if (!newPreview) return t
        releaseTex(t.previewTextureId)
        return { ...t, previewTextureId: newPreview }
    }, [composePreview, releaseTex])

    /** Top-most z first. */
    const hitTestNode = useCallback((wx: number, wy: number): { node: GraphNode; local: { x: number; y: number } } | null => {
        for (let i = nodesRef.current.length - 1; i >= 0; i--) {
            const node = nodesRef.current[i]
            if (node.type !== "image" || node.instanceOf) continue
            const local = worldToNodeLocal(node, wx, wy)
            if (local) return { node, local }
        }
        return null
    }, [])

    /** Null when the map cannot start: there is no fallback, so the
     *  one-shot warn surfaces it. */
    const acquireTarget = useCallback((
        node: GraphNode,
        local: { x: number; y: number },
        cursorX: number,
        color: ColorDropColor,
        threshold: number,
    ): ColorDropTarget | null => {
        const gpu = magerie?.gpu
        if (!gpu) return null
        const tex = getTargetRef.current(node.id)
        if (!tex) return null

        const nodeW = node.width ?? NODE_WIDTH
        const nodeH = node.height ?? NODE_HEIGHT
        const tx = computeContainTransform(nodeW, nodeH, tex.canvasW, tex.canvasH)

        // Reject letterbox hits — the seed has to land on actual texture.
        if (local.x < tx.offsetX || local.x > tx.offsetX + tx.visibleWidth) return null
        if (local.y < tx.offsetY || local.y > tx.offsetY + tx.visibleHeight) return null
        const texPt = tx.toTexture(local.x, local.y)
        const seedTexX = Math.max(0, Math.min(tex.canvasW - 1, Math.round(texPt.x)))
        const seedTexY = Math.max(0, Math.min(tex.canvasH - 1, Math.round(texPt.y)))

        // blendTextures into a transparent base: a safe clone of a possibly
        // unresolved source.
        const transparent = gpu.createBlankTexture(tex.canvasW, tex.canvasH, 0, 0, 0, 0)
        if (!transparent) return null
        const snapshotId = gpu.blendTextures(transparent, tex.layerTextureId, 0, 1)
        gpu.releaseTexture(transparent)
        if (!snapshotId || !gpu.hasTexture(snapshotId)) return null

        // Resolved ONCE so every slide composites against the same selection.
        // null = a selection that misses this node: refuse rather than no-op.
        // "" = no selection: fill globally.
        const lassoResult = getOrBuildLassoMaskRef.current(node, lassoSelectionRef.current, tex.canvasW, tex.canvasH)
        if (lassoResult === null) {
            releaseTex(snapshotId)
            return null
        }
        const lassoMaskId = lassoResult === "" ? null : lassoResult

        // The one expensive step, off the main thread: it reads the layer as
        // it is now. Every frame after it lands is one mask shader that still
        // respects barriers (white enclosed by a black circle).
        const dropId = ++lastDropIdRef.current
        const layerRev = layerRevision(tex.layerTextureId)
        const cancelMap = startBottleneckMap(gpu, tex.layerTextureId, seedTexX, seedTexY,
            (mapId) => landMapRef.current(dropId, mapId))
        if (!cancelMap) {
            warnBottleneckUnavailableOnce()
            releaseTex(snapshotId)
            return null
        }

        return {
            nodeId: node.id,
            layerId: tex.layerId,
            canvasW: tex.canvasW,
            canvasH: tex.canvasH,
            rectX: node.x + tx.offsetX,
            rectY: node.y + tx.offsetY,
            rectW: tx.visibleWidth,
            rectH: tx.visibleHeight,
            seedTexX,
            seedTexY,
            threshold,
            slideAnchorX: cursorX,
            slideAnchorThreshold: threshold,
            previewTextureId: null, // once the map lands
            layerSnapshotId: snapshotId,
            bottleneckTextureId: null,
            cancelMap,
            dropId,
            layerTextureId: tex.layerTextureId,
            layerRevision: layerRev,
            alphaLock: tex.alphaLock,
            lassoMaskId,
        }
    }, [releaseTex, lassoSelectionRef])

    /** The target's layer is not the pixels its map was computed from: the
     *  node or its active layer changed, or the layer was painted or undone. */
    const layerChangedSince = useCallback((t: ColorDropTarget): boolean => {
        const now = getTargetRef.current(t.nodeId)
        if (!now || now.layerTextureId !== t.layerTextureId || now.layerId !== t.layerId) return true
        return t.layerRevision >= 0 && layerRevision(t.layerTextureId) !== t.layerRevision
    }, [])

    /** One undo step on the target's layer, at its threshold. Nothing when the
     *  node went, or its layer changed since the drop (the snapshot would
     *  undo that change). The caller still disposes the target. */
    const commitFill = useCallback((t: ColorDropTarget, color: ColorDropColor) => {
        const gpu = magerie?.gpu
        if (!gpu || !t.bottleneckTextureId || !t.layerSnapshotId) return
        if (!nodesRef.current.some(n => n.id === t.nodeId) || layerChangedSince(t)) return
        const maskId = computeFillMask(gpu, t.bottleneckTextureId, t.canvasW, t.canvasH, t.threshold, FEATHER)
        if (!maskId) return
        const final = composePreview(t.layerSnapshotId, color, maskId, t.canvasW, t.canvasH, t.alphaLock, t.lassoMaskId)
        releaseTex(maskId)
        if (!final) return
        commitFillRef.current(t.nodeId, final)
        releaseTex(final)
    }, [composePreview, layerChangedSince, releaseTex])

    const dropPendingFill = useCallback(() => {
        const p = pendingFillRef.current
        if (!p) return
        pendingFillRef.current = null
        p.unsubscribe()
        disposeTargetResources(p.target)
    }, [disposeTargetResources])

    // A map landed (main thread, a later frame): the live drag's preview, or a
    // released drop's fill.
    landMapRef.current = (dropId: number, mapId: string | null) => {
        const cur = stateRef.current
        const live = cur?.target
        if (cur && live && live.dropId === dropId) {
            const landed: ColorDropTarget = { ...live, bottleneckTextureId: mapId, cancelMap: null }
            if (!mapId || layerChangedSince(landed)) {
                if (!mapId) warnBottleneckUnavailableOnce()
                disposeTargetResources(landed)
                const next: ColorDropDragState = { ...cur, target: null, hoveredNodeId: null, phase: "drag-noTarget" }
                stateRef.current = next
                setState(next)
                return
            }
            const next: ColorDropDragState = { ...cur, target: refreshPreview(landed, cur.color) }
            stateRef.current = next
            setState(next)
            return
        }
        const p = pendingFillRef.current
        if (p && p.target.dropId === dropId) {
            pendingFillRef.current = null
            p.unsubscribe()
            const landed: ColorDropTarget = { ...p.target, bottleneckTextureId: mapId, cancelMap: null }
            if (!p.historyMoved) commitFill(landed, p.color)
            disposeTargetResources(landed)
            return
        }
        // A drop nobody holds: cancelled ones never land, so only defensive.
        releaseTex(mapId)
    }

    /** Dwell fired: the cursor is the drop point. Start the map and go
     *  straight to `drag-tuning`: the preview follows when the map lands. */
    const startFilling = useCallback(() => {
        const cur = stateRef.current
        if (!cur || !cur.hoveredNodeId || cur.phase !== "drag-hovering") return
        const wp = screenToWorldRef.current(cur.cursorX, cur.cursorY)
        const hit = hitTestNode(wp.x, wp.y)
        // Cursor must still be over the same node we were dwelling on.
        if (!hit || hit.node.id !== cur.hoveredNodeId) return
        const startingThreshold = thresholdByNodeRef.current.get(cur.hoveredNodeId) ?? DEFAULT_THRESHOLD
        const acquired = acquireTarget(hit.node, hit.local, cur.cursorX, cur.color, startingThreshold)
        if (!acquired) return

        const finalised = refreshPreview(acquired, cur.color)
        const next: ColorDropDragState = {
            ...cur,
            target: finalised,
            hoveredNodeId: null,
            phase: "drag-tuning",
        }
        stateRef.current = next
        setState(next)
    }, [acquireTarget, hitTestNode, refreshPreview])

    const armDwell = useCallback((containerX: number, containerY: number) => {
        clearDwellTimer()
        dwellAnchorRef.current = { x: containerX, y: containerY }
        dwellTimerRef.current = setTimeout(() => {
            dwellTimerRef.current = null
            startFilling()
        }, DWELL_MS)
    }, [clearDwellTimer, startFilling])

    useEffect(() => {
        return () => {
            clearDwellTimer()
            disposeTargetResources(stateRef.current?.target ?? null)
            dropPendingFill()
        }
    }, [clearDwellTimer, disposeTargetResources, dropPendingFill])

    const begin = useCallback((color: ColorDropColor, containerX: number, containerY: number) => {
        // Each gesture starts at DEFAULT_THRESHOLD. A new drop drops a fill
        // still waiting for its map.
        dropPendingFill()
        if (stateRef.current) {
            clearDwellTimer()
            disposeTargetResources(stateRef.current.target)
        }
        thresholdByNodeRef.current.clear()
        const next: ColorDropDragState = {
            color,
            cursorX: containerX,
            cursorY: containerY,
            hoveredNodeId: null,
            target: null,
            phase: "drag-noTarget",
        }
        stateRef.current = next
        setState(next)
    }, [clearDwellTimer, disposeTargetResources, dropPendingFill])

    const move = useCallback((containerX: number, containerY: number) => {
        const cur = stateRef.current
        if (!cur) return
        const wp = screenToWorldRef.current(containerX, containerY)
        const hit = hitTestNode(wp.x, wp.y)

        // Left the target node: drop resources and dwell. Falls through so
        // entering another node in the same move still registers.
        if (cur.target && (!hit || hit.node.id !== cur.target.nodeId)) {
            clearDwellTimer()
            disposeTargetResources(cur.target)
            const next: ColorDropDragState = {
                ...cur,
                cursorX: containerX,
                cursorY: containerY,
                hoveredNodeId: null,
                target: null,
                phase: "drag-noTarget",
            }
            stateRef.current = next
            setState(next)
            if (!hit) return
        }

        // Same for a pre-dwell hover.
        if (cur.hoveredNodeId && (!hit || hit.node.id !== cur.hoveredNodeId)) {
            clearDwellTimer()
            const next: ColorDropDragState = {
                ...stateRef.current!,
                cursorX: containerX,
                cursorY: containerY,
                hoveredNodeId: null,
                phase: "drag-noTarget",
            }
            stateRef.current = next
            setState(next)
            if (!hit) return
        }

        const latest = stateRef.current!

        // drag-tuning
        if (latest.target) {
            const t = latest.target
            const dx = containerX - t.slideAnchorX
            const newThreshold = Math.max(0, Math.min(1, t.slideAnchorThreshold + dx * SLIDE_SENSITIVITY))
            const thresholdChanged = Math.abs(newThreshold - t.threshold) > 1 / 512
            if (thresholdChanged) {
                // Cleared by the next begin().
                thresholdByNodeRef.current.set(t.nodeId, newThreshold)
            }
            let nextTarget: ColorDropTarget = { ...t, threshold: newThreshold }
            if (thresholdChanged) {
                nextTarget = refreshPreview(nextTarget, latest.color)
            }
            const next: ColorDropDragState = {
                ...latest,
                cursorX: containerX,
                cursorY: containerY,
                target: nextTarget,
            }
            stateRef.current = next
            setState(next)
            return
        }

        // drag-hovering
        if (hit && !latest.hoveredNodeId) {
            const next: ColorDropDragState = {
                ...latest,
                cursorX: containerX,
                cursorY: containerY,
                hoveredNodeId: hit.node.id,
                phase: "drag-hovering",
            }
            stateRef.current = next
            setState(next)
            armDwell(containerX, containerY)
            return
        }

        if (hit && latest.hoveredNodeId === hit.node.id) {
            // Drifted past the dwell radius: re-anchor so the seed lands where the
            // cursor settles.
            const anchor = dwellAnchorRef.current
            if (anchor) {
                const ddx = containerX - anchor.x
                const ddy = containerY - anchor.y
                if ((ddx * ddx + ddy * ddy) > DWELL_RADIUS * DWELL_RADIUS) {
                    armDwell(containerX, containerY)
                }
            }
            const next: ColorDropDragState = {
                ...latest,
                cursorX: containerX,
                cursorY: containerY,
            }
            stateRef.current = next
            setState(next)
            return
        }

        const next: ColorDropDragState = { ...latest, cursorX: containerX, cursorY: containerY }
        stateRef.current = next
        setState(next)
    }, [armDwell, clearDwellTimer, disposeTargetResources, hitTestNode, refreshPreview])

    const end = useCallback(() => {
        const cur = stateRef.current
        if (!cur) return
        clearDwellTimer()

        // Released before the dwell: acquire now (the same precompute).
        let target = cur.target
        if (!target && cur.hoveredNodeId && cur.phase === "drag-hovering") {
            const wp = screenToWorldRef.current(cur.cursorX, cur.cursorY)
            const hit = hitTestNode(wp.x, wp.y)
            if (hit && hit.node.id === cur.hoveredNodeId) {
                target = acquireTarget(hit.node, hit.local, cur.cursorX, cur.color, DEFAULT_THRESHOLD)
            }
        }

        // Node gone mid-gesture (delete, undo): skip, keeping the action log
        // clean. commitFill skips a changed layer too.
        if (target?.bottleneckTextureId) {
            commitFill(target, cur.color)
        } else if (target?.cancelMap) {
            const nodeId = target.nodeId
            if (!nodesRef.current.some(n => n.id === nodeId)) {
                disposeTargetResources(target)
                stateRef.current = null
                setState(null)
                return
            }
            // The map is still on the worker: the fill lands with it.
            const pending: PendingFill = { target, color: cur.color, historyMoved: false, unsubscribe: () => {} }
            pending.unsubscribe = historyRef.current.subscribe((event) => {
                if (event.type !== "evicted" && event.type !== "stateChanged") pending.historyMoved = true
            })
            pendingFillRef.current = pending
            target = null
        }

        disposeTargetResources(target)
        stateRef.current = null
        setState(null)
    }, [acquireTarget, clearDwellTimer, commitFill, disposeTargetResources, hitTestNode])

    const cancel = useCallback(() => {
        const cur = stateRef.current
        if (!cur) return
        clearDwellTimer()
        disposeTargetResources(cur.target)
        stateRef.current = null
        setState(null)
    }, [clearDwellTimer, disposeTargetResources])

    const isActive = useCallback(() => stateRef.current !== null, [])

    // Stable identity, or NodeGraph's adapter effect rewrites
    // colorDropApiRef on every render (every move while tuning).
    const api = useMemo<ColorDropApi>(
        () => ({ begin, move, end, cancel, isActive }),
        [begin, move, end, cancel, isActive],
    )
    return { state, api }
}
