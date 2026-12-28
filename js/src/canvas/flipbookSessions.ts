// Flipbook per-frame canvas store (#469 Phase 1).
//
// A Flipbook node owns one native Canvas PER FRAME; only the ACTIVE frame's
// session is registered under the node id in paintSessionRegistry, so the
// whole painting stack (usePainting stroke routing, save flow, tools) sees
// a flipbook exactly like an Image node with a single-layer canvas. Flipping
// frames = swapping which session is registered (and which entry sits in
// usePainting's nativeSessionsRef — the useFlipbookFrames hook owns that
// side; this module is pure session bookkeeping, no React).
//
// Lifecycle (the node's store is a paint-session directory entry, #820
// item 6 P3; paintSessionDirectory.ts):
//   - Frame delete PARKS the session (undo restores pixels intact);
//     parked frames are LRU-capped per node.
//   - Node delete parks the whole per-node store as a zombie (delete ->
//     undo revives every frame), at the delete depth every node shares.
//   - Doc-load restore parks encoded PNG bytes per (node, frame); the
//     hydration path (useFlipbookFrames) decodes and blits them when it
//     creates the frame's session, then clears the entry
//     (flipbookFrameBytes.ts, where frames past an undo cap go too).
//
// Consumers borrow sessions: never release a session obtained here, and
// re-resolve rather than caching across awaits.

import type { FlipbookFrameSession, FlipbookNodeSessions } from "./types"
import { createNativeStrokeSession } from "./nativePainting"
import { registerPaintSession } from "./paintSessionRegistry"
import { acquireFlipbookEntry, getFlipbookEntry, releaseFlipbookEntries } from "./paintSessionDirectory"
import {
    stashFrameBytes, peekPendingFlipbookFrameBytes, hasPendingFlipbookFrameBytes, setPendingFlipbookFrameBytes, forgetAllFlipbookFrameBytes,
} from "./flipbookFrameBytes"
import { cancelAllFlipbookFrameLoads } from "./flipbookFrameLoads"
import { setFlipbookFrameSource } from "../image-array"

/** Deleted frames kept restorable per node before the oldest is released. */
const MAX_PARKED_FRAMES = 8

// Store lifecycle

/** Get-or-create the per-node store, reviving a zombie or one still
 *  evicting (node delete -> undo) or taking back a handed one (a board
 *  remount). Width/height apply only
 *  at creation — frame canvas dims are fixed for the node's life in v1.
 *  Undefined when an Image entry holds the id. */
export function ensureFlipbookSessions(nodeId: string, width: number, height: number): FlipbookNodeSessions | undefined {
    return acquireFlipbookEntry(nodeId, () => ({
        width,
        height,
        frames: new Map(),
        parked: new Map(),
        activeFrameId: null,
        contentRevision: 0,
        thumbRevision: 0,
    }))?.store
}

/** The node's store while it is on the board (live or handed), not while
 *  its delete is parked or evicting. */
export function getFlipbookSessions(nodeId: string): FlipbookNodeSessions | undefined {
    const e = getFlipbookEntry(nodeId)
    return e && (e.state === "live" || e.state === "handed") ? e.store : undefined
}

/** Doc switch: release everything — stores in every state, pending bytes,
 *  frames still loading. Canvases belong to the previous document's world. */
export function releaseAllFlipbookSessions(): void {
    releaseFlipbookEntries()
    forgetAllFlipbookFrameBytes()
    cancelAllFlipbookFrameLoads()
}

// Frame lifecycle

/** Get-or-create the native canvas for a frame. Revives a parked (deleted)
 *  frame's session when present — pixel-intact frame-delete undo. Returns
 *  undefined when `magerie.canvas` is unavailable (CPU-only unit tests). */
