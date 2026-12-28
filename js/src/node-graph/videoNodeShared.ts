import type { TrackKind } from "../video"
import { STILL_DEFAULT_DURATION_SEC, walkUpstream } from "../video"
import type { WalkNode, WalkConn } from "../video"
import { videoSourceDropDurationSec, timelineCompositionEndSec, isTimelineMediaPort, timelineWireGuid, resolveClipGuid } from "../video"
import { canBakeVideoType, isTimeSeedNode, isTimeDependentNode, imageHasTimeDependentFilter, naturalDurationOfNode, lengthFromInputs, getNodeRegistry } from "../nodes"
import type { TimeQueryNode } from "../nodes"
import { isSamePortId, toLocalPortId } from "../graph-model"

// The timeline resizes horizontally only: its height is a function of the
// tracks, shared by VideoTimelineNode and calculateNodeMinSize. In this leaf
// module to avoid a nodeFactory <-> VideoTimelineNode cycle.
export const TIMELINE_CHROME = {
    rulerHeight: 22,
    laneHeight: 48,
    minLanes: 2,
    /** Lane labels; all time<->x math shifts right by this. */
    gutterWidth: 28,
    dividerHeight: 3,
} as const

/** The one track<->lane geometry, so pointer, layout and drop math agree. The
 *  top lane is the highest track index (topmost composite layer). */
export interface TimelineLaneLayout {
    laneTopForTrack: (trackIndex: number) => number
    /** Clamped to a valid lane. */
    trackAtY: (localY: number) => number
    lanesHeight: number
    /** 1-based; lane 1 is the bottom. */
    laneLabel: (trackIndex: number) => string
}

export function computeTimelineLaneLayout(
    tracks: ReadonlyArray<unknown>,
    laneHeight: number = TIMELINE_CHROME.laneHeight,
): TimelineLaneLayout {
    const n = tracks.length
    const laneTopForTrack = (ti: number): number => (n - 1 - ti) * laneHeight
    const trackAtY = (localY: number): number => {
        const row = Math.max(0, Math.min(Math.max(0, n - 1), Math.floor(localY / laneHeight)))
        return n - 1 - row
    }
    return { laneTopForTrack, trackAtY, lanesHeight: n * laneHeight, laneLabel: (ti) => `${ti + 1}` }
}

export interface WorldRect { left: number; top: number; width: number; height: number }

/** WORLD coords, so the drag-preview overlay paints the ghost without the
 *  frozen timeline node re-rendering. */
export interface TimelineDropGeometry {
    trackIndex: number
    /** Seconds, snapped when snap is on. */
    timeSec: number
    ghost: WorldRect
    body: WorldRect
}

/** Per timeline node id; reads live view refs, so it stays current while the
 *  node is frozen mid-drag. Null off the lanes. */
export type TimelineDropResolver = (worldX: number, worldY: number, clipDurSec: number) => TimelineDropGeometry | null

/** Bake kinds whose Render runs where the node lives inside a Subgraph
 *  (#874). A Frame is not one: a Subgraph's inside carries no board
 *  annotations, so a Frame there has no members to render. */
const RENDERS_INSIDE_SUBGRAPH: ReadonlySet<string> = new Set(["videoRender", "flipbook", "videoTimelapse", "framesToVideo"])

/** The node a Timeline drop makes to bake an animating picture that has no
 *  node of its own to hold the bake: Image to Video, fed by the dropped output. */
export const IMAGE_BAKE_NODE_TYPE = "videoRender"

type DropNode = { id: string; type: string; params?: Record<string, unknown>; subgraph?: unknown }
type DropConnection = { fromNodeId: string; fromPortId?: string; toNodeId: string; toPortId: string }

