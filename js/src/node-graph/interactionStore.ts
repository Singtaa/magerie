// Selection / drag / hover / z-order live OUTSIDE React so a gesture edge
// doesn't re-run NodeGraph's render body (18-27 ms freezes on QuickJS).
// Gesture code mutates the store; only displaying components subscribe.
// NodeGraph itself never re-renders on these changes.
//
//   - subscribeNode(id, cb): THAT node's slice may have changed (including
//     staying selected while the selection changed size: selectedCount is
//     in the slice).
//   - subscribeSelection(cb) / subscribeDragging(cb): any change to the set.
//   - subscribeSelectionCleared(cb): the board's "deselect all" ran, EVEN
//     when nothing was selected. A Timeline clip is not a board selection,
//     so it listens here.
//
// z-order lives here (it survives external graph syncs) and applies as the
// slot wrapper's native `zIndex`, not by re-sorting the node array, so a bump
// re-renders only the bumped slots and paint + hit-test order follow.

import { useCallback, useMemo, useSyncExternalStore } from "react"

export interface NodeInteractionSlice {
    isSelected: boolean
    isDragging: boolean
    /** In the store so a hover change re-renders only the entering and
     *  leaving slots. Drives autoHidePorts. */
    isHovered: boolean
    /** In the slice because single-selection UI keys off "am I the ONLY
     *  selection". */
    selectedCount: number
    /** 0 = never bumped (document order). */
    zOrder: number
    /** Bumped by nudgeNode: a new value forces a new snapshot object, so the
     *  slot re-renders with no other state change (e.g. per-frame resize). */
    nudgeVersion: number
    /** Where the node is SHOWN while an animated fit (Alt+F, Alt+Shift+F)
     *  eases it to its committed rect; undefined = committed. Never reaches
     *  the document. */
    liveRect: NodeLiveRect | undefined
    /** A Frame's members and outline during that ease, in the shape a Frame
     *  drag hands BoardVectorContent. Only with a liveRect. */
    liveContent: FrameContentOffset | undefined
    /** A paste or a drop just made it: selected, but the keys stay with the
     *  board (a second Cmd+V pastes again) until a press lands on it. */
    keysDeferred: boolean
}

/** A shown point is `o + d + scale * (p - o)`, o = the frame's committed
 *  origin (ox, oy). */
export interface FrameContentOffset {
    dx: number
    dy: number
    scale?: number
    ox?: number
    oy?: number
}

/** World position and size. */
export interface NodeLiveRect {
    x: number
    y: number
    width: number
    height: number
}

type Listener = () => void

const EMPTY_SET: ReadonlySet<string> = new Set<string>()

export class NodeInteractionStore {
    private selected: Set<string> = new Set()
    private dragging: Set<string> = new Set()
    private hovered: string | null = null
    private zOrder: Map<string, number> = new Map()
    private zCounter = 0
    /** id -> index in the document's node array (the base stacking). */
    private docIndex: Map<string, number> = new Map()
    private nudgeVersions: Map<string, number> = new Map()
    private liveRects: Map<string, NodeLiveRect> = new Map()
    private liveContents: Map<string, FrameContentOffset> = new Map()
    private keysDeferred: Set<string> = new Set()

    private nodeListeners: Map<string, Set<Listener>> = new Map()
    private selectionListeners: Set<Listener> = new Set()
    private draggingListeners: Set<Listener> = new Set()
    private clearedListeners: Set<Listener> = new Set()

    // getSnapshot must return a stable reference between notifications, or
    // useSyncExternalStore's re-render check loops forever.
    private sliceCache: Map<string, NodeInteractionSlice> = new Map()

    getSelection(): ReadonlySet<string> {
        return this.selected
    }

    isSelected(nodeId: string): boolean {
        return this.selected.has(nodeId)
    }

