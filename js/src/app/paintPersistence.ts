// Paint persistence: the save side writes paint layers, flipbook frames and
// timelapse recordings into the `.mage` BlobStore; the load side parks them
// for the executors and sessions to pick up.

import type { Graph, GraphNode } from "../graph-model"
import { assetRefFor } from "../assets"
import { forEachNodeDeep } from "../graph-model"
import { sheetNodeBaker } from "./sheetPersistence"
import { meshNodeBaker } from "./meshPersistence"
import { sceneNodeBaker } from "./scenePersistence"
import { effectNodeBaker } from "./effectPersistence"
import type { DocumentHandle } from "../document"
import type { MagerieDocument } from "../document"
import { parseCanvasAssetId, parseFlipbookAssetId, flipbookAssetId, parseTimelapseSegmentAssetId, backupInstanceFolder } from "../document"
import { encodeTexturePng } from "../pipeline"
import {
    getPaintSession, clearPendingTimelapses, hasPendingTimelapse,
    getPendingTimelapse, hasDiscardedTimelapse,
    setPendingTimelapseSource, getPendingTimelapseSource, pendingTimelapseSources,
    settleTimelapseResume, anyTimelapseResumeRunning,
    getFlipbookSessions, parkFlipbookFrameInDocument, peekPendingFlipbookFrameBytes,
    hasPendingFlipbookFrameBytes, releaseAllFlipbookSessions,
} from "../canvas"
import type { PendingTimelapseSource, NativeStrokeSession } from "../canvas"
import type { TimelapsePeek } from "../magerie-canvas"
import { timelapseSourceIds } from "../node-graph"
import type { BakeLayerCache, BakeTexturesOptions, BakeTimelapseOptions, PaintBakeInputs } from "./types"

/** Readback + PNG encodes in JS since load. Tests pin with it that a bake
 *  whose layer files have landed encodes nothing on the main thread. */
let bakeEncodeCount = 0

export function _getBakeEncodeCountForTests(): number {
    return bakeEncodeCount
}

function encodeTexturePngFromMagerie(textureId: string, debugTag: string): ArrayBuffer | null {
    const gpu = magerie.gpu
    if (!gpu || typeof magerie.fs === "undefined") return null
    bakeEncodeCount++
    return encodeTexturePng(gpu, magerie.fs, textureId, debugTag)
}

/**
 * The data-loss tripwire, one rule for every canvas a bake writes (#935): a
 * canvas whose saved pixels never loaded is stored as they were, never as what
 * its session shows. A stroke there is refused (usePainting); any other edit
 * there is dropped here. A flipbook frame's pixels are parked in hand; an
 * Image layer's are its staged asset, read from the target (a reopen, the
 * blobs a Save As copied) or from `readSource` (an autosave archive).
 */
function keepUnloadedCanvas(
    handle: DocumentHandle,
    assetPath: string,
    unloaded: { bytes: ArrayBuffer } | { ref: string },
    readSource?: (ref: string) => ArrayBuffer | null,
): void {
    if ("bytes" in unloaded) {
        handle.writeAsset(assetPath, "canvasData", unloaded.bytes)
        return
    }
    // The usual reopen: still stored where it was read from.
    if (unloaded.ref === assetRefFor(assetPath) && handle.hasAsset(assetPath)) return
    const bytes = handle.readAsset(unloaded.ref) ?? readSource?.(unloaded.ref) ?? null
    if (bytes) handle.writeAsset(assetPath, "canvasData", bytes)
}

/** The staged asset of an Image canvas whose saved pixels never loaded, by
 *  its clean key (`cleanCanvasTextureId[:<layer>]`). */
function unloadedLayerRef(
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    nodeId: string,
    cleanKey: string,
): string | undefined {
    return getInstanceState<string>(nodeId, `canvasDataAssetId${cleanKey.slice("cleanCanvasTextureId".length)}`) || undefined
}

/** Writes an Image layer or flipbook frame from its layer file when the file
 *  holds this content: imported natively for a person's save, named by its
 *  hash (`canvasDataRef`) in an autosave archive. The bytes never cross
 *  into JS. False: no current file, so the caller encodes. */
function writeFromLayerFile(
    handle: DocumentHandle,
    cache: BakeLayerCache | undefined,
    options: BakeTexturesOptions,
    assetPath: string,
    contentKey: string | undefined,
): boolean {
    if (!cache || contentKey === undefined) return false
    const file = cache.layerFiles.get(assetPath)
    if (!file?.hash || (file.contentKey !== contentKey && !options.pinnedLayerFiles)) return false
    if (options.fromLayerFiles) return handle.importLayerFile(assetPath, file.hash)
    if (options.layerRefs && magerie.canvas?.hasLayerFile(file.hash)) {
        handle.writeAssetText(assetPath, "canvasDataRef", file.hash)
        options.layerRefs.push(file.hash)
        return true
    }
    return false
}

export function createBakeLayerCache(): BakeLayerCache {
    return { layerFiles: new Map(), layerFileJobs: new Map() }
}

/** Identity of a layer's PIXELS.
 *
 *  - `<tex>@<rev>`: a live canvas layer, painted in place, so the revision is
 *    the only sound change signal.
 *  - `<tex>@static`: not a canvas layer. The only such texture a bake sees is
 *    the one the Image executor decoded from a saved asset, before the first
 *    stroke repoints the node at a canvas layer. Nothing paints into it, so
 *    its identity IS its content.
 *
 *  A canvas layer must never produce a `@static` key, or an in-place repaint
 *  would compare equal.
 *
 *  undefined only without the canvas binding: callers treat it as dirty,
 *  never as a value to compare. */
function layerContentKey(textureId: string): string | undefined {
    const revFn = magerie.canvas?.contentRevisionForTexture
    if (typeof revFn !== "function") return undefined
    const rev = revFn.call(magerie.canvas, textureId)
    return rev >= 0 ? `${textureId}@${rev}` : `${textureId}@static`
}

