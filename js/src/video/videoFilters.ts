// Filters on video (#1060, docs/filters-on-video-design.md). A filter fed a
// video outputs that video plus one step, "run this board region on each
// frame". The steps ride the descriptor's root `filters`; the engine joins
// their refs into each video clip's live-filter token, and the main-thread
// frame service runs each ref through the pipeline's runRegion. A ref names
// nodes, never params, so a slider drag leaves the descriptor as it was.
//
// A chain is one region: Levels into Blur replaces Levels' step with one from
// the same bound ports to Blur.

import { fnv1aHash } from "../pipeline-core"
import { clipSourceTimeAt, makeSingleClipDescriptor } from "./descriptor"
import { computeUpstreamGraphHash, nodeContentSignature } from "./graphHash"
import type { NativeRegionProbe, GraphNodeData, GraphConnectionData } from "../magerie"
import type { VideoCompositionDesc, VideoRegionRef, FedVideoInput, FedFilterLowering, RegionRunner, ProbedRegionRun, ProbedRegionRunner, FedFrameSource, FedVideoRender, VideoTrack, GraphHashNode, GraphHashConn, PortSigner } from "./types"

/** The Render button of a filter fed a video, whatever its type
 *  (useGraphPipelineSync), and the param its Render writes. */
export const RENDER_VIDEO_BUTTON = "renderVideoButton"
export const RENDERED_VIDEO_PARAM = "renderedVideo"

/** A rendered fed filter's video: its asset, with the source's sound as it
 *  plays live (a render holds pictures only, so no audio is extracted). */
export function renderedFedVideo(live: VideoCompositionDesc, render: FedVideoRender, path: string, mattePath?: string): VideoCompositionDesc {
    const asset = makeSingleClipDescriptor(
        { path, guid: render.sourceGuid, matteRef: render.matteRef || undefined, mattePath },
        { duration: render.duration, fps: render.fps, width: render.width, height: render.height, rotation: 0, hasAudio: false, codec: "avc1" },
    )
    const sound: VideoTrack[] = []
    for (const track of live.tracks) {
        const clips = track.clips
            .filter(c => (c.kind ?? track.kind) === "audio" || c.sourceRef.hasAudio !== false)
            .map(c => ({ ...c, kind: "audio" as const, filters: undefined }))
        if (clips.length > 0) sound.push({ ...track, kind: "audio", clips })
    }
    return { ...asset, tracks: [...asset.tracks, ...sound] }
}

/** A fed filter's Render stale cue: the node's own content, less the render
 *  it holds, and everything feeding it, video included. "" when the node is
 *  gone. */
export function computeFedRenderHash(nodeId: string, nodes: ReadonlyArray<GraphHashNode>, connections: ReadonlyArray<GraphHashConn>, sign: PortSigner): string {
    const node = nodes.find(n => n.id === nodeId)
    if (!node) return ""
    const { [RENDERED_VIDEO_PARAM]: _render, ...own } = node.params ?? {}
    return fnv1aHash(`${nodeContentSignature({ ...node, params: own }, sign)}|${computeUpstreamGraphHash(nodeId, nodes, connections, sign)}`)
}

/** A native graph node as graphHash signs it, its inside read from the child
 *  graph its `subgraph` names, at any depth. */
function nativeHashNode(n: GraphNodeData, depth: number): GraphHashNode {
    const child = n.subgraph && depth < 16 ? magerie.graph.get(n.subgraph) : null
    const subgraph = child
        ? { nodes: child.snapshotNodes().map(c => nativeHashNode(c, depth + 1)), connections: child.snapshotConnections() }
        : undefined
    return { id: n.id, type: n.type, params: n.params as Record<string, unknown> | undefined, subgraph }
}

/** What a fed filter's render is made from, as its lowering sees it: the
 *  computeFedRenderHash of the native graph `graphId` the lowering runs on,
 *  over the node and what feeds it. A render plays only while this matches
 *  the one it kept (the default for #1060: what you see is what you set).
 *  "" when that graph has no such node. */
export function fedFeedHash(graphId: string, nodeId: string, sign: PortSigner): string {
    const g = graphId ? magerie.graph?.get(graphId) : null
    const own = g?.getNode(nodeId)
    if (!g || !own) return ""
    const found: GraphNodeData[] = [own]
    for (const id of g.upstreamNodes(nodeId, true)) {
        const n = g.getNode(id)
        if (n) found.push(n)
    }
    const nodes = found.map(n => nativeHashNode(n, 0))
    const connections: GraphConnectionData[] = []
    for (const n of found) {
        for (const id of g.connectionsToNode(n.id)) {
            const c = g.getConnection(id)
            if (c) connections.push(c)
        }
    }
    return computeFedRenderHash(nodeId, nodes, connections, sign)
}

