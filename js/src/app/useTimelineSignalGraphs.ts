// Clip signal subgraphs (docs/signal-design.md): two things the timeline
// EXECUTOR cannot do itself.

import { useEffect } from "react"
import { getChildGraphId } from "../node-graph"
import { signalGraphInterface } from "../video"
import { forEachLevel } from "../graph-model"
import { computeFilterChainHash } from "../video"
import { subscribeAudioEnvelopes } from "../video"
import type { ResolvedSignalGraphs } from "../video"
import { signingPortId } from "../nodes"

interface NodeShape {
    id: string
    type: string
    params?: unknown
    subgraph?: unknown
}

function clipGraphRefs(node: NodeShape): string[] {
    const tracks = (node.params as { tracks?: Array<{ clips?: Array<{ signalGraph?: { ref: string } }> }> } | undefined)?.tracks
    const refs = new Set<string>()
    for (const t of tracks ?? []) {
        for (const c of t.clips ?? []) if (c.signalGraph?.ref) refs.add(c.signalGraph.ref)
    }
    return [...refs]
}

/**
 * Each clip's `signalGraph.ref` to its child GraphCore id and signal
 * interface. The child-graph registry is unreachable from a node definition,
 * so useGraphPipelineSync pushes this onto the timeline's instance state. A
 * ref that does not resolve is ABSENT: the clip contributes no channel, not a
 * zero one.
 */
export function resolveSignalGraphs(
    timeline: NodeShape,
    nodeById: (id: string) => NodeShape | undefined,
    childGraphId: (subgraphNodeId: string) => string | undefined,
): ResolvedSignalGraphs {
    const out: ResolvedSignalGraphs = {}
    for (const ref of clipGraphRefs(timeline)) {
        const node = nodeById(ref)
        if (!node || node.type !== "subgraph") continue
        const iface = signalGraphInterface(node)
        if (!iface || !iface.name) continue
        const cgid = childGraphId(ref)
        if (!cgid) continue     // not mirrored yet
        // The interior's CONTENT, not just its id - see ResolvedSignalGraph.token.
        out[ref] = {
            childGraphId: cgid, inNodeId: iface.inNodeId, outNodeId: iface.outNodeId, name: iface.name,
            token: computeFilterChainHash([ref], [node as unknown as { id: string; type?: string; params?: unknown; subgraph?: unknown }] as never, signingPortId),
        }
    }
    return out
}

/**
 * Audio Level never awaits (an interior runs synchronously), so its first
 * pass reads "not yet"; without this the graphic sits at its static value
 * until something unrelated re-runs the timeline.
 */
export function useTimelineSignalGraphs(options: {
    pipelineEngine: {
        invalidateNodeOutput(nodeId: string): void
        invalidateInteriorNode(path: readonly string[], nodeId: string): void
    } | null
    /** A ref: the app's node list is not reactive. */
    nodesRef: { current: ReadonlyArray<NodeShape> }
}): void {
    const { pipelineEngine, nodesRef } = options
    useEffect(() => {
        if (!pipelineEngine) return
        return subscribeAudioEnvelopes(() => {
            // All of them: few, and an envelope belongs to a source window,
            // not a node. INVALIDATE: no input changed, so a dirty mark alone
            // cache-hits the stale empty channel. At every level (#894): one
            // inside a Subgraph re-runs by its path.
            forEachLevel({ nodes: nodesRef.current }, (level, path) => {
                for (const n of level.nodes) {
                    if (n.type !== "videoTimeline" && n.type !== "audioLevel") continue
                    if (path.length === 0) pipelineEngine.invalidateNodeOutput(n.id)
                    else pipelineEngine.invalidateInteriorNode(path, n.id)
                }
            })
        })
    }, [pipelineEngine, nodesRef])
}