/** `layerSource:<layerId>`, set by the Image executor when a bottom layer
 *  starts from an embedded import: the decode's texture and the asset it came
 *  from. The layer is still that picture while its state key names that
 *  texture (a stroke repoints it at the paint canvas). */
interface LayerSource {
    textureId: string
    assetRef: string
}

/** The import a layer still shows unchanged, or undefined. */
function unchangedSource(
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    nodeId: string,
    cleanKey: string,
    contentKey: string | undefined,
): LayerSource | undefined {
    if (!cleanKey.startsWith("cleanCanvasTextureId:")) return undefined
    const source = getInstanceState<LayerSource>(nodeId, `layerSource:${cleanKey.slice("cleanCanvasTextureId:".length)}`)
    return source && isStampedClean(source.textureId, contentKey) ? source : undefined
}

/** Whether a layer's clean stamp says its pixels are already on disk. The
 *  bake stamps the content key it encoded; the Image executor stamps the
 *  BARE id of the texture it decoded (it has no content key). A bare id
 *  matches only its own `@static` key: ids are never reused and a decoded
 *  texture is never painted into. Without that, every save after an open
 *  re-encoded every layer. A missing contentKey never compares equal. */
function isStampedClean(stamp: string | undefined, contentKey: string | undefined): boolean {
    if (contentKey === undefined || !stamp) return false
    return stamp === contentKey || `${stamp}@static` === contentKey
}

/**
 * Writes each Image node's paint layers (subgraphs included) as `canvasData`
 * assets. Layered nodes have no legacy single-layer key, so the
 * `paintCanvasTextureId:<layerId>` keys are walked too, or they save empty.
 *
 * `freshDocument`: the clean-layer skip means "this document already has the
 * asset", which a fresh autosave archive does not, so clean layers are
 * written too; otherwise a crash and Restore bring them back empty.
 */
export function bakePaintedTextures(
    graph: Graph,
    handle: DocumentHandle,
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    getInstanceStateKeys: (nodeId: string) => string[],
    cache?: BakeLayerCache,
    setInstanceState?: (nodeId: string, key: string, value: unknown) => void,
    options: BakeTexturesOptions = {},
): void {
    const bake = imageNodeBaker(handle, getInstanceState, getInstanceStateKeys, cache, setInstanceState, options)
    if (!bake) return
    forEachNodeDeep(graph.nodes, node => { if (node.type === "image") bake(node.id) })
}

/** Null without a GPU. */
function imageNodeBaker(
    handle: DocumentHandle,
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    getInstanceStateKeys: (nodeId: string) => string[],
    cache: BakeLayerCache | undefined,
    setInstanceState: ((nodeId: string, key: string, value: unknown) => void) | undefined,
    options: BakeTexturesOptions,
): ((nodeId: string) => void) | null {
    if (!magerie.gpu) return null

    const bakeLayer = (nodeId: string, cleanKey: string, assetPath: string, textureId: string, debugTag: string) => {
        // Kept as stored by the tripwire, below.
        if (unloadedLayerRef(getInstanceState, nodeId, cleanKey)) return
        // undefined: cannot prove it unchanged, so re-encode.
        const contentKey = layerContentKey(textureId)

        // Unpainted since decode or the last write: the stored asset is
        // current, and stays reachable (its node is live), so GC keeps it.
        if (!options.freshDocument && isStampedClean(getInstanceState<string>(nodeId, cleanKey), contentKey)) return

        // Clean AT THIS CONTENT; undefined when the revision is unavailable
        // keeps it dirty rather than pinned to an unverifiable baseline. The
        // stamp says the STORE holds these pixels, so a save that rolls back
        // restores the old stamp.
        const markClean = () => {
            if (!setInstanceState) return
            const before = getInstanceState<unknown>(nodeId, cleanKey)
            setInstanceState(nodeId, cleanKey, contentKey)
            handle.onSaveRollback(() => setInstanceState(nodeId, cleanKey, before))
        }

        // Still the import it started from: stored as the import's blob, one
        // copy of the picture. An autosave archive does not carry the import,
        // so there the alias fails and the layer is written as before.
        const source = unchangedSource(getInstanceState, nodeId, cleanKey, contentKey)
        if (source && handle.aliasAsset(assetPath, "canvasData", source.assetRef)) {
            markClean()
            return
        }

        // The file already written for this content: not encoded or hashed
        // again.
        if (writeFromLayerFile(handle, cache, options, assetPath, contentKey)) {
            markClean()
            return
        }

        // No current file (no layer folder, a failed write, a save that
        // stopped waiting): encoded here and written, not kept.
        const bytes = encodeTexturePngFromMagerie(textureId, debugTag)
        if (bytes) {
            handle.writeAsset(assetPath, "canvasData", bytes)
            markClean()
        }
    }

    const bakeImageNode = (nodeId: string) => {
        // The tripwire: every staged canvas, whether a texture shows it or not.
        for (const key of getInstanceStateKeys(nodeId)) {
            if (key !== "canvasDataAssetId" && !key.startsWith("canvasDataAssetId:")) continue
            const ref = getInstanceState<string>(nodeId, key)
            const layer = key.slice("canvasDataAssetId".length).replace(":", "-")
            if (ref) keepUnloadedCanvas(handle, `canvas-${nodeId}${layer}.png`, { ref }, options.readSource)
        }
        const textureId = getInstanceState<string>(nodeId, "paintCanvasTextureId")
        if (textureId) {
            bakeLayer(nodeId, "cleanCanvasTextureId", `canvas-${nodeId}.png`, textureId, `bake-canvas-${nodeId}`)
        }

        // Layer ids are generated, so enumerate the keys.
        for (const key of getInstanceStateKeys(nodeId)) {
            if (!key.startsWith("paintCanvasTextureId:")) continue
            const layerId = key.slice("paintCanvasTextureId:".length)
            const layerTextureId = getInstanceState<string>(nodeId, key)
            if (!layerTextureId) continue
            bakeLayer(nodeId, `cleanCanvasTextureId:${layerId}`, `canvas-${nodeId}-${layerId}.png`, layerTextureId, `bake-canvas-${nodeId}-${layerId}`)
        }
    }

    return bakeImageNode
}