/** What a fed filter says when its video is a Timeline's composite (P3). */
export const COMPOSITE_INTO_FILTER = "Not yet: filter the clips before the Timeline"

export function encodeRegionRef(region: VideoRegionRef): string {
    return JSON.stringify({ g: region.g, in: region.in, out: region.out })
}

const isPair = (v: unknown): v is [string, string] =>
    Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string"

/** null for anything that is not a region ref (a filter Subgraph's node id). */
export function decodeRegionRef(ref: string): VideoRegionRef | null {
    if (!ref.startsWith("{")) return null
    try {
        const v = JSON.parse(ref) as { g?: unknown; in?: unknown; out?: unknown }
        if (typeof v.g !== "string" || !Array.isArray(v.in) || !v.in.every(isPair) || !isPair(v.out)) return null
        return { g: v.g, in: v.in, out: v.out }
    } catch {
        return null
    }
}

/** One step on one frame, bound at each of the region's entry ports. */
export function runRegionStep(run: RegionRunner, region: VideoRegionRef, frameTextureId: string,
    width: number, height: number, time: number): string | undefined {
    return run(region.g, regionBindings(region, frameTextureId, width, height), region.out[0], region.out[1], width, height, time)
}

function regionBindings(region: VideoRegionRef, frameTextureId: string, width: number, height: number) {
    return region.in.map(([nodeId, portId]) => ({ nodeId, portId, textureId: frameTextureId, width, height }))
}

/** The enabled region steps of a filtered video, in order. */
export function videoRegionSteps(desc: VideoCompositionDesc): VideoRegionRef[] {
    const steps: VideoRegionRef[] = []
    for (const f of desc.filters ?? []) {
        if (f.enabled === false) continue
        const region = decodeRegionRef(f.ref)
        if (region) steps.push(region)
    }
    return steps
}

/** The frame a filtered video shows at `time`: its one video clip (a
 *  composite is refused before it gets here), with `time` clamped into the
 *  clip. Undefined without a video clip. */
export function fedFrameSource(desc: VideoCompositionDesc, time: number): FedFrameSource | undefined {
    for (const track of desc.tracks) {
        for (const clip of track.clips) {
            if ((clip.kind ?? track.kind) === "audio" || clip.duration <= 0) continue
            const lastFrame = desc.fps > 0 ? 1 / desc.fps : 0
            const end = clip.timelineStart + Math.max(0, clip.duration - lastFrame)
            const at = Math.min(Math.max(time, clip.timelineStart), end)
            return { clip, sourceTime: clipSourceTimeAt(clip, at), clipTime: at - clip.timelineStart }
        }
    }
    return undefined
}

/** The start of the frame `time` falls in, on the video's frame grid. */
export function frameStartTime(desc: VideoCompositionDesc, time: number): number {
    return desc.fps > 0 ? Math.floor(time * desc.fps + 1e-6) / desc.fps : time
}

/** `steps` run in order on a frame (borrowed). The result is the caller's
 *  and every intermediate is released; with no steps it is the frame itself,
 *  retained for the caller. Undefined when a step gives nothing. */
export function runRegionSteps(run: RegionRunner, steps: readonly VideoRegionRef[], frameTextureId: string,
    width: number, height: number, time: number): string | undefined {
    if (steps.length === 0) {
        magerie.gpu?.retainTexture(frameTextureId)
        return frameTextureId
    }
    let current: string | undefined
    try {
        for (const step of steps) {
            const out = runRegionStep(run, step, current ?? frameTextureId, width, height, time)
            if (current) magerie.gpu?.releaseTexture(current)
            current = out
            if (!out) return undefined
        }
        const result = current
        current = undefined
        return result
    } finally {
        if (current) magerie.gpu?.releaseTexture(current)
    }
}

/** runRegionSteps, also handing back what entered each probed input in the
 *  LAST step (an input readout's picture: a fed Levels' histogram). Every
 *  texture is the caller's; with no steps nothing is probed. */
export function runRegionStepsProbed(run: ProbedRegionRunner, steps: readonly VideoRegionRef[], frameTextureId: string,
    width: number, height: number, time: number, probes: NativeRegionProbe[]): ProbedRegionRun {
    const plain: RegionRunner = (...args) => run(...args, [])?.textureId || undefined
    const none = (textureId?: string): ProbedRegionRun => ({ textureId, probes: probes.map(() => undefined) })
    const last = steps[steps.length - 1]
    if (!last) return none(runRegionSteps(plain, steps, frameTextureId, width, height, time))
    const lead = runRegionSteps(plain, steps.slice(0, -1), frameTextureId, width, height, time)
    if (!lead) return none()
    try {
        const out = run(last.g, regionBindings(last, lead, width, height), last.out[0], last.out[1], width, height, time, probes)
        return { textureId: out?.textureId || undefined, probes: probes.map((_, i) => out?.probes[i] || undefined) }
    } finally {
        magerie.gpu?.releaseTexture(lead)
    }
}

