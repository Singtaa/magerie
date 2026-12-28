// The paint a copy put on the clipboard (#894 sweep).
//
// Cmd+C takes the pixels themselves, not the sources' live state (each
// layer's paint texture, each Flipbook frame's session): File > Open keeps
// the clipboard and drops both, so live state pasted into another document
// arrives blank. The pixels are a GPU copy of each
// layer and frame while the copies fit the budget, the rest as PNG bytes in
// CPU memory, encoded off the main thread (canvas.encodePngFromTexture: its
// readback is queued behind the GPU work already submitted, so a later stroke
// cannot reach it, and Cmd+C stays instant). Pixels not loaded yet (a layer
// the open staged, a frame parked as bytes) carry their saved bytes. The next
// copy replaces all of it.
//
// A paste of that package reads these, and only these: a copy is a snapshot.
// One whose encode has not landed yet waits for it (canvas.waitPngResult):
// the readbacks were queued at Cmd+C, so a source a document switch released
// since is not needed, and the paste is complete when it returns.

import type { NodePackage, PackagedNode } from "../document"
import {
    getFlipbookEntry,
    ensureFlipbookSessions,
    ensureFlipbookFrame,
    writeFramePixels,
    peekPendingFlipbookFrameBytes,
    setPendingFlipbookFrameBytes,
} from "../canvas"
import type { ClipboardPaintStats } from "./types"

/** The GPU memory the clipboard's copies may hold; past it they are PNG. A
 *  100-frame Flipbook at 2048 is 1.6 GB of VRAM, which must not sit there. */
const CLIPBOARD_PAINT_GPU_BUDGET = 256 * 1024 * 1024

interface PaintCopy {
    width: number
    height: number
    /** A GPU copy, inside the budget. */
    texture?: string
    /** An off-main PNG encode still running (canvas.takePngResult). */
    job?: number
    png?: ArrayBuffer
}

interface ClipboardPaint {
    pkg: NodePackage
    /** `${nodeId}\n${stateKey}`, the key paintCanvasTextureId[:<layerId>] */
    layers: Map<string, PaintCopy>
    /** `${nodeId}\n${frameId}` */
    frames: Map<string, PaintCopy>
    /** A Flipbook's frame canvas size, from its sessions at the copy. */
    frameCanvas: Map<string, { width: number; height: number }>
    gpuBytes: number
}

export interface ClipboardPaintSources {
    getNodeInstanceState: <T>(nodeId: string, key: string) => T | undefined
    /** The open document's bytes for an `assets/` ref. */
    readAsset: (ref: string) => ArrayBuffer | null
}

let current: ClipboardPaint | null = null
/** Encodes of a replaced copy: each is taken once it lands, so none is left
 *  natively. */
const orphanJobs = new Set<number>()
let budget = CLIPBOARD_PAINT_GPU_BUDGET
let poll: ReturnType<typeof setTimeout> | null = null
/** How often the encodes are polled while any is running. */
const POLL_MS = 16
/** The longest a paste waits for one copy's encode; past it, that copy
 *  reads the source's live state. */
const PASTE_WAIT_MS = 10000

const LAYER_KEY = "paintCanvasTextureId"
const STAGED_KEY = "canvasDataAssetId"

function forEachPackagedNode(nodes: readonly PackagedNode[], visit: (node: PackagedNode) => void): void {
    for (const node of nodes) {
        visit(node)
        if (node.subgraph) forEachPackagedNode(node.subgraph.nodes, visit)
    }
}

/** The instance-state keys a node's paint lives under: one per layer, or the
 *  single key of a node without layers. */
function paintKeys(node: PackagedNode): string[] {
    const layers = node.params.layers
    if (!Array.isArray(layers) || layers.length === 0) return [LAYER_KEY]
    return layers.flatMap(l => (l && typeof l.id === "string" ? [`${LAYER_KEY}:${l.id}`] : []))
}

function frameIdsOf(node: PackagedNode): string[] {
    const frames = node.params.frames
    if (!Array.isArray(frames)) return []
    return frames.flatMap(f => (f && typeof f.id === "string" ? [f.id] : []))
}