/**
 * Flipbook frames as `canvasData` assets `flipbook-<nodeId>-<frameId>.png`.
 * Deleted frames' assets are not written and fall to `gcOrphanAssets`
 * (reachability pins only frames in the live node's params).
 *
 * A frame is written as a layer is (writeLayerFiles, the bake's layerRefs and
 * fromLayerFiles): its PNG lives native, in the layer folder, and never
 * stays in the JS heap (#922 M7).
 */
export function bakeFlipbookFrames(
    graph: Graph,
    handle: DocumentHandle,
    cache?: BakeLayerCache,
    options: BakeTexturesOptions = {},
): void {
    const bake = flipbookNodeBaker(handle, cache, options)
    if (!bake) return
    forEachNodeDeep(graph.nodes, node => { if (node.type === "flipbook") bake(node as unknown as FlipbookNodeShape) })
}

interface FlipbookNodeShape {
    id: string
    params?: { frames?: Array<{ id: string }> }
}

/** Null without a GPU. */
function flipbookNodeBaker(
    handle: DocumentHandle,
    cache: BakeLayerCache | undefined,
    options: BakeTexturesOptions,
): ((node: FlipbookNodeShape) => void) | null {
    if (!magerie.gpu) return null
    return (node) => {
        const store = getFlipbookSessions(node.id)
        const frames = node.params?.frames ?? []
        for (const frame of frames) {
            const assetPath = flipbookAssetId(node.id, frame.id)
            // Pixels still PARKED: the frame's read never ran or failed. Parked
            // in the document and unreadable now, they stay stored where they are.
            if (hasPendingFlipbookFrameBytes(node.id, frame.id)) {
                const bytes = peekPendingFlipbookFrameBytes(node.id, frame.id)
                keepUnloadedCanvas(handle, assetPath, bytes ? { bytes } : { ref: assetRefFor(assetPath) })
                continue
            }
            const entry = store?.frames.get(frame.id)
            if (!entry) continue
            const texId = entry.session.layerTextureId(entry.layerId)
            if (!texId) continue
            if (writeFromLayerFile(handle, cache, options, assetPath, layerContentKey(texId))) continue
            const bytes = encodeTexturePngFromMagerie(texId, `bake-${assetPath}`)
            if (bytes) handle.writeAsset(assetPath, "canvasData", bytes)
        }
    }
}

/** ms of main-thread PNG encodes per slice (evicted layers, evictedPaint.ts):
 *  at most ~2 dense 1024² encodes (~33 ms each on M-series), a hiccup the
 *  macOS 26.2+ event pacer stretches to well under a second. */
export const BACKUP_ENCODE_BUDGET_MS = 60

/** ms. How often a backup deferred on layer file writes checks whether they
 *  landed. A 15 MB layer hashes and writes in tens of ms. */
export const LAYER_FILE_POLL_MS = 16

/**
 * The layer files (docs/archive/design/layer-references-design.md): each live Image layer
 * and flipbook frame into the layer folder, once per content, read back,
 * encoded, hashed and written off the main thread; a texture with no async
 * readback is encoded here and its bytes handed over, not kept. `dirtyOnly`
 * (a person's save) skips layers stamped clean. Returns the writes still in
 * flight: the backup defers while any is, so an archive names only files that
 * exist. A failed write is not retried at that content: the bake writes those
 * bytes into the document instead.
 */
export function writeLayerFiles(
    graph: Graph,
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    getInstanceStateKeys: (nodeId: string) => string[],
    cache: BakeLayerCache,
    options: { dirtyOnly?: boolean } = {},
): number {
    const canvas = magerie.canvas
    if (!canvas || typeof canvas.writeLayerFile !== "function") return 0
    let inFlight = 0
    forEachPaintedLayer(graph, getInstanceState, getInstanceStateKeys, (assetPath, textureId, nodeId, cleanKey) => {
        const contentKey = layerContentKey(textureId)
        if (contentKey === undefined) return
        if (cleanKey !== undefined) {
            if (options.dirtyOnly && isStampedClean(getInstanceState<string>(nodeId, cleanKey), contentKey)) return
            // A person's save stores it as the import's blob (bakeLayer).
            if (options.dirtyOnly && unchangedSource(getInstanceState, nodeId, cleanKey, contentKey)) return
        }
        const file = cache.layerFiles.get(assetPath)
        if (file?.contentKey === contentKey && (file.hash === null || canvas.hasLayerFile(file.hash))) return
        const pending = cache.layerFileJobs.get(assetPath)
        if (pending) {
            // An older content's write finishes first; its result is taken
            // once, so it is not left behind natively.
            if (!settleLayerFileJob(cache, assetPath, pending)) { inFlight++; return }
            if (pending.contentKey === contentKey) return
        }
        let job = typeof canvas.writeLayerFileFromTexture === "function" ? canvas.writeLayerFileFromTexture(textureId) : 0
        if (!job) {
            // No async readback for this texture: encode here.
            const encoded = encodeTexturePngFromMagerie(textureId, `bake-${assetPath}`)
            if (encoded) job = canvas.writeLayerFile(encoded)
        }
        if (!job) {
            cache.layerFiles.set(assetPath, { contentKey, hash: null })
            return
        }
        cache.layerFileJobs.set(assetPath, { contentKey, job })
        // Without a task queue the write ran inline and has landed.
        if (!settleLayerFileJob(cache, assetPath, { contentKey, job })) inFlight++
    })
    return inFlight
}

/** How long a person's save waits for its layer files before it encodes
 *  the rest on the main thread instead (a layer painted without pause). */
const SAVE_LAYER_FILE_WAIT_MS = 30_000

