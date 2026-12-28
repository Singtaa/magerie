// One owner for every paint session of the open document (#820 item 6, P1).
//
// A paintable node's session (an Image or a Brush node) is one entry here,
// carrying its state, not a hop between separate stores, where #803, #804 and
// #820 item 1 all lived:
//
//   live      a mounted board paints with it (the board keeps a borrowed
//             view of its live entries, usePainting's nativeSessionsRef)
//   handed    its board unmounted with the document still open (subgraph
//             navigation); the next board to ask takes it back as it was
//   zombie    its node was deleted; kept for the undo, DELETED_NODE_UNDO_DEPTH
//             paint entries deep across the document (its own count, not
//             the pipeline's: see DELETED_NODE_UNDO_DEPTH), and within
//             ZOMBIE_BYTE_BUDGET of canvas textures
//   evicting  pushed past either: the eviction policy (#804, the App's
//             persister) is writing its layers into the document
//   returned  undone before the policy got to it: kept live, not written
//
// A Flipbook node is one entry too (P3), its whole frame store
// (flipbookSessions.ts), under its own lookup: getFlipbookEntry. It is live,
// handed or a zombie as an Image entry is, and its zombies count toward the
// same delete depth and byte budget, weighed by every frame. Past either it
// is evicting: its frames encode to PNG off the main thread (#843), and once
// every one has landed they are parked for the undo and its canvases go.
// An undo before then takes it back live, every frame intact. The Image API (getPaintEntry, acquirePaintEntry) never
// returns one.
//
// Every session leaves through releasePaintEntry, whatever its state. A
// document switch (the timelapse epoch) releases everything the previous
// document held, except an Image session a board still paints with: that
// board releases it at its unmount (retirePaintEntries), which runs after
// the next document's restore. The registry (paintSessionRegistry.ts)
// indexes the session each node paints with, in every state, so a save
// still finds a deleted or handed-over node's recording.

import type {
    PaintSessionEntry, PaintState, PaintEntry, PaintEvictionPolicy,
    FlipbookNodeSessions, FlipbookState, FlipbookEntry,
} from "./types"
import type { NativeStrokeSession } from "./nativePainting"
import { unregisterPaintSession, timelapseDocumentEpoch } from "./paintSessionRegistry"
import { encodeFramePng, startFramePngEncode, parkEvictedFrameBytes } from "./flipbookFrameBytes"

type Held =
    | { kind: "image"; entry: PaintSessionEntry; state: PaintState }
    | { kind: "flipbook"; store: FlipbookNodeSessions; state: FlipbookState }

/** An evicting flipbook's frame encodes (#843). Every job is taken once it
 *  lands, whatever became of the store, so none is left natively. */
interface Stash {
    nodeId: string
    store: FlipbookNodeSessions
    jobs: Map<string, number>        // frameId -> canvas.takePngResult job
    png: Map<string, ArrayBuffer>    // frameId -> landed PNG
}
const stashes: Stash[] = []
let stashPoll: ReturnType<typeof setTimeout> | null = null
/** How often the encodes are polled while any is running. */
const STASH_POLL_MS = 16

/** The canvas textures deleted nodes may hold for their undo, estimated
 *  from their dims (zombieBytes). The depth alone let them hold any amount:
 *  a painted 24-frame flipbook holds about 0.5 GB at 2048 and 2 GB at 4096
 *  (#820 item 6 P3), and twenty can be deleted. Past the budget the oldest
 *  go, as past the depth: to the document or to stashed bytes, so an undo
 *  still brings them back, only not instantly. */
const ZOMBIE_BYTE_BUDGET = 1024 * 1024 * 1024

// Insertion order is the zombie LRU's order: park re-inserts.
const held = new Map<string, Held>()
let heldEpoch = timelapseDocumentEpoch()
let policy: PaintEvictionPolicy | null = null
// Every Image entry made here and not released yet, whichever map holds it:
// a board's view also holds flipbook aliases (its active frame's session),
// which are not entries.
const owned = new WeakSet<PaintSessionEntry>()

/** A document switch: the next board must not adopt a same-id node's
 *  session (a Save As copy keeps every node id), and nothing else will ask
 *  for the previous document's. What no board paints with goes now, and
 *  every flipbook store (a board holds only an alias of its active frame);
 *  a live Image entry leaves the directory and its board releases it at
 *  its unmount. */
