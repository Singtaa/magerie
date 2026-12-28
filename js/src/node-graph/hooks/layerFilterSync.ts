// The native canvas shows what the person sees. A layer filter runs in the
// pipeline, whose output the Image node displays, while the native canvas
// composites its own layers, raw outside a stroke; the timelapse records the
// native composite, so it replayed raw pixels with filtered islands. So every
// filtered layer's pipeline output (`filteredTextureId:<layer>`) is pushed to
// its native layer (`canvas.setLayerFilterTexture`, retained) whenever a
// session syncs its layers and whenever the pipeline delivers.
//
// A push from a different filter graph than the last
// (`filterCacheMeta:<layer>`.graph, compared by VALUE: instance state is
// JSON, every read a fresh object) or one clearing the filter is a filter
// change, one coalesced layer op. Any other push is the filter catching up
// with pixels, which lands the timelapse captures the canvas held for it. A
// layer's first push is neither: it is the starting state.
//
// A save or close can come before the pipeline delivers, so the sync also
// flushes: before the recording is written, each visible filtered layer the
// canvas reports behind (`layerFilterBehind`) runs its filter now
// (`runFilterGraph`, as the live stroke preview) and pushes a catch-up.

import { useEffect, useRef, type RefObject } from "react"
import type { Layer } from "../../nodes"
import type { PlaybackStore } from "../../pipeline"
import type { GraphNode } from "../types"

interface SessionLike {
    canvasId: string
    layerTextureId?(nativeLayerId: string): string | undefined
    setFlushCatchUp?(fn: (() => void) | null): void
}

/** The synchronous filter runner (PlaybackStore.runFilterGraph). */
interface FilterRunner {
    runFilterGraph(childGraphId: string, inputTextureId: string, width: number, height: number): string | undefined
}

interface Pushed {
    tex: string
    // The filter graph that produced `tex`, serialized.
    graph: string
}

// What each session's native layers were last given, by native layer id.
const pushedBySession = new WeakMap<SessionLike, Map<string, Pushed>>()

/** Push a node's filtered-layer textures to its native canvas. */
export function syncLayerFilterTextures(
    nodeId: string,
    entry: { session: SessionLike; layerMap: Map<string, string> },
    layers: ReadonlyArray<Layer>,
    getState: (<T = unknown>(nodeId: string, key: string) => T | undefined) | null | undefined,
    runner?: FilterRunner | null,
): void {
    if (!getState) return
    const canvas = magerie.canvas?.get(entry.session.canvasId)
    if (!canvas?.setLayerFilterTexture) return
    let pushed = pushedBySession.get(entry.session)
    if (!pushed) {
        pushed = new Map()
        pushedBySession.set(entry.session, pushed)
    }
    if (runner) {
        const filtered = layers.filter(l => l.filterNodeId)
        entry.session.setFlushCatchUp?.(filtered.length === 0 ? null
            : () => catchUpBehindFilters(nodeId, entry, filtered, getState, runner))
    }
    for (const layer of layers) {
        const nid = entry.layerMap.get(layer.id)
        if (!nid) continue
        const cached = layer.filterNodeId ? getState<string>(nodeId, `filteredTextureId:${layer.id}`) : undefined
        // The pipeline dropped its copy (an eviction) but still names it:
        // no news. The canvas holds its own ref and keeps showing it.
        if (cached && !magerie.gpu?.hasTexture(cached)) continue
        const tex = cached ?? ""
        const graph = tex
            ? getState<{ graph?: string }>(nodeId, `filterCacheMeta:${layer.id}`)?.graph ?? "null"
            : ""
        const prev = pushed.get(nid)
        if (!prev) {
            pushed.set(nid, { tex, graph })
            if (tex) canvas.setLayerFilterTexture(nid, tex, false)
            continue
        }
        if (prev.tex === tex && prev.graph === graph) continue
        pushed.set(nid, { tex, graph })
        canvas.setLayerFilterTexture(nid, tex, prev.graph !== graph)
    }
}

/** Run the filter now for each visible filtered layer whose output is behind
 *  its pixels, and push the result as a catch-up (see the header). */
function catchUpBehindFilters(
    nodeId: string,
    entry: { session: SessionLike; layerMap: Map<string, string> },
    filtered: ReadonlyArray<Layer>,
    getState: <T = unknown>(nodeId: string, key: string) => T | undefined,
    runner: FilterRunner,
): void {
    const canvas = magerie.canvas?.get(entry.session.canvasId)
    if (!canvas?.layerFilterBehind) return
    for (const layer of filtered) {
        const nid = entry.layerMap.get(layer.id)
        if (!nid || layer.visible === false || !canvas.layerFilterBehind(nid)) continue
        const childGraphId = getState<string>(nodeId, `filterGraphId:${layer.id}`)
        const raw = entry.session.layerTextureId?.(nid)
        if (!childGraphId || !raw) continue
        const out = runner.runFilterGraph(childGraphId, raw, canvas.width ?? 0, canvas.height ?? 0)
        if (!out) continue
        canvas.setLayerFilterTexture(nid, out, false)   // the canvas retains it
        magerie.gpu?.releaseTexture(out)
        const prev = pushedBySession.get(entry.session)?.get(nid)
        if (prev) prev.tex = out
    }
}

/** Forget a session's pushes: its next sync is a fresh start. */
export function resetLayerFilterSync(session: SessionLike): void {
    pushedBySession.delete(session)
}

/** Re-sync every painted Image node's filtered layers whenever the pipeline
 *  delivers. Playback skips it (the store notifies only when stopped): an
 *  animated filter's per-tick output is not an edit, and the stop's notify
 *  pushes where playback left it. */
export function useLayerFilterSync(args: {
    playbackStore?: PlaybackStore
    nativeSessionsRef: RefObject<Map<string, { session: SessionLike; layerMap: Map<string, string> }>>
    latestNodesRef: RefObject<GraphNode[]>
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
}): void {
    const getStateRef = useRef(args.getNodeInstanceState)
    getStateRef.current = args.getNodeInstanceState
    const { playbackStore, nativeSessionsRef, latestNodesRef } = args
    useEffect(() => {
        if (!playbackStore) return
        return playbackStore.subscribe(() => {
            const sessions = nativeSessionsRef.current
            if (!sessions) return
            for (const [nodeId, entry] of sessions) {
                const node = latestNodesRef.current?.find(n => n.id === nodeId)
                const layers = node?.type === "image" ? (node.params as { layers?: Layer[] }).layers : undefined
                if (layers?.some(l => l.filterNodeId) || pushedBySession.has(entry.session)) {
                    syncLayerFilterTextures(nodeId, entry, layers ?? [], getStateRef.current, playbackStore)
                }
            }
        })
    }, [playbackStore, nativeSessionsRef, latestNodesRef])
}
