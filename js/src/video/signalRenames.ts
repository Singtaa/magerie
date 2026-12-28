// Signal channel renames across a board: the channels a node's signal ports
// carry, and renaming one in every clip that binds it. Pure model, moved from
// node-graph/videoNodeShared.ts (#926 A10 step 1a).

import type { Connection, GraphNode } from "../graph-model"
import type { TimelineTrack } from "../node-types"
import { renameClipSignalChannel, wiredPortChannelName } from "./signalChannels"
import type { SignalGraphNodeShape } from "./types"

// The clip bind menu lists only wired `in-signal-*` ports, so it never offers
// a dead one. Either port-id form.
export function connectedSignalPortIds(nodeId: string, connections: ReadonlyArray<Connection>): string[] {
    const out: string[] = []
    for (const c of connections) {
        if (c.toNodeId !== nodeId) continue
        const i = c.toPortId.indexOf("in-signal-")
        if (i >= 0) out.push(c.toPortId.slice(i))
    }
    return out.sort()
}

/** The channel name is the output slot's label, so renaming the port renames
 *  the channel (docs/signal-design.md). Null without both slots. */
export function signalGraphInterface(node: SignalGraphNodeShape | undefined):
    { inNodeId: string; outNodeId: string; name: string } | null {
    const slots = (node?.params as { portSlots?: Array<{ nodeId: string; label: string; type: string; direction: string }> } | undefined)?.portSlots
    if (!Array.isArray(slots)) return null
    const inSlot = slots.find(sl => sl.direction === "input" && sl.type === "video")
    const outSlot = slots.find(sl => sl.direction === "output" && sl.type === "signal")
    if (!inSlot || !outSlot) return null
    return { inNodeId: inSlot.nodeId, outNodeId: outSlot.nodeId, name: outSlot.label }
}

/**
 * SIGNAL OUTPUT slots whose inner node survived with a new label. Matched by
 * node id, so deleting a Signal node and adding another is not a rename.
 */
export function signalChannelRenames(
    prev: unknown, next: ReadonlyArray<SlotShape>,
): Array<{ from: string; to: string }> {
    if (!Array.isArray(prev) || prev.length === 0) return []
    const was = prev as ReadonlyArray<SlotShape>
    const out: Array<{ from: string; to: string }> = []
    for (const slot of next) {
        if (slot.direction !== "output" || slot.type !== "signal") continue
        const before = was.find(p => p.nodeId === slot.nodeId)
        if (before && before.label && before.label !== slot.label) {
            out.push({ from: before.label, to: slot.label })
        }
    }
    return out
}

/**
 * A binding names a channel, and a channel's name is a Signal node's label,
 * so a rename rewrites every timeline's bindings from `from` to `to`, except
 * on a timeline that still publishes the old name (merge semantics: that
 * channel didn't go anywhere). Checked per timeline (docs/signal-design.md).
 *
 * `nodes` must already carry the NEW label, so the renamed subgraph never
 * counts as a surviving publisher. Returns `nodes` itself when nothing moved.
 */
export function renameSignalChannelInNodes(
    nodes: GraphNode[], connections: ReadonlyArray<Connection>, from: string, to: string,
): GraphNode[] {
    if (!from || !to || from === to) return nodes
    const byId = new Map(nodes.map(n => [n.id, n]))
    let touched = false
    const next = nodes.map(n => {
        if (n.type !== "videoTimeline") return n
        const tracks = (n.params as { tracks?: TimelineTrack[] } | undefined)?.tracks
        if (!Array.isArray(tracks)) return n
        if (timelineStillPublishes(n, tracks, byId, connections, from)) return n
        const rewritten = renameClipSignalChannel(tracks, from, to)
        if (!rewritten) return n
        touched = true
        return { ...n, params: { ...(n.params as object), tracks: rewritten } }
    })
    return touched ? next : nodes
}

/** Structural: stored params and a fresh reconcile return the same shape. */
type SlotShape = { nodeId: string; label: string; type: string; direction: string }

/** Via a wired `in-signal-*` port of that name or a clip's subgraph. */
function timelineStillPublishes(
    node: GraphNode, tracks: ReadonlyArray<TimelineTrack>,
    byId: ReadonlyMap<string, GraphNode>, connections: ReadonlyArray<Connection>, name: string,
): boolean {
    for (const p of connectedSignalPortIds(node.id, connections)) {
        if (wiredPortChannelName(p) === name) return true
    }
    for (const t of tracks) {
        for (const c of t.clips) {
            const ref = c.signalGraph?.ref
            if (ref && signalGraphInterface(byId.get(ref))?.name === name) return true
        }
    }
    return false
}
