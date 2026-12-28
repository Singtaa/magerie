// Global nodeId -> live NativeStrokeSession lookup (#458 Phase 1).
//
// The paint-session directory (paintSessionDirectory.ts) owns the sessions;
// app-level drivers (the Timelapse bake, the save flow) need to resolve a
// node's native canvas without threading NodeGraph refs through React. A
// board registers a session as it makes or adopts it, the flipbook store its
// active frame; a session is unregistered when it is released (by identity:
// a newer same-id one stays).
//
// Consumers borrow: never release a session obtained here, and re-resolve
// rather than caching across awaits (the node may be deleted between).

import type { PendingTimelapseSource } from "./types"
import type { TimelapsePeek } from "../magerie-canvas"
import type { NativeStrokeSession } from "./nativePainting"

const sessions = new Map<string, NativeStrokeSession>()

// Timelapse recordings parked before their session exists (#461): sessions
// are created LAZILY on first paint, so a recording waits here and
// registerPaintSession applies it at session creation. Two paths park one,
// both as a SOURCE that stays in its document, nothing read or copied until
// something asks (#766 P2-5): a document open or recovery
// (restoreTimelapseRecordings) and a #804 eviction (persistEvictedRecording).
// A remount parks nothing: the board hands its live sessions over.
const pendingTimelapse = new Map<string, PendingTimelapseSource>()

// Recordings on their way into the session that first painted their canvas:
// the session records at once, and the recording goes
// ahead of the new strokes when its off-thread copy lands. It stays parked
// until then; whatever saves or bakes the whole recording settles it first
// (settleTimelapseResume).
const resuming = new Map<string, NativeStrokeSession>()

/** Drop what has landed: a resume Done, or one a purge or a load dropped
 *  with the log, leaves nothing parked; a released session leaves it. */
function reconcileResumes(): void {
    for (const [nodeId, session] of resuming) {
        const state = session.timelapseResumeState()
        if (state === "running" || state === "waiting") continue
        resuming.delete(nodeId)
        if (state !== undefined) pendingTimelapse.delete(nodeId)
    }
}


// Purged-while-parked tombstones. A purge with no live session (doc
// reopened, no stroke yet) drops the parked bytes; the save flow's
// deleteAsset normally keys off an EMPTY LIVE LOG, which a sessionless
// purge never produces — without the tombstone the saved asset survives
// and the purged recording resurrects on the next reopen. A new session
// registering supersedes the tombstone (live-session rules take over).
const discardedTimelapse = new Set<string>()

/** Arm timelapse recording per the Image node's saved preferences (#461 +
 *  #554 C). Recording defaults ON (`timelapseRecording === false` opts
 *  out); brush-motion (dab-level) capture defaults OFF
 *  (`timelapseDabRecording === true` opts in — dab logs grow ~0.1-1 MB
 *  per pen-down second). Called at session creation; the Base captures
 *  lazily at the first mutation's entry, so arming before bootstrap
 *  pixels land is safe. */
export function armTimelapseRecording(
    session: NativeStrokeSession,
    params: { timelapseRecording?: boolean; timelapseDabRecording?: boolean } | undefined,
): void {
    if (params?.timelapseRecording === false) return
    session.startTimelapseRecording()
    if (params?.timelapseDabRecording === true) session.setTimelapseDabCapture(true)
}

/** A recording that has not begun yet starts from what the node shows: the
 *  picture it was imported from, or its saved bottom layer (`assetIds`, the
 *  document's ids). Offer them, so a first frame that is exactly one of them
 *  is stored as that picture's blob, not a second copy of it
 *  (CanvasRecorder::OfferSourcePicture). Nothing to offer once the log has
 *  frames: its first frame is already decided. This runs at the first
 *  paint, so it reads nothing from the document: the asset list it holds
 *  names each picture's hash, and the picture comes off the main thread. */
