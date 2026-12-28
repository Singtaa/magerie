// The native pipeline engine's paint-texture retains. Native stores
// instance-state values as opaque JSON strings and does not know which hold
// GPU texture ids, so the engine wraps setNodeInstanceState with a retain
// for paintCanvasTextureId* keys: delete→undo keeps the strokes even when
// the output cache drops the texture between executions.
//
// Active: nodeId → (key → retained textureId). Tombstoned: the same, moved
// here when the node is tombstoned, released when native's LRU reports the
// node dropped (#820 P4: native owns the depth; there is no count here).

type Buckets = Map<string, Map<string, string>>

export class PaintTextureRetains {
    private active: Buckets = new Map()
    private tombstoned: Buckets = new Map()

    constructor(
        private readonly retain: (textureId: string) => void,
        private readonly release: (textureId: string) => void,
    ) {}

    /** A paint key's new texture (empty clears it): retain it, release the old. */
    set(nodeId: string, key: string, texId: string): void {
        let bucket = this.active.get(nodeId)
        const oldTexId = bucket?.get(key) ?? ""
        if (oldTexId === texId) return
        if (texId) this.retain(texId)
        if (oldTexId) this.release(oldTexId)
        if (texId) {
            if (!bucket) {
                bucket = new Map()
                this.active.set(nodeId, bucket)
            }
            bucket.set(key, texId)
        } else if (bucket) {
            bucket.delete(key)
            if (bucket.size === 0) this.active.delete(nodeId)
        }
    }

    /** The same from an executor, which hands over the reference it made (a
     *  load's, a retain of its own): the state holds one, the executor none. */
    adopt(nodeId: string, key: string, texId: string): void {
        this.set(nodeId, key, texId)
        if (texId) this.release(texId)
    }

    /** Before handle.tombstoneNode. The retains stay live in the tombstone,
     *  so the undo restores the same texture ids. A prior tombstone of the
     *  id is superseded (released), as native replaces its own. */
    tombstone(nodeId: string): void {
        const retains = this.active.get(nodeId)
        if (!retains || retains.size === 0) return
        this.releaseBucket(this.tombstoned, nodeId)
        this.tombstoned.set(nodeId, retains)
        this.active.delete(nodeId)
    }

    /** handle.tombstoneNode's result: native dropped these nodes' state. */
    dropTombstones(nodeIds: readonly string[]): void {
        for (const nodeId of nodeIds) this.releaseBucket(this.tombstoned, nodeId)
    }

    /** After handle.restoreTombstone, in lockstep with native's state. */
    restore(nodeId: string): void {
        const tombstoned = this.tombstoned.get(nodeId)
        if (!tombstoned) return
        // Active retains here should not happen (a restore implies a
        // tombstone): merge the tombstone over them, releasing any displaced.
        const active = this.active.get(nodeId)
        if (active) {
            for (const [k, oldTexId] of active) {
                if (tombstoned.has(k) && oldTexId !== tombstoned.get(k)) this.release(oldTexId)
            }
        }
        this.active.set(nodeId, tombstoned)
        this.tombstoned.delete(nodeId)
    }

    /** A node's active retains, its state dropped without a tombstone. */
    releaseNode(nodeId: string): void {
        this.releaseBucket(this.active, nodeId)
    }

    /** purgeRemovedInstanceStates: every tombstone. */
    purgeTombstones(): void {
        for (const nodeId of [...this.tombstoned.keys()]) this.releaseBucket(this.tombstoned, nodeId)
    }

    /** dispose: everything. */
    releaseAll(): void {
        for (const nodeId of [...this.active.keys()]) this.releaseBucket(this.active, nodeId)
        this.purgeTombstones()
    }

    private releaseBucket(buckets: Buckets, nodeId: string): void {
        const bucket = buckets.get(nodeId)
        if (!bucket) return
        for (const texId of bucket.values()) {
            if (texId) this.release(texId)
        }
        buckets.delete(nodeId)
    }
}
