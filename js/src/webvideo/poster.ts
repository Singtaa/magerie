// The card a video node draws when its live player can't be shown (covered,
// off screen, too small, offline): title, channel and thumbnail from the
// host's oEmbed (no key), fetched live and held in memory for the session.
// Storing it is fine, YouTube's included (docs/proposals/webpage-video.md
// section 5): a take keeps each poster its board showed (setPosterSink), and
// its replay or export draws the take's, never fetching (setPosterSource).

import type { SessionPoster, VideoLink, VideoPoster } from "./types"

/** A thumbnail is a few tens of KB; larger is not a thumbnail. */
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024
/** Only the hosts' own image servers are fetched for a thumbnail. */
const THUMBNAIL_URL = /^https:\/\/(i\d?\.ytimg\.com|i\.vimeocdn\.com)\/[^\s"'<>]+$/i

export function oembedUrlFor(link: VideoLink): string {
    const url = encodeURIComponent(link.watchUrl)
    return link.host === "youtube"
        ? `https://www.youtube.com/oembed?format=json&url=${url}`
        : `https://vimeo.com/api/oembed.json?url=${url}`
}

const str = (v: unknown): string | null => typeof v === "string" && v.trim() !== "" ? v.trim() : null
const num = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null

/** An oEmbed response's poster, or null when it is not one video with a
 *  title and a thumbnail on the host's image server. */
export function posterFromOEmbed(body: string): VideoPoster | null {
    let j: Record<string, unknown>
    try {
        const parsed: unknown = JSON.parse(body)
        if (!parsed || typeof parsed !== "object") return null
        j = parsed as Record<string, unknown>
    } catch { return null }
    const title = str(j.title)
    const thumbnailUrl = str(j.thumbnail_url)
    if (j.type !== "video" || !title || !thumbnailUrl || !THUMBNAIL_URL.test(thumbnailUrl)) return null
    const durationSec = num(j.duration)
    return {
        title,
        author: str(j.author_name) ?? "",
        thumbnailUrl,
        width: num(j.thumbnail_width) ?? num(j.width) ?? 480,
        height: num(j.thumbnail_height) ?? num(j.height) ?? 360,
        ...(durationSec ? { durationSec: Math.round(durationSec) } : {}),
    }
}

/** A poster's key: one per video, whatever the link's start time. */
export const posterKeyOf = (link: VideoLink): string => `${link.host}-${link.id}`
const keyOf = posterKeyOf
/** This session's posters, cleared with the board. */
const session = new Map<string, SessionPoster>()
const inflight = new Map<string, Array<(poster: SessionPoster | null) => void>>()

// Where a take recording gets each poster (record/session.ts): every poster
// held when it starts, then each fetched while it runs.
let sink: ((key: string, poster: SessionPoster) => void) | null = null
/** The take's recorder, or null when none records. Set, it gets the posters
 *  this session holds now at once. */
export function setPosterSink(next: ((key: string, poster: SessionPoster) => void) | null): void {
    sink = next
    if (next) for (const [key, poster] of session) next(key, poster)
}

// While a take replays: the take's posters, and nothing is fetched (a poster
// the take lacks draws the card the board draws offline).
let source: ((key: string) => SessionPoster | null) | null = null
/** The playing take's posters (record/replay.ts), or null for the network. */
export function setPosterSource(next: ((key: string) => SessionPoster | null) | null): void {
    source = next
}

/** A take is replaying: its posters are what shows, and a board keeps none
 *  of them as its own. */
export function postersFromTake(): boolean {
    return source !== null
}

/** The poster already fetched this session, or null. */
export function sessionPoster(link: VideoLink): SessionPoster | null {
    if (source) return source(keyOf(link))
    return session.get(keyOf(link)) ?? null
}

/** Forget every poster: on board close, and in tests. */
export function clearSessionPosters(): void {
    session.clear()
}

/** Fetch the poster and its thumbnail into memory and call `done` with it
 *  (null when the oEmbed fails: offline, a private or removed video,
 *  embedding refused; a failure is not remembered, so the next ask tries
 *  again). Video nodes of one video share one request. `fresh` (Refresh)
 *  asks the host again even when this session holds the poster; the held
 *  one stays until the answer lands, and a failed ask keeps it. */
export function fetchPoster(link: VideoLink, done: (poster: SessionPoster | null) => void, fresh = false): void {
    const key = keyOf(link)
    if (source) { done(source(key)); return }
    const have = fresh ? undefined : session.get(key)
    if (have) { done(have); return }
    const waiting = inflight.get(key)
    if (waiting) { waiting.push(done); return }
    const callbacks = [done]
    inflight.set(key, callbacks)
    const finish = (fetched: SessionPoster | null) => {
        inflight.delete(key)
        if (fetched) session.set(key, fetched)
        if (fetched && sink) sink(key, fetched)
        // A fresh ask that failed answers with the poster already held.
        const poster = fetched ?? session.get(key) ?? null
        for (const cb of callbacks) cb(poster)
    }
    magerie.http.request({ url: oembedUrlFor(link), timeoutSeconds: 10 }, (res) => {
        const poster = res.ok && res.body ? posterFromOEmbed(res.body) : null
        if (!poster) { finish(null); return }
        magerie.http.request({ url: poster.thumbnailUrl, binaryResponse: true, timeoutSeconds: 10 }, (img) => {
            const data = img.ok ? img.data : undefined
            const thumbnail = data && data.byteLength > 0 && data.byteLength <= MAX_THUMBNAIL_BYTES ? data : null
            finish({ poster, thumbnail })
        })
    })
}
