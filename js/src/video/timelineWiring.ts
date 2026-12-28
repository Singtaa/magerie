// The board's timeline wiring rules: which ports a timeline mounts, which
// wires are stale, upstream video sources and drop durations. Pure model over
// graph nodes, moved from node-graph/videoNodeShared.ts (#926 A10 step 1a).

import type { Connection, GraphNode } from "../graph-model"
import type { TrackKind } from "../node-types"
import type { VideoCompositionDesc, VideoSourceEntry } from "./types"
import { normalizeKind } from "./timelineOps"
import { stillGuidForPort, timelineImagePortId } from "./still"
import { filteredSourceGuid, resolveClipGuid } from "./videoFilters"

/** A timeline left-edge port the render must not mount: usePortPositions
 *  centres exactly `edgeIds`, so an extra dot takes an unbudgeted slot. */
export function isUnplacedTimelinePort(nodeType: string, portId: string, edgeIds: readonly string[]): boolean {
    if (nodeType !== "videoTimeline") return false
    if (!isTimelineMediaPort(portId) && !portId.includes("in-signal")) return false
    return !edgeIds.includes(portId)
}

/** Video or image (still) port. Managed: a wire exists because a clip uses
 *  it, and only a drop makes one. Either port-id form. */
export function isTimelineMediaPort(portId: string): boolean {
    return portId.includes("in-video") || portId.includes("in-image")
}

/**
 * Top to bottom. Layout (usePortPositions) and render (NodePortCircles) must
 * agree on it, or the dots land wrong; render holds back a video port with no
 * wire on show itself (SlotFacts.shownWirePorts).
 *   - `in-video-*`: wired only, and by a wire the board draws (`shown`, none
 *     to a hidden node), so they read as dynamic ports.
 *   - `in-signal-*`: connected, by any wire, plus the FIRST free one to drag a
 *     signal into: one wired to a hidden node is not free.
 * Matched by substring: ids arrive bare or node-prefixed.
 */
export function timelineLeftEdgePortIds(
    nodeId: string,
    inputs: ReadonlyArray<{ id: string }>,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    shown: ReadonlyArray<{ toNodeId: string; toPortId: string }> = connections,
): string[] {
    const isConnected = (portId: string, wires = connections) =>
        wires.some(c => c.toNodeId === nodeId && c.toPortId === portId)
    const out: string[] = []
    for (const p of inputs) if (isTimelineMediaPort(p.id) && isConnected(p.id, shown)) out.push(p.id)
    let freeSignalTaken = false
    for (const p of inputs) {
        if (!p.id.includes("in-signal")) continue
        if (isConnected(p.id)) { out.push(p.id); continue }
        if (!freeSignalTaken) { out.push(p.id); freeSignalTaken = true }
    }
    return out
}

// Follows video outputs through every reached node, so a monitor behind
// another monitor or exporter is found. Depth-capped at 16.
export function collectDownstreamVideoMonitors(
    startId: string,
    connections: Connection[],
    nodeMap: Map<string, GraphNode>,
): string[] {
    const monitors: string[] = []
    const seen = new Set<string>([startId])
    let frontier = [startId]
    let depth = 0
    while (frontier.length > 0 && depth < 16) {
        const next: string[] = []
        for (const id of frontier) {
            const src = nodeMap.get(id)
            if (!src) continue
            for (const c of connections) {
                if (c.fromNodeId !== id || seen.has(c.toNodeId)) continue
                if (src.outputs.find(p => p.id === c.fromPortId)?.type !== "video") continue
                const target = nodeMap.get(c.toNodeId)
                if (!target) continue
                seen.add(c.toNodeId)
                if (target.type === "videoMonitor") monitors.push(c.toNodeId)
                next.push(c.toNodeId)  // monitors and exporters forward video
            }
        }
        frontier = next
        depth++
    }
    return monitors
}

/** With the two lookups a node slot always passes. */
export function upstreamVideoSources(
    nodeId: string,
    connections: ReadonlyArray<Connection>,
    playbackStore: { getSnapshot: () => { nodeVideoOutputs: Map<string, string> } } | null | undefined,
    nodeMap: Map<string, { label?: string }>,
): VideoSourceEntry[] {
    return resolveUpstreamVideoSources(
        nodeId, connections as Connection[],
        (id) => playbackStore?.getSnapshot().nodeVideoOutputs.get(id),
        (id) => nodeMap.get(id)?.label,
    )
}