export function ensureFlipbookFrame(nodeId: string, frameId: string): FlipbookFrameSession | undefined {
    const store = getFlipbookSessions(nodeId)
    if (!store) return undefined
    let entry = store.frames.get(frameId)
    if (entry) return entry
    const parked = store.parked.get(frameId)
    if (parked) {
        store.parked.delete(frameId)
        store.frames.set(frameId, parked)
        store.thumbRevision++
        return parked
    }
    const session = createNativeStrokeSession(store.width, store.height)
    if (!session) return undefined
    const layerId = session.addLayer()
    entry = { session, layerId }
    store.frames.set(frameId, entry)
    store.thumbRevision++
    return entry
}

export function getFlipbookFrame(nodeId: string, frameId: string): FlipbookFrameSession | undefined {
    return getFlipbookSessions(nodeId)?.frames.get(frameId)
}

/** Frame delete: park the session for undo (LRU-capped; eviction encodes
 *  the frame to bytes, then releases the canvas). */
export function parkFlipbookFrame(nodeId: string, frameId: string): void {
    const store = getFlipbookSessions(nodeId)
    if (!store) return
    const entry = store.frames.get(frameId)
    if (!entry) return
    store.frames.delete(frameId)
    store.parked.delete(frameId)
    store.parked.set(frameId, entry)
    while (store.parked.size > MAX_PARKED_FRAMES) {
        const oldestKey = store.parked.keys().next().value
        if (oldestKey === undefined) break
        const oldest = store.parked.get(oldestKey)
        if (oldest) {
            stashFrameBytes(nodeId, oldestKey, oldest)
            oldest.session.release()
        }
        store.parked.delete(oldestKey)
    }
}

/** Copy one frame's pixels onto another (duplicate-frame). Both sessions
 *  must exist. Uses the native cross-canvas clonePixels (atomic snapshot +
 *  replace); the destination canvas's own undo entry is irrelevant — frame
 *  ops are undone by parking/reviving whole frames, never by walking a
 *  fresh canvas's paint history. */
export function copyFlipbookFramePixels(nodeId: string, srcFrameId: string, dstFrameId: string): boolean {
    const store = getFlipbookSessions(nodeId)
    if (!store) return false
    const src = store.frames.get(srcFrameId)
    const dst = store.frames.get(dstFrameId)
    if (!src || !dst) return false
    if (typeof magerie === "undefined" || !magerie.canvas) return false
    magerie.canvas.clonePixels(src.session.canvasId, src.layerId, dst.session.canvasId, dst.layerId)
    return true
}

/** Paste / duplicate: the copy (same frame ids, new node id) starts with
 *  the source's pixels. A frame with a canvas, live or parked by a delete
 *  (cut then paste), is cloned on the GPU into the copy's own store; one
 *  still waiting as bytes (a reopened document, an evicted store, a
 *  Flipbook inside a Subgraph nobody entered) hands the copy the same bytes,
 *  which its hydration decodes. Returns the frames copied. */
export function copyFlipbookFrames(srcNodeId: string, destNodeId: string, frameIds: readonly string[]): number {
    const src = getFlipbookEntry(srcNodeId)?.store
    const canvas = typeof magerie !== "undefined" ? magerie.canvas : undefined
    let copied = 0
    for (const frameId of frameIds) {
        const from = src?.frames.get(frameId)
        if (from && src && canvas) {
            const store = ensureFlipbookSessions(destNodeId, src.width, src.height)
            const to = store ? ensureFlipbookFrame(destNodeId, frameId) : undefined
            if (to) {
                canvas.clonePixels(from.session.canvasId, from.layerId, to.session.canvasId, to.layerId)
                copied++
            }
            continue
        }
        const bytes = peekPendingFlipbookFrameBytes(srcNodeId, frameId)
        if (bytes) {
            setPendingFlipbookFrameBytes(destNodeId, frameId, bytes)
            copied++
        }
    }
    return copied
}

/** Make a frame the paint target: registers its session under the node id
 *  in paintSessionRegistry (save flow + app drivers resolve it there) and
 *  records it as active. The React-side swap (usePainting's
 *  nativeSessionsRef + params.activeFrame) is the hook's job. */