    /** Notifies old ∪ new listeners when membership OR count changed: nodes
     *  still selected care because selectedCount is in their slice. */
    setSelection(next: Set<string>): void {
        const prev = this.selected
        if (setsEqual(prev, next)) return
        this.selected = new Set(next)
        const affected = new Set<string>()
        // A node that leaves the selection takes the keys again when next selected.
        prev.forEach(id => { if (!next.has(id)) this.keysDeferred.delete(id) })
        prev.forEach(id => affected.add(id))
        next.forEach(id => affected.add(id))
        this.notifyNodes(affected)
        this.notify(this.selectionListeners)
    }

    getDragging(): ReadonlySet<string> {
        return this.dragging
    }

    isDragging(nodeId: string): boolean {
        return this.dragging.has(nodeId)
    }

    setDragging(next: Set<string>): void {
        const prev = this.dragging
        if (setsEqual(prev, next)) return
        this.dragging = new Set(next)
        const affected = new Set<string>()
        prev.forEach(id => affected.add(id))
        next.forEach(id => affected.add(id))
        this.notifyNodes(affected)
        this.notify(this.draggingListeners)
    }

    getHovered(): string | null {
        return this.hovered
    }

    isHovered(nodeId: string): boolean {
        return this.hovered === nodeId
    }

    /** Notifies only the losing and gaining nodes: two slots at most. */
    setHovered(nodeId: string | null): void {
        if (this.hovered === nodeId) return
        const prev = this.hovered
        this.hovered = nodeId
        const affected = new Set<string>()
        if (prev !== null) affected.add(prev)
        if (nodeId !== null) affected.add(nodeId)
        this.notifyNodes(affected)
    }

    /** One shared value, so a multi-drag keeps its relative order. Slots
     *  apply zOrder as native zIndex, so bumped nodes rise at drag promotion
     *  without a NodeGraph render. */
    bumpZ(ids: Iterable<string>): void {
        const z = ++this.zCounter
        const affected = new Set<string>()
        for (const id of ids) {
            if (this.zOrder.get(id) !== z) {
                this.zOrder.set(id, z)
                affected.add(id)
            }
        }
        this.notifyNodes(affected)
    }

    /** Nodes that left the board leave the selection too, however they left:
     *  a graph_action removeNodes from an agent, an undo of an add, a sync.
     *  Only ids in `removed`, so a node selected just before it lands (a
     *  paste) keeps its place. */
    forgetNodes(removed: Iterable<string>): void {
        let next: Set<string> | null = null
        for (const id of removed) {
            if (!this.selected.has(id)) continue
            next ??= new Set(this.selected)
            next.delete(id)
        }
        if (next) this.setSelection(next)
    }

    /** Node deletion, "send to back". Notifies so a surviving slot
     *  re-applies its zIndex. */
    removeZ(ids: Iterable<string>): void {
        const affected = new Set<string>()
        for (const id of ids) {
            if (this.zOrder.delete(id)) affected.add(id)
        }
        this.notifyNodes(affected)
    }

    /** Notifies only nodes whose position moved. A node missing from ids also
     *  leaves the selection. */
    setDocumentOrder(ids: readonly string[]): void {
        const affected = new Set<string>()
        const next = new Map<string, number>()
        for (let i = 0; i < ids.length; i++) {
            next.set(ids[i], i)
            if (this.docIndex.get(ids[i]) !== i) affected.add(ids[i])
        }
        const gone: string[] = []
        for (const id of this.docIndex.keys()) if (!next.has(id)) { affected.add(id); gone.push(id) }
        this.docIndex = next
        if (affected.size > 0) this.notifyNodes(affected)
        // Every removal path lands here: Delete, an agent's removeNodes, undo.
        if (gone.length > 0) this.forgetNodes(gone)
    }

    /** Raised value if any, else the document position. */
    zOrderOf(nodeId: string): number {
        const z = this.zOrder.get(nodeId) ?? 0
        return z > 0 ? Z_BUMP_BASE + z : (this.docIndex.get(nodeId) ?? 0)
    }

    getZOrder(): ReadonlyMap<string, number> {
        return this.zOrder
    }