/** `getVideoOutputJson` returns a serialized VideoCompositionDesc. Deduped by
 *  guid (later connection wins), a filtered video under its own
 *  (filteredSourceGuid, as the executor pools it); malformed JSON is skipped. */
export function resolveUpstreamVideoSources(
    nodeId: string,
    connections: ReadonlyArray<{ fromNodeId: string; toNodeId: string; toPortId: string }>,
    getVideoOutputJson: (upstreamId: string) => string | undefined,
    getNodeLabel: (upstreamId: string) => string | undefined,
): VideoSourceEntry[] {
    const byGuid = new Map<string, VideoSourceEntry>()
    for (const conn of connections) {
        if (conn.toNodeId !== nodeId) continue
        // A still has no length: durationSec 0 means no trim clamp.
        const imagePort = timelineImagePortId(conn.toPortId)
        if (imagePort) {
            const guid = stillGuidForPort(imagePort)
            byGuid.set(guid, {
                guid, nodeId: conn.fromNodeId, still: true, path: "",
                label: getNodeLabel(conn.fromNodeId) ?? "Image",
                durationSec: 0, hasAudio: false, kind: "video", width: 0, height: 0,
            })
            continue
        }
        if (!conn.toPortId.includes("in-video")) continue
        const json = getVideoOutputJson(conn.fromNodeId)
        if (!json) continue
        try {
            const desc = JSON.parse(json) as VideoCompositionDesc
            const label = getNodeLabel(conn.fromNodeId) ?? "Video"
            for (const track of desc.tracks) {
                for (const clip of track.clips) {
                    const ref = clip.sourceRef
                    const guid = filteredSourceGuid(ref.guid, desc)
                    byGuid.set(guid, {
                        guid, nodeId: conn.fromNodeId, path: ref.path, proxyPath: ref.proxyPath,
                        label, durationSec: desc.duration,
                        hasAudio: ref.hasAudio !== false,
                        kind: normalizeKind(clip.kind),
                        width: desc.width, height: desc.height,
                    })
                }
            }
        } catch {
        }
    }
    return [...byGuid.values()]
}

/** By guid, plus each clip's guid that plays another source (resolveClipGuid,
 *  as the executor resolves it), so a lookup by a clip's own guid finds what
 *  it plays. */
export function timelineSourceMap(
    sources: readonly VideoSourceEntry[],
    tracks: ReadonlyArray<{ clips?: ReadonlyArray<{ sourceGuid: string }> }>,
): Map<string, VideoSourceEntry> {
    const map = new Map(sources.map(s => [s.guid, s]))
    for (const t of tracks) {
        for (const c of t.clips ?? []) {
            if (map.has(c.sourceGuid)) continue
            const plays = resolveClipGuid(map, c.sourceGuid)
            if (plays !== undefined) map.set(c.sourceGuid, map.get(plays)!)
        }
    }
    return map
}

/** Seconds; 0 when unknown (the drop floors at 0.1 s). Every drop path and
 *  the drag ghost resolve here, so the preview matches the placed clip. */
export function videoSourceDropDurationSec(params: Record<string, unknown> | undefined): number {
    return (params?.duration as number) || (params?.durationSec as number)
        || (params?.bakeDurationSec as number) || 0
}

/** The latest clip end on a Timeline (seconds), 0 when empty. */
export function timelineCompositionEndSec(tracks: ReadonlyArray<{ clips?: ReadonlyArray<{ timelineStart: number; duration: number }> }> | undefined): number {
    let end = 0
    for (const t of tracks ?? []) for (const c of t.clips ?? []) end = Math.max(end, c.timelineStart + c.duration)
    return end
}

/** A still's is named by the image port; a video's is undefined until its
 *  source renders, which keeps the wire from being pruned. */
export function timelineWireGuid(toPortId: string, sourceGuid: string | undefined): string | undefined {
    const imagePort = timelineImagePortId(toPortId)
    return imagePort ? stillGuidForPort(imagePort) : sourceGuid
}

/** An audio-kind clip off a VIDEO source, so it reads apart from its video
 *  partner; an audio-file clip keeps its plain label. */
export function shouldSuffixAudioLabel(clipKind: TrackKind | undefined, sourceKind: TrackKind | undefined): boolean {
    return normalizeKind(clipKind) === "audio" && sourceKind === "video"
}