/**
 * Before a person's save: make every dirty layer's file current off the main
 * thread. Each poll is a short main-thread step with frames drawn between, so
 * the save waits without holding the frame. Resolves to the number of polls.
 */
export async function prepareSaveLayerFiles(
    graph: Graph,
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    getInstanceStateKeys: (nodeId: string) => string[],
    cache: BakeLayerCache,
): Promise<number> {
    const start = Date.now()
    let polls = 0
    for (;;) {
        polls++
        if (writeLayerFiles(graph, getInstanceState, getInstanceStateKeys, cache, { dirtyOnly: true }) === 0) return polls
        if (Date.now() - start > SAVE_LAYER_FILE_WAIT_MS) return polls
        await new Promise<void>(resolve => setTimeout(() => resolve(), LAYER_FILE_POLL_MS))
    }
}

/** Layer file writes still running, collecting the landed ones. No graph
 *  walk: cheap enough to poll. */
export function layerFilesInFlight(cache: BakeLayerCache): number {
    const canvas = magerie.canvas
    if (!canvas || typeof canvas.takeLayerFileResult !== "function") return 0
    let inFlight = 0
    for (const [assetPath, pending] of [...cache.layerFileJobs]) {
        if (!settleLayerFileJob(cache, assetPath, pending)) inFlight++
    }
    return inFlight
}

/**
 * Deletes the layer files no archive on disk names and no live layer has.
 * Archives' files are the ones `noteArchiveLayerFiles` recorded, kept while
 * their .mage exists. Run only once every write has landed and before the
 * tick names its files. Returns the number deleted.
 */
export function sweepLayerFiles(cache: BakeLayerCache): number {
    const canvas = magerie.canvas
    if (!canvas || typeof canvas.sweepLayerFiles !== "function") return 0
    if (cache.layerFileJobs.size > 0) return 0
    const keep: string[] = []
    for (const file of cache.layerFiles.values()) if (file.hash) keep.push(file.hash)
    return canvas.sweepLayerFiles(keep)
}

/** False while it runs. */
function settleLayerFileJob(cache: BakeLayerCache, assetPath: string, pending: { contentKey: string; job: number }): boolean {
    const r = magerie.canvas!.takeLayerFileResult(pending.job)
    if (r.state === "running") return false
    cache.layerFileJobs.delete(assetPath)
    cache.layerFiles.set(assetPath, { contentKey: pending.contentKey, hash: r.state === "done" && r.hash ? r.hash : null })
    return true
}

/** Every live Image layer and loaded flipbook frame, with its asset path and
 *  texture. A frame has no clean stamp (`cleanKey` undefined); one whose
 *  pixels are still parked is the bake's to keep as stored. */
function forEachPaintedLayer(
    graph: Graph,
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined,
    getInstanceStateKeys: (nodeId: string) => string[],
    visit: (assetPath: string, textureId: string, nodeId: string, cleanKey: string | undefined) => void,
): void {
    forEachNodeDeep(graph.nodes, node => {
        if (node.type === "image") {
            const textureId = getInstanceState<string>(node.id, "paintCanvasTextureId")
            if (textureId) visit(`canvas-${node.id}.png`, textureId, node.id, "cleanCanvasTextureId")
            for (const key of getInstanceStateKeys(node.id)) {
                if (!key.startsWith("paintCanvasTextureId:")) continue
                const layerTextureId = getInstanceState<string>(node.id, key)
                const layerId = key.slice("paintCanvasTextureId:".length)
                if (layerTextureId) visit(`canvas-${node.id}-${layerId}.png`, layerTextureId, node.id, `cleanCanvasTextureId:${layerId}`)
            }
        } else if (node.type === "flipbook") {
            const store = getFlipbookSessions(node.id)
            const frames = (node.params as { frames?: Array<{ id: string }> } | undefined)?.frames ?? []
            for (const frame of frames) {
                if (hasPendingFlipbookFrameBytes(node.id, frame.id)) continue
                const entry = store?.frames.get(frame.id)
                const textureId = entry?.session.layerTextureId(entry.layerId)
                if (textureId) visit(flipbookAssetId(node.id, frame.id), textureId, node.id, undefined)
            }
        }
    })
}

/**
 * Parks each flipbook frame as being in the document, with no read:
 * useFlipbookFrames has a worker read and decode it from where
 * the document lists it, and makes the frame's canvas when it lands.
 * Releases the previous document's frame canvases first: same-id nodes of
 * the next document must not inherit them.
 */
export function restoreFlipbookFrames(
    mageDoc: MagerieDocument,
    handle: DocumentHandle,
): void {
    releaseAllFlipbookSessions()
    for (const asset of mageDoc.assets) {
        if (asset.type !== "canvasData") continue
        const parts = parseFlipbookAssetId(asset.id)
        if (!parts) continue
        const id = asset.id
        parkFlipbookFrameInDocument(parts.nodeId, parts.frameId, {
            read: () => handle.readAsset(id),
            location: handle.locateAsset(id),
        })
    }
}

/**
 * Timelapse recordings as `timelapse` assets keyed by node id.
 *
 * A multi-hour log is tens of MB, so an unchanged one (native revision equal
 * to the last write THROUGH THIS HANDLE) is skipped. Per handle, so the user
 * save and the autosave each track their own, and nothing leaks across
 * documents.
 *
 * An emptied session deletes the stale asset so it doesn't resurrect on
 * reload, EXCEPT while pending (unloadable) bytes exist: a load failure, e.g.
 * a newer format, must not let an older build destroy the blob.
 */
const lastWrittenTimelapseRevision = new WeakMap<DocumentHandle, Map<string, number>>()

// Nodes whose recording the last user save could not write (over the 1 GB
// asset ceiling, a full disk). The revision stays unwritten so the next save
// retries, and TimelapseSaveNotifier says so until a write succeeds.
const timelapseSaveFailures = new Set<string>()
const timelapseSaveListeners = new Set<() => void>()