export function offerTimelapseSources(
    session: NativeStrokeSession,
    assetIds: ReadonlyArray<string>,
    doc: { readonly filePath: string; readonly document: { readonly assets: ReadonlyArray<{ id: string; hash: string }> } } | null | undefined,
): void {
    if (!doc || !session.isTimelapseRecording() || session.timelapseQueuedFrameCount() > 0) return
    for (const id of assetIds) {
        const hash = doc.document.assets.find(a => a.id === id)?.hash
        if (hash) session.addTimelapseSource(doc.filePath, id, hash)
    }
}

/** Park a recording that is still in its document (#766 P2-5). */
export function setPendingTimelapseSource(nodeId: string, source: PendingTimelapseSource): void {
    pendingTimelapse.set(nodeId, source)
}

export function hasPendingTimelapse(nodeId: string): boolean {
    reconcileResumes()
    return pendingTimelapse.has(nodeId)
}

/** True while `nodeId`'s parked recording is on its way into its session:
 *  the session's log is the new part alone. */
export function isTimelapseResuming(nodeId: string): boolean {
    reconcileResumes()
    return resuming.has(nodeId)
}

/** True while any copy a resume waits on is still running (the autosave
 *  defers on it, as on any parked copy). */
export function anyTimelapseResumeRunning(): boolean {
    reconcileResumes()
    for (const session of resuming.values()) {
        if (session.timelapseResumeState() === "running") return true
    }
    return false
}

/**
 * Before anything saves, bakes or writes `session`'s whole recording: the
 * parked part ahead of it now, read inline where the copy has not brought it
 * yet. True when the session holds the whole recording (or nothing was on
 * its way). A parked part that will not load stays parked and the session's
 * log stands alone, as a failed load at the first paint left it.
 */
export function settleTimelapseResume(nodeId: string, session: NativeStrokeSession): boolean {
    const state = session.timelapseResumeState()
    if (state !== "running" && state !== "waiting") {
        reconcileResumes()
        return true
    }
    if (resuming.get(nodeId) === session) resuming.delete(nodeId)
    const bytes = pendingTimelapse.get(nodeId)?.load()
    if (bytes && session.prependTimelapse(bytes)) {
        pendingTimelapse.delete(nodeId)
        return true
    }
    session.cancelTimelapseResume()
    return false
}

/** Non-consuming read for the parked recording. Read-only consumers (the
 *  Timelapse bake) replay the parked log without a live session; the
 *  recording STAYS parked so the next real session still resumes it via
 *  registerPaintSession. A recording still in its document loads here. */
export function getPendingTimelapse(nodeId: string): ArrayBuffer | undefined {
    reconcileResumes()
    return pendingTimelapse.get(nodeId)?.load()
}

/** The parked recording's document source, when it is still in one. */
export function getPendingTimelapseSource(nodeId: string): PendingTimelapseSource | undefined {
    reconcileResumes()
    return pendingTimelapse.get(nodeId)
}

/** Every parked recording still in its document, by node id. */
export function pendingTimelapseSources(): Array<[string, PendingTimelapseSource]> {
    reconcileResumes()
    const out: Array<[string, PendingTimelapseSource]> = []
    for (const [nodeId, entry] of pendingTimelapse) out.push([nodeId, entry])
    return out
}

// The peeks of parked recordings land off the main thread;
// whatever shows one re-reads it then.
const infoListeners = new Set<() => void>()
function infoLanded(): void {
    for (const listener of [...infoListeners]) listener()
}

/** The parked recording's log shape, without loading it (#766 P2-7): what
 *  the Timelapse node of a canvas with no session yet shows and hashes.
 *  Undefined while it is on its way (isPendingTimelapseInfoLoading). */
export function getPendingTimelapseInfo(nodeId: string): TimelapsePeek | undefined {
    reconcileResumes()
    const info = pendingTimelapse.get(nodeId)?.info(infoLanded)
    return info === "loading" ? undefined : info
}

/** The parked recording's shape is still being read: not known yet, which
 *  is not the same as no history. */
export function isPendingTimelapseInfoLoading(nodeId: string): boolean {
    reconcileResumes()
    return pendingTimelapse.get(nodeId)?.info(infoLanded) === "loading"
}

