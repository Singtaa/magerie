// What a Subgraph's inside receives when it is entered (#885).
//
// A Subgraph's input proxy is an Image node fed by the parent on the board's
// pass. Entered, the inside is a level of its own and the proxy has no feed,
// so it shows the picture it keeps: seeded here from what the board's last
// pass fed it, the interior table's row for this Subgraph (the pipeline's
// root is the person's level, so the row's path is the Subgraph's id alone).
// A bare-id entry would not do: every run of the child graph (a filter run,
// an instance) shares those. The proxy's own entries go, and an earlier
// visit's untouched layer bootstrap with them, so it runs on the seed instead
// of showing the picture that visit kept.
//
// A Subgraph fed a video has no rows: its region runs the inside on each
// frame, never the board's pass (#1060). Its proxies are seeded from the
// board instead: a side input with what feeds it now, the video's slot with
// the frame entering it at the moment its board preview shows (its fed
// position: a Flipbook's frame, the paused Monitor or Timeline it plays
// into, else the board clock). That frame is decoded (from
// the proxy file when there is one), then the steps of any filter before the
// Subgraph run on it. Both must happen before the swap, while the board's
// regions can still run, so the seed returns a promise the step in waits on.
// The seed holds the frame at entry, as a row holds the board's last pass:
// step out and in again to see another.

import { videoFedNodeIds } from "../graph-model"
import type { Graph, GraphNode } from "../graph-model"
import { readFedPosition } from "../pipeline"
import type { NativePipelineEngine, NodeOutput, PlaybackStore } from "../pipeline"
import type { EnteredBoard, EnteredSeedEntry } from "./types"
import { followsInput, seedFedImagePicture } from "../nodes"
import type { ImageParams } from "../node-types"
import { fedFrameSource, fedPositionOf, frameStartTime, runRegionSteps, videoRegionSteps } from "../video"
import type { VideoCompositionDesc } from "../video"

type Engine = Pick<NativePipelineEngine,
    "getInteriorOutput" | "getNodeInstanceState" | "setNodeInstanceState" | "invalidateNodeOutput" | "getNodeOutput" | "runRegion">

/** Undefined when the seed is done; a promise when the step in waits for a
 *  video's frame. It never rejects: a frame that fails leaves its proxy as
 *  it was. */
export function seedEnteredInputs(engine: Engine, subgraphNodeId: string, inside: Graph,
    board?: EnteredBoard, entry?: EnteredSeedEntry): Promise<void> | undefined {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu) return undefined
    const proxies = inputProxies(inside)
    const feeds = board ? proxies.map(node => ({ node, feed: boardFeed(engine, board, subgraphNodeId, node.id) })) : []
    const videos = feeds.filter(f => f.feed?.type === "video")
    if (videos.length === 0) {
        for (const node of proxies) {
            const fed = engine.getInteriorOutput([subgraphNodeId], node.id, "out-image")
            if (fed?.type === "image" && fed.handle.isGPU) seed(engine, node, fed.handle.textureId)
        }
        return undefined
    }
    const seedSides = () => {
        for (const { node, feed } of feeds) {
            if (feed?.type === "image" && feed.handle.isGPU) seed(engine, node, feed.handle.textureId)
        }
    }
    if (!board || entry?.now) {
        seedSides()
        return undefined
    }
    return Promise.all(videos.map(({ feed }) => {
        const desc = (feed as Extract<NodeOutput, { type: "video" }>).descriptor
        return enteringFrame(engine, desc, board.timeOf(desc))
    }))
        .then(frames => {
            if (entry?.stillWanted() !== false) {
                seedSides()
                videos.forEach(({ node }, i) => { if (frames[i]) seed(engine, node, frames[i]!) })
            }
            for (const frame of frames) if (frame) gpu.releaseTexture(frame)
        })
}

/** The board as the step into `subgraphNodeId` reads it: its wires, and
 *  the moment a video entering it shows, read as its board preview reads it
 *  (video/fedPosition.ts, pipeline readFedPosition). A playhead with nothing
 *  to read yet is the start, as in the preview. */
export function enteredBoard(graph: Graph, store: PlaybackStore, subgraphNodeId: string): EnteredBoard {
    const fed = videoFedNodeIds(graph.nodes, graph.connections, followsInput)
    const position = fedPositionOf(graph.nodes, graph.connections, subgraphNodeId, fed)
    return {
        connections: graph.connections,
        timeOf: (desc) => readFedPosition(store, position, fedFrameSource(desc, 0)?.clip.sourceRef.guid)?.time ?? 0,
    }
}

/** Exported inputs: fed from outside, feeding the inside. */
function inputProxies(inside: Graph): GraphNode[] {
    return inside.nodes.filter(node => node.type === "image" && node.exported
        && !inside.connections.some(c => c.toNodeId === node.id)
        && inside.connections.some(c => c.fromNodeId === node.id))
}

/** What the board wires into the Subgraph's slot for `proxyId`, now. */
function boardFeed(engine: Engine, board: EnteredBoard, subgraphNodeId: string, proxyId: string): NodeOutput | null {
    const slot = `in-${proxyId}`
    const wire = board.connections.find(c => c.toNodeId === subgraphNodeId
        && (c.toPortId === slot || c.toPortId === `${subgraphNodeId}-${slot}`))
    return wire ? engine.getNodeOutput(wire.fromNodeId, wire.fromPortId) : null
}

function seed(engine: Engine, node: GraphNode, textureId: string): void {
    seedFedImagePicture(node.params as ImageParams | undefined, {
        get: key => engine.getNodeInstanceState(node.id, key),
        set: (key, value) => engine.setNodeInstanceState(node.id, key, value),
    }, magerie.gpu!, textureId)
    engine.invalidateNodeOutput(node.id)
}

/** The frame `desc` shows at `time`, at its own size, with the steps of
 *  each filter before the Subgraph run on it: the caller's to release.
 *  Uncolored by a matte, which applies after every step in playback. */
function enteringFrame(engine: Engine, desc: VideoCompositionDesc, time: number): Promise<string | undefined> {
    const source = fedFrameSource(desc, frameStartTime(desc, time))
    const ref = source?.clip.sourceRef
    const path = ref ? (ref.proxyPath || ref.path) : undefined
    if (!source || !path) return Promise.resolve(undefined)
    const maxDim = Math.max(desc.width, desc.height)
    return new Promise(resolve => {
        magerie.video.thumbnail(path, source.sourceTime, maxDim, (decoded) => {
            if (!decoded) return resolve(undefined)
            try {
                resolve(runRegionSteps((...run) => engine.runRegion(...run), videoRegionSteps(desc), decoded.textureId,
                    decoded.width, decoded.height, source.clipTime))
            } catch {
                resolve(undefined)
            } finally {
                magerie.gpu?.releaseTexture(decoded.textureId)
            }
        })
    })
}