    /** Re-renders one slot with no state change, so ports (from nodeMapRef)
     *  and the image pill (getLiveNodeSize) track a resize handle live. */
    nudgeNode(nodeId: string): void {
        this.nudgeVersions.set(nodeId, (this.nudgeVersions.get(nodeId) ?? 0) + 1)
        const listeners = this.nodeListeners.get(nodeId)
        if (listeners) {
            for (const cb of listeners) cb()
        }
    }

    /** The rect an animated fit shows the node at, if one is running. Port
     *  positions read it, so the dots follow the rect the slot shows. Bound,
     *  so it passes as a stable callback. */
    readonly getLiveRect = (nodeId: string): NodeLiveRect | undefined => this.liveRects.get(nodeId)

    /** null = back to the committed rect. */
    setLiveRect(nodeId: string, rect: NodeLiveRect | null, content?: FrameContentOffset): void {
        if (rect) {
            this.liveRects.set(nodeId, rect)
            if (content) this.liveContents.set(nodeId, content)
            else this.liveContents.delete(nodeId)
        } else {
            this.liveContents.delete(nodeId)
            if (!this.liveRects.delete(nodeId)) return
        }
        const listeners = this.nodeListeners.get(nodeId)
        if (listeners) {
            for (const cb of listeners) cb()
        }
    }

    /** Document switch. Selection / dragging clear through their own sync
     *  paths so they notify. */
    resetZOrder(): void {
        this.zOrder = new Map()
        this.zCounter = 0
    }

    /** Cached until a notification invalidates it (useSyncExternalStore
     *  needs a stable snapshot). */
    getSlice(nodeId: string): NodeInteractionSlice {
        const cached = this.sliceCache.get(nodeId)
        const isSelected = this.selected.has(nodeId)
        const isDragging = this.dragging.has(nodeId)
        const isHovered = this.hovered === nodeId
        const selectedCount = this.selected.size
        const zOrder = this.zOrderOf(nodeId)
        const nudgeVersion = this.nudgeVersions.get(nodeId) ?? 0
        const liveRect = this.liveRects.get(nodeId)
        const liveContent = this.liveContents.get(nodeId)
        const keysDeferred = this.keysDeferred.has(nodeId)
        if (cached
            && cached.isSelected === isSelected
            && cached.isDragging === isDragging
            && cached.isHovered === isHovered
            && cached.selectedCount === selectedCount
            && cached.zOrder === zOrder
            && cached.nudgeVersion === nudgeVersion
            && cached.liveRect === liveRect
            && cached.liveContent === liveContent
            && cached.keysDeferred === keysDeferred) {
            return cached
        }
        const fresh: NodeInteractionSlice = { isSelected, isDragging, isHovered, selectedCount, zOrder, nudgeVersion, liveRect, liveContent, keysDeferred }
        this.sliceCache.set(nodeId, fresh)
        return fresh
    }

    subscribeNode(nodeId: string, cb: Listener): () => void {
        let set = this.nodeListeners.get(nodeId)
        if (!set) {
            set = new Set()
            this.nodeListeners.set(nodeId, set)
        }
        set.add(cb)
        return () => {
            set!.delete(cb)
            if (set!.size === 0) this.nodeListeners.delete(nodeId)
            // So unmounted nodes don't accumulate stale slices.
            if (!this.nodeListeners.has(nodeId)) this.sliceCache.delete(nodeId)
        }
    }

    subscribeSelection(cb: Listener): () => void {
        this.selectionListeners.add(cb)
        return () => { this.selectionListeners.delete(cb) }
    }

    subscribeDragging(cb: Listener): () => void {
        this.draggingListeners.add(cb)
        return () => { this.draggingListeners.delete(cb) }
    }

    /** Fires even when the selection was already empty, unlike
     *  setSelection. */
    /** Nodes a paste or a drop just made and selected: they keep the keys
     *  off (a key-taking node such as a Spreadsheet or Terminal does not take
     *  focus) until a press lands on them or they leave the selection. */
    deferKeys(ids: Iterable<string>): void {
        const changed = new Set<string>()
        for (const id of ids) {
            if (!this.keysDeferred.has(id)) {
                this.keysDeferred.add(id)
                changed.add(id)
            }
        }
        if (changed.size > 0) this.notifyNodes(changed)
    }