function sync(): void {
    if (heldEpoch === timelapseDocumentEpoch()) return
    heldEpoch = timelapseDocumentEpoch()
    releaseWhere(h => h.kind === "flipbook" || h.state !== "live")
    held.clear()
}

function releaseSession(nodeId: string, session: NativeStrokeSession): void {
    if (session.isActive) session.cancel()
    magerie.lasso?.state?.invalidateCanvasCache(session.canvasId)
    session.release()
    unregisterPaintSession(nodeId, session)
}

function release(nodeId: string, entry: PaintSessionEntry): void {
    owned.delete(entry)
    releaseSession(nodeId, entry.session)
}

function releaseStore(nodeId: string, store: FlipbookNodeSessions): void {
    for (const { session } of store.frames.values()) releaseSession(nodeId, session)
    store.frames.clear()
    for (const { session } of store.parked.values()) releaseSession(nodeId, session)
    store.parked.clear()
    store.activeFrameId = null
}

/** The flipbook is still evicting this store: nothing took it back or
 *  released it meanwhile. */
function stillEvicting(s: Stash): boolean {
    const h = held.get(s.nodeId)
    return h?.kind === "flipbook" && h.store === s.store && h.state === "evicting"
}

function frameOf(store: FlipbookNodeSessions, frameId: string) {
    return store.frames.get(frameId) ?? store.parked.get(frameId)
}

/** Past the depth or the budget: encode every frame (live and parked) off
 *  the main thread, keeping the canvases until the bytes land. A frame no
 *  job can take encodes here, as before #843. */
function evictFlipbook(nodeId: string, h: Extract<Held, { kind: "flipbook" }>): void {
    const stash: Stash = { nodeId, store: h.store, jobs: new Map(), png: new Map() }
    for (const [frameId, frame] of [...h.store.frames, ...h.store.parked]) {
        const job = startFramePngEncode(frame)
        if (job) {
            stash.jobs.set(frameId, job)
            continue
        }
        const png = encodeFramePng(frame)
        if (png) stash.png.set(frameId, png)
    }
    h.state = "evicting"
    stashes.push(stash)
    settleStash(stash)
    if (stashes.length > 0 && !stashPoll) stashPoll = setTimeout(pollStashes, STASH_POLL_MS)
}

/** Take what has landed; once every job has, park the frames and release
 *  the store if it is still evicting. Drops the stash when done. */
function settleStash(s: Stash): void {
    for (const [frameId, job] of [...s.jobs]) {
        const r = magerie.canvas!.takePngResult(job)
        if (r.state === "running") continue
        s.jobs.delete(frameId)
        let png = r.png
        // A failed readback: encode here while the canvas still lives.
        const frame = !png && stillEvicting(s) ? frameOf(s.store, frameId) : undefined
        if (frame) png = encodeFramePng(frame)
        if (png) s.png.set(frameId, png)
    }
    if (s.jobs.size > 0) return
    stashes.splice(stashes.indexOf(s), 1)
    // Taken back (an undo), or released (a document switch): its bytes go.
    if (!stillEvicting(s)) return
    parkEvictedFrameBytes(s.nodeId, s.png)
    held.delete(s.nodeId)
    releaseStore(s.nodeId, s.store)
    policy?.flipbookEvicted?.(s.nodeId, [...s.png.keys()])
}

// Kept on purpose (#897 timer allowlist, by this callback's name): the native
// registry holds each frame encode's PNG until it is taken (takePngResult),
// and there is no cancel, so the poll takes every result even after the
// store is released (a closed document): dropping it would strand the bytes
// natively. It ends once every job has landed, a few 16 ms polls.
function pollStashes(): void {
    stashPoll = null
    for (const s of [...stashes]) settleStash(s)
    if (stashes.length > 0) stashPoll = setTimeout(pollStashes, STASH_POLL_MS)
}

function releaseHeld(nodeId: string, h: Held): void {
    if (h.kind === "image") release(nodeId, h.entry)
    else releaseStore(nodeId, h.store)
}

function releaseWhere(test: (h: Held) => boolean): void {
    for (const [nodeId, h] of [...held]) {
        if (!test(h)) continue
        held.delete(nodeId)
        releaseHeld(nodeId, h)
    }
}

