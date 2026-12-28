// The board's edit rules: which nodes a delete may take, which wires a delete
// may take, which ports a wire may land on, and which pictures a filter may
// take. Pure over graph data, so the board's own gestures (useGraphDeletion,
// useConnectionDrag) and an agent's graph_action (mcp/graphVerbs.ts) get the
// same answers: a rule added to one and not the other let an agent cut wires
// the user cannot.

import type { GraphNode, Connection, Port } from "./types"
import { isPortVisibleForParams } from "./types"
import { COMPOSITE_INTO_FILTER, isTimelineMediaPort, timelineWireGuid, walkUpstream } from "../video"
import { intoVideoInput } from "./videoNodeShared"
import { wireTypeCheck } from "../graph-model"
import type { WireRules } from "../graph-model"
import { skeletonWiresMoved } from "../mesh"

/** The subset of `ids` a delete may take: a managed satellite goes only with
 *  the node that manages it. Order follows `ids`; unknown ids pass through
 *  (the reducer ignores them). */
export function deletableNodeIds(nodes: readonly GraphNode[], ids: readonly string[]): string[] {
    const wanted = new Set(ids)
    return ids.filter(id => {
        const node = nodes.find(n => n.id === id)
        return !(node?.managedBy && !wanted.has(node.managedBy))
    })
}

/** One Video Timeline losing the clips of the wires a delete takes. */
export interface TimelineClipStrip {
    timelineId: string
    tracks: unknown[]
    previousTracks: unknown[]
}

/** What a delete of `ids` may take. Managed wires are the app's, EXCEPT a
 *  managed in-video wire into a Video Timeline: deleting one takes the
 *  source's clips off that timeline too, so `clipStrips` must be applied
 *  BEFORE the wires go (undo then restores wire, then clips). */
export function removableConnections(
    nodes: readonly GraphNode[],
    connections: readonly Connection[],
    ids: readonly string[],
): { connectionIds: string[]; clipStrips: TimelineClipStrip[] } {
    const guidsByTimeline = new Map<string, Set<string>>()
    const connectionIds = ids.filter(id => {
        const conn = connections.find(c => c.id === id)
        if (!conn) return false
        if (!conn.managed) return true
        const target = nodes.find(n => n.id === conn.toNodeId)
        if (target?.type !== "videoTimeline") return false
        const src = nodes.find(n => n.id === conn.fromNodeId)
        const guid = timelineWireGuid(conn.toPortId, (src?.params as Record<string, unknown> | undefined)?.sourceGuid as string | undefined)
        if (!guid) return false
        if (!guidsByTimeline.has(target.id)) guidsByTimeline.set(target.id, new Set())
        guidsByTimeline.get(target.id)!.add(guid)
        return true
    })
    const clipStrips: TimelineClipStrip[] = []
    for (const [timelineId, guids] of guidsByTimeline) {
        const tl = nodes.find(n => n.id === timelineId)
        const tracks = (tl?.params as Record<string, unknown> | undefined)?.tracks as Array<{ clips?: Array<{ sourceGuid?: string }> }> | undefined
        if (!tracks) continue
        clipStrips.push({
            timelineId,
            tracks: tracks.map(t => ({ ...t, clips: (t.clips ?? []).filter(c => !guids.has(c.sourceGuid ?? "")) })),
            previousTracks: tracks,
        })
    }
    return { connectionIds, clipStrips }
}

/** True when a wire may end on `port` of `node` at all, before type and
 *  structure: the rules the native validator does not model. */
export function isWirablePort(
    node: GraphNode,
    port: Port,
    isOutput: boolean,
    connections: readonly Connection[],
): boolean {
    // An instance's inputs mirror its source through a phantom pipeline
    // connection; a user wire there would fight the mirror.
    if (node.instanceOf && !isOutput) return false
    if (!isPortVisibleForParams(port, node.params as Record<string, unknown> | undefined)) return false
    // Video Timeline media ports are wired by dropping a clip on the body,
    // never by a wire drag.
    if (node.type === "videoTimeline" && isTimelineMediaPort(port.id)) return false
    // An input held by a managed wire (subgraph boundary, timeline clip) is
    // the app's: a second wire must not replace it.
    if (!isOutput && connections.some(c => c.toNodeId === node.id && c.toPortId === port.id && c.managed)) return false
    return true
}