export type TimelineDropPlan<N> =
    /** `wire`: the board node and output a Timeline wires to reach `source`,
     *  when that is not `source` itself (a holder inside a Subgraph, #873). */
    | { kind: "clip"; source: N; durationSec: number; wire?: { node: N; portId?: string } }
    | { kind: "still"; durationSec: number }
    /** `path`: the chain of Subgraph ids down to `source` when it lives
     *  inside one, where its Render is pressed; `wire` as for a clip (#874). */
    | { kind: "render"; source: N; durationSec: number; path?: string[]; wire?: { node: N; portId?: string } }
    /** An animating picture nothing bakes yet: the drop makes an
     *  IMAGE_BAKE_NODE_TYPE fed by `feed`, renders it, then places the clip.
     *  `durationSec` is the natural length, else a still's; with
     *  `fillsComposition` the clip runs to the composition's end instead
     *  (`timelineDropDurationSec`). */
    | { kind: "make"; feed: { nodeId: string; portId: string }; durationSec: number; fillsComposition: boolean }
    /** A video a filter makes on the way (a filter or Subgraph fed a video,
     *  #1060), which no node upstream holds: the Timeline wires `node`'s
     *  output and plays it under its own filtered guid, which only the video
     *  it publishes names. `durationSec` is its source's length. */
    | { kind: "fed"; node: N; portId?: string; durationSec: number }

/** Shared by every drop path and the ghost, so the ghost never promises a
 *  no-op drop. An Alt-drag passes the node output's type as `portType`.
 *
 *  One rule for every source: a drop asks whether Play would animate the
 *  output (`timeDrivenUpstream`, the engine's own seeds). A picture that
 *  would not lands as a still. One that would, and a video, comes from the
 *  node that holds its bake: placed at once when rendered, rendered first
 *  when not, made when nothing holds it (#863). A video made on the way
 *  through a filter is its own source (`fed`). `connections` should be the
 *  engine's edge set (`pipelineConnections`), and `sourcePortId` names the
 *  dragged output (the first output of the type when absent). */
export function planTimelineDrop<N extends DropNode>(
    sourceNodeId: string,
    portType: string,
    nodes: ReadonlyArray<N>,
    connections: ReadonlyArray<DropConnection>,
    sourcePortId?: string,
): TimelineDropPlan<N> | null {
    if (portType === "image") return planImageDrop(sourceNodeId, nodes, connections, sourcePortId)
    if (portType !== "video") return null
    const rendered = findVideoHolder(sourceNodeId, nodes, connections, sourcePortId, hasSourceGuid)
    if (rendered) {
        const { holder, wire } = rendered
        return { kind: "clip", source: holder, durationSec: videoSourceDropDurationSec(holder.params), ...(wire.node !== holder ? { wire } : {}) }
    }
    // Its Render is pressed where it lives, inside a Subgraph too (#874).
    const unrendered = findVideoHolder(sourceNodeId, nodes, connections, sourcePortId, n => canBakeVideoType(n.type))
    if (!unrendered) return planFedDrop(sourceNodeId, nodes, connections, sourcePortId)
    const { holder, wire, path } = unrendered
    if (path.length > 0 && !RENDERS_INSIDE_SUBGRAPH.has(holder.type)) return null
    return {
        kind: "render", source: holder, durationSec: videoSourceDropDurationSec(holder.params),
        ...(path.length > 0 ? { path: [...path], wire } : {}),
    }
}

/** The holder walks cross only video inputs, so they stop at a filter's image
 *  input. A video source past it, along the wires a picture travels, means
 *  the dropped video is made on the way; its length is that source's. Null
 *  when no video feeds the output at all (a lone Monitor: no ghost, #423). */
function planFedDrop<N extends DropNode>(
    sourceNodeId: string,
    nodes: ReadonlyArray<N>,
    connections: ReadonlyArray<DropConnection>,
    sourcePortId: string | undefined,
): TimelineDropPlan<N> | null {
    const node = nodes.find(n => n.id === sourceNodeId)
    if (!node) return null
    const sources: WalkNode[] = []
    walkUpstream({ nodeId: sourceNodeId, portId: sourcePortId }, nodes, connections, n => {
        if (!hasSourceGuid(n) && !canBakeVideoType(n.type)) return
        sources.push(n)
        return true
    }, { follow: intoPictureInput })
    if (sources.length === 0) return null
    const durationSec = videoSourceDropDurationSec(sources[0].params) || STILL_DEFAULT_DURATION_SEC
    return { kind: "fed", node, ...(sourcePortId ? { portId: sourcePortId } : {}), durationSec }
}