/** What a zombie's canvases hold at most: a layer texture per native layer
 *  and the composite, per canvas (RGBA8), and the last frame a recording
 *  keeps to mask its next patch. An over-estimate for a frame or layer
 *  never painted (the native canvas allocates on first paint), which is the
 *  safe side; the history tiers have their own budgets (#766). */
function zombieBytes(h: Held): number {
    if (h.kind === "image") {
        const s = h.entry.session
        // A stand-in canvas without dims (a unit test's) weighs nothing.
        return (s.width * s.height || 0) * 4 * (new Set(h.entry.layerMap.values()).size + 1)
            + (s.timelapseStorage?.().mirrorBytes ?? 0)
    }
    const frames = h.store.frames.size + h.store.parked.size
    return h.store.width * h.store.height * 4 * 2 * frames
}

/** The board's alias of a flipbook (a frame's session under the node id)
 *  belongs to this store. */
function storeHolds(store: FlipbookNodeSessions, session: NativeStrokeSession): boolean {
    for (const f of store.frames.values()) if (f.session === session) return true
    for (const f of store.parked.values()) if (f.session === session) return true
    return false
}

export function setPaintEvictionPolicy(next: PaintEvictionPolicy | null): void {
    policy = next
}

/** The node's entry in this document, whatever holds it. Undefined when it
 *  has none: never painted, a flipbook (getFlipbookEntry), or evicted and
 *  released (its pixels come back as a staged layer asset). */
export function getPaintEntry(nodeId: string): PaintEntry | undefined {
    sync()
    const h = held.get(nodeId)
    return h?.kind === "image" ? { session: h.entry.session, layerMap: h.entry.layerMap, state: h.state } : undefined
}

/** The canvas the Image node paints on now (a magerie.canvas id), or null
 *  before its first stroke and once its board let it go. Its live output
 *  (the composite without guide layers) is what the Image node outputs, so
 *  a Mesh node's views draw a stroke as it is made. */
export function liveCanvasOf(imageNodeId: string): string | null {
    const entry = getPaintEntry(imageNodeId)
    return entry && entry.state === "live" ? entry.session.canvasId : null
}

/** Make the node's entry live for the caller, taking it from wherever it
 *  is (handed, zombie, evicting or returned: the persister's write, if it
 *  has not run, is skipped). With `mint`, one is made when there is none;
 *  the caller registers and arms it. `from` says where it came from: the
 *  board syncs native layers to the node's JS layers unless it was live. */
export function acquirePaintEntry(
    nodeId: string,
    mint?: () => PaintSessionEntry | undefined,
): { entry: PaintSessionEntry; from: PaintState | "new" } | undefined {
    sync()
    const h = held.get(nodeId)
    if (h?.kind === "flipbook") return undefined
    if (h) {
        const from = h.state
        h.state = "live"
        return { entry: h.entry, from }
    }
    const minted = mint?.()
    if (!minted) return undefined
    owned.add(minted)
    held.set(nodeId, { kind: "image", entry: minted, state: "live" })
    return { entry: minted, from: "new" }
}

/** The flipbook node's frame store in this document, whatever holds it.
 *  Undefined for any other node, and for a flipbook evicted past the delete
 *  depth (its frames come back from stashed bytes). */
export function getFlipbookEntry(nodeId: string): FlipbookEntry | undefined {
    sync()
    const h = held.get(nodeId)
    return h?.kind === "flipbook" ? h : undefined
}

/** acquirePaintEntry for a flipbook: its store made live, taken from
 *  wherever it is, or the one `mint` makes. Undefined when an Image entry
 *  holds the id. */
export function acquireFlipbookEntry(
    nodeId: string,
    mint: () => FlipbookNodeSessions,
): { store: FlipbookNodeSessions; from: FlipbookState | "new" } | undefined {
    sync()
    const h = held.get(nodeId)
    if (h?.kind === "image") return undefined
    if (h) {
        const from = h.state
        h.state = "live"
        return { store: h.store, from }
    }
    const store = mint()
    held.set(nodeId, { kind: "flipbook", store, state: "live" })
    return { store, from: "new" }
}

