// The cache behind still clips (video/still.ts): a tiny H.264 of the image
// (+ luma matte), because a descriptor references media FILES. The executor
// cannot make it (an encode finishes on a worker, outside the pass), so the
// app hands it over as instance state.
//
// A CACHE, never the stored truth: re-encoded from the live output after every
// open, undo or upstream edit; deleted when replaced or unwired.
//
// In this process's own temp folder (processCacheDir): every Magerie process
// shares the temp dir. A quit never unmounts React, so a dead pid's
// folder is swept by the next process; a file the OS swept is re-encoded.
//
// Driven by nodeComplete, not texture ids: a FRESH execute may have new
// pixels behind the same id (a paint commit). Encodes wait for the picture
// to settle and for playback to stop.
//
// Every level (#894): a Timeline inside a Subgraph is fed and encoded too,
// its picture read by path (getInteriorOutput). An inside runs as part of
// its Subgraph, so a fresh Subgraph means fresh feeds inside it. A Timeline
// on a level that is not running (a parent, while you are inside) keeps its
// files: they go only when it has left the DOCUMENT.

import { useEffect } from "react"
import {
    STILL_BAKE_FPS, STILL_BAKE_FRAMES, TIMELINE_STILLS_STATE_KEY, timelineImagePortId, bakeRaster,
} from "../video"
import type { TimelineStillSource } from "../video"
import { forEachLevel } from "../graph-model"
import type { NodeExecutionResult, NodeOutput, PlaybackStore } from "../pipeline"

/** ms after the upstream image stops changing. */
const ENCODE_DEBOUNCE_MS = 150

/** Encodes in a row that finish with no file before the hook waits for the
 *  picture to change (#895). Each one is logged; the next waits twice as long. */
const MAX_EMPTY_FINISHES = 3

/** This process's cache folder, created; dead processes' folders swept. */
const cacheDir = () => magerie.fs.processCacheDir("magerie-timeline-stills")

interface StillsEngine {
    getNodeOutput(nodeId: string, portId: string): NodeOutput | null
    /** An inside's output, by the wrapper path from this board. */
    getInteriorOutput?(path: readonly string[], nodeId: string, portId: string): NodeOutput | null
    invalidateNodeOutput(nodeId: string): void
    invalidateInteriorNode?(path: readonly string[], nodeId: string): void
    getNodeInstanceState<T>(nodeId: string, key: string): T | undefined
    setNodeInstanceState(nodeId: string, key: string, value: unknown): void
    on(eventType: "nodeComplete", callback: (result: NodeExecutionResult) => void): () => void
}

interface GraphShape {
    nodes: ReadonlyArray<{ id: string; type: string; subgraph?: unknown }>
    connections: ReadonlyArray<{ fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }>
}

interface Feed {
    timelineId: string
    port: string
    upstreamId: string
    upstreamPort: string
    /** Subgraph wrapper ids from the board down to the Timeline's level. */
    path: string[]
}

/** Keyed `<timeline>|<port>`: `graph` and every inside below it. */
function feedsOf(graph: GraphShape): Map<string, Feed> {
    const out = new Map<string, Feed>()
    forEachLevel(graph, (level, path) => {
        const timelines = new Set(level.nodes.filter(n => n.type === "videoTimeline").map(n => n.id))
        for (const c of Array.isArray(level.connections) ? level.connections : []) {
            if (!timelines.has(c.toNodeId)) continue
            const port = timelineImagePortId(c.toPortId)
            if (!port) continue
            // The connection's own port id, which every node's output answers
            // to; a Subgraph's outputs exist only prefixed (#1049).
            out.set(`${c.toNodeId}|${port}`, { timelineId: c.toNodeId, port, upstreamId: c.fromNodeId, upstreamPort: c.fromPortId, path: [...path] })
        }
    })
    return out
}

/** The path of the level holding `id`, or null. */
function pathOf(graph: GraphShape, id: string): string[] | null {
    let found: string[] | null = null
    forEachLevel(graph, (level, path) => {
        if (!found && level.nodes.some(n => n.id === id)) found = [...path]
    })
    return found
}

interface StillEntry {
    timelineId: string
    port: string
    /** Where the Timeline sits, from the board: its state is invalidated there. */
    path: string[]
    /** The picture changed since the last encode began. */
    dirty: boolean
    timer: ReturnType<typeof setTimeout> | null
    busy: boolean
    files: string[]
    /** Encodes in a row that finished with no file. */
    emptyFinishes: number
}