function planImageDrop<N extends DropNode>(
    sourceNodeId: string,
    nodes: ReadonlyArray<N>,
    connections: ReadonlyArray<DropConnection>,
    sourcePortId: string | undefined,
): TimelineDropPlan<N> | null {
    const still = { kind: "still" as const, durationSec: STILL_DEFAULT_DURATION_SEC }
    const source = nodes.find(n => n.id === sourceNodeId)
    if (!source) return still
    const portId = sourcePortId ?? (source as { outputs?: Array<{ id: string; type: string }> }).outputs?.find(p => p.type === "image")?.id ?? "out-image"
    const time = timeDrivenUpstream(sourceNodeId, nodes, connections, portId)
    if (!time.driven) return still
    const asHolder = (holder: N): TimelineDropPlan<N> => {
        const guid = holder.params?.sourceGuid
        const durationSec = videoSourceDropDurationSec(holder.params)
        return typeof guid === "string" && guid.length > 0
            ? { kind: "clip", source: holder, durationSec }
            : { kind: "render", source: holder, durationSec }
    }
    // A node that bakes itself, when its own animation is what moves (a
    // Frame); its Render refuses a picture that is static itself.
    if (canBakeVideoType(source.type) && isTimeSeedNode(source, id => nodes.find(n => n.id === id))) return asHolder(source)
    // The bake a previous drop (or a person) already made from this output.
    const fed = connections.find(c => c.fromNodeId === sourceNodeId && c.fromPortId !== undefined && isSamePortId(sourceNodeId, c.fromPortId, portId)
        && nodes.find(n => n.id === c.toNodeId)?.type === IMAGE_BAKE_NODE_TYPE && c.toPortId.includes("in-image"))
    const existing = fed ? nodes.find(n => n.id === fed.toNodeId) : undefined
    if (existing) return asHolder(existing)
    return {
        kind: "make", feed: { nodeId: sourceNodeId, portId },
        durationSec: time.naturalSec ?? STILL_DEFAULT_DURATION_SEC,
        fillsComposition: time.naturalSec === null,
    }
}

/** Whether anything feeding `nodeId` (the node included, through `portId`
 *  when it is a Subgraph) moves on Play, by the engine's own seed predicate,
 *  and the length the moving picture has by itself: the natural length every
 *  time seed declares, when they all declare the same one; null when any runs
 *  on (a Time node). A node whose length is its feed's (a Renderer) moves but
 *  casts no vote. The walk (walkUpstream) enters Subgraphs, so a node counts
 *  for its OWN time: a Subgraph moves through the seeds inside it, which the
 *  walk visits with their own lengths (#870). */
export function timeDrivenUpstream(
    nodeId: string,
    nodes: ReadonlyArray<DropNode>,
    connections: ReadonlyArray<DropConnection>,
    portId?: string,
): { driven: boolean; naturalSec: number | null } {
    let driven = false
    let runsOn = false
    let natural: number | null = null
    walkUpstream({ nodeId, portId }, nodes, connections, (n, lookup) => {
        if (!isTimeDependentNode(n) && !imageHasTimeDependentFilter(n, lookup as (id: string) => TimeQueryNode | undefined)) return
        driven = true
        if (lengthFromInputs(n)) return
        const sec = naturalDurationOfNode(n)
        if (sec === null || (natural !== null && Math.abs(sec - natural) > 1e-6)) runsOn = true
        else natural = sec
    })
    return { driven, naturalSec: driven && !runsOn ? natural : null }
}

/** The length the picture feeding an Image to Video's `in-image` has by
 *  itself, by the drop's rule (`timeDrivenUpstream`): what its Duration chip
 *  offers. A script's //@duration, a Particles Loop and a Frame's animation
 *  all count; null when nothing feeds it or the feed runs on. */
export function bakeFeedNaturalSec(
    nodeId: string,
    nodes: ReadonlyArray<DropNode>,
    connections: ReadonlyArray<DropConnection>,
): number | null {
    const feed = connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-image"))
    return feed ? timeDrivenUpstream(feed.fromNodeId, nodes, connections, feed.fromPortId).naturalSec : null
}

/** The clip length a plan lands at `timeSec` on a Timeline with `tracks`:
 *  a `make` with no natural length runs to the composition's end, or holds a
 *  still's length past it (or off the lanes, `timeSec` null). */
export function timelineDropDurationSec(
    plan: TimelineDropPlan<unknown>,
    tracks: ReadonlyArray<{ clips?: ReadonlyArray<{ timelineStart: number; duration: number }> }> | undefined,
    timeSec: number | null,
): number {
    if (plan.kind !== "make" || !plan.fillsComposition || timeSec === null) return plan.durationSec
    const rest = timelineCompositionEndSec(tracks) - timeSec
    return rest > 0.1 ? rest : plan.durationSec
}