/** A delete: the node's entry becomes a zombie, kept for the undo, newest
 *  last; a flipbook's whole store parks, every frame. Past `depth`, or
 *  `byteBudget` of canvas textures, the oldest zombies of either kind go:
 *  an Image entry to the eviction policy, a flipbook store to stashed
 *  bytes. The budget never takes the newest: its undo stays instant, and it
 *  was live a moment ago. */
export function parkPaintEntry(nodeId: string, depth: number, byteBudget: number = ZOMBIE_BYTE_BUDGET): void {
    sync()
    const h = held.get(nodeId)
    if (!h) return
    held.delete(nodeId)
    if (h.kind === "image") {
        if (h.entry.session.isActive) h.entry.session.cancel()
        held.set(nodeId, { kind: "image", entry: h.entry, state: "zombie" })
    } else {
        // Unregistered while parked: the save walks live stores, not the
        // registry, and the revive registers the active frame again.
        for (const { session } of h.store.frames.values()) {
            if (session.isActive) session.cancel()
            unregisterPaintSession(nodeId, session)
        }
        held.set(nodeId, { kind: "flipbook", store: h.store, state: "zombie" })
    }
    let zombies = 0
    let bytes = 0
    for (const x of held.values()) {
        if (x.state !== "zombie") continue
        zombies++
        bytes += zombieBytes(x)
    }
    for (const [id, x] of [...held]) {
        const overDepth = zombies > depth
        if (!overDepth && bytes <= byteBudget) break
        if (x.state !== "zombie") continue
        if (id === nodeId && !overDepth) break
        zombies--
        bytes -= zombieBytes(x)
        if (x.kind === "flipbook") {
            evictFlipbook(id, x)
        } else if (policy) {
            x.state = "evicting"
            policy.evict(id)
        } else {
            held.delete(id)
            release(id, x.entry)
        }
    }
}

/** A board unmounts (`live`: its view of the entries it paints with).
 *  With its document still open they wait, handed, for the next board, and
 *  stay registered, so a save while that board is mounted still finds each
 *  recording. With the document gone the board releases its own. Matched
 *  by identity: the next document may have a same-id node already. */
export function retirePaintEntries(live: ReadonlyMap<string, PaintSessionEntry>, documentGone: boolean): void {
    sync()
    for (const [nodeId, entry] of live) {
        const h = held.get(nodeId)
        if (h?.kind === "flipbook") {
            // The view holds the active frame's alias. The document switch
            // released the board's own stores: this is the next one's.
            if (!documentGone && h.state === "live" && storeHolds(h.store, entry.session)) h.state = "handed"
            continue
        }
        if (!owned.has(entry)) continue   // a flipbook alias, or released
        if (documentGone) {
            if (h?.entry === entry) held.delete(nodeId)
            release(nodeId, entry)
        } else if (h?.entry === entry && h.state === "live") {
            h.state = "handed"
        }
    }
}

/** The eviction policy saw the node come back to the graph before its
 *  write: it stays as it is, live, until a board takes it. */
export function markPaintEntryReturned(nodeId: string): void {
    sync()
    const h = held.get(nodeId)
    if (h?.kind === "image" && h.state === "evicting") h.state = "returned"
}

/** Release the node's session, whatever its state. With `entry`, only that
 *  one: a board's view may hold a session the directory has let go of (its
 *  document was switched while the board was still mounted), and a newer
 *  same-id entry must stay. */
export function releasePaintEntry(nodeId: string, entry?: PaintSessionEntry): void {
    const x = held.get(nodeId)
    const h = x?.kind === "image" ? x : undefined
    const target = entry ?? h?.entry
    if (!target) return
    if (h?.entry === target) held.delete(nodeId)
    if (owned.has(target)) release(nodeId, target)
}

/** Release the flipbook's store, whatever its state. */
export function releaseFlipbookEntry(nodeId: string): void {
    const h = held.get(nodeId)
    if (h?.kind !== "flipbook") return
    held.delete(nodeId)
    releaseStore(nodeId, h.store)
}

/** Release every flipbook store: the document's frames go with it. */
export function releaseFlipbookEntries(): void {
    releaseWhere(h => h.kind === "flipbook")
}

/** Release every entry no mounted board paints with. The suite's harness
 *  releases every live canvas between tests (#412) and calls this first,
 *  so no test adopts a session the previous one released. */
export function releaseUnmountedPaintEntries(): void {
    releaseWhere(h => h.state !== "live")
}