function copyOf(snap: ClipboardPaint, textureId: string): PaintCopy | null {
    const gpu = magerie.gpu
    if (!gpu?.hasTexture(textureId)) return null
    const size = gpu.getTextureSize(textureId)
    if (!size) return null
    const bytes = size.width * size.height * 4
    if (snap.gpuBytes + bytes <= budget) {
        const transparent = gpu.createBlankTexture(size.width, size.height, 0, 0, 0, 0)
        const texture = gpu.blendTextures(textureId, transparent, 0, 1.0)
        gpu.releaseTexture(transparent)
        if (texture) {
            snap.gpuBytes += bytes
            return { ...size, texture }
        }
    }
    const job = typeof magerie.canvas?.encodePngFromTexture === "function" ? magerie.canvas.encodePngFromTexture(textureId) : 0
    if (job) return { ...size, job }
    // No off-main encode for this texture (a float format, no task queue).
    const png = gpu.encodeTextureToPng(textureId)
    return png ? { ...size, png: png.slice().buffer } : null
}

/** Cmd+C put `pkg` on the clipboard: keep the paint of every node in it, at
 *  any depth, in place of the previous copy's. */
export function keepClipboardPaint(pkg: NodePackage, sources: ClipboardPaintSources): void {
    clearClipboardPaint()
    if (typeof magerie === "undefined" || !magerie.gpu) return
    const snap: ClipboardPaint = { pkg, layers: new Map(), frames: new Map(), frameCanvas: new Map(), gpuBytes: 0 }
    current = snap
    forEachPackagedNode(pkg.nodes, (node) => {
        for (const key of paintKeys(node)) {
            const texture = sources.getNodeInstanceState<string>(node.id, key)
            let copy = texture ? copyOf(snap, texture) : null
            if (!copy) {
                // Staged by the open and not decoded yet: its saved bytes.
                const staged = sources.getNodeInstanceState<string>(node.id, key.replace(LAYER_KEY, STAGED_KEY))
                const png = staged ? sources.readAsset(staged) : null
                if (png) copy = { width: 0, height: 0, png }
            }
            if (copy) snap.layers.set(`${node.id}\n${key}`, copy)
        }
        if (node.type !== "flipbook") return
        const store = getFlipbookEntry(node.id)?.store
        if (store) snap.frameCanvas.set(node.id, { width: store.width, height: store.height })
        for (const frameId of frameIdsOf(node)) {
            const frame = store?.frames.get(frameId)
            const texture = frame?.session.layerTextureId(frame.layerId)
            let copy = texture ? copyOf(snap, texture) : null
            if (!copy) {
                const png = peekPendingFlipbookFrameBytes(node.id, frameId)
                if (png) copy = { width: 0, height: 0, png }
            }
            if (copy) snap.frames.set(`${node.id}\n${frameId}`, copy)
        }
    })
    schedulePoll()
}

/** Drop the kept paint (the next copy does). */
export function clearClipboardPaint(): void {
    if (!current) return
    for (const copy of [...current.layers.values(), ...current.frames.values()]) {
        if (copy.texture) magerie.gpu?.releaseTexture(copy.texture)
        if (copy.job) orphanJobs.add(copy.job)
    }
    current = null
    schedulePoll()
}

function hasRunningJobs(): boolean {
    if (orphanJobs.size > 0) return true
    if (!current) return false
    for (const copy of current.layers.values()) if (copy.job) return true
    for (const copy of current.frames.values()) if (copy.job) return true
    return false
}

function schedulePoll(): void {
    if (!poll && hasRunningJobs()) poll = setTimeout(pollEncodes, POLL_MS)
}

/** Take what has landed. A failed encode leaves its copy empty: the paste
 *  reads the source's live state for it. */
function pollEncodes(): void {
    poll = null
    const canvas = magerie.canvas
    if (!canvas) return
    for (const job of [...orphanJobs]) {
        if (canvas.takePngResult(job).state !== "running") orphanJobs.delete(job)
    }
    if (current) {
        for (const copy of [...current.layers.values(), ...current.frames.values()]) {
            if (!copy.job) continue
            const r = canvas.takePngResult(copy.job)
            if (r.state === "running") continue
            copy.job = undefined
            if (r.png) copy.png = r.png
        }
    }
    schedulePoll()
}

