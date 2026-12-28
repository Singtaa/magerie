// Web video (YouTube and Vimeo links played in their official embedded
// players): see README.md.

export type { SessionPoster, VideoHost, VideoLink, VideoPoster } from "./types"
export { videoLinkOf, parseStartSec } from "./videoLink"
export { oembedUrlFor, posterFromOEmbed, fetchPoster, sessionPoster, clearSessionPosters, setPosterSink, setPosterSource, postersFromTake, posterKeyOf } from "./poster"
export { embedUrlFor, playerPageHtml, playerFrameStyle, YOUTUBE_HIDDEN_PARTS, PLAYER_BASE_URL } from "./playerPage"
export { hasWebVideoPlayer, openWebVideoPlayer, closeWebVideoPlayer, clickWebVideoPlayer, setWebVideoControlsLive } from "./player"
export type { WebVideoEvent } from "./types"
