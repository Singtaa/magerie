// Copy into Board on a Video Proxy, making the real Video node that
// contains the full video data: the proxy's file is copied into the
// document by a worker, the same copy a paste makes, and the node is
// swapped for a Video node in place, in one undo step. The Video node keeps
// the proxy's id (so its wires hold: both output on `out-video`), its
// place, size and name, its guid and its probe.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { Graph, GraphNode, Connection, Annotations } from "../../graph-model"
import type { NodeGraphAction } from "../types"
import { embedFileAsync, isAssetTooLarge, assetTooLargeMessage } from "../../document"
import type { DocumentHandle } from "../../document"
import { fileStem } from "../fileStem"
import { createGraphNode } from "../nodeFactory"

/** The keys a Video node takes from the proxy it replaces. */
const KEPT_PARAMS = ["sourceGuid", "duration", "fps", "width", "height", "rotation", "hasAudio", "codec", "proxyKey", "proxyEnabled", "proxyHeight"] as const

/** The Video node that replaces `proxy`, holding `assetRef`. */
function videoFromProxy(proxy: GraphNode, assetRef: string): GraphNode {
    const from = proxy.params as Record<string, unknown>
    const params: Record<string, unknown> = { ...createGraphNode({ type: "video", x: 0, y: 0 }).params, assetRef }
    for (const key of KEPT_PARAMS) if (from[key] !== undefined) params[key] = from[key]
    return { ...proxy, type: "video", params }
}

/** Why the proxy's file cannot be copied in, or null when it can. */
function proxyCopyBlocker(proxy: GraphNode): string | null {
    const path = (proxy.params as { sourcePath?: string }).sourcePath ?? ""
    const st = path ? magerie.fs.stat(path) : null
    if (!st || !st.ok) return "The video's file is missing"
    return isAssetTooLarge(st.value.size) ? assetTooLargeMessage(st.value.size) : null
}

interface UseCopyVideoIntoBoardOptions {
    handle: DocumentHandle | null
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    setNodes: (nodes: GraphNode[]) => void
    getAnnotations: () => Annotations
    emitAction: (action: NodeGraphAction) => void
    /** True while the graph takes no edits (a replay, an agent's turn). */
    isBlocked: () => boolean
}

/** The menu's two calls: whether a node offers Copy into Board and can do it
 *  now, and the copy itself. */
export function useCopyVideoIntoBoard(options: UseCopyVideoIntoBoardOptions): {
    canCopy: (node: GraphNode) => boolean
    copy: (nodeId: string) => void
} {
    const optionsRef = useRef(options)
    optionsRef.current = options

    const canCopy = useCallback((node: GraphNode) => (
        node.type === "videoProxy" && !node.instanceOf && proxyCopyBlocker(node) === null
    ), [])

    const copy = useCallback((nodeId: string) => {
        const o = optionsRef.current
        const proxy = o.latestNodesRef.current.find(n => n.id === nodeId)
        if (!proxy || proxy.type !== "videoProxy" || o.isBlocked()) return
        const path = (proxy.params as { sourcePath?: string }).sourcePath ?? ""
        const title = `Copying ${proxy.label || fileStem(path) || "video"} into the board`
        const blocker = proxyCopyBlocker(proxy)
        if (blocker) {
            if (magerie.progress) magerie.progress.fail(magerie.progress.start(title, 100), blocker)
            return
        }
        // The copy-in reports no progress: a moving bar, no count.
        const progressId = magerie.progress ? magerie.progress.start(title) : 0
        void embedFileAsync(o.handle, path).then((assetRef) => {
            const now = optionsRef.current
            if (!assetRef) {
                if (progressId) magerie.progress.fail(progressId, "Could not copy the video into the document")
                return
            }
            if (progressId) magerie.progress.done(progressId)
            // The node as it is now: moved, resized or renamed meanwhile, it
            // keeps that; gone or relinked, nothing is swapped.
            const current = now.latestNodesRef.current.find(n => n.id === nodeId)
            if (!current || current.type !== "videoProxy" || (current.params as { sourcePath?: string }).sourcePath !== path) return
            const nodes = now.latestNodesRef.current.map(n => n.id === nodeId ? videoFromProxy(n, assetRef) : n)
            const graph: Graph = { nodes, connections: now.latestConnectionsRef.current, annotations: now.getAnnotations() }
            now.latestNodesRef.current = nodes
            now.setNodes(nodes)
            now.emitAction({ type: "setGraph", graph, label: "Copy into Board" })
        })
    }, [])

    return { canCopy, copy }
}
