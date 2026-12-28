// Deleted Image nodes past the zombie cap. A deleted node keeps what its undo
// needs in three places capped at 20 (its paint session, the pipeline's
// texture retains, its native instance state); the 21st delete dropped the
// oldest from all three and its undo gave back an empty node.
//
// The paint-session directory's eviction policy: in idle slices this writes
// every layer and the recording into the document through the save's path,
// then releases the session (until then an undo takes it back live). A node
// that comes back later is staged as an open stages it, and a save keeps
// those assets while an undo can restore the node. Stroke-level history is
// not kept, as with a save and reopen.
//
// A flipbook past the cap (#844) comes here with its frames already encoded
// and parked in memory by the directory: each is written into the document
// under its frame asset id, then its copy in memory goes, and an undo's
// hydration reads it back from the document. The save keeps those assets
// while the history holds the node, as it keeps an Image node's.

import type { DocumentHandle } from "../document"
import { assetRefFor } from "../assets"
import {
    timelapseDocumentEpoch, setPaintEvictionPolicy, getPaintEntry, markPaintEntryReturned, releasePaintEntry,
    setFlipbookFrameReader, frameBytesWrittenToDocument, frameBytesInMemory, flipbookAssetId,
} from "../canvas"
import type { PaintEvictionPolicy } from "../canvas"
import { setGraphNodesListener } from "../pipeline"
import type { GraphNodesTarget } from "../pipeline"
import { persistEvictedLayers, persistEvictedRecording, BACKUP_ENCODE_BUDGET_MS } from "./paintPersistence"

type WrittenLayers = Array<{ layerId: string; assetId: string }>

class EvictedPaintPersister implements PaintEvictionPolicy {
    /** Evicting, not written yet, in eviction order. The directory holds
     *  the sessions; one taken back (an undo, a paint) is skipped. */
    private readonly queue = new Set<string>()
    /** Back in the graph before its write: the directory holds it live
     *  until a board takes it or the document goes. */
    private readonly returned = new Set<string>()
    /** Written and released: what each node's undo stages. */
    private readonly persisted = new Map<string, WrittenLayers>()
    /** Evicted flipbooks' frames still in memory, to write (#844). */
    private readonly flipbookFrames = new Map<string, string[]>()
    private epoch = timelapseDocumentEpoch()
    private timer: ReturnType<typeof setTimeout> | null = null

    constructor(private readonly getHandle: () => DocumentHandle | null) {}

    evict(nodeId: string): void {
        this.sync()
        this.returned.delete(nodeId)
        this.queue.delete(nodeId)
        this.queue.add(nodeId)
        this.schedule()
    }

    flipbookEvicted(nodeId: string, frameIds: readonly string[]): void {
        this.sync()
        this.flipbookFrames.set(nodeId, [...frameIds])
        this.schedule()
    }

    /** An evicted frame written into the document, read back for its undo. */
    readonly readFlipbookFrame = (nodeId: string, frameId: string): ArrayBuffer | null =>
        this.getHandle()?.readAsset(flipbookAssetId(nodeId, frameId)) ?? null

    /** Deleted nodes whose layers the document must keep through a save. */
    keptNodeIds(): ReadonlySet<string> {
        this.sync()
        return new Set(this.persisted.keys())
    }

    /** The pipeline's graph now holds these nodes: point the layers of any
     *  that came back at their live session, or at their saved pixels. */
    readonly graphNodes = (nodeIds: readonly string[], target: GraphNodesTarget): void => {
        this.sync()
        if (this.persisted.size === 0 && this.queue.size === 0) return
        for (const nodeId of nodeIds) {
            // Undone before its write. The native LRU dropped its state, so
            // point the layers back at the session's textures.
            const evicting = getPaintEntry(nodeId)
            if (this.queue.has(nodeId) && evicting?.state === "evicting") {
                this.queue.delete(nodeId)
                this.returned.add(nodeId)
                markPaintEntryReturned(nodeId)
                for (const [layerId, nativeLayerId] of evicting.layerMap) {
                    if (layerId === "") continue
                    const texture = evicting.session.layerTextureId(nativeLayerId)
                    if (texture) target.setNodeInstanceState(nodeId, `paintCanvasTextureId:${layerId}`, texture)
                }
                target.invalidateNodeOutput(nodeId)
                continue
            }
            const layers = this.persisted.get(nodeId)
            if (!layers) continue
            this.persisted.delete(nodeId)
            for (const { layerId, assetId } of layers) {
                // A texture id left from before the delete names a released
                // texture; the saved pixels are the layer now.
                target.setNodeInstanceState(nodeId, `paintCanvasTextureId:${layerId}`, undefined)
                target.setNodeInstanceState(nodeId, `canvasDataAssetId:${layerId}`, assetRefFor(assetId))
            }
            target.invalidateNodeOutput(nodeId)
        }
    }