/** A paste needs `copy`: wait for its encode if it has not landed. */
function settle(copy: PaintCopy): void {
    if (!copy.job) return
    const canvas = magerie.canvas
    if (!canvas) return
    const r = typeof canvas.waitPngResult === "function"
        ? canvas.waitPngResult(copy.job, PASTE_WAIT_MS)
        : canvas.takePngResult(copy.job)
    if (r.state === "running") return
    copy.job = undefined
    if (r.png) copy.png = r.png
}

/** True when a paste of `pkg` reads this copy, not live state. */
function kept(pkg: NodePackage | undefined): ClipboardPaint | null {
    return pkg && current?.pkg === pkg ? current : null
}

/** What the copy of `pkg` kept for a node's paint key: a new texture the
 *  caller owns, null when the copy had no paint there, "live" when the paste
 *  reads the source instead (not that copy, or its encode failed or ran past
 *  the wait). */
export function clipboardLayerPixels(pkg: NodePackage | undefined, nodeId: string, key: string): string | null | "live" {
    const snap = kept(pkg)
    if (!snap) return "live"
    const copy = snap.layers.get(`${nodeId}\n${key}`)
    if (!copy) return null
    settle(copy)
    if (copy.job || (!copy.texture && !copy.png)) return "live"
    const gpu = magerie.gpu
    if (!gpu) return null
    if (copy.texture) {
        const transparent = gpu.createBlankTexture(copy.width, copy.height, 0, 0, 0, 0)
        const texture = gpu.blendTextures(copy.texture, transparent, 0, 1.0)
        gpu.releaseTexture(transparent)
        return texture || null
    }
    return gpu.loadImageFromBytes(copy.png!)?.textureId ?? null
}

/** Write the frames the copy of `pkg` kept for `srcNodeId` into `destNodeId`.
 *  Returns the frames the paste copies from live state instead. */
export function pasteClipboardFrames(pkg: NodePackage | undefined, srcNodeId: string, destNodeId: string,
                                     frameIds: readonly string[]): string[] {
    const snap = kept(pkg)
    if (!snap) return [...frameIds]
    const live: string[] = []
    for (const frameId of frameIds) {
        const copy = snap.frames.get(`${srcNodeId}\n${frameId}`)
        if (!copy) continue
        settle(copy)
        if (copy.job || (!copy.texture && !copy.png)) {
            live.push(frameId)
            continue
        }
        if (copy.png) {
            // Decoded when the frame's session is made, as an open's are.
            setPendingFlipbookFrameBytes(destNodeId, frameId, copy.png)
            continue
        }
        const size = snap.frameCanvas.get(srcNodeId) ?? { width: copy.width, height: copy.height }
        const store = ensureFlipbookSessions(destNodeId, size.width, size.height)
        const to = store ? ensureFlipbookFrame(destNodeId, frameId) : undefined
        if (to) writeFramePixels(to, copy.texture!, copy.width, copy.height, size.width, size.height)
    }
    return live
}

export function clipboardPaintStats(): ClipboardPaintStats {
    const stats: ClipboardPaintStats = { gpuBytes: 0, cpuBytes: 0, encoding: 0, orphaned: orphanJobs.size, layers: 0, frames: 0 }
    if (!current) return stats
    stats.gpuBytes = current.gpuBytes
    stats.layers = current.layers.size
    stats.frames = current.frames.size
    for (const copy of [...current.layers.values(), ...current.frames.values()]) {
        if (copy.png) stats.cpuBytes += copy.png.byteLength
        if (copy.job) stats.encoding++
    }
    return stats
}

/** Tests: a smaller budget, to cross it with small canvases. Null restores it. */
export function _setClipboardPaintGpuBudgetForTests(bytes: number | null): void {
    budget = bytes ?? CLIPBOARD_PAINT_GPU_BUDGET
}
