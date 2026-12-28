// Flipbook frame pixels parked until their frame's session is made
// (nodeId -> frameId), as encoded PNG bytes or as a frame in the document.
//
// In memory: a frame session released past the frame-delete undo cap is
// stashed here first, and so is every frame of a node's whole store evicted
// past the shared delete depth or byte budget (#820 item 6 P3), encoded off
// the main thread (#843). In the document: a reopened document's frames
// (the open reads none of them), and evicted frames the App
// wrote into it (#844). Either way the hydration path (useFlipbookFrames)
// writes the pixels when it creates the frame's session, then clears the
// entry; a frame in the document with a location is read and decoded by a
// worker first (flipbookFrameLoads).

import type { AssetLocation } from "../document"
import type { FlipbookFrameSession, DocumentFrame } from "./types"

const pendingFrameBytes = new Map<string, Map<string, ArrayBuffer>>()

const inDocument = new Map<string, Map<string, DocumentFrame>>()
let frameReader: ((nodeId: string, frameId: string) => ArrayBuffer | null) | null = null

function parkInDocument(nodeId: string, frameId: string, frame: DocumentFrame): void {
    const perNode = pendingFrameBytes.get(nodeId)
    perNode?.delete(frameId)
    if (perNode?.size === 0) pendingFrameBytes.delete(nodeId)
    let parked = inDocument.get(nodeId)
    if (!parked) {
        parked = new Map()
        inDocument.set(nodeId, parked)
    }
    parked.set(frameId, frame)
}

/** Stashed-bytes bookkeeping: stash-origin pendingFrameBytes entries per
 *  node, oldest first, capped so a marathon delete-frame session cannot
 *  accumulate unbounded PNG buffers (each 0.2-4 MB). Doc-load parks are
 *  NOT counted here — those are consumed by hydration momentarily and
 *  must never be dropped. A dropped stash degrades exactly to the
 *  pre-park-to-bytes behavior: that frame's deep-history revive is blank. */
const MAX_STASHED_FRAMES_PER_NODE = 16
const stashedFrameIdsByNode = new Map<string, string[]>()

/** Downgrade a session about to be released to encoded PNG bytes in the
 *  doc-load parking seam. A later revive (`ensureFlipbookFrame` +
 *  `hydrateFramePixels` in useFlipbookFrames) then restores the pixels
 *  instead of handing back a blank canvas — before this, the 9th frame
 *  delete silently made the 1st delete's undo restore an EMPTY frame
 *  (flipbook redo review, finding "parked-LRU"). Runs inside undo/redo
 *  closures, so the encode cost (~25ms at 2048²) is paid per eviction
 *  step; acceptable for the >8-frame-ops-deep walks that reach it.
 *  No-op without the native encoder (CPU-only unit tests). */
export function stashFrameBytes(nodeId: string, frameId: string, entry: FlipbookFrameSession): void {
    const png = encodeFramePng(entry)
    if (!png) return
    setPendingFlipbookFrameBytes(nodeId, frameId, png)
    const stashed = stashedFrameIdsByNode.get(nodeId) ?? []
    if (!stashedFrameIdsByNode.has(nodeId)) stashedFrameIdsByNode.set(nodeId, stashed)
    const existingIdx = stashed.indexOf(frameId)
    if (existingIdx >= 0) stashed.splice(existingIdx, 1)
    stashed.push(frameId)
    while (stashed.length > MAX_STASHED_FRAMES_PER_NODE) {
        const oldest = stashed.shift()
        if (oldest !== undefined) takePendingFlipbookFrameBytes(nodeId, oldest)
    }
}

/** The frame's PNG, encoded here on the main thread (a readback and an
 *  encode: ~40 ms at 2048², ~140 ms at 4096²). Undefined without the
 *  native encoder (CPU-only unit tests) or a layer texture. */