export function activateFlipbookFrame(nodeId: string, frameId: string): FlipbookFrameSession | undefined {
    const entry = ensureFlipbookFrame(nodeId, frameId)
    if (!entry) return undefined
    const store = getFlipbookSessions(nodeId)!
    store.activeFrameId = frameId
    registerPaintSession(nodeId, entry.session)
    return entry
}

export function getActiveFlipbookFrame(nodeId: string): FlipbookFrameSession | undefined {
    const store = getFlipbookSessions(nodeId)
    if (!store || !store.activeFrameId) return undefined
    return store.frames.get(store.activeFrameId)
}

const frameReadyListeners = new Set<(nodeId: string) => void>()

/** One of the node's frames has its pixels now (a reopened document's frame
 *  landed): readers that found no frame look again. */
export function notifyFlipbookFrameReady(nodeId: string): void {
    for (const listener of [...frameReadyListeners]) listener(nodeId)
}

/** Bump the node's in-memory content revision (any pixel or frame-list
 *  mutation). Phase 3's stale badge compares this to params.bakeRevision. */
export function bumpFlipbookRevision(nodeId: string): void {
    const store = getFlipbookSessions(nodeId)
    if (store) {
        store.contentRevision++
        store.thumbRevision++
    }
}

/** True when the flipbook holds NO user content: exactly one frame, no
 *  parked restore bytes (a doc load / GIF import parks content there before
 *  hydration), and a blank (or absent) frame canvas. Gate for destructive
 *  conveniences like auto-import-on-wire — when this is false, replacing
 *  frames MUST stay an explicit user action.
 *
 *  The canvas probe uses computeHistogram (skips fully transparent pixels:
 *  all-zero bins = untouched layer) because a LOADED painted flipbook has
 *  live pixels but no runtime markers — its parked bytes were consumed at
 *  hydration and contentRevision restarts at 0. When the probe is
 *  unavailable, reports NOT pristine: never risk content to save a click. */
export function isFlipbookContentPristine(nodeId: string, frames: ReadonlyArray<{ id: string }>): boolean {
    if (frames.length !== 1) return false
    const frameId = frames[0]?.id
    if (!frameId) return false
    if (hasPendingFlipbookFrameBytes(nodeId, frameId)) return false
    const entry = getFlipbookFrame(nodeId, frameId)
    if (!entry) return true // no session yet: a brand-new node
    const tex = entry.session.layerTextureId(entry.layerId)
    if (!tex) return true
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    const hist = gpu?.computeHistogram?.(tex)
    if (!hist) return false
    return hist.every(v => v === 0)
}

// Frame activation bridge
//
// Undo/redo of a stroke made on a non-active frame must first flip TO that
// frame (classic tool behavior) — but the full flip is a React-side concern
// (params.activeFrame + usePainting's nativeSessionsRef swap). The
// useFlipbookFrames hook registers the activator; non-React callers (the
// paint Action's revert/apply) request activation through it.

let frameActivator: ((nodeId: string, frameId: string) => void) | null = null

export function setFlipbookFrameActivator(fn: ((nodeId: string, frameId: string) => void) | null): void {
    frameActivator = fn
}

export function requestFlipbookFrameActivation(nodeId: string, frameId: string): void {
    frameActivator?.(nodeId, frameId)
}

// The execution tier (the Flipbook node's output, image-array's materializer)
// reads live frames through image-array's slot (#926 A3).
setFlipbookFrameSource({
    contentRevision: nodeId => getFlipbookSessions(nodeId)?.contentRevision,
    frameTextureId: (nodeId, frameId) => {
        const f = getFlipbookFrame(nodeId, frameId)
        return f ? f.session.layerTextureId(f.layerId) : undefined
    },
    subscribeFrameReady: (listener) => {
        frameReadyListeners.add(listener)
        return () => { frameReadyListeners.delete(listener) }
    },
})
