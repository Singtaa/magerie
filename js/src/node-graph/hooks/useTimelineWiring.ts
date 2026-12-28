// Memoized: VideoTimelineNode, the heaviest body on the board, is memoized and
// these are fresh arrays.

import { useMemo } from "react"
import { collectDownstreamVideoMonitors, connectedSignalPortIds, timelineLeftEdgePortIds, signalGraphInterface } from "../../video"
import type { SignalChannelOption } from "../../video"
import { wiredPortChannelName } from "../../video"
import type { Connection, GraphNode } from "../types"
import type { TimelineWiring } from "./types"

/** Undefined off a Video Timeline. Stable while the graph is. */
export function useTimelineWiring(
    node: GraphNode,
    connections: Connection[],
    nodeMap: Map<string, GraphNode>,
): TimelineWiring | undefined {
    return useMemo(
        () => (node.type !== "videoTimeline" ? undefined : {
            monitors: collectDownstreamVideoMonitors(node.id, connections, nodeMap),
            leftEdgePortIds: timelineLeftEdgePortIds(node.id, node.inputs, connections),
            channels: timelineChannels(node, connections, nodeMap),
            clipSignalNames: timelineClipSignalNames(node, nodeMap),
        }),
        [node.type, node.id, node.inputs, node.params, connections, nodeMap],
    )
}

/** An unresolved ref is absent: the executor's "goes inert" rule, so the chip
 *  goes exactly when the binding stops working. */
function timelineClipSignalNames(node: GraphNode, nodeMap: Map<string, GraphNode>): Map<string, string> {
    const out = new Map<string, string>()
    const tracks = (node.params as { tracks?: Array<{ clips?: Array<{ id?: string; signalGraph?: { ref: string } }> }> } | undefined)?.tracks
    for (const t of tracks ?? []) {
        for (const c of t.clips ?? []) {
            const ref = c.signalGraph?.ref
            if (!ref || !c.id) continue
            const iface = signalGraphInterface(nodeMap.get(ref))
            if (iface?.name) out.set(c.id, iface.name)
        }
    }
    return out
}

/** Sorted. COUNTED: two contributors under one name are one channel taking
 *  the max, a feature for split narration and a trap for a Signal renamed onto
 *  a wired "Signal N". */
function timelineChannels(
    node: GraphNode,
    connections: Connection[],
    nodeMap: Map<string, GraphNode>,
): SignalChannelOption[] {
    const counts = new Map<string, number>()
    const bump = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1)
    for (const p of connectedSignalPortIds(node.id, connections)) bump(wiredPortChannelName(p))
    const tracks = (node.params as { tracks?: Array<{ clips?: Array<{ signalGraph?: { ref: string } }> }> } | undefined)?.tracks
    for (const t of tracks ?? []) {
        for (const c of t.clips ?? []) {
            const ref = c.signalGraph?.ref
            if (!ref) continue
            const iface = signalGraphInterface(nodeMap.get(ref))
            if (iface?.name) bump(iface.name)
        }
    }
    return [...counts.entries()]
        .map(([name, sources]) => ({ name, sources }))
        .sort((a, b) => a.name.localeCompare(b.name))
}