function setTimelapseSaveFailed(nodeId: string, failed: boolean): void {
    if (timelapseSaveFailures.has(nodeId) === failed) return
    if (failed) timelapseSaveFailures.add(nodeId)
    else timelapseSaveFailures.delete(nodeId)
    for (const listener of timelapseSaveListeners) listener()
}

export function getTimelapseSaveFailures(): readonly string[] {
    return [...timelapseSaveFailures]
}

export function subscribeTimelapseSaveFailures(listener: () => void): () => void {
    timelapseSaveListeners.add(listener)
    return () => { timelapseSaveListeners.delete(listener) }
}

/** On a document switch. */
export function clearTimelapseSaveFailures(): void {
    if (timelapseSaveFailures.size === 0) return
    timelapseSaveFailures.clear()
    for (const listener of timelapseSaveListeners) listener()
}

// Marks a parked recording written into that document (session revisions
// start at 0). A session registering later has its own revision, so its log
// is written again.
const PARKED_WRITTEN = -1

/** A segmented manifest is saved natively: the segments the document lacks,
 *  from the segment folder, then the manifest (a recovered archive holds the
 *  manifest only). An old single blob is written as it is. */
function saveParkedTimelapse(handle: DocumentHandle, nodeId: string, bytes: ArrayBuffer, manifestOnly: boolean): boolean {
    const head = bytes.byteLength >= 8 ? new DataView(bytes) : null
    const version = head && head.getUint32(0, true) === 0x434C5254 ? head.getUint32(4, true) : 0
    const segmented = version === 3 || version === 4
    if (segmented) {
        return handle.withNativeStore(store => magerie.canvas?.saveParkedTimelapseTo(store, nodeId, bytes, manifestOnly), { write: true }) === true
    }
    return handle.writeAsset(`timelapse-${nodeId}`, "timelapse", bytes)
}

/** What a document write bakes: the timelapse options, and the compaction a
 *  person's save runs once. */
export interface BakeDocumentOptions extends BakeTimelapseOptions {
    /** The person's save (never an autosave archive). A document saved
     *  before store-once (no `meta.picturesStoredOnce`) is compacted by it,
     *  then stamped: see compactLayerOfImport. */
    compactOlder?: boolean
}

/** A crash backup's archive names each recording's segments, not its
 *  tail's bytes: seal the tails and return the segment writes still in
 *  flight, which the backup waits for (timelapseSegmentWritesInFlight). */
export function sealTimelapsesForBackup(graph: Graph): number {
    return sumOverRecordings(graph, session => session.sealTimelapseForBackup())
}

export function timelapseSegmentWritesInFlight(graph: Graph): number {
    return sumOverRecordings(graph, session => session.timelapseSegmentWritesInFlight())
}

function sumOverRecordings(graph: Graph, count: (session: NativeStrokeSession) => number): number {
    let n = 0
    forEachNodeDeep(graph.nodes, node => {
        const session = node.type === "image" ? getPaintSession(node.id) : undefined
        if (session && session.timelapseFrameCount() > 0) n += count(session)
    })
    return n
}

export function bakeTimelapseRecordings(
    graph: Graph,
    handle: DocumentHandle,
    options: BakeTimelapseOptions = {},
): void {
    const bake = timelapseNodeBaker(handle, options)
    forEachNodeDeep(graph.nodes, node => { if (node.type === "image") bake(node) })
}

function timelapseNodeBaker(
    handle: DocumentHandle,
    options: BakeTimelapseOptions,
    compact = false,
): (node: GraphNode) => void {
    let revisionMap = lastWrittenTimelapseRevision.get(handle)
    if (!revisionMap) {
        revisionMap = new Map()
        lastWrittenTimelapseRevision.set(handle, revisionMap)
    }
    // A written revision says the STORE holds that recording, so a save
    // that rolls back restores the old mark.
    const map = revisionMap
    const mark = (nodeId: string, revision: number | undefined) => {
        const before = map.get(nodeId)
        if (revision === undefined) map.delete(nodeId)
        else map.set(nodeId, revision)
        handle.onSaveRollback(() => {
            if (before === undefined) map.delete(nodeId)
            else map.set(nodeId, before)
        })
    }
    const revisions = {
        get: (nodeId: string) => map.get(nodeId),
        set: (nodeId: string, revision: number) => mark(nodeId, revision),
        delete: (nodeId: string) => mark(nodeId, undefined),
    }
    return (node) => {
        const session = getPaintSession(node.id)
        // A recording on its way into the session goes ahead of its log
        // first: written alone, the new part would replace it.
        if (session) settleTimelapseResume(node.id, session)
        if (session && session.timelapseFrameCount() > 0) {
            // Before the revision is read: a frame that becomes a reference
            // bumps it, so the write below stores the change.
            if (compact) {
                const sources = timelapseSourceIds(node).filter(id => handle.hasAsset(id))
                if (sources.length > 0) handle.withNativeStore(store => session.referenceTimelapseSources(store, sources))
            }
            const revision = session.timelapseRevision()
            if (revisions.get(node.id) !== revision) {
                // Natively: the segments the store lacks, then the
                // manifest. The bytes never cross the JS heap.
                const ok = handle.withNativeStore(store => options.manifestOnly
                    ? session.saveTimelapseManifestTo(store, node.id)
                    : session.saveTimelapseTo(store, node.id), { write: true }) === true
                if (ok) {
                    revisions.set(node.id, revision)
                    if (options.reportFailures) setTimelapseSaveFailed(node.id, false)
                } else {
                    console.warn(`[timelapse] recording for ${node.id} not written (${session.timelapseByteSize()} bytes)`)
                    if (options.reportFailures) setTimelapseSaveFailed(node.id, true)
                }
            }
        } else if (session && !hasPendingTimelapse(node.id)) {
            // Empty log (purged / never recorded): drop the stale asset.
            deleteTimelapseAssets(handle, node.id)
            revisions.delete(node.id)
        } else if (!session && hasPendingTimelapse(node.id)) {
            // Parked, not painted this run. An autosave archive is a fresh
            // document every time, so it must carry it too or a crash and
            // Restore lose it. Once per handle: parked bytes don't change.
            let written = revisions.get(node.id) === PARKED_WRITTEN
            if (!written) {
                written = writeParkedTimelapse(handle, node.id, options.manifestOnly === true)
                if (written) {
                    revisions.set(node.id, PARKED_WRITTEN)
                    if (options.reportFailures) setTimelapseSaveFailed(node.id, false)
                } else {
                    console.warn(`[timelapse] parked recording for ${node.id} not written`)
                    if (options.reportFailures) setTimelapseSaveFailed(node.id, true)
                }
            }
            if (written && compact) referenceParkedSources(handle, node)
        } else if (!session && hasDiscardedTimelapse(node.id)) {
            // Sessionless purge (History popover): without this the asset
            // resurrects on the next open. The tombstone is NOT consumed
            // (both the save and the autosave pass here); it dies when a
            // session registers or the document switches.
            deleteTimelapseAssets(handle, node.id)
            revisions.delete(node.id)
        }
    }
}