/** `listener` runs each time a parked recording's shape lands. */
export function subscribePendingTimelapseInfo(listener: () => void): () => void {
    infoListeners.add(listener)
    return () => { infoListeners.delete(listener) }
}

/** The parked recording's size, without loading it. */
export function pendingTimelapseByteSize(nodeId: string): number {
    reconcileResumes()
    return pendingTimelapse.get(nodeId)?.byteSize ?? 0
}

/** Sessionless purge: drop the parked bytes and tombstone the node so the
 *  next save deletes the persisted asset (see bakeTimelapseRecordings). */
export function discardPendingTimelapse(nodeId: string): void {
    pendingTimelapse.delete(nodeId)
    discardedTimelapse.add(nodeId)
}

/** True while a sessionless purge awaits its save-side asset delete. NOT
 *  consumed on read: the user save and the autosave sidecar each need to
 *  see it; deleteAsset is idempotent across handles. */
export function hasDiscardedTimelapse(nodeId: string): boolean {
    return discardedTimelapse.has(nodeId)
}

// Which document the parked recordings and live sessions belong to (#766
// P2-6). A board unmounting hands its sessions over for its own remount
// (subgraph navigation); after a document switch, the old board's unmount
// runs AFTER the next document's restore, and its sessions must not reach
// same-id nodes of the next document (a Save As copy keeps every node id).
// A board captures this at mount and hands over only while it is unchanged;
// the paint-session directory and the eviction persister check it too.
let documentEpoch = 0

/** The current document's epoch, for a mount to capture. */
export function timelapseDocumentEpoch(): number {
    return documentEpoch
}

/** Doc switch: recordings parked for the previous document must not leak
 *  into same-id nodes of the next one, and the previous document's boards
 *  park nothing more (their epoch is gone). */
export function clearPendingTimelapses(): void {
    pendingTimelapse.clear()
    resuming.clear()
    discardedTimelapse.clear()
    documentEpoch++
}

export function registerPaintSession(nodeId: string, session: NativeStrokeSession): void {
    sessions.set(nodeId, session)
    // A live session supersedes any sessionless-purge tombstone: from here
    // the save flow keys off the session's (possibly empty) live log.
    discardedTimelapse.delete(nodeId)
    reconcileResumes()
    const source = pendingTimelapse.get(nodeId)
    if (!source) return
    // A session handed over (a remount, an undone delete) may be on its way
    // still, or hold it already.
    const state = session.timelapseResumeState()
    if (state === "running" || state === "waiting") {
        resuming.set(nodeId, session)
        return
    }
    if (state === "done") {
        pendingTimelapse.delete(nodeId)
        return
    }
    // A recording still in its document comes in off the main thread: the
    // first paint never reads the document.
    const resumed = source.resume?.(session)
    if (resumed === "running") {
        resuming.set(nodeId, session)
        return
    }
    if (resumed === "done") {
        pendingTimelapse.delete(nodeId)
        return
    }
    // One that cannot resume (no file to copy from, or a log with content)
    // loads here.
    const bytes = source.load()
    if (bytes) {
        // On load FAILURE keep the bytes parked (and thus the saved asset
        // alive — bakeTimelapseRecordings skips deleteAsset while a pending
        // entry exists): a blob from a newer format version must survive a
        // round-trip through an older build rather than being destroyed.
        if (session.loadTimelapse(bytes)) {
            pendingTimelapse.delete(nodeId)
        }
    }
}

/** Drop `nodeId`'s registration. With `session`, only when that session
 *  is the one registered: releasing a node's older session (a parked
 *  zombie, a handed-over one, an evicted one) must not drop the live
 *  session a board registered since, or a save would miss its recording. */
export function unregisterPaintSession(nodeId: string, session?: NativeStrokeSession): void {
    if (session && sessions.get(nodeId) !== session) return
    sessions.delete(nodeId)
}

export function getPaintSession(nodeId: string): NativeStrokeSession | undefined {
    return sessions.get(nodeId)
}