export function encodeFramePng(entry: FlipbookFrameSession): ArrayBuffer | undefined {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu?.encodeTextureToPng) return undefined
    const tex = entry.session.layerTextureId(entry.layerId)
    if (!tex) return undefined
    const encoded = gpu.encodeTextureToPng(tex)
    // Copy out of native-owned memory (the encodeTexturePng seam's shape).
    return encoded ? new Uint8Array(encoded).slice().buffer : undefined
}

/** One frame of an evicted store, off the main thread (#843): a job for
 *  canvas.takePngResult, or 0 when it cannot (no task queue, no layer
 *  texture): encodeFramePng instead. The canvas must live until it lands. */
export function startFramePngEncode(entry: FlipbookFrameSession): number {
    const canvas = typeof magerie !== "undefined" ? magerie.canvas : undefined
    if (typeof canvas?.encodePngFromTexture !== "function") return 0
    const tex = entry.session.layerTextureId(entry.layerId)
    return tex ? canvas.encodePngFromTexture(tex) : 0
}

/** Where an evicted frame written into the document is read back from:
 *  the App's persister (#844). Null removes it. */
export function setFlipbookFrameReader(fn: ((nodeId: string, frameId: string) => ArrayBuffer | null) | null): void {
    frameReader = fn
}

/** The frame's PNG is in the document now (#844): drop the copy in memory.
 *  Reads go to the document until hydration takes it. */
export function frameBytesWrittenToDocument(nodeId: string, frameId: string): void {
    parkInDocument(nodeId, frameId, { read: () => frameReader?.(nodeId, frameId) ?? null, location: null })
}

/** A reopened document's frame: parked where it is, read
 *  by a worker from `frame.location` when its session is made. */
export function parkFlipbookFrameInDocument(nodeId: string, frameId: string, frame: DocumentFrame): void {
    parkInDocument(nodeId, frameId, frame)
}

/** Where a worker can read the frame's PNG: null when it is held in memory,
 *  not parked, or reachable only on the main thread. */
export function flipbookFrameLocation(nodeId: string, frameId: string): AssetLocation | null {
    if (pendingFrameBytes.get(nodeId)?.has(frameId)) return null
    return inDocument.get(nodeId)?.get(frameId)?.location ?? null
}

/** The frame's parked PNG while it is in memory, not one in the document:
 *  what the persister writes. */
export function frameBytesInMemory(nodeId: string, frameId: string): ArrayBuffer | undefined {
    return pendingFrameBytes.get(nodeId)?.get(frameId)
}

/** Write `textureId` (`width` x `height`) into a frame's layer, with no
 *  undo entry: a temp canvas of the store's size and clonePixels, not a raw
 *  blit into the layer, which left the COMPOSITE stale and the frame blank.
 *  False when the write was refused: the caller keeps its pixels. */
export function writeFramePixels(entry: FlipbookFrameSession, textureId: string, width: number, height: number,
                                 canvasWidth: number, canvasHeight: number): boolean {
    if (typeof magerie === "undefined" || !magerie.gpu) return false
    const temp = magerie.canvas?.create(canvasWidth, canvasHeight)
    if (temp) {
        let written = false
        const tempLayer = temp.addLayer()
        if (tempLayer) {
            magerie.gpu.blitTexture(temp.layerTextureId(tempLayer), textureId, 0, 0, 0, 0, width, height, 0, 1.0)
            // It can refuse: trust its RETURN.
            written = magerie.canvas?.clonePixels(temp.id, tempLayer, entry.session.canvasId, entry.layerId, false) === true
        }
        temp.release()
        return written
    }
    // CPU fallback (unit tests).
    const layerTex = entry.session.layerTextureId(entry.layerId)
    if (!layerTex || !magerie.gpu.hasTexture(layerTex)) return false
    magerie.gpu.blitTexture(layerTex, textureId, 0, 0, 0, 0, width, height, 0, 1.0)
    return true
}

/** Every frame of an evicted store, parked for its node's undo. Never
 *  dropped, as doc-load parks are not: the frame-delete stash cap (16 per
 *  node) silently lost the rest of a longer flipbook's frames. */
