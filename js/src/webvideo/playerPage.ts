// The page the embedded player loads in: a few lines of HTML around the
// host's stock iframe. The native player loads it with PLAYER_ORIGIN as its
// base URL, so the Referer the player sees is the app's identifier, as
// YouTube's Required Minimum Functionality asks (without one: Error 153).

import type { VideoLink } from "./types"

/** The app identifier as an origin. The release bundle id in every build:
 *  the player identifies the app, not the build flavour. */
const PLAYER_ORIGIN = "https://com.magerie.app"
/** Base URL the native view loads playerPageHtml with. */
export const PLAYER_BASE_URL = `${PLAYER_ORIGIN}/`
/** The only hosts the player view may load; anything else opens in the
 *  system browser. */
const PLAYER_FRAME_HOSTS = ["www.youtube-nocookie.com", "player.vimeo.com"]

/** The stock embedded player for the link, cued at its start time. It
 *  loads with the board, so it never autoplays: the person presses the
 *  player's own play button (YouTube's terms: no autoplay before a person
 *  asks). youtube-nocookie: no cookies until the person plays. */
export function embedUrlFor(link: VideoLink): string {
    if (link.host === "youtube") {
        const q = ["playsinline=1", "enablejsapi=1", "rel=0",
            `origin=${encodeURIComponent(PLAYER_ORIGIN)}`]
        if (link.startSec > 0) q.push(`start=${link.startSec}`)
        return `https://www.youtube-nocookie.com/embed/${link.id}?${q.join("&")}`
    }
    const q = [...(link.hash ? [`h=${link.hash}`] : []), "dnt=1"]
    return `https://player.vimeo.com/video/${link.id}?${q.join("&")}${link.startSec > 0 ? `#t=${link.startSec}s` : ""}`
}

/** Parts of YouTube's player the node hides, so a paused video is cleaner:
 *  its copy-link button and the "More videos" pill. A chosen trade: it looks
 *  much better, and it is known to be against YouTube's terms: Developer
 *  Policies III.I.4 ("you must not remove, obscure, alter, or disable any
 *  links that appear in YouTube players") and III.I.6, and Required Minimum
 *  Functionality ("You must not make changes to the YouTube player that are
 *  not explicitly described by the API documentation"). Empty this list to
 *  switch it all off. Never the logo, the title, Watch on YouTube or anything
 *  ad-related.
 *  The names are YouTube's own components: WebKit gets its mobile-web player
 *  (ytm-*); a renamed part simply shows again, and webvideo-youtube-live
 *  fails. */
export const YOUTUBE_HIDDEN_PARTS: readonly string[] = [
    // The copy-link button, and the holder it sits in (left alone, an empty
    // grey sliver).
    "ytm-button-renderer.icon-link",
    ".action-menu-engagement-buttons-wrapper",
    // The paused "More videos" pill.
    "ytm-fullscreen-related-videos-entry-point-view-model",
]

/** The style the native player puts in the player's own frame: "" for
 *  none. */
export function playerFrameStyle(link: VideoLink): string {
    if (link.host !== "youtube" || YOUTUBE_HIDDEN_PARTS.length === 0) return ""
    return `${YOUTUBE_HIDDEN_PARTS.join(", ")} { display: none !important; }`
}

function escapeAttr(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
        .replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** The whole player page. The policy lets it frame only the two player
 *  hosts and run no script of its own; the iframe keeps the Referer
 *  (never no-referrer, which the terms forbid). */
export function playerPageHtml(link: VideoLink, title: string): string {
    const frames = PLAYER_FRAME_HOSTS.map(h => `https://${h}`).join(" ")
    return [
        "<!DOCTYPE html>",
        "<html><head><meta charset=\"utf-8\">",
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${frames}; style-src 'unsafe-inline'">`,
        "<meta name=\"referrer\" content=\"strict-origin-when-cross-origin\">",
        "<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;display:block;width:100%;height:100%}</style>",
        "</head><body>",
        `<iframe src="${escapeAttr(embedUrlFor(link))}" title="${escapeAttr(title)}" ` +
            "allow=\"autoplay; encrypted-media; picture-in-picture; fullscreen\" allowfullscreen " +
            "referrerpolicy=\"strict-origin-when-cross-origin\"></iframe>",
        "</body></html>",
    ].join("\n")
}
