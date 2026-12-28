// An Image node is "upstream-driven" when an `in-image` wire feeds it and
// it isn't locked — in that mode the executor passes the upstream composite
// through (definition.ts), painting is disabled, and the History scrubber
// is hidden. When unlocked-and-unwired (or locked), it's "paint-driven".
//
// A disconnect-bake bumps `params.historyEpoch`: the scrubber reads a fresh
// `node:<id>:<epoch>` timeline while pre-bake strokes stay undoable.

import type { ActionLog, Scope } from "../actions"
import type { Graph } from "./types"

type ConnectionLike = { toNodeId: string; toPortId: string }
type ImageNodeLike = { id: string; type?: string; params?: Record<string, unknown>; instanceOf?: string }

/**
 * Whether the pipeline texture, not the native canvas composite (the per-layer
 * paint stack), drives the display. Wrong, the user sees a checker pattern
 * instead of their upstream noise. Pipeline wins when the two diverge:
 *   • `hasLayerFilter`: the composite has the raw paint, not the filtered result.
 *   • `hasUpstreamInput`: the executor bypasses layers and passes the upstream
 *     through; the composite still shows the bypassed stack.
 *   • `isInstance`: the same, through the invisible phantom upstream.
 * `params.locked` makes the executor ignore upstream, so it does here too.
 */
export function shouldUsePipelineOutput(options: {
    locked: boolean
    hasLayerFilter: boolean
    hasUpstreamInput: boolean
    isInstance: boolean
}): boolean {
    if (options.locked) return false
    return options.hasLayerFilter || options.hasUpstreamInput || options.isInstance
}

/** shouldUsePipelineOutput for a node, from its params. */
export function imageUsesPipelineOutput(node: ImageNodeLike, hasUpstreamInput: boolean): boolean {
    const params = node.params as { layers?: Array<{ filterNodeId?: string }>; locked?: boolean } | undefined
    return shouldUsePipelineOutput({
        locked: params?.locked === true,
        hasLayerFilter: params?.layers?.some(l => !!l.filterNodeId) ?? false,
        hasUpstreamInput,
        isInstance: !!node.instanceOf,
    })
}

/** The texture an Image node draws: what the user sees, and so what
 *  Alt-to-pick reads. A History scrub preview wins over both sources. */
export function imageDisplayTexture(sources: {
    historyPreview?: string
    usePipelineOutput: boolean
    pipelineTexture?: string
    nativeComposite?: string
}): string | undefined {
    if (sources.historyPreview) return sources.historyPreview
    if (sources.usePipelineOutput && sources.pipelineTexture) return sources.pipelineTexture
    return sources.nativeComposite ?? sources.pipelineTexture
}

/** Bare or node-prefixed. The one copy: re-derived ones drifted. */
export function isInImagePortId(portId: string): boolean {
    return portId === "in-image" || portId.endsWith("-in-image")
}

/** The executor's `!locked` + `getInput("in-image")` branch, graph side:
 *  painting, the scrubber and the connect-time reset share it. */
export function isImageUpstreamDriven(
    node: ImageNodeLike,
    connections: ReadonlyArray<ConnectionLike>,
): boolean {
    if (node.type !== "image") return false
    if (node.params?.locked) return false
    return connections.some(c => c.toNodeId === node.id && isInImagePortId(c.toPortId))
}

/** Epoch 0: `node:<id>`; epoch N: `node:<id>:<N>`. */
export function imagePaintScope(node: ImageNodeLike): Scope {
    const epoch = (node.params?.historyEpoch as number | undefined) ?? 0
    return epoch > 0 ? `node:${node.id}:${epoch}` : `node:${node.id}`
}

/** Every epoch's scope too, so none linger orphaned after delete. The `:`
 *  keeps `node:src` from matching `node:src2`. */
export function dropNodeScopeFamily(actionLog: ActionLog, nodeId: string): void {
    const bare = `node:${nodeId}` as Scope
    const epochPrefix = `node:${nodeId}:`
    const scopes = new Set<Scope>([bare])
    for (const a of actionLog.getActions()) {
        if (a.scope.startsWith(epochPrefix)) scopes.add(a.scope)
    }
    for (const s of scopes) actionLog.dropScope(s)
}

/** For a disconnect-bake. No-op when LOCKED (it ignores the wire). The bump
 *  rides the caller's graph snapshot, so undo reverts it. */
export function bumpImageHistoryEpoch(graph: Graph, nodeId: string): Graph {
    const node = graph.nodes.find(n => n.id === nodeId)
    if (node?.type !== "image" || (node.params as { locked?: boolean })?.locked) return graph
    const cur = (node.params as { historyEpoch?: number })?.historyEpoch ?? 0
    return {
        ...graph,
        nodes: graph.nodes.map(n =>
            n.id === nodeId ? { ...n, params: { ...n.params, historyEpoch: cur + 1 } } : n,
        ),
    }
}
