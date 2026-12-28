// The pipeline DEFERS an actively painted node (`Pipeline.cpp`
// `_activePaintSessions`), so a layer filter would turn off for the stroke and
// snap back ~200 ms after lift. This keeps it on.
//
// Per frame, the painted layer's filter subgraph runs on its live (layer ⊕
// stroke) texture via `runFilterGraph`, and the result becomes that layer's
// DISPLAY OVERRIDE (`canvas.setLayerDisplayTexture`). The native compositor
// blends overrides in place, so the composite id stays STABLE (no per-frame
// JS composite, no id churn). Other filtered layers get their cached
// `filteredTextureId` as an override. The composite id is pushed to the
// display Image because ImageNode's own bindings bail while a filtered layer
// is painted, leaving this as the sole display driver.
//
// `runFilterGraph` outputs are released ONE FRAME LATE (after the next frame
// replaces the override). Overrides clear on stroke end after a delay, once
// ImageNode has rebound to the committed output (no unfiltered flash); a
// stroke-generation guard keeps that clear off a newer stroke's override.

import { findPlaybackImage } from "./paintCompositing"
import type { PlaybackStore } from "../../pipeline"
import type { GraphNode } from "../types"
import type { Layer } from "../../nodes"

interface SessionLike {
    canvasId: string
    layerTextureId(nativeLayerId: string): string | undefined
}
interface SessionEntryLike {
    session: SessionLike
    layerMap: Map<string, string>
}

/** So `flushNode` clears exactly what a stroke set. */
interface OverrideRecord {
    canvasId: string
    nativeLayerIds: string[]
}

export interface LiveFilterContext {
    activePaintingNodeIds: Set<string>
    nodes: GraphNode[]
    sessions: Map<string, SessionEntryLike>
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    playbackStore?: PlaybackStore
    /** Per node, released one frame late. */
    ownedTextures: Map<string, string[]>
    /** ms, for throttling. */
    lastRunMs: Map<string, number>
    /** What a node's stroke overrode, so `flushNode` clears exactly that. */
    overrides: Map<string, OverrideRecord>
    /** Bumped at a stroke's first refresh; the delayed clear fires only
     *  when unchanged. */
    strokeGen: Map<string, number>
    getActiveLayer: (node: GraphNode) => { layerId: string; layers: Layer[] } | null
}

/** Scaled by canvas area so large canvases don't peg the main thread; small
 *  ones run effectively per pointer-move. */
function refreshIntervalMs(pixels: number): number {
    if (pixels > 4_000_000) return 33   // > ~2048² → 30fps
    if (pixels > 1_500_000) return 16   // > ~1224² → 60fps
    return 8                            // small → ~per move
}

/** No-op when `runFilterGraph` is unwired or there's no native canvas. */
export function refreshLiveFilters(ctx: LiveFilterContext): void {
    const gpu = magerie.gpu
    if (!gpu) return
    const store = ctx.playbackStore
    if (!store) return
    const getState = ctx.getNodeInstanceState
    if (!getState) return

    for (const rawNodeId of ctx.activePaintingNodeIds) {
        const node = ctx.nodes.find(n => n.id === rawNodeId)
        if (!node || node.type !== "image") continue
        const layerInfo = ctx.getActiveLayer(node)
        const layers = layerInfo?.layers
        if (!layers || layers.length === 0) continue
        // Without a filtered layer the native composite is already right.
        if (!layers.some(l => l.filterNodeId)) continue
        const entry = ctx.sessions.get(rawNodeId)
        if (!entry) continue
        const canvas = magerie.canvas?.get(entry.session.canvasId)
        if (!canvas) continue
        const w = canvas.width ?? 0
        const h = canvas.height ?? 0
        if (!w || !h) continue
        // lastRunMs holds the END of the previous run, so a slow refresh
        // delays the next.
        if (Date.now() - (ctx.lastRunMs.get(rawNodeId) ?? 0) < refreshIntervalMs(w * h)) continue
        const activeLayerId = layerInfo?.layerId

        // A stroke's first refresh: a previous stroke's pending clear stands
        // down.
        if (!ctx.ownedTextures.has(rawNodeId)) {
            ctx.strokeGen.set(rawNodeId, (ctx.strokeGen.get(rawNodeId) ?? 0) + 1)
        }

        const owned: string[] = []
        const overriddenNativeIds: string[] = []

        for (const layer of layers) {
            if (!layer.filterNodeId) continue
            const nativeLayerId = entry.layerMap.get(layer.id)
            if (!nativeLayerId) continue
            let overrideTex: string | undefined
            if (layer.id === activeLayerId) {
                const childGraphId = getState<string>(rawNodeId, `filterGraphId:${layer.id}`)
                const rawLive = entry.session.layerTextureId(nativeLayerId)
                if (childGraphId && rawLive && gpu.hasTexture(rawLive)) {
                    const filtered = store.runFilterGraph(childGraphId, rawLive, w, h)
                    if (filtered) { owned.push(filtered); overrideTex = filtered }
                }
            } else {
                // Unchanged mid-stroke: the pipeline's cached output (pipeline-
                // owned, not in `owned`).
                const cached = getState<string>(rawNodeId, `filteredTextureId:${layer.id}`)
                if (cached && gpu.hasTexture(cached)) overrideTex = cached
            }
            if (overrideTex) {
                canvas.setLayerDisplayTexture(nativeLayerId, overrideTex)
                overriddenNativeIds.push(nativeLayerId)
            }
        }

        // setLayerDisplayTexture already refreshed the composite in place.
        const composite = canvas.compositeTextureId()
        const el = findPlaybackImage(rawNodeId)
        if (el && composite) el.setTextureId(composite)

        const prev = ctx.ownedTextures.get(rawNodeId)
        if (prev) for (const id of prev) gpu.releaseTexture(id)
        ctx.ownedTextures.set(rawNodeId, owned)
        ctx.overrides.set(rawNodeId, { canvasId: entry.session.canvasId, nativeLayerIds: overriddenNativeIds })
        ctx.lastRunMs.set(rawNodeId, Date.now()) // end-stamp → backpressure
    }
}