const hasSourceGuid = (n: { params?: Record<string, unknown> }): boolean => {
    const guid = n.params?.sourceGuid
    return typeof guid === "string" && guid.length > 0
}

/** The type of the input a wire goes into, by the input's own type: the port
 *  on the node when it carries its ports (a Subgraph's dynamic ones), else its
 *  definition (a node stored inside a Subgraph carries none). */
function inputPortType(c: WalkConn, to: WalkNode): string | undefined {
    const port = c.toPortId
    if (!port) return undefined
    const own = (to as { inputs?: ReadonlyArray<{ id: string; type: string }> }).inputs?.find(p => p.id === port)
    if (own) return own.type
    const bare = toLocalPortId(to.id, port)
    return getNodeRegistry().get(to.type)?.ports.inputs.find(p => p.id === bare)?.type
}

/** A wire into an input of type video. */
export function intoVideoInput(c: WalkConn, to: WalkNode): boolean {
    return inputPortType(c, to) === "video"
}

/** A wire a picture travels: into a video input, or an image input a video
 *  can feed (a filter's, #1060). */
function intoPictureInput(c: WalkConn, to: WalkNode): boolean {
    const type = inputPortType(c, to)
    return type === "video" || type === "image"
}

/** The nearest node `holds` accepts, along video wires upstream of the
 *  source (walkUpstream: through pass-throughs such as a Monitor, and into a
 *  Subgraph through `sourcePortId` at any depth), the board node and port a
 *  Timeline wires to reach it (the holder itself on the board, else the
 *  Subgraph output the walk entered through, #873), and the chain of
 *  Subgraph ids down to the holder's level. */
function findVideoHolder<N extends { id: string; type: string; params?: Record<string, unknown> }>(
    sourceNodeId: string,
    nodes: ReadonlyArray<N>,
    connections: ReadonlyArray<{ fromNodeId: string; fromPortId?: string; toNodeId: string; toPortId: string }>,
    sourcePortId: string | undefined,
    holds: (n: N) => boolean,
): { holder: N; wire: { node: N; portId?: string }; path: readonly string[] } | null {
    const byId = new Map(nodes.map(n => [n.id, n]))
    let found: { holder: N; wire: { node: N; portId?: string }; path: readonly string[] } | null = null
    walkUpstream({ nodeId: sourceNodeId, portId: sourcePortId }, nodes, connections, (w, _lookup, entry, path) => {
        // A node stored inside a Subgraph is the same shape as data.
        const n = w as unknown as N
        if (!holds(n)) return
        if (!entry) { found = { holder: n, wire: { node: n }, path: [] }; return true }
        const carrier = byId.get(entry.nodeId)
        if (!carrier) return
        found = { holder: n, wire: { node: carrier, portId: entry.portId }, path }
        return true
    }, { follow: intoVideoInput })
    return found
}

/** Floored to minLanes. A bare count means all-video. */
export function videoTimelineHeight(tracks: ReadonlyArray<{ kind?: TrackKind }> | number): number {
    const arr = typeof tracks === "number" ? Array.from({ length: tracks }, () => ({})) : tracks
    const minLanesHeight = TIMELINE_CHROME.minLanes * TIMELINE_CHROME.laneHeight
    return TIMELINE_CHROME.rulerHeight + Math.max(minLanesHeight, computeTimelineLaneLayout(arr).lanesHeight)
}

// F also runs framed timelines' Fit. Module-level so useGraphFraming reaches
// a mounted timeline without prop-drilling.
const timelineFitRegistry = new Map<string, () => void>()
export function registerTimelineFit(nodeId: string, fit: () => void): () => void {
    timelineFitRegistry.set(nodeId, fit)
    return () => { timelineFitRegistry.delete(nodeId) }
}
export function getTimelineFit(nodeId: string): (() => void) | undefined {
    return timelineFitRegistry.get(nodeId)
}

/** The guids a node's published video names, as a Timeline pools them (a
 *  filtered video's own, #1060); none before it publishes. */
export type PublishedVideoGuids = (nodeId: string) => readonly string[]