    /** Persist everything evicting now, not in idle slices. */
    flush(): void {
        this.sync()
        while (this.queue.size > 0 || this.flipbookFrames.size > 0) this.persistNext()
    }

    /** The App unmounts: sessions not written yet are released. */
    dispose(): void {
        if (this.timer) clearTimeout(this.timer)
        this.timer = null
        for (const nodeId of [...this.queue, ...this.returned]) {
            const state = getPaintEntry(nodeId)?.state
            if (state === "evicting" || state === "returned") releasePaintEntry(nodeId)
        }
        this.forget()
    }

    private forget(): void {
        this.queue.clear()
        this.returned.clear()
        this.persisted.clear()
        this.flipbookFrames.clear()
    }

    /** One evicted flipbook frame into the document, then out of memory. One
     *  an undo took back meanwhile is skipped: its hydration consumed it. */
    private persistNextFlipbookFrame(): void {
        const next = this.flipbookFrames.entries().next().value
        if (!next) return
        const [nodeId, frameIds] = next
        const frameId = frameIds.shift()
        if (frameIds.length === 0) this.flipbookFrames.delete(nodeId)
        if (frameId === undefined) return
        const bytes = frameBytesInMemory(nodeId, frameId)
        if (!bytes) return
        const handle = this.getHandle()
        if (handle?.writeAsset(flipbookAssetId(nodeId, frameId), "canvasData", bytes)) {
            frameBytesWrittenToDocument(nodeId, frameId)
        } else {
            console.warn(`[evict] frame ${frameId} of ${nodeId} not written; it stays in memory`)
        }
    }

    private persistNext(): void {
        if (this.queue.size === 0) {
            this.persistNextFlipbookFrame()
            return
        }
        const nodeId = this.queue.values().next().value
        if (nodeId === undefined) return
        this.queue.delete(nodeId)
        const entry = getPaintEntry(nodeId)
        if (entry?.state !== "evicting") return   // taken back
        const handle = this.getHandle()
        if (handle) {
            const layers = persistEvictedLayers(handle, nodeId, entry.session, entry.layerMap)
            persistEvictedRecording(handle, nodeId, entry.session)
            if (layers.length > 0) this.persisted.set(nodeId, layers)
        } else {
            console.warn(`[evict] no document to persist ${nodeId} into; its paint is lost on undo`)
        }
        releasePaintEntry(nodeId)
    }

    private schedule(): void {
        if (this.timer || (this.queue.size === 0 && this.flipbookFrames.size === 0)) return
        this.timer = setTimeout(() => {
            this.timer = null
            this.sync()
            // At least one node a slice; the backup bake's budget.
            const start = Date.now()
            do this.persistNext()
            while ((this.queue.size > 0 || this.flipbookFrames.size > 0) && Date.now() - start < BACKUP_ENCODE_BUDGET_MS)
            this.schedule()
        }, 0)
    }

    /** The document went (open, new, recovery): the directory released its
     *  sessions; what this wrote for it goes too. */
    private sync(): void {
        const epoch = timelapseDocumentEpoch()
        if (epoch === this.epoch) return
        this.epoch = epoch
        this.forget()
    }
}

let active: EvictedPaintPersister | null = null

/** Returns the uninstall. */
export function installEvictedPaintPersister(getHandle: () => DocumentHandle | null): () => void {
    const persister = new EvictedPaintPersister(getHandle)
    active = persister
    setPaintEvictionPolicy(persister)
    setGraphNodesListener(persister.graphNodes)
    setFlipbookFrameReader(persister.readFlipbookFrame)
    return () => {
        if (active !== persister) return
        setPaintEvictionPolicy(null)
        setGraphNodesListener(null)
        setFlipbookFrameReader(null)
        persister.dispose()
        active = null
    }
}

export function evictedPaintNodeIds(): ReadonlySet<string> {
    return active?.keptNodeIds() ?? new Set()
}

/** Tests: persist what is queued now. */
export function _flushEvictedPaintForTests(): void {
    active?.flush()
}