/** A flush's release, waiting on its timer. */
export interface PendingLiveFilterRelease {
    /** Clear the timer and run the release now (once). */
    runNow(): void
    done(): boolean
}

/** After `delayMs`, so the display and GPU are done with the last frame and
 *  ImageNode has rebound to the committed output. Returns the waiting
 *  release (null: nothing to release). */
export function flushLiveFilterTextures(
    ownedTextures: Map<string, string[]>,
    lastRunMs: Map<string, number>,
    overrides: Map<string, OverrideRecord>,
    strokeGen: Map<string, number>,
    rawNodeId: string,
    delayMs: number,
): PendingLiveFilterRelease | null {
    lastRunMs.delete(rawNodeId)
    const owned = ownedTextures.get(rawNodeId)
    ownedTextures.delete(rawNodeId)
    const ov = overrides.get(rawNodeId)
    overrides.delete(rawNodeId)
    const gen = strokeGen.get(rawNodeId) ?? 0
    const hasWork = (owned && owned.length > 0) || (ov && ov.nativeLayerIds.length > 0)
    if (!hasWork) return null
    let released = false
    const release = (): void => {
        if (released) return
        released = true
        // Only if no newer stroke re-armed the node. Clear before freeing: the
        // layer reference must drop first.
        if (ov && strokeGen.get(rawNodeId) === gen) {
            const canvas = magerie.canvas?.get(ov.canvasId)
            if (canvas) for (const lid of ov.nativeLayerIds) canvas.setLayerDisplayTexture(lid, "")
        }
        const gpu = magerie.gpu
        if (gpu && owned) for (const id of owned) gpu.releaseTexture(id)
    }
    const timer = setTimeout(release, delayMs)
    return {
        runNow: () => { clearTimeout(timer); release() },
        done: () => released,
    }
}

/** `base()` supplies the per-refresh context. */
export interface LiveFilterController {
    refresh(): void
    flushNode(rawNodeId: string, delayMs: number): void
    /** The board is going: every flush still waiting releases now, so no
     *  timer outlives it (#897). */
    dispose(): void
}

export function createLiveFilterController(
    base: () => Omit<LiveFilterContext, 'ownedTextures' | 'lastRunMs' | 'overrides' | 'strokeGen'>,
): LiveFilterController {
    const ownedTextures = new Map<string, string[]>()
    const lastRunMs = new Map<string, number>()
    const overrides = new Map<string, OverrideRecord>()
    const strokeGen = new Map<string, number>()
    const waiting = new Set<PendingLiveFilterRelease>()
    return {
        refresh: () => refreshLiveFilters({ ...base(), ownedTextures, lastRunMs, overrides, strokeGen }),
        flushNode: (rawNodeId, delayMs) => {
            for (const p of waiting) if (p.done()) waiting.delete(p)
            const pending = flushLiveFilterTextures(ownedTextures, lastRunMs, overrides, strokeGen, rawNodeId, delayMs)
            if (pending) waiting.add(pending)
        },
        dispose: () => {
            for (const p of waiting) p.runNow()
            waiting.clear()
        },
    }
}