/** Every bake a document write runs, in ONE walk of the graph. */
export function bakeDocumentAssets(
    graph: Graph,
    handle: DocumentHandle,
    paint: PaintBakeInputs,
    timelapse: BakeDocumentOptions = {},
): void {
    const compact = timelapse.compactOlder === true && timelapse.manifestOnly !== true
        && handle.document.meta.picturesStoredOnce !== true
    const image = imageNodeBaker(handle, paint.getInstanceState, paint.getInstanceStateKeys, paint.cache, paint.setInstanceState, paint.options ?? {})
    const recording = timelapseNodeBaker(handle, timelapse, compact)
    const flipbook = flipbookNodeBaker(handle, paint.cache, paint.options ?? {})
    const sheet = sheetNodeBaker(handle)
    const mesh = meshNodeBaker(handle)
    const scene = sceneNodeBaker(handle)
    const effect = effectNodeBaker(handle)
    forEachNodeDeep(graph.nodes, node => {
        if (node.type === "image") {
            image?.(node.id)
            // After the layer bake: what the store now holds.
            if (compact) compactLayerOfImport(handle, node)
            recording(node)
        } else if (node.type === "flipbook") {
            flipbook?.(node as unknown as FlipbookNodeShape)
        } else if (node.type === "spreadsheet") {
            sheet(node.id)
        } else if (node.type === "mesh" || node.type === "skeleton") {
            // A Skeleton node's joints are a rig-only mesh, saved the same way.
            mesh(node.id)
        } else if (node.type === "scene") {
            scene(node.id)
        } else if (node.type === "effect") {
            effect(node.id)
        }
    })
    if (compact) {
        handle.updateMeta({ picturesStoredOnce: true })
        handle.onSaveRollback(() => handle.updateMeta({ picturesStoredOnce: undefined }))
    }
}

/**
 * A document saved before store-once stored a dropped
 * picture up to three times: the import, its unpainted bottom layer as a
 * second PNG of it, and the recording's first frame as a third. The person's
 * next save compacts it, once (`meta.picturesStoredOnce` stamps it), and
 * only where the copy decodes to exactly the picture's pixels, natively and
 * byte for byte: a layer one channel of one pixel off keeps its own file.
 * Here the layer becomes one more name for the import's blob; the recording
 * is timelapseNodeBaker's (referenceParkedSources, or the live recorder's
 * referenceTimelapseSources). Both decode on the main thread, once.
 */
function compactLayerOfImport(handle: DocumentHandle, node: GraphNode): void {
    // [import, bottom layer's file] when the node has both.
    const [imported, layer] = timelapseSourceIds(node)
    if (!imported || !layer) return
    const hashOf = (id: string) => handle.document.assets.find(a => a.id === id)?.hash
    const layerHash = hashOf(layer)
    const importHash = hashOf(imported)
    if (!layerHash || !importHash || layerHash === importHash) return
    handle.withNativeStore(store => magerie.canvas?.aliasSamePicture(store, layer, imported), { write: true })
}

/** A parked recording's leading frames that ARE the import (or the layer's
 *  file) become references to it, in the store it was just written to. */
function referenceParkedSources(handle: DocumentHandle, node: GraphNode): void {
    const sources = timelapseSourceIds(node).filter(id => handle.hasAsset(id))
    const manifestId = `timelapse-${node.id}`
    if (sources.length === 0 || !handle.hasAsset(manifestId)) return
    const referenced = handle.withNativeStore(
        store => magerie.canvas?.referenceStoredTimelapseSources(store, node.id, sources), { write: true })
    if (!referenced || referenced <= 0) return
    const source = getPendingTimelapseSource(node.id)
    const hash = handle.document.assets.find(a => a.id === manifestId)?.hash
    if (source instanceof ParkedRecording && hash) source.rewritten(handle, hash)
}

/** Archives live in <instance>/backups/, segments in <instance>/timelapse/. */
export function crashedTimelapseDir(archivePath: string): string {
    return backupInstanceFolder(archivePath, "timelapse")
}

/** The manifest and every segment asset. */
function deleteTimelapseAssets(handle: DocumentHandle, nodeId: string): void {
    handle.deleteAsset(`timelapse-${nodeId}`)
    for (const asset of handle.document.assets) {
        if (asset.type === "timelapseSegment" && parseTimelapseSegmentAssetId(asset.id) === nodeId) {
            handle.deleteAsset(asset.id)
        }
    }
}

/**
 * Parks each recording; a paint session, created lazily on first paint,
 * resumes appending to it. Returns how many of `segmentFolder`'s segments
 * did not copy: a parked recording still reads those from there, so the
 * folder must stay (#953).
 */
