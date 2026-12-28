// Public types of the web video module: links to YouTube and Vimeo videos,
// their posters and the poster cache. See README.md.

export type VideoHost = "youtube" | "vimeo"

/** A link to one video on a host we can play in its official embedded
 *  player. Ids are validated, so they are safe in a path or a URL. */
export interface VideoLink {
    host: VideoHost
    /** YouTube: 11 characters of [A-Za-z0-9_-]. Vimeo: digits. */
    id: string
    /** From t= / start= / #t=, in whole seconds; 0 = the start. */
    startSec: number
    /** Vimeo unlisted videos: the privacy hash the player needs. */
    hash?: string
    /** The canonical page of the video, for oEmbed and "Open in browser". */
    watchUrl: string
}

/** What the card shows at rest: from the host's oEmbed, no key. */
export interface VideoPoster {
    title: string
    author: string
    thumbnailUrl: string
    width: number
    height: number
    /** Vimeo's oEmbed gives it; YouTube's does not (absent). */
    durationSec?: number
}

/** A poster held for this session (a take recording keeps it too): the oEmbed
 *  data and the thumbnail bytes, null when it could not be fetched. */
export interface SessionPoster {
    poster: VideoPoster
    thumbnail: ArrayBuffer | null
}

/** What a live player reports (magerie.webVideo). */
export type { WebVideoEvent } from "../magerie-webvideo"