export function useTimelineStills(options: {
    pipelineEngine: StillsEngine | null
    /** Read for `isPlaying` only: encodes wait for the transport to stop. */
    playbackStore: PlaybackStore
    /** A ref: not reactive. */
    graphRef: { current: GraphShape }
    /** The whole document (the root, rebuilt while you are inside a
     *  Subgraph): a Timeline still in it keeps its still. Absent, the board
     *  and its insides are the document. */
    getDocumentGraph?: () => GraphShape
}): void {
    const { pipelineEngine, playbackStore, graphRef, getDocumentGraph } = options

    useEffect(() => {
        const engine = pipelineEngine
        if (!engine || !magerie.gpu) return
        const entries = new Map<string, StillEntry>()
        const fresh = new Set<string>()
        let syncQueued = false
        let disposed = false

        const deleteFiles = (files: string[]) => { for (const f of files) magerie.fs.delete(f) }

        const writeState = (timelineId: string, port: string, path: string[], still: TimelineStillSource | null) => {
            const prev = engine.getNodeInstanceState<Record<string, TimelineStillSource>>(timelineId, TIMELINE_STILLS_STATE_KEY) ?? {}
            const next = { ...prev }
            if (still) next[port] = still
            else delete next[port]
            engine.setNodeInstanceState(timelineId, TIMELINE_STILLS_STATE_KEY, next)
            // Instance state is an input the node's cache key never sees.
            if (path.length > 0 && engine.invalidateInteriorNode) engine.invalidateInteriorNode(path, timelineId)
            else engine.invalidateNodeOutput(timelineId)
        }

        /** The feeds of the running levels: the board and its insides. */
        const liveFeeds = () => feedsOf(graphRef.current)

        const encode = (key: string, entry: StillEntry) => {
            if (entry.busy) return
            if (playbackStore.isPlaying) { schedule(key, entry); return }
            const feed = liveFeeds().get(key)
            const out = !feed ? null
                : feed.path.length === 0 ? engine.getNodeOutput(feed.upstreamId, feed.upstreamPort)
                : engine.getInteriorOutput?.(feed.path, feed.upstreamId, feed.upstreamPort) ?? null
            const handle = out && out.type === "image" && out.handle.isGPU ? out.handle : null
            if (!handle) return   // the next fresh execute retries
            entry.busy = true
            entry.dirty = false
            // H.264 wants even dims, floored at 48. A still always carries
            // its matte, so one under the floor keeps its size in a clear margin.
            const { w, h } = bakeRaster(handle.width, handle.height, true)
            const dir = cacheDir()
            if (!dir) { entry.busy = false; console.warn("[stills] no cache folder"); return }
            const stem = magerie.fs.join(dir, `${entry.timelineId}-${entry.port}-${Date.now()}`)
            const colorId = magerie.video.createFrameExport(`${stem}.mp4`, w, h, STILL_BAKE_FPS)
            const matteId = colorId ? magerie.video.createFrameExport(`${stem}-matte.mp4`, w, h, STILL_BAKE_FPS) : ""
            let ok = !!colorId && !!matteId
            // The split keeps transparency: straight colour + alpha as luma.
            for (let i = 0; ok && i < STILL_BAKE_FRAMES; i++) {
                ok = magerie.video.appendFrameExportSplit(colorId, matteId, handle.textureId)
            }
            if (!ok) {
                if (colorId) magerie.video.cancelFrameExport(colorId)
                if (matteId) magerie.video.cancelFrameExport(matteId)
                entry.busy = false
                console.warn(`[stills] could not encode the still for ${entry.timelineId} ${entry.port}`)
                return
            }
            magerie.video.finishFrameExport(colorId, (colorPath) => {
                magerie.video.finishFrameExport(matteId, (mattePath) => {
                    entry.busy = false
                    const written = [colorPath, mattePath].filter(Boolean)
                    // Unmounted or unwired while encoding: this file is no one's.
                    if (disposed || entries.get(key) !== entry) {
                        deleteFiles(written)
                        return
                    }
                    // Finished with no file (#895): native stderr has the cause
                    // ("[video] frame export to <path> failed: ..."). Encode
                    // again, a bounded number of times, so one failure does
                    // not leave the still clip blank until the picture changes.
                    if (!colorPath || !mattePath) {
                        deleteFiles(written)
                        entry.emptyFinishes++
                        const which = !colorPath && !mattePath ? "colour and matte" : !colorPath ? "colour" : "matte"
                        const what = `[stills] the ${which} encode for ${entry.timelineId} ${entry.port} finished with no file`
                        if (entry.emptyFinishes < MAX_EMPTY_FINISHES) {
                            console.warn(`${what} (${entry.emptyFinishes} of ${MAX_EMPTY_FINISHES}): encoding again`)
                            schedule(key, entry, ENCODE_DEBOUNCE_MS * 2 ** entry.emptyFinishes)
                        } else {
                            console.warn(`${what} (${entry.emptyFinishes} of ${MAX_EMPTY_FINISHES}): waiting for the picture to change`)
                        }
                        return
                    }
                    entry.emptyFinishes = 0
                    const prev = engine.getNodeInstanceState<Record<string, TimelineStillSource>>(entry.timelineId, TIMELINE_STILLS_STATE_KEY)?.[entry.port]
                    writeState(entry.timelineId, entry.port, entry.path, {
                        path: colorPath, mattePath, width: handle.width, height: handle.height,
                        revision: (prev?.revision ?? 0) + 1,
                    })
                    deleteFiles(entry.files)
                    entry.files = written
                    // The picture moved on while this one encoded.
                    if (entry.dirty) schedule(key, entry)
                })
            })
        }

        const schedule = (key: string, entry: StillEntry, delayMs = ENCODE_DEBOUNCE_MS) => {
            entry.dirty = true
            if (entry.timer) clearTimeout(entry.timer)
            entry.timer = setTimeout(() => { entry.timer = null; encode(key, entry) }, delayMs)
        }

        const sync = () => {
            syncQueued = false
            const feeds = liveFeeds()
            // Read only when an entry left the running levels: rebuilding the
            // root costs a walk of the subgraph path.
            let documentFeeds: Map<string, Feed> | null = null
            const inDocument = (key: string) => {
                if (!documentFeeds) {
                    const g = getDocumentGraph?.()
                    documentFeeds = g ? feedsOf(g) : feeds
                }
                return documentFeeds.has(key)
            }
            for (const [key, entry] of entries) {
                if (feeds.has(key)) continue
                // Wired on a level that is not running: it keeps its still.
                if (inDocument(key)) {
                    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
                    continue
                }
                if (entry.timer) clearTimeout(entry.timer)
                entries.delete(key)
                deleteFiles(entry.files)
                // Unwired (an edit, so on a running level), its Timeline still
                // there: no still on that port.
                const where = pathOf(graphRef.current, entry.timelineId)
                if (where) writeState(entry.timelineId, entry.port, where, null)
            }
            for (const [key, feed] of feeds) {
                let entry = entries.get(key)
                if (!entry) {
                    entry = { timelineId: feed.timelineId, port: feed.port, path: feed.path, dirty: false, timer: null, busy: false, files: [], emptyFinishes: 0 }
                    entries.set(key, entry)
                    schedule(key, entry)
                    continue
                }
                // The path is from the board, which navigation moves.
                entry.path = feed.path
                // An inside runs as part of its Subgraph: a fresh one, fresh feeds.
                const upstreamFresh = fresh.has(feed.upstreamId) || (feed.path.length > 0 && fresh.has(feed.path[0]))
                if (upstreamFresh || (!entry.busy && entry.files.length > 0 && !magerie.fs.exists(entry.files[0]))) {
                    // New pixels upstream, or the cache file vanished under us:
                    // a fresh start for an encode that gave up.
                    entry.emptyFinishes = 0
                    schedule(key, entry)
                }
            }
            fresh.clear()
        }

        // One sync per burst of completions (a pass settles many nodes). A
        // settle from the cache counts (#1070): only a node a pass dirtied
        // settles, so it is an edit back to a picture it showed before.
        const unsubscribe = engine.on("nodeComplete", (result) => {
            fresh.add(result.nodeId)
            if (!syncQueued) {
                syncQueued = true
                setTimeout(() => { if (!disposed) sync() }, 0)
            }
        })
        cacheDir()   // sweep what dead processes left, even if nothing encodes
        sync()
        return () => {
            disposed = true
            unsubscribe()
            for (const entry of entries.values()) {
                if (entry.timer) clearTimeout(entry.timer)
                deleteFiles(entry.files)
            }
            entries.clear()
        }
    }, [pipelineEngine, playbackStore, graphRef, getDocumentGraph])
}