export function parkEvictedFrameBytes(nodeId: string, frames: ReadonlyMap<string, ArrayBuffer>): void {
    for (const [frameId, png] of frames) setPendingFlipbookFrameBytes(nodeId, frameId, png)
}

export function setPendingFlipbookFrameBytes(nodeId: string, frameId: string, bytes: ArrayBuffer): void {
    let perNode = pendingFrameBytes.get(nodeId)
    if (!perNode) {
        perNode = new Map()
        pendingFrameBytes.set(nodeId, perNode)
    }
    perNode.set(frameId, bytes)
}

/** Non-consuming read of a frame's parked restore bytes. The SAVE bake uses
 *  this as a data-loss tripwire: bytes still parked at bake time mean the
 *  frame's session (if any) was never hydrated — encoding it would bake a
 *  BLANK over the user's real pixels, so the bake writes these bytes
 *  instead. Hydration still consumes via takePendingFlipbookFrameBytes. */
export function peekPendingFlipbookFrameBytes(nodeId: string, frameId: string): ArrayBuffer | undefined {
    const bytes = pendingFrameBytes.get(nodeId)?.get(frameId)
    if (bytes !== undefined) return bytes
    return inDocument.get(nodeId)?.get(frameId)?.read() ?? undefined
}

/** Whether the frame has parked pixels, with no read. */
export function hasPendingFlipbookFrameBytes(nodeId: string, frameId: string): boolean {
    return pendingFrameBytes.get(nodeId)?.has(frameId) === true || inDocument.get(nodeId)?.has(frameId) === true
}

/** Whether any of the node's frames has parked pixels, with no read. */
export function hasPendingFlipbookFrames(nodeId: string): boolean {
    return (pendingFrameBytes.get(nodeId)?.size ?? 0) > 0 || (inDocument.get(nodeId)?.size ?? 0) > 0
}

/** Claim (and clear) a frame's parked restore bytes. The caller decodes and
 *  blits them onto the freshly-created frame canvas. */
export function takePendingFlipbookFrameBytes(nodeId: string, frameId: string): ArrayBuffer | undefined {
    return consumePendingFlipbookFrame(nodeId, frameId, true)
}

/** Clear a frame's parked pixels without reading them: hydration wrote
 *  them from somewhere else (a worker's read). */
export function dropPendingFlipbookFrameBytes(nodeId: string, frameId: string): void {
    consumePendingFlipbookFrame(nodeId, frameId, false)
}

function consumePendingFlipbookFrame(nodeId: string, frameId: string, read: boolean): ArrayBuffer | undefined {
    const parked = inDocument.get(nodeId)
    const frame = parked?.get(frameId)
    if (parked && frame) {
        parked.delete(frameId)
        if (parked.size === 0) inDocument.delete(nodeId)
        return read ? frame.read() ?? undefined : undefined
    }
    const perNode = pendingFrameBytes.get(nodeId)
    if (!perNode) return undefined
    const bytes = perNode.get(frameId)
    if (bytes !== undefined) {
        perNode.delete(frameId)
        if (perNode.size === 0) pendingFrameBytes.delete(nodeId)
        // Keep the stash LRU honest: a consumed entry no longer counts
        // against the per-node cap.
        const stashed = stashedFrameIdsByNode.get(nodeId)
        if (stashed) {
            const idx = stashed.indexOf(frameId)
            if (idx >= 0) stashed.splice(idx, 1)
            if (stashed.length === 0) stashedFrameIdsByNode.delete(nodeId)
        }
    }
    return bytes
}

export function clearPendingFlipbookFrames(): void {
    pendingFrameBytes.clear()
    inDocument.clear()
}

/** Doc switch: the previous document's parked and stashed bytes. */
export function forgetAllFlipbookFrameBytes(): void {
    pendingFrameBytes.clear()
    stashedFrameIdsByNode.clear()
    inDocument.clear()
}
