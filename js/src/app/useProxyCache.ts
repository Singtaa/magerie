// The app's half of the video proxy cache (#1086, js/src/video/proxyCache.ts).
//
// A proxy that lands under a key a node already holds (a rebuild after the
// cache evicted it, another node's Optimize of the same footage) changes no
// params, so the node's cached output would keep playing the original: its
// output is invalidated here, at its level. The cache is trimmed to its cap
// after each new proxy and when a document opens (not before: a trim before
// the document is read could evict what it is about to play), keeping every
// key the open document names.
//
// A document from before the cache carries its proxies inside it (proxyRef).
// On open, each one whose source is here moves to the cache, keyed from the
// source, and the node keeps the key; the write is quiet (no history entry,
// no dirty mark), so the file sheds the bytes at its next save. Where proxies
// are made another way by now (Windows, #1536) the node then builds a new one,
// and the moved one plays only if the source goes. With the
// source gone the embedded proxy stays: it is the only playable copy.

import { useEffect, useRef } from "react"
import { forEachLevel } from "../graph-model"
import type { Graph } from "../graph-model"
import { onProxyReady, proxyKeysOf, trimProxyCache, embeddedMediaKey } from "../video"
import { clipboardHeldMediaKeys } from "../node-graph"
import { ensureProxyExtracted } from "../nodes"
import type { VideoProxyParams } from "../video"

interface ProxyCacheEngine {
    invalidateNodeOutput(nodeId: string): void
    invalidateInteriorNode?(path: readonly string[], nodeId: string): void
}

/** Every Video Proxy's and Video's params in `graph`, at every level, with
 *  its path (both hold an Optimize proxy key). */
function forEachVideoProxy(graph: Graph, visit: (params: Partial<VideoProxyParams>, nodeId: string, path: readonly string[]) => void): void {
    forEachLevel(graph, (level, path) => {
        for (const node of level.nodes) {
            if (node.type === "videoProxy" || node.type === "video") visit((node.params ?? {}) as Partial<VideoProxyParams>, node.id, path)
        }
    })
}

/** The cache keys the whole document names: its proxies, and the videos it
 *  holds (a Video node's bytes, keyed by their hash). */
function documentProxyKeys(graph: Graph, locateAsset: (ref: string) => { hash: string } | null): string[] {
    const params: Array<Partial<VideoProxyParams>> = []
    const held: string[] = []
    forEachLevel(graph, (level) => {
        for (const node of level.nodes) {
            if (node.type !== "videoProxy" && node.type !== "video") continue
            const p = (node.params ?? {}) as Partial<VideoProxyParams> & { assetRef?: string }
            params.push(p)
            const at = node.type === "video" && p.assetRef ? locateAsset(p.assetRef) : null
            if (at?.hash) held.push(embeddedMediaKey(at.hash))
        }
    })
    return [...proxyKeysOf(params), ...held]
}

export interface ProxyParamWrite {
    paramKey: "proxyKey" | "proxyRef"
    value: string
}

/** Move each board Video Proxy's embedded proxy into the cache when its source
 *  is here; `write` gets the node's new proxyKey and cleared proxyRef. */
export function adoptEmbeddedProxies(
    nodes: ReadonlyArray<{ id: string; type: string; params?: unknown }>,
    readAsset: (ref: string) => ArrayBuffer | null,
    write: (nodeId: string, entries: ProxyParamWrite[]) => void,
): void {
    const video = typeof magerie !== "undefined" ? magerie.video : undefined
    if (!video?.proxyKey || !video.adoptProxy || !magerie.fs) return
    for (const node of nodes) {
        if (node.type !== "videoProxy") continue
        const p = (node.params ?? {}) as Partial<VideoProxyParams>
        const ref = typeof p.proxyRef === "string" ? p.proxyRef : ""
        const source = typeof p.sourcePath === "string" ? p.sourcePath : ""
        if (!ref || !source || !magerie.fs.exists(source)) continue
        const extracted = ensureProxyExtracted(readAsset, ref)
        if (!extracted) continue
        video.proxyKey(source, p.proxyHeight ?? 540, (key) => {
            if (!key) return
            video.adoptProxy(key, extracted, (cached) => {
                if (!cached) return
                write(node.id, [{ paramKey: "proxyKey", value: key }, { paramKey: "proxyRef", value: "" }])
            })
        })
    }
}

const noAssets = (): null => null

export function useProxyCache(deps: {
    pipelineEngine: ProxyCacheEngine | null | undefined
    /** The level on screen: what the engine runs. */
    graphRef: { current: Graph }
    /** The whole document, for the keys to keep. */
    getDocumentGraph: () => Graph
    /** Moves when another document is opened. */
    documentKey: number
    /** The open document's assets (an embedded proxy's bytes). */
    readAsset: (ref: string) => ArrayBuffer | null
    /** Where the document holds an asset (a Video node's hash, kept in a trim). */
    locateAsset?: (ref: string) => { hash: string } | null
    /** A quiet param write on the board: no history entry, no dirty mark. */
    writeQuiet: (nodeId: string, entries: ProxyParamWrite[]) => void
}): void {
    const { pipelineEngine, graphRef, getDocumentGraph, documentKey } = deps
    const ioRef = useRef(deps)
    ioRef.current = deps
    const engineRef = useRef(pipelineEngine)
    engineRef.current = pipelineEngine

    useEffect(() => onProxyReady((key) => {
        const engine = engineRef.current
        if (engine) {
            forEachVideoProxy(graphRef.current, (p, nodeId, path) => {
                if (p.proxyKey !== key) return
                if (path.length === 0) engine.invalidateNodeOutput(nodeId)
                else engine.invalidateInteriorNode?.(path, nodeId)
            })
        }
        trimProxyCache([...documentProxyKeys(getDocumentGraph(), ioRef.current.locateAsset ?? noAssets), ...clipboardHeldMediaKeys()])
    }), [graphRef, getDocumentGraph])

    // Not at mount: the board there is the blank one a restore replaces.
    const firstKeyRef = useRef(documentKey)
    useEffect(() => {
        if (documentKey === firstKeyRef.current) return
        trimProxyCache([...documentProxyKeys(getDocumentGraph(), ioRef.current.locateAsset ?? noAssets), ...clipboardHeldMediaKeys()])
        // Only while the node still holds the ref it was asked about.
        adoptEmbeddedProxies(graphRef.current.nodes, ioRef.current.readAsset, (nodeId, entries) => {
            const node = graphRef.current.nodes.find(n => n.id === nodeId)
            const now = (node?.params ?? {}) as Partial<VideoProxyParams>
            if (!now.proxyRef) return
            ioRef.current.writeQuiet(nodeId, entries)
        })
    }, [documentKey, getDocumentGraph, graphRef])
}