export function restoreTimelapseRecordings(
    mageDoc: MagerieDocument,
    handle: DocumentHandle,
    options: { segmentFolder?: string } = {},
): number {
    let missing = 0
    clearPendingTimelapses()
    clearTimelapseSaveFailures()
    magerie.canvas?.resetTimelapseSegmentCopies?.()
    for (const asset of mageDoc.assets) {
        if (asset.type !== "timelapse") continue
        if (!asset.id.startsWith("timelapse-")) continue
        const nodeId = asset.id.slice("timelapse-".length)
        // Nothing is read or copied until something asks for it: a manifest
        // with its unsealed tail is up to ~8 MB of JS heap.
        let byteSize = asset.size
        for (const a of mageDoc.assets) {
            if (a.type === "timelapseSegment" && parseTimelapseSegmentAssetId(a.id) === nodeId) byteSize += a.size
        }
        // A recovered archive's segments are in the crashed session's
        // folder, deleted once recovery is done, so copy them now.
        if (options.segmentFolder) {
            const left = handle.withNativeStore(store => magerie.canvas?.importTimelapseSegments(store, nodeId, options.segmentFolder))
            if (left !== 0) missing += Math.max(left ?? 1, 1)
        }
        setPendingTimelapseSource(nodeId, new ParkedRecording(handle, nodeId, asset.hash, byteSize, options.segmentFolder))
    }
    return missing
}

/**
 * A deleted Image node's layers, written as a save writes them when its paint
 * session passes the zombie cap. Returns what was written, for the undo to
 * stage.
 */
export function persistEvictedLayers(
    handle: DocumentHandle,
    nodeId: string,
    session: NativeStrokeSession,
    layerMap: ReadonlyMap<string, string>,
): Array<{ layerId: string; assetId: string }> {
    const written: Array<{ layerId: string; assetId: string }> = []
    for (const [layerId, nativeLayerId] of layerMap) {
        if (layerId === "") continue   // legacy alias of a real layer
        const texture = session.layerTextureId(nativeLayerId)
        const bytes = texture ? encodeTexturePngFromMagerie(texture, `evict-${nodeId}-${layerId}`) : null
        const assetId = `canvas-${nodeId}-${layerId}.png`
        if (bytes && handle.writeAsset(assetId, "canvasData", bytes)) written.push({ layerId, assetId })
        else console.warn(`[evict] layer ${layerId} of ${nodeId} not written`)
    }
    return written
}

/**
 * The same node's recording, written as a save writes it, then parked as an
 * open parks one: undoing the delete resumes it, and a save's sweep keeps it
 * while the history holds the node.
 */
export function persistEvictedRecording(handle: DocumentHandle, nodeId: string, session: NativeStrokeSession): boolean {
    settleTimelapseResume(nodeId, session)
    if (session.timelapseFrameCount() === 0) return false
    const ok = handle.withNativeStore(store => session.saveTimelapseTo(store, nodeId), { write: true }) === true
    const manifest = ok ? handle.document.assets.find(a => a.id === `timelapse-${nodeId}`) : undefined
    if (!manifest) {
        console.warn(`[evict] recording of ${nodeId} not written`)
        return false
    }
    let byteSize = manifest.size
    for (const a of handle.document.assets) {
        if (a.type === "timelapseSegment" && parseTimelapseSegmentAssetId(a.id) === nodeId) byteSize += a.size
    }
    setPendingTimelapseSource(nodeId, new ParkedRecording(handle, nodeId, manifest.hash, byteSize, undefined))
    return true
}

/**
 * A recording parked in its document. `load` brings the segments into the
 * segment folder (from the document, or for a recovered archive from the
 * crashed session's `segmentFolder`) and reads the manifest; a missing
 * segment fails the load and keeps it parked. `owner` holds it: a Save As
 * moves it to the new document. A recovered archive, or a document that
 * copied only the manifest, does not hold the segments until its first full
 * save writes them from the folder.
 */
let nextPeekToken = 1

class ParkedRecording implements PendingTimelapseSource {
    /** Does `owner` hold every segment, not just the manifest? */
    ownerHoldsSegments: boolean

    constructor(
        public owner: DocumentHandle,
        readonly nodeId: string,
        public manifestHash: string,
        readonly byteSize: number,
        readonly segmentFolder: string | undefined,
    ) {
        this.ownerHoldsSegments = segmentFolder === undefined
    }

    load(): ArrayBuffer | undefined {
        const owner = this.owner
        owner.withNativeStore(store => magerie.canvas?.importTimelapseSegments(store, this.nodeId, this.segmentFolder))
        return owner.readAsset(`timelapse-${this.nodeId}`) ?? undefined
    }

    /** The first paint's way in: copied off the main
     *  thread from the file that holds it, its manifest checked against the
     *  one this document names. */
    resume(session: NativeStrokeSession): "running" | "done" | false {
        const path = this.owner.filePath
        if (!path) return false
        const state = session.resumeTimelapse(path, this.nodeId, this.segmentFolder, this.manifestHash)
        return state === "failed" ? false : state === "done" ? "done" : "running"
    }

    private peeked: TimelapsePeek | null | undefined
    /** The peek on its way, 0 when none: a landing for an older one (a
     *  save rewrote the manifest meanwhile) is let go. */
    private peeking = 0

    /** Read on a worker from the file that holds it: the
     *  manifest is up to ~8 MB, and a network share makes it a round trip. */
    info(onLanded?: () => void): TimelapsePeek | "loading" | undefined {
        if (this.peeked !== undefined) return this.peeked ?? undefined
        if (this.peeking !== 0) return "loading"
        const path = this.owner.filePath
        const peekAsync = magerie.canvas?.peekTimelapseAsync
        if (path && typeof peekAsync === "function") {
            const token = this.peeking = nextPeekToken++
            peekAsync(path, this.nodeId, this.manifestHash, peek => {
                if (this.peeking !== token) return
                this.peeking = 0
                // Null: the file moved, or a save wrote under the read; the
                // open document still holds it.
                this.peeked = peek ?? this.peekHere()
                onLanded?.()
            })
            return "loading"
        }
        this.peeked = this.peekHere()
        return this.peeked ?? undefined
    }