type WireEnds = Pick<Connection, "fromNodeId" | "fromPortId" | "toNodeId" | "toPortId">

/** The wires below that `wire` would break, when it goes into a follower
 *  (a video into Levels above a paint Image), each with why. A board drop
 *  unplugs them with it, in one undo step. Empty when it breaks nothing. */
function wiresBrokenBelow(
    nodes: readonly GraphNode[],
    connections: readonly Connection[],
    wire: WireEnds,
    rules: WireRules,
): Array<{ wire: Connection; reason: string }> {
    const target = nodes.find(n => n.id === wire.toNodeId)
    if (!target || !rules.follows(target.type)) return []
    return wireTypeCheck(nodes, connections, wire, rules).breaks
}

/** Every wire a board drop of `wire` unplugs in its own undo step: those
 *  below that it breaks, and a Mesh's wire into another Skeleton (it wears
 *  one: the drop moves it). */
export function wiresDropUnplugs(
    nodes: readonly GraphNode[],
    connections: readonly Connection[],
    wire: WireEnds,
    rules: WireRules,
): Array<{ wire: Connection; reason: string }> {
    const moved = skeletonWiresMoved(connections, wire).map(c => ({ wire: c, reason: "" }))
    return [...wiresBrokenBelow(nodes, connections, wire, rules), ...moved]
}

/** What a drop says it unplugged: "Disconnected Levels > Image". */
export function disconnectedNotice(nodes: readonly GraphNode[], wires: readonly WireEnds[]): string {
    const name = (id: string) => {
        const n = nodes.find(x => x.id === id)
        return n ? n.label || n.type : id
    }
    return `Disconnected ${wires.map(w => `${name(w.fromNodeId)} > ${name(w.toNodeId)}`).join(", ")}`
}

/** The check for wires that would put a Video Timeline's picture into a
 *  filter (#1060): filtering the mix is not filtering each clip, so the
 *  lowering refuses it (`lowerFedFilter`) and the wire is refused first,
 *  with that sentence. The picture reaches a filter on the wire's own input
 *  or through a video output below it (a Monitor). One check per drag or
 *  agent call: each wire source is walked once. */
export function compositeWireCheck(
    nodes: readonly GraphNode[],
    connections: readonly Connection[],
    follows: (nodeType: string) => boolean,
): (wire: WireEnds) => string | null {
    const carries = new Map<string, boolean>()
    const carriesComposite = (nodeId: string, portId: string): boolean => {
        const key = `${nodeId}/${portId}`
        let found = carries.get(key)
        if (found === undefined) {
            let timeline = false
            walkUpstream({ nodeId, portId }, nodes, connections, (n) => {
                timeline = n.type === "videoTimeline"
                return timeline
            }, { follow: intoVideoInput })
            carries.set(key, found = timeline)
        }
        return found
    }
    const byId = new Map(nodes.map(n => [n.id, n]))
    return (wire) => {
        if (!carriesComposite(wire.fromNodeId, wire.fromPortId)) return null
        const seen = new Set<string>()
        const reached = [wire.toNodeId]
        while (reached.length > 0) {
            const id = reached.pop()!
            const n = byId.get(id)
            if (!n || seen.has(id)) continue
            seen.add(id)
            if (follows(n.type)) return COMPOSITE_INTO_FILTER
            for (const c of connections) {
                if (c.fromNodeId === id && n.outputs.some(p => p.id === c.fromPortId && p.type === "video")) reached.push(c.toNodeId)
            }
        }
        return null
    }
}
