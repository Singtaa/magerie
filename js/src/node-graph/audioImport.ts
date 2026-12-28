// A sound put on the board, by a drop or an agent's import_images (agents
// put audio on the board as they put video). Audio is always embedded: an
// Audio node holding the file inside the document, never linked. The file
// is probed, then copied in by a worker (embedFileAsync); JS never holds
// the bytes. A sound's address is downloaded first (mediaDownload).

import type { GraphNode, MediaImportIO } from "./types"
import { createGraphNode } from "./nodeFactory"
import { generateGuid } from "../graph-model"
import { probeVideoParams } from "../video"
import { isAssetTooLarge, assetTooLargeMessage } from "../document"
import { downloadMedia } from "./mediaDownload"

/** What an Audio node keeps of a probe. */
export interface AudioProbe {
    duration: number
    codec: string
}

/** An Audio node holding the file at `path`, named `name`. Asynchronous: the
 *  node lands once the probe and the copy are done. `done` runs either way. */
export function importAudioFile(path: string, name: string, io: MediaImportIO, done?: () => void): void {
    const title = `Copying ${name || "sound"} into the board`
    const finish = (reason?: string) => {
        if (reason) io.fail(title, reason)
        done?.()
    }
    const st = magerie.fs.stat(path)
    const size = st.ok ? st.value.size : 0
    if (isAssetTooLarge(size)) { finish(assetTooLargeMessage(size)); return }
    probeVideoParams(path, (info) => {
        if (!info || info.duration <= 0 || !info.hasAudio) { finish("Not a sound Magerie can read. Convert to MP3, M4A or WAV"); return }
        const progressId = magerie.progress ? magerie.progress.start(title) : 0
        void io.embed(path).then((assetRef) => {
            if (!assetRef) {
                if (progressId) magerie.progress.clear(progressId)
                finish("Could not copy the sound into the document")
                return
            }
            if (progressId) magerie.progress.done(progressId)
            io.place(audioNodeFor(assetRef, info, name))
            finish()
        })
    })
}

/** Download the sound at `url` and copy it in as an Audio node. A sign-in
 *  wall, a page or an error answer makes nothing and says what to do. False
 *  when this build cannot download. */
export function importAudioAddress(url: string, io: MediaImportIO): boolean {
    return downloadMedia(url, io, { noun: "sound", fallbackEnding: "m4a" }, (path, name, done) => importAudioFile(path, name, io, done))
}

/** An Audio node at the origin holding `assetRef`, with a stable GUID. */
export function audioNodeFor(assetRef: string, info: AudioProbe, name: string): GraphNode {
    const node = createGraphNode({ type: "audioSource", x: 0, y: 0 })
    node.params = { ...node.params, assetRef, sourceGuid: generateGuid(), duration: info.duration, codec: info.codec }
    return name ? { ...node, label: name } : node
}