    private peekHere(): TimelapsePeek | null {
        return this.owner.withNativeStore(store => magerie.canvas?.peekTimelapse?.(store, this.nodeId)) ?? null
    }

    /** The manifest the off-thread segment copy read and hashed, once it
     *  has landed (copyParkedTimelapseSegments): with the segments it put in
     *  the folder, a save needs nothing of the recording from the document. */
    copiedManifest(): ArrayBuffer | undefined {
        const path = this.owner.filePath
        if (!path) return undefined
        return magerie.canvas?.copiedTimelapseManifest?.(path, this.nodeId, this.manifestHash) ?? undefined
    }

    /** `handle` already holds this exact recording, segments and all. */
    heldBy(handle: DocumentHandle): boolean {
        if (!this.ownerHoldsSegments) return false
        return handle === this.owner || this.manifestIn(handle)
    }

    /** A save rewrote the manifest in `handle` (referenceParkedSources): the
     *  same recording, under a new hash. */
    rewritten(handle: DocumentHandle, manifestHash: string): void {
        const before = this.manifestHash
        this.manifestHash = manifestHash
        this.peeked = undefined
        this.peeking = 0
        handle.onSaveRollback(() => {
            this.manifestHash = before
            this.peeked = undefined
            this.peeking = 0
        })
    }

    /** `handle` holds this recording's manifest (a Save As copied it). */
    manifestIn(handle: DocumentHandle): boolean {
        const id = `timelapse-${this.nodeId}`
        return handle.document.assets.some(a => a.id === id && a.hash === this.manifestHash)
    }
}

/**
 * A document that holds the recording gets nothing written. Anywhere else it
 * loads (segments into the folder, inline unless copyParkedTimelapseSegments
 * already did) and the save reads them there: a full save writes them, an
 * archive keeps the manifest and names the folder.
 */
function writeParkedTimelapse(handle: DocumentHandle, nodeId: string, manifestOnly: boolean): boolean {
    const source = getPendingTimelapseSource(nodeId)
    // A mark about a store: a save that rolls back restores it.
    const holds = (owner: DocumentHandle, ownerHoldsSegments: boolean) => {
        if (!(source instanceof ParkedRecording)) return
        const before = { owner: source.owner, ownerHoldsSegments: source.ownerHoldsSegments }
        source.owner = owner
        source.ownerHoldsSegments = ownerHoldsSegments
        handle.onSaveRollback(() => {
            source.owner = before.owner
            source.ownerHoldsSegments = before.ownerHoldsSegments
        })
    }
    if (source instanceof ParkedRecording && source.heldBy(handle)) {
        if (!manifestOnly) holds(handle, source.ownerHoldsSegments)
        return true
    }
    // An autosave archive names the manifest the segment copy wrote beside
    // the segments: MBs, unchanged, on every backup otherwise.
    if (manifestOnly && source instanceof ParkedRecording && handle.nameTimelapseManifest(`timelapse-${nodeId}`, source.manifestHash)) {
        return true
    }
    // The segment copy brought it into the folder and read the manifest (an
    // autosave waits for it), so nothing is read from the document.
    // Else a Save As copied the manifest and closed the document
    // it came from, so read it where it now is; the segments come from the
    // folder.
    const landed = source instanceof ParkedRecording ? source.copiedManifest() : undefined
    const copied = landed ?? (source instanceof ParkedRecording && source.manifestIn(handle)
        ? handle.readAsset(`timelapse-${nodeId}`) ?? undefined
        : undefined)
    const bytes = copied ?? getPendingTimelapse(nodeId)
    const written = bytes !== undefined && saveParkedTimelapse(handle, nodeId, bytes, manifestOnly)
    if (written && !manifestOnly && source instanceof ParkedRecording) {
        // A full save wrote every segment: this document holds it now.
        holds(handle, true)
    }
    return written
}

/**
 * Before an autosave: every parked recording's segments into the session's
 * folder, off the main thread, so a crash recovers them even with the original
 * document moved or deleted. True once every copy has landed; the autosave
 * defers until then. A failed copy (the file moved) is left to the save,
 * which copies inline from the open document.
 */
export function copyParkedTimelapseSegments(): boolean {
    // A recording on its way into a session: its copy, the same one.
    let landed = !anyTimelapseResumeRunning()
    for (const [nodeId, source] of pendingTimelapseSources()) {
        if (!(source instanceof ParkedRecording)) continue
        const path = source.owner.filePath
        if (!path) continue
        if (magerie.canvas?.copyTimelapseSegments?.(path, nodeId, source.segmentFolder, source.manifestHash) === "running") landed = false
    }
    return landed
}

/** Stages the `canvasData` refs in instance state; the Image executor reads
 *  the bytes from the BlobStore on first execute. */
export function restoreCanvasData(
    mageDoc: MagerieDocument,
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void,
    /** An Image node's pixels are not in its cache key, so reopening the
     *  same document would cache-hit the old output and never decode. */
    invalidateNodeOutput?: (nodeId: string) => void,
): void {
    const canvasAssets = mageDoc.assets.filter(a => a.type === "canvasData")
    if (canvasAssets.length === 0) return

    const staged = new Set<string>()
    for (const asset of canvasAssets) {
        const parts = parseCanvasAssetId(asset.id)
        if (!parts) continue
        // An `assets/<id>` ref, which the pipeline's readAsset gate accepts.
        const key = parts.layerId ? `canvasDataAssetId:${parts.layerId}` : "canvasDataAssetId"
        setNodeInstanceState(parts.nodeId, key, assetRefFor(asset.id))
        staged.add(parts.nodeId)
    }
    if (invalidateNodeOutput) for (const nodeId of staged) invalidateNodeOutput(nodeId)
}
