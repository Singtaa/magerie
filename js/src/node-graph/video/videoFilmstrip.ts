// One fetch per (source path, density step); a clip pill draws its source
// window as cells over the full-source strip (filmstripCells), so trim / speed
// / split edits remap cells with no decode work and clips share one texture.
//
// Every source fetches its base strip at once. A 2x / 4x strip is fetched
// only after the desired step holds for FILMSTRIP_DENSITY_DEBOUNCE_MS, so a
// pinch never thrashes decodes. Rendering uses the FINEST resolved strip
// (finer is better at every zoom), so zoom-out has no swap-back or flicker.
//
// Strips hold GPU textures, so this cache owns them: entries it fetched are
// released when evicted (subscriber-free, oldest first, past MAX_STRIPS).
// Seeded test entries are never released.
//
// A failed fetch is never an answer (#901): utils/readRetry decides when it
// is fetched again, while a pill still shows the source. When the last pill
// goes, its wait goes too (#897).

import { useEffect, useReducer, useRef } from "react"
import { filmstripTileCountAt, FILMSTRIP_TILE_HEIGHT } from "../../video"
import type { FilmstripDensityMul } from "../../video"
import { createReadRetry } from "../../utils"

/** A resolved strip: one horizontal texture of tileCount uniform samples. */
export interface FilmstripInfo {
    textureId: string
    width: number
    height: number
    tileWidth: number
    tileCount: number
}

interface FilmstripEntry {
    /** null while out and after a failed fetch. */
    info: FilmstripInfo | null
    /** A fetch is out. */
    out: boolean
    subs: Set<() => void>
    /** False for seeded test entries, which are never released. */
    owned: boolean
}

/** How long a desired density step must hold before its strip is fetched,
 *  keeping decode work off the pinch path. */
export const FILMSTRIP_DENSITY_DEBOUNCE_MS = 400

const DENSITY_LADDER: FilmstripDensityMul[] = [4, 2, 1]

/** A few MB each at most; 16 covers a working session across all steps. */
const MAX_STRIPS = 16

const cache = new Map<string, FilmstripEntry>()
const retry = createReadRetry()

const keyOf = (path: string, mul: FilmstripDensityMul): string => `${path}|x${mul}`

function evictIfOver(): void {
    if (cache.size <= MAX_STRIPS) return
    for (const [key, entry] of cache) {
        if (cache.size <= MAX_STRIPS) break
        if (entry.subs.size > 0) continue
        if (entry.owned && entry.info) magerie.gpu?.releaseTexture(entry.info.textureId)
        cache.delete(key)
        retry.forget(key)
    }
}

function fetchStrip(key: string, e: FilmstripEntry, path: string, count: number): void {
    const fetch = magerie.video?.filmstrip
    if (!fetch) return   // engine without filmstrip: label-only pills
    e.out = true
    fetch.call(magerie.video, path, count, FILMSTRIP_TILE_HEIGHT, (result) => {
        // Evicted (and maybe re-created) while decoding: only a
        // still-current entry owns the texture.
        if (cache.get(key) !== e) {
            if (result) magerie.gpu?.releaseTexture(result.textureId)
            return
        }
        e.out = false
        if (!result) {
            // No pill shows the source any more: nothing waits to ask again
            // (#897). The next pill to show it asks at once.
            if (e.subs.size === 0) { retry.forget(key); return }
            retry.failed(key, () => {
                if (cache.get(key) === e && e.subs.size > 0) fetchStrip(key, e, path, count)
            })
            return
        }
        retry.succeeded(key)
        e.info = result
        e.owned = true
        for (const s of e.subs) s()
    })
}

/** Fetches once per (path, mul), and again after a failure once its wait is
 *  over; the callback fires when the strip resolves. */
