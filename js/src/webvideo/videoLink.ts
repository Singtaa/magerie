// videoLinkOf: is this URL one video on YouTube or Vimeo? Pure, no URL class
// (QuickJS has none), so a table test pins every form.

import type { VideoLink } from "./types"

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/
const VIMEO_ID = /^\d{1,12}$/
const VIMEO_HASH = /^[0-9a-f]{6,20}$/i
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
    "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"])
const VIMEO_HOSTS = new Set(["vimeo.com", "www.vimeo.com", "player.vimeo.com"])
/** Longer than any start a person types; past it the value is not a time. */
const MAX_START_SEC = 24 * 3600

interface UrlParts {
    host: string
    segments: string[]
    query: Map<string, string>
    fragment: string
}

function decode(s: string): string {
    try { return decodeURIComponent(s.replace(/\+/g, " ")) } catch { return s }
}

function partsOf(url: string): UrlParts | null {
    const s = url.trim()
    const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`
    const m = /^https?:\/\/([^/?#\s]+)([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i.exec(withScheme)
    if (!m || m[1].includes("@")) return null
    const query = new Map<string, string>()
    for (const kv of (m[3] ?? "").slice(1).split("&")) {
        if (!kv) continue
        const i = kv.indexOf("=")
        const key = decode(i < 0 ? kv : kv.slice(0, i))
        if (!query.has(key)) query.set(key, i < 0 ? "" : decode(kv.slice(i + 1)))
    }
    return {
        host: m[1].toLowerCase().replace(/:\d+$/, ""),
        segments: m[2].split("/").filter(p => p !== ""),
        query,
        fragment: (m[4] ?? "").slice(1),
    }
}

/** "90", "90s", "1m30s", "1h2m3s" -> seconds; anything else -> 0. */
export function parseStartSec(raw: string | undefined): number {
    if (!raw) return 0
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(raw.trim())
    if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return 0
    const sec = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
    return sec > 0 && sec <= MAX_START_SEC ? sec : 0
}

function fragmentStart(fragment: string): number {
    const m = /(?:^|&)t=([^&]*)/.exec(fragment)
    return m ? parseStartSec(m[1]) : 0
}

function youtube(p: UrlParts): VideoLink | null {
    let id: string | undefined
    if (p.host.endsWith("youtu.be")) id = p.segments[0]
    else if (p.segments[0] === "watch") id = p.query.get("v")
    else if (["shorts", "embed", "live", "v"].includes(p.segments[0] ?? "")) id = p.segments[1]
    if (!id || !YOUTUBE_ID.test(id)) return null
    const startSec = parseStartSec(p.query.get("t") ?? p.query.get("start")) || fragmentStart(p.fragment)
    return { host: "youtube", id, startSec, watchUrl: `https://www.youtube.com/watch?v=${id}` }
}

function vimeo(p: UrlParts): VideoLink | null {
    const s = p.segments
    let id: string | undefined
    let hash: string | undefined
    if (p.host === "player.vimeo.com") {
        if (s[0] === "video") id = s[1]
    } else if (s.length > 0 && VIMEO_ID.test(s[0])) {
        id = s[0]
        hash = s[1]
    } else if (s[0] === "channels" && s.length >= 3) {
        id = s[2]
    } else if ((s[0] === "groups" && s[2] === "videos") || ((s[0] === "showcase" || s[0] === "album") && s[2] === "video")) {
        id = s[3]
    }
    if (!id || !VIMEO_ID.test(id)) return null
    hash = hash ?? p.query.get("h")
    if (hash !== undefined && !VIMEO_HASH.test(hash)) hash = undefined
    return {
        host: "vimeo", id, startSec: fragmentStart(p.fragment),
        ...(hash ? { hash } : {}),
        watchUrl: `https://vimeo.com/${id}${hash ? `/${hash}` : ""}`,
    }
}

/** One video on YouTube (watch, youtu.be, shorts, embed, live) or Vimeo
 *  (the page, the player, channels, groups, showcases), else null. A
 *  playlist with no video, a channel or a search is not one video. */
export function videoLinkOf(url: string): VideoLink | null {
    const p = partsOf(url)
    if (!p) return null
    if (YOUTUBE_HOSTS.has(p.host)) return youtube(p)
    if (VIMEO_HOSTS.has(p.host)) return vimeo(p)
    return null
}