/** `<nodeId>-<port>` to `<port>`; a short id passes through. */
function shortPortId(nodeId: string, portId: string): string {
    const prefix = `${nodeId}-`
    return portId.startsWith(prefix) ? portId.slice(prefix.length) : portId
}

/** Filtering each clip and then compositing is not filtering the composite,
 *  for anything nonlinear: so a composite is refused until P3. */
function isCompositeVideo(desc: VideoCompositionDesc): boolean {
    if (desc.composite === true) return true
    let videoClips = 0
    for (const track of desc.tracks) {
        for (const clip of track.clips) {
            if ((clip.kind ?? track.kind) !== "audio") videoClips++
        }
    }
    return videoClips > 1
}

/** Without its last step when that step ends at the wire's source (a chain
 *  goes on), with the ports it binds; otherwise as it is, bound here. */
function splitInput(nodeId: string, graphId: string, input: FedVideoInput): { base: VideoCompositionDesc; bindings: Array<[string, string]> } {
    const steps = input.descriptor.filters ?? []
    const last = steps.length > 0 ? decodeRegionRef(steps[steps.length - 1].ref) : null
    if (last && last.g === graphId && last.out[0] === input.fromNodeId
        && last.out[1] === shortPortId(input.fromNodeId, input.fromPortId)) {
        const base: VideoCompositionDesc = { ...input.descriptor, filters: steps.slice(0, -1) }
        if (base.filters!.length === 0) delete base.filters
        return { base, bindings: last.in }
    }
    return { base: input.descriptor, bindings: [[nodeId, shortPortId(nodeId, input.toPortId)]] }
}

/** The fed filter's outputs: on each image output, the first video input's
 *  video with one region step from where the frame enters to that output.
 *  Another input carrying the same video (the two arms of one source) binds
 *  the frame too; a different video is P3 and reads as a missing image. */
export function lowerFedFilter(
    nodeId: string,
    graphId: string,
    inputs: readonly FedVideoInput[],
    imageOutputPortIds: readonly string[],
): FedFilterLowering {
    if (inputs.length === 0) return { outputs: [] }
    const first = splitInput(nodeId, graphId, inputs[0])
    if (isCompositeVideo(first.base)) return { error: COMPOSITE_INTO_FILTER }
    const baseJson = JSON.stringify(first.base)
    const bindings = [...first.bindings]
    for (const input of inputs.slice(1)) {
        const other = splitInput(nodeId, graphId, input)
        if (JSON.stringify(other.base) !== baseJson) continue
        for (const pair of other.bindings) {
            if (!bindings.some(b => b[0] === pair[0] && b[1] === pair[1])) bindings.push(pair)
        }
    }
    const steps = first.base.filters ?? []
    return {
        outputs: imageOutputPortIds.map(portId => ({
            portId,
            descriptor: {
                ...first.base,
                filters: [...steps, { ref: encodeRegionRef({ g: graphId, in: bindings, out: [nodeId, shortPortId(nodeId, portId)] }) }],
            },
        })),
    }
}

const FILTERED_GUID_SEP = "~f"

/** The guid a video goes by in a Timeline's source pool: its source's when
 *  unfiltered, else that plus a key of where its filters take the frame in.
 *  So a source and a filtered copy of it are two sources, and the key holds
 *  while filters are added below the first. */
export function filteredSourceGuid(guid: string, desc: VideoCompositionDesc): string {
    const steps = desc.filters ?? []
    if (steps.length === 0) return guid
    const entries = steps.map(s => decodeRegionRef(s.ref)?.in.map(p => p.join("/")).join(",") ?? s.ref).join(";")
    return `${guid}${FILTERED_GUID_SEP}${fnv1aHash(entries)}`
}

export const baseSourceGuid = (guid: string): string => {
    const at = guid.indexOf(FILTERED_GUID_SEP)
    return at < 0 ? guid : guid.slice(0, at)
}

/** The pool guid a clip plays: its own, else the one source with the same
 *  base guid (a filter was added or removed above it since it was placed). */
export function resolveClipGuid(byGuid: ReadonlyMap<string, unknown>, guid: string): string | undefined {
    if (byGuid.has(guid)) return guid
    const base = baseSourceGuid(guid)
    let found: string | undefined
    for (const g of byGuid.keys()) {
        if (baseSourceGuid(g) !== base) continue
        if (found !== undefined) return undefined   // two candidates: no guess
        found = g
    }
    return found
}
