// The live player for one Webpage node with a video link: build its page
// and hand it to the native player service (magerie.webVideo). The node
// body calls these; it never touches the binding.

import type { WebVideoEvent } from "../magerie-webvideo"
import type { VideoLink } from "./types"
import { playerPageHtml, playerFrameStyle, PLAYER_BASE_URL } from "./playerPage"

/** False on a platform with no player (Windows, for now). */
export function hasWebVideoPlayer(): boolean {
    return typeof magerie !== "undefined" && !!magerie.webVideo && magerie.webVideo.maxLive() > 0
}

/** Open the link's player over the element `anchorTestId` (the node body's
 *  player area). `ownerTestId`, the node's root: what lies over the player
 *  from inside it (its handles, its ring) doesn't hide it; anything else
 *  painted above it does. Returns the player id, or 0 when there is no player on
 *  this platform or the element is not mounted. Wherever the player is not
 *  showing (too small, out of view, waiting for one of the maxLive views)
 *  the body's card is what the person sees. */
export function openWebVideoPlayer(link: VideoLink, anchorTestId: string, title: string, onEvent: (event: WebVideoEvent) => void,
    ownerTestId?: string): number {
    if (!hasWebVideoPlayer()) return 0
    return magerie.webVideo.open({ anchorTestId, html: playerPageHtml(link, title), baseUrl: PLAYER_BASE_URL, ownerTestId, frameStyle: playerFrameStyle(link) }, onEvent)
}

export function closeWebVideoPlayer(id: number): void {
    if (id > 0 && hasWebVideoPlayer()) magerie.webVideo.close(id)
}

/** The board takes every press on a player; a click that did not become a
 *  drag is handed on here, at (x, y) in the anchor's layout units. */
export function clickWebVideoPlayer(id: number, x: number, y: number, clickCount: number): boolean {
    return id > 0 && hasWebVideoPlayer() && magerie.webVideo.click(id, x, y, clickCount)
}

/** YouTube's and Vimeo's control strip, the player's own points: it takes
 *  presses itself (scrubbing, volume) while its node is the sole selection. */
const CONTROL_STRIP_PT = 48

export function setWebVideoControlsLive(id: number, live: boolean): void {
    if (id > 0 && hasWebVideoPlayer()) magerie.webVideo.setPassthroughBottom(id, live ? CONTROL_STRIP_PT : 0)
}
