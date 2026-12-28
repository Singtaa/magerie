// A video with nothing to play yet (#1060): its source bakes video and has
// not rendered. Render and Export say which node to render first.

import { getNodeRegistry } from "../nodes"
import type { VideoCompositionDesc } from "../video"

/** "Render the Flipbook first ...", or undefined when the video plays. */
export function pendingVideoMessage(desc: Pick<VideoCompositionDesc, "pending" | "tracks"> | undefined): string | undefined {
    const pending = desc?.pending
    if (!pending || desc.tracks.some(t => t.clips.length > 0)) return undefined
    const name = getNodeRegistry().get(pending.nodeType)?.displayName ?? "source"
    return `Render the ${name} first: it has no video yet.`
}
