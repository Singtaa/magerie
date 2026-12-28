// A video put on the board, by Cmd+V, a drop or an agent's import_images.
// Copied in, it goes inside the document as a Video node, so a pasted video
// (Cmd+V) is 100% in that Magerie document: the file is probed, then copied
// in by a worker a chunk at a time (embedFileAsync), with a progress entry;
// JS never holds the bytes. A video's address is downloaded first
// (mediaDownload). Linked (the drop's Link to File), it is a Video Proxy on
// the file.

import type { GraphNode, MediaImportIO } from "./types"
import { NODE_WIDTH, NODE_HEIGHT } from "./types"
import { createGraphNode } from "./nodeFactory"
import { computeFitRatioSize } from "./imageContainTransform"
import { generateGuid } from "../graph-model"
import { probeVideoParams } from "../video"
import { isAssetTooLarge, assetTooLargeMessage } from "../document"
import { downloadMedia } from "./mediaDownload"

export type VideoImportIO = MediaImportIO

/** What a probe of a video file says, null for no video. */
export type VideoProbe = NonNullable<Parameters<Parameters<typeof probeVideoParams>[1]>[0]>

/** A Video node holding the file at `path`, named `name`. Asynchronous: the
 *  node lands once the probe and the copy are done. `done` runs either way. */
export function importVideoFile(path: string, name: string, io: VideoImportIO, done?: () => void): void {
    const title = `Copying ${name || "video"} into the board`
    const finish = (reason?: string) => {
        if (reason) io.fail(title, reason)
        done?.()
    }
    const st = magerie.fs.stat(path)
    const size = st.ok ? st.value.size : 0
    if (isAssetTooLarge(size)) { finish(assetTooLargeMessage(size)); return }
    probeVideoParams(path, (info) => {
        if (!info || info.width <= 0) { finish("Format not supported on this platform. Convert to MP4"); return }
        // The copy-in reports no progress: a moving bar, no count.
        const progressId = magerie.progress ? magerie.progress.start(title) : 0
        void io.embed(path).then((assetRef) => {
            if (!assetRef) {
                if (progressId) magerie.progress.clear(progressId)
                finish("Could not copy the video into the document")
                return
            }
            if (progressId) magerie.progress.done(progressId)
            io.place(videoNodeFor(assetRef, info, name))
            finish()
        })
    })
}

/** Download the video at `url` and copy it in as a Video node. A sign-in
 *  wall, a page or an error answer makes nothing and says what to do. False
 *  when this build cannot download. */
export function importVideoAddress(url: string, io: VideoImportIO): boolean {
    return downloadMedia(url, io, { noun: "video", fallbackEnding: "mp4" }, (path, name, done) => importVideoFile(path, name, io, done))
}

/** A Video Proxy on the file at `path` (the drop's Link to File), named
 *  `name`. Asynchronous: the node lands once the probe is done. */
export function linkVideoFile(path: string, name: string, io: Pick<VideoImportIO, "place" | "fail">): void {
    probeVideoParams(path, (info) => {
        if (!info || info.width <= 0) { io.fail(`Linking ${name || "video"}`, "Format not supported on this platform. Convert to MP4"); return }
        io.place(videoProxyNodeFor(path, info, name))
    })
}

/** A Video node at the origin, sized to the video, holding `assetRef`. */
export function videoNodeFor(assetRef: string, info: VideoProbe, name: string): GraphNode {
    return sizedVideoNode("video", info, { assetRef }, name)
}

/** A Video Proxy at the origin, sized to the video, on the file at `path`
 *  plus a stable GUID (relinking matches on it). Never optimized here: the
 *  Optimize badge makes the proxy on demand. */
export function videoProxyNodeFor(path: string, info: VideoProbe, name: string): GraphNode {
    return sizedVideoNode("videoProxy", info, { sourcePath: path }, name)
}

function sizedVideoNode(type: "video" | "videoProxy", info: VideoProbe, source: Record<string, string>, name: string): GraphNode {
    const node = createGraphNode({ type, x: 0, y: 0 })
    const swapped = info.rotation === 90 || info.rotation === 270
    const vidW = swapped ? info.height : info.width
    const vidH = swapped ? info.width : info.height
    if (vidW > 0 && vidH > 0) {
        const fitted = computeFitRatioSize(node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT, vidW, vidH, "image")
        node.width = fitted.width
        node.height = fitted.height
    }
    node.params = { ...node.params, ...source, sourceGuid: generateGuid(), ...info }
    return name ? { ...node, label: name } : node
}
