// The Webpage node's video mode geometry (docs/proposals/webpage-video.md
// section 4): the node is the video, edge to edge, at the video's aspect.
// Shared by the body (its resize keeps the aspect), the paste that makes the
// node and the address change that turns a page into a video.

/** YouTube and Vimeo players are 16:9. */
const VIDEO_ASPECT = 16 / 9
/** A pasted video link's node width. */
export const VIDEO_DEFAULT_WIDTH = 480
/** YouTube's minimum player is 200 x 200 px; at 16:9 that is 356 wide. */
export const VIDEO_MIN_WIDTH = 356

/** The node's height at a width: the player's, at the video's aspect. */
export function videoNodeHeight(width: number): number {
    return Math.round(width / VIDEO_ASPECT)
}