// Read through each mounted Timeline, which holds the playback store: the
// managed-wire prune runs where no store reaches. Module-level, as the Fit.
const publishedGuidsRegistry = new Map<string, PublishedVideoGuids>()
export function registerTimelinePublishedGuids(timelineId: string, read: PublishedVideoGuids): () => void {
    publishedGuidsRegistry.set(timelineId, read)
    return () => { if (publishedGuidsRegistry.get(timelineId) === read) publishedGuidsRegistry.delete(timelineId) }
}
export function getTimelinePublishedGuids(timelineId: string): PublishedVideoGuids | undefined {
    return publishedGuidsRegistry.get(timelineId)
}

/** A Monitor (or any pass-through) has no `sourceGuid`, so walk upstream
 *  along video wires, into Subgraphs too, to the nearest node that has one.
 *  Null when none does. */
export function resolveVideoDropSource<N extends { id: string; type: string; params?: Record<string, unknown> }>(
    sourceNodeId: string,
    nodes: ReadonlyArray<N>,
    connections: ReadonlyArray<{ fromNodeId: string; fromPortId?: string; toNodeId: string; toPortId: string }>,
    sourcePortId?: string,
): N | null {
    return findVideoHolder(sourceNodeId, nodes, connections, sourcePortId, hasSourceGuid)?.holder ?? null
}

/** Managed wires whose source no clip uses any more. A wire's guids are what
 *  its node's video names when `published` knows it (a filtered video's own
 *  guid, #1060), else the guid its node or the holder behind it carries. A
 *  clip uses the wire its guid plays (resolveClipGuid: by base guid once a
 *  filter is added or removed above it); one that plays none, two sources
 *  sharing its base, keeps every wire of that base, so no guess drops one.
 *  Structural params keep this leaf module import-free. */
export function staleTimelineWireIds(
    timelineId: string,
    tracks: ReadonlyArray<{ clips?: ReadonlyArray<{ sourceGuid?: string }> }> | undefined,
    nodes: ReadonlyArray<{ id: string; type?: string; params?: unknown; subgraph?: unknown }>,
    connections: ReadonlyArray<{ id: string; fromNodeId: string; fromPortId?: string; toNodeId: string; toPortId: string; managed?: boolean }>,
    published?: PublishedVideoGuids,
): string[] {
    const byId = new Map(nodes.map(n => [n.id, n]))
    // A Subgraph carries no guid of its own: its wire's is the holder's
    // inside, through the output wired (#873).
    const guidOf = (c: { fromNodeId: string; fromPortId?: string }): string | undefined => {
        const n = byId.get(c.fromNodeId)
        const own = (n?.params as { sourceGuid?: string } | undefined)?.sourceGuid
        if (own || !n?.subgraph || !n.type) return own
        const typed = nodes.filter((x): x is { id: string; type: string; params?: Record<string, unknown> } => typeof x.type === "string")
        const holder = findVideoHolder(n.id, typed, connections, c.fromPortId, hasSourceGuid)?.holder
        return holder?.params?.sourceGuid as string | undefined
    }
    const guidsOf = (c: { fromNodeId: string; fromPortId?: string; toPortId: string }): readonly string[] => {
        const still = timelineWireGuid(c.toPortId, undefined)
        if (still) return [still]
        const named = published?.(c.fromNodeId) ?? []
        if (named.length > 0) return named
        const own = guidOf(c)
        return own ? [own] : []
    }
    const media = connections.filter(c => c.toNodeId === timelineId && isTimelineMediaPort(c.toPortId))
    const pool = new Map<string, true>()
    for (const c of media) for (const g of guidsOf(c)) pool.set(g, true)
    const used = new Set<string>()
    const unplayed: string[] = []
    for (const t of tracks ?? []) for (const clip of t.clips ?? []) {
        if (!clip.sourceGuid) continue
        const plays = resolveClipGuid(pool, clip.sourceGuid)
        if (plays) used.add(plays)
        else unplayed.push(clip.sourceGuid)
    }
    // Alone in a pool, `g` is what a clip of its base guid plays.
    const usedBy = (g: string) => used.has(g) || unplayed.some(u => resolveClipGuid(new Map([[g, true]]), u) === g)
    return media
        .filter(c => c.managed)
        .filter(c => { const gs = guidsOf(c); return gs.length > 0 && !gs.some(usedBy) })
        .map(c => c.id)
}
