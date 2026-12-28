// Every texture the script API creates for one armed JavaScript node,
// memoized by op + params + input ids so stable per-frame recipes never
// re-dispatch; released whenever the arm ends. Past the soft byte budget it
// warns once per arm (usually a param that changes every frame, defeating
// the memo); past the hard caps it evicts LRU entries, and an image a user
// variable still holds reads disposed=true, so ops reject it rather than
// sample a freed texture.

import type { GPUContext } from "../../pipeline"
import type { ScriptImage, ScriptImageLike, ScriptImageRecord, ArenaCaps } from "./types"

const DEFAULT_ARENA_CAPS: ArenaCaps = {
    softBytes: 128 * 1024 * 1024,
    hardBytes: 256 * 1024 * 1024,
    hardEntries: 1024,
}

interface ArenaEntry {
    image: ScriptImage
    markReleased(): void
    memoKey: string | null
    bytes: number
    lastUse: number
}

export class ScriptResourceArena {
    private gpu: Pick<GPUContext, "releaseTexture"> | undefined
    private caps: ArenaCaps
    private entries = new Map<string, ArenaEntry>()
    /** A record entry is all-or-nothing: releasing any member drops it. */
    private memo = new Map<string, string | Record<string, string>>()
    private clock = 0
    private bytes = 0
    private warnedSoft = false

    constructor(
        gpu: Pick<GPUContext, "releaseTexture"> | undefined,
        caps: ArenaCaps = DEFAULT_ARENA_CAPS,
    ) {
        this.gpu = gpu
        this.caps = caps
    }

    get entryCount(): number {
        return this.entries.size
    }

    get byteSize(): number {
        return this.bytes
    }

    lookup(memoKey: string): ScriptImage | undefined {
        const textureId = this.memo.get(memoKey)
        if (textureId === undefined || typeof textureId !== "string") return undefined
        const entry = this.entries.get(textureId)
        if (!entry) {
            this.memo.delete(memoKey)
            return undefined
        }
        entry.lastUse = ++this.clock
        return entry.image
    }

    /** Only if EVERY member is live; otherwise the caller re-dispatches. */
    lookupRecord(memoKey: string): ScriptImageRecord | undefined {
        const ids = this.memo.get(memoKey)
        if (ids === undefined || typeof ids === "string") return undefined
        const record: ScriptImageRecord = {}
        for (const [name, textureId] of Object.entries(ids)) {
            const entry = this.entries.get(textureId)
            if (!entry) {
                this.memo.delete(memoKey)
                return undefined
            }
            record[name] = entry.image
        }
        for (const textureId of Object.values(ids)) {
            this.entries.get(textureId)!.lastUse = ++this.clock
        }
        return record
    }

    /** Takes over the fresh texture's one refcount. */
    adopt(memoKey: string | null, raw: ScriptImageLike): ScriptImage {
        const image = this.adoptEntry(memoKey, raw)
        if (memoKey !== null) this.memo.set(memoKey, raw.textureId)
        this.enforceCaps(new Set([raw.textureId]))
        return image
    }

    /** Each member is its own entry (own dispose / LRU) under the call's memo
     *  key, so releasing one invalidates the record. */
    adoptRecord(memoKey: string | null, raws: Record<string, ScriptImageLike>): ScriptImageRecord {
        const record: ScriptImageRecord = {}
        const ids: Record<string, string> = {}
        for (const [name, raw] of Object.entries(raws)) {
            record[name] = this.adoptEntry(memoKey, raw)
            ids[name] = raw.textureId
        }
        if (memoKey !== null) this.memo.set(memoKey, ids)
        this.enforceCaps(new Set(Object.values(ids)))
        return record
    }

    private adoptEntry(memoKey: string | null, raw: ScriptImageLike): ScriptImage {
        let released = false
        const arena = this
        const image: ScriptImage = {
            textureId: raw.textureId,
            width: raw.width,
            height: raw.height,
            ...(raw.tiles === true ? { tiles: true } : {}),
            get disposed() {
                return released
            },
            dispose() {
                arena.release(raw.textureId)
            },
        }
        const entry: ArenaEntry = {
            image,
            markReleased: () => { released = true },
            memoKey,
            bytes: raw.width * raw.height * 4,
            lastUse: ++this.clock,
        }
        this.entries.set(raw.textureId, entry)
        this.bytes += entry.bytes
        return image
    }

    /** Idempotent. */
    release(textureId: string): void {
        const entry = this.entries.get(textureId)
        if (!entry) return
        this.entries.delete(textureId)
        if (entry.memoKey !== null) this.memo.delete(entry.memoKey)
        this.bytes -= entry.bytes
        entry.markReleased()
        this.gpu?.releaseTexture(textureId)
    }

    releaseAll(): void {
        for (const [textureId, entry] of this.entries) {
            entry.markReleased()
            this.gpu?.releaseTexture(textureId)
        }
        this.entries.clear()
        this.memo.clear()
        this.bytes = 0
        this.warnedSoft = false
    }

    private enforceCaps(protectIds: ReadonlySet<string>): void {
        if (!this.warnedSoft && this.bytes > this.caps.softBytes) {
            this.warnedSoft = true
            if (typeof console !== "undefined") {
                console.warn(
                    `[JavaScript node] script images exceed ${Math.round(this.caps.softBytes / (1024 * 1024))} MB ` +
                    `(${this.entries.size} textures). A param that changes every frame defeats memoization; ` +
                    `reuse params or dispose() intermediates.`,
                )
            }
        }
        while (this.entries.size > this.caps.hardEntries || this.bytes > this.caps.hardBytes) {
            let oldestId: string | null = null
            let oldestUse = Infinity
            for (const [textureId, entry] of this.entries) {
                if (protectIds.has(textureId)) continue
                if (entry.lastUse < oldestUse) {
                    oldestUse = entry.lastUse
                    oldestId = textureId
                }
            }
            if (oldestId === null) return
            this.release(oldestId)
        }
    }
}
