// Flipbook frames read and decoded on a worker.
//
// A frame parked in the open document with a location (a reopened
// document's, flipbookFrameBytes) is read and decoded off the main thread,
// uncached: the texture is copied into the frame's canvas and let go.
// useFlipbookFrames makes the frame's session only once it has landed, so no
// session is ever blank in the meantime; a stroke settles the frame first
// (settleFlipbookFrameLoads), which reads it on the main thread: one still
// loading, or one whose read failed (#935).

import { flipbookFrameLocation, hasPendingFlipbookFrames } from "./flipbookFrameBytes"
import type { FlipbookFrameLoadState, LandedFrame } from "./types"

interface FrameLoad {
    readonly token: number
    /** Undefined while in flight; null when the read, hash or decode failed. */
    landed?: LandedFrame | null
}

const loads = new Map<string, Map<string, FrameLoad>>()
let nextToken = 1

function releaseLanded(load: FrameLoad | undefined): void {
    if (load?.landed) magerie.gpu?.releaseTexture?.(load.landed.textureId)
}

function forget(nodeId: string, frameId: string): FrameLoad | undefined {
    const perNode = loads.get(nodeId)
    const load = perNode?.get(frameId)
    perNode?.delete(frameId)
    if (perNode?.size === 0) loads.delete(nodeId)
    return load
}

export function flipbookFrameLoadState(nodeId: string, frameId: string): FlipbookFrameLoadState {
    const load = loads.get(nodeId)?.get(frameId)
    if (!load) return "none"
    return load.landed === undefined ? "loading" : "settled"
}

/** Start the worker's read of a frame parked in the document. False when it
 *  cannot (held in memory, no location, no native loader): hydrate it on the
 *  main thread instead. `onSettled` runs on the main thread when it lands or
 *  fails, unless the load was cancelled first. */
export function startFlipbookFrameLoad(nodeId: string, frameId: string, onSettled: () => void): boolean {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    const at = flipbookFrameLocation(nodeId, frameId)
    if (!at || typeof gpu?.loadImageFromDocumentAsync !== "function") return false
    releaseLanded(forget(nodeId, frameId))
    const load: FrameLoad = { token: nextToken++ }
    let perNode = loads.get(nodeId)
    if (!perNode) {
        perNode = new Map()
        loads.set(nodeId, perNode)
    }
    perNode.set(frameId, load)
    gpu.loadImageFromDocumentAsync(at.path, at.id, at.hash, (result) => {
        if (loads.get(nodeId)?.get(frameId)?.token !== load.token) {
            if (result) gpu.releaseTexture?.(result.textureId)
            return
        }
        load.landed = result
        onSettled()
    }, { cache: false })
    return true
}

/** The landed texture, now the caller's to release. Undefined while in
 *  flight (the load stays) or after a failure (cleared: read it on the main
 *  thread). */
export function takeLandedFlipbookFrame(nodeId: string, frameId: string): LandedFrame | undefined {
    const load = loads.get(nodeId)?.get(frameId)
    if (!load || load.landed === undefined) return undefined
    forget(nodeId, frameId)
    return load.landed ?? undefined
}

/** Stop waiting for the frame: a landing after this is let go. */
export function cancelFlipbookFrameLoad(nodeId: string, frameId: string): void {
    releaseLanded(forget(nodeId, frameId))
}

/** Doc switch: every load belongs to the previous document. */
export function cancelAllFlipbookFrameLoads(): void {
    for (const perNode of loads.values()) for (const load of perNode.values()) releaseLanded(load)
    loads.clear()
}

/** Frames of the node still loading or landed and not yet taken. */
export function pendingFlipbookFrameLoads(nodeId: string): readonly string[] {
    return [...(loads.get(nodeId)?.keys() ?? [])]
}

// Settle bridge
//
// A stroke must land on a frame's pixels, so one starting on a node whose
// frames are still loading reads them now. usePainting asks; the hydration
// lives in useFlipbookFrames, which registers the settler (the frame
// activator's pattern).

let settler: ((nodeId: string) => void) | null = null

export function setFlipbookFrameLoadSettler(fn: ((nodeId: string) => void) | null): void {
    settler = fn
}

/** A stroke is about to land on the node: its active frame, still loading
 *  or with its pixels still parked after a failed read, is read now, on the
 *  main thread. */
export function settleFlipbookFrameLoads(nodeId: string): void {
    if (loads.has(nodeId) || hasPendingFlipbookFrames(nodeId)) settler?.(nodeId)
}