    /** A press landed on the node: it takes the keys as any selection does. */
    takeKeys(nodeId: string): void {
        if (this.keysDeferred.delete(nodeId)) this.notifyNodes(new Set([nodeId]))
    }

    notifySelectionCleared(): void {
        this.notify(this.clearedListeners)
    }

    subscribeSelectionCleared(cb: Listener): () => void {
        this.clearedListeners.add(cb)
        return () => { this.clearedListeners.delete(cb) }
    }

    private notifyNodes(ids: ReadonlySet<string>): void {
        ids.forEach(id => {
            const set = this.nodeListeners.get(id)
            if (set) set.forEach(cb => cb())
        })
    }

    private notify(listeners: Set<Listener>): void {
        listeners.forEach(cb => cb())
    }
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    if (a.size !== b.size) return false
    for (const item of a) {
        if (!b.has(item)) return false
    }
    return true
}

// A Frame's body (node slot), members (BoardVectorContent) and outline
// (FrameChromeLayer) are siblings that must interleave as ONE node, and native
// zIndex only orders siblings. So all three take the node's zOrder spread over
// a stride: body, art, chrome. A node raised above a Frame then covers its
// art, as "bring to front" must mean for a container.

const Z_STRIDE = 4

/**
 * Never-raised nodes stack by document position; a bump lifts above all of
 * them. Without a base, untouched nodes shared zOrder 0 and a Frame's art (a
 * step above its body) covered every node on the board.
 */
const Z_BUMP_BASE = 1_000_000

/** Paint / hit-test order of a node slot (every kind). */
export function slotZIndex(zOrder: number): number {
    return zOrder * Z_STRIDE
}

/** Above its own body, below the next node up. */
export function frameContentZIndex(zOrder: number): number {
    return zOrder * Z_STRIDE + 1
}

export function frameChromeZIndex(zOrder: number): number {
    return zOrder * Z_STRIDE + 2
}

export function useNodeInteraction(
    store: NodeInteractionStore,
    nodeId: string,
): NodeInteractionSlice {
    // Memoized: useSyncExternalStore re-subscribes whenever this changes.
    const subscribe = useCallback(
        (cb: () => void) => store.subscribeNode(nodeId, cb),
        [store, nodeId],
    )
    const getSnapshot = useCallback(() => store.getSlice(nodeId), [store, nodeId])
    return useSyncExternalStore(subscribe, getSnapshot)
}

/** The node as the slot shows it: at the live rect during an animated fit,
 *  else committed. Every node kind lays out at that rect as mid-resize. */
export function useNodeSlot<T extends { id: string; x: number; y: number; width?: number; height?: number }>(
    store: NodeInteractionStore,
    committed: T,
): { slice: NodeInteractionSlice; node: T } {
    const slice = useNodeInteraction(store, committed.id)
    const liveRect = slice.liveRect
    const node = useMemo(() => liveRect ? { ...committed, ...liveRect } : committed, [committed, liveRect])
    return { slice, node }
}

export function useSelectionSet(store: NodeInteractionStore): ReadonlySet<string> {
    const subscribe = useCallback(
        (cb: () => void) => store.subscribeSelection(cb),
        [store],
    )
    const getSnapshot = useCallback(() => store.getSelection(), [store])
    return useSyncExternalStore(subscribe, getSnapshot)
}

export function useDraggingSet(store: NodeInteractionStore): ReadonlySet<string> {
    const subscribe = useCallback(
        (cb: () => void) => store.subscribeDragging(cb),
        [store],
    )
    const getSnapshot = useCallback(() => store.getDragging(), [store])
    return useSyncExternalStore(subscribe, getSnapshot)
}

export { EMPTY_SET as EMPTY_NODE_ID_SET }