export function subscribeFilmstrip(
    path: string,
    durationSec: number,
    cb: () => void,
    mul: FilmstripDensityMul = 1,
): () => void {
    const key = keyOf(path, mul)
    let entry = cache.get(key)
    if (!entry) {
        entry = { info: null, out: false, subs: new Set(), owned: false }
        cache.set(key, entry)
        evictIfOver()
    }
    // The subscriber first: a fetch that fails at once must see a pill
    // still waiting on the source, or it arms no retry.
    entry.subs.add(cb)
    if (!entry.info && !entry.out && retry.due(key)) fetchStrip(key, entry, path, filmstripTileCountAt(durationSec, mul))
    return () => {
        entry!.subs.delete(cb)
        if (entry!.subs.size === 0 && !entry!.info) retry.forget(key)
    }
}

export function getCachedFilmstrip(path: string, mul: FilmstripDensityMul = 1): FilmstripInfo | null {
    return cache.get(keyOf(path, mul))?.info ?? null
}

/** What the pills render: finer is better at every zoom. */
export function getBestFilmstrip(path: string): FilmstripInfo | null {
    for (const mul of DENSITY_LADDER) {
        const info = getCachedFilmstrip(path, mul)
        if (info) return info
    }
    return null
}

/** Test-only. */
export function _seedFilmstripCacheForTests(path: string, info: FilmstripInfo, mul: FilmstripDensityMul = 1): void {
    cache.set(keyOf(path, mul), { info, out: false, subs: new Set(), owned: false })
}

/** Test-only: keys are `path|xMul`. */
export function _filmstripCacheKeysForTests(): string[] {
    return [...cache.keys()]
}

/** Test-only. Releases owned textures. */
export function _resetFilmstripCacheForTests(): void {
    for (const entry of cache.values()) {
        if (entry.owned && entry.info) magerie.gpu?.releaseTexture(entry.info.textureId)
    }
    cache.clear()
    retry.reset()
}

export interface FilmstripRequest {
    path: string
    durationSec: number
    /** From filmstripDensityMul. */
    desiredMul?: FilmstripDensityMul
}

/** The finest resolved strip per path; re-renders when a fetch resolves. */
export function useSourceFilmstrips(sources: FilmstripRequest[]): Map<string, FilmstripInfo> {
    const [, bump] = useReducer((x: number) => x + 1, 0)
    const baseKey = sources.map(s => s.path).join("|")
    useEffect(() => {
        const unsubs = sources.map(s => subscribeFilmstrip(s.path, s.durationSec, bump, 1))
        return () => { for (const u of unsubs) u() }
        // baseKey is the stable dep; `sources`/`bump` are derived from it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [baseKey])

    // One debounce timer per (path, mul); a changed step cancels the pending
    // one, so only a held zoom fetches. Subscriptions stick until unmount.
    const hiUnsubsRef = useRef(new Map<string, () => void>())
    const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
    const hiKey = sources.map(s => `${s.path}|x${s.desiredMul ?? 1}`).join(",")
    useEffect(() => {
        const timers = timersRef.current
        for (const s of sources) {
            const mul = s.desiredMul ?? 1
            const key = keyOf(s.path, mul)
            for (const [tk, t] of timers) {
                if (tk.startsWith(`${s.path}|`) && tk !== key) {
                    clearTimeout(t)
                    timers.delete(tk)
                }
            }
            if (mul <= 1 || hiUnsubsRef.current.has(key) || timers.has(key)) continue
            timers.set(key, setTimeout(() => {
                timers.delete(key)
                hiUnsubsRef.current.set(key, subscribeFilmstrip(s.path, s.durationSec, bump, mul))
            }, FILMSTRIP_DENSITY_DEBOUNCE_MS))
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hiKey])
    useEffect(() => () => {
        for (const t of timersRef.current.values()) clearTimeout(t)
        timersRef.current.clear()
        for (const u of hiUnsubsRef.current.values()) u()
        hiUnsubsRef.current.clear()
    }, [])

    const map = new Map<string, FilmstripInfo>()
    for (const s of sources) {
        const info = getBestFilmstrip(s.path)
        if (info) map.set(s.path, info)
    }
    return map
}
