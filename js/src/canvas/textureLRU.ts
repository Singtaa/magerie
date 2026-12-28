// Bounded cache of JS-owned GPU texture ids, for every texture cache that must
// not grow for the life of the process: the brush shape / grain loaders
// (brushSettingsToCanvasOpts) and the brush picker thumbnails
// (node-graph/brushAutoPreview, #547). LRU by Map insertion order; every
// texture that leaves is released exactly once.

import type { TextureLRU, TextureLRUOptions } from "./types"

export function createTextureLRU(options: TextureLRUOptions): TextureLRU {
    const { limit, deferRelease = false } = options
    const entries = new Map<string, string>()
    // group -> the one key currently filed under it, and back.
    const groupKey = new Map<string, string>()
    const keyGroup = new Map<string, string>()

    function release(textureIds: string[]): void {
        if (textureIds.length === 0) return
        if (typeof magerie === "undefined" || !magerie.gpu) return
        function releaseEvictedTextures(): void {
            for (const id of textureIds) {
                try { magerie.gpu?.releaseTexture(id) } catch { /* already released */ }
            }
        }
        // A consumer may still be bound to the texture this frame, and an
        // Image element does not retain: it revalidates a raw id per frame,
        // so a synchronous free blanks it until its owner re-resolves (#546
        // H3.2). One tick is enough for the owner's re-render.
        // Kept on purpose (#897 timer allowlist, by this callback's name): the
        // cache lives for the process, so no unmount owns the tick; it only
        // frees textures the cache alone held, and runs once.
        if (deferRelease) setTimeout(releaseEvictedTextures, 0)
        else releaseEvictedTextures()
    }

    /** Not yet released: the caller does. */
    function take(key: string): string | undefined {
        const tex = entries.get(key)
        if (tex === undefined) return undefined
        entries.delete(key)
        const group = keyGroup.get(key)
        if (group !== undefined) {
            keyGroup.delete(key)
            if (groupKey.get(group) === key) groupKey.delete(group)
        }
        return tex
    }

    return {
        get(key: string): string | undefined {
            const tex = entries.get(key)
            if (tex === undefined) return undefined
            if (typeof magerie !== "undefined" && magerie.gpu && magerie.gpu.hasTexture(tex) === false) {
                // Freed under us (e.g. a test reset): forget it, nothing to release.
                take(key)
                return undefined
            }
            entries.delete(key)
            entries.set(key, tex)
            return tex
        },

        set(key: string, textureId: string, group?: string): void {
            const stale: string[] = []
            const prev = take(key)
            if (prev !== undefined && prev !== textureId) stale.push(prev)
            if (group !== undefined) {
                const superseded = groupKey.get(group)
                if (superseded !== undefined) {
                    const tex = take(superseded)
                    if (tex !== undefined) stale.push(tex)
                }
                groupKey.set(group, key)
                keyGroup.set(key, group)
            }
            entries.set(key, textureId)
            while (entries.size > limit) {
                const oldest = entries.keys().next().value
                if (oldest === undefined) break
                const tex = take(oldest)
                if (tex !== undefined) stale.push(tex)
            }
            release(stale)
        },

        deleteWhere(match: (key: string) => boolean): number {
            const stale: string[] = []
            for (const key of [...entries.keys()]) {
                if (!match(key)) continue
                const tex = take(key)
                if (tex !== undefined) stale.push(tex)
            }
            release(stale)
            return stale.length
        },

        clear(): void {
            const stale = [...entries.values()]
            entries.clear()
            groupKey.clear()
            keyGroup.clear()
            release(stale)
        },

        get size(): number {
            return entries.size
        },
    }
}
