// Which moment a filter fed a video shows (#1060). Up the chain first: a
// Flipbook shows its selected frame, a Monitor its playhead. With no position
// up there (a Video Proxy), the Monitor or Timeline the chain plays into;
// with neither, the board clock. The walk starts at the chain's top, so every
// filter of one chain shows the same moment.
//
// Derived from the graph alone, as a string, so a board's slot facts can
// hold it and compare it by value. The playheads themselves are read live
// (pipeline/hooks/useFedFilterFrame).

import type { Connection, GraphNode } from "../graph-model"
import type { FlipbookParams, TimelineTrack } from "../node-types"
import type { FedPosition } from "./types"
import { baseSourceGuid } from "./videoFilters"

/** The Flipbook's cap on one frame's hold, as its Render clamps it. */
const MAX_HOLD = 4

/** The start of the selected frame in a Flipbook's render: each frame shows
 *  for its hold at the render's fps. */
export function flipbookFrameTime(params: Partial<FlipbookParams>): number {
    const frames = params.frames ?? []
    const fps = Math.max(1, Math.min(60, params.bakeFps || params.fps || 12))
    const active = Math.max(0, Math.min(frames.length - 1, Math.floor(params.activeFrame ?? 0)))
    let held = 0
    for (let i = 0; i < active; i++) held += Math.max(1, Math.min(MAX_HOLD, frames[i].hold || 1))
    const end = params.bakeDurationSec && params.bakeDurationSec > 0 ? params.bakeDurationSec - 1 / fps : Infinity
    return Math.max(0, Math.min(held / fps, end))
}

/** The time in the source `guid` (a base guid) at a Timeline's playhead
 *  `t`: the video clip of it under the playhead, mapped by its trim and
 *  speed. Undefined when none is. */
export function timelineSourceTimeAt(tracks: ReadonlyArray<TimelineTrack>, t: number, guid: string): number | undefined {
    for (const track of tracks) {
        if (track.kind === "audio") continue
        for (const clip of track.clips) {
            if (clip.kind === "audio" || baseSourceGuid(clip.sourceGuid) !== guid) continue
            if (t < clip.timelineStart || t >= clip.timelineStart + clip.duration) continue
            return clip.sourceIn + (t - clip.timelineStart) * clip.speed
        }
    }
    return undefined
}

/** `fed`: the followers fed a video (graph-model videoFedNodeIds). "" for a
 *  node not in it. */
export function fedPositionOf(
    nodes: ReadonlyArray<GraphNode>,
    connections: ReadonlyArray<Connection>,
    nodeId: string,
    fed: ReadonlySet<string>,
): FedPosition {
    if (!fed.has(nodeId)) return ""
    const byId = new Map(nodes.map(n => [n.id, n]))
    const into = new Map<string, Connection[]>()
    const outOf = new Map<string, Connection[]>()
    for (const c of connections) {
        let i = into.get(c.toNodeId)
        if (!i) into.set(c.toNodeId, i = [])
        i.push(c)
        let o = outOf.get(c.fromNodeId)
        if (!o) outOf.set(c.fromNodeId, o = [])
        o.push(c)
    }
    const portType = (node: GraphNode, portId: string, isOutput: boolean) =>
        (isOutput ? node.outputs : node.inputs).find(p => p.id === portId || `${node.id}-${p.id}` === portId)?.type
    const carriesVideo = (c: Connection) => {
        const from = byId.get(c.fromNodeId)
        return !!from && (fed.has(from.id) || portType(from, c.fromPortId, true) === "video")
    }
    /** The wire bringing `node` its video: the first image input, in port
     *  order, whose feed carries one. */
    const videoFeed = (node: GraphNode): Connection | undefined => {
        const wires = into.get(node.id) ?? []
        for (const p of node.inputs) {
            if (p.type !== "image") continue
            const w = wires.find(c => c.toPortId === p.id || c.toPortId === `${node.id}-${p.id}`)
            if (w && carriesVideo(w)) return w
        }
        return undefined
    }
    const seen = new Set<string>()
    const upstream = (id: string): FedPosition | undefined => {
        const node = byId.get(id)
        if (!node || seen.has(id)) return undefined
        seen.add(id)
        if (node.type === "flipbook") return `at:${flipbookFrameTime((node.params ?? {}) as Partial<FlipbookParams>)}`
        if (node.type === "videoMonitor") return `monitor:${id}`
        if (node.type === "videoTimeline") return `timeline:${id}`
        // A pass-through (a Video Exporter): on up its video input.
        const w = (into.get(id) ?? []).find(c => portType(node, c.toPortId, false) === "video")
        return w ? upstream(w.fromNodeId) : undefined
    }

    // The chain's top: up through the followers fed a video.
    let top = byId.get(nodeId)!
    seen.add(top.id)
    for (;;) {
        const w = videoFeed(top)
        if (!w) break
        const from = byId.get(w.fromNodeId)
        if (from && fed.has(from.id) && !seen.has(from.id)) {
            seen.add(from.id)
            top = from
            continue
        }
        const found = upstream(w.fromNodeId)
        if (found) return found
        break
    }

    // Down from the top, nearest first: the Monitor or Timeline it plays into.
    const queue = [top.id]
    const visited = new Set(queue)
    while (queue.length > 0) {
        const id = queue.shift()!
        for (const c of outOf.get(id) ?? []) {
            const to = byId.get(c.toNodeId)
            if (!to || visited.has(to.id) || !carriesVideo(c)) continue
            visited.add(to.id)
            if (to.type === "videoMonitor") return `monitor:${to.id}`
            if (to.type === "videoTimeline") return `timeline:${to.id}`
            const passes = fed.has(to.id) || (portType(to, c.toPortId, false) === "video" && to.outputs.some(p => p.type === "video"))
            if (passes) queue.push(to.id)
        }
    }
    return ""
}
