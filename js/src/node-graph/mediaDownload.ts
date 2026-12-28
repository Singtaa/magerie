// A video's or a sound's web address, downloaded to a temporary file for the
// copy-in (videoImport, audioImport): with progress, a sign-in wall, a page or
// an error answer making nothing and saying what to do, the download removed
// once the copy is in. The file takes the address's name, in a folder of its
// own: the copy-in keeps that name as the asset's original one (an Audio
// node's body shows it), and the ending lets the probe read it as what it is.

import { fileStem } from "./fileStem"
import { generateGuid } from "../graph-model"
import type { MediaImportIO } from "./types"

/** What the download is of: its noun in the messages and the ending it
 *  takes when the address names none. */
export interface MediaKind {
    noun: "video" | "sound"
    fallbackEnding: string
}

const DOWNLOAD_TIMEOUT_SECONDS = 60
/** The most of a failed download read to tell a page from a video. */
const SNIFF_LIMIT_BYTES = 4 * 1024 * 1024

/** Download `url`, then `copyIn` the file under the address's name; `copyIn`
 *  calls `done` once the file may go. False when this build cannot download. */
export function downloadMedia(
    url: string,
    io: MediaImportIO,
    kind: MediaKind,
    copyIn: (path: string, name: string, done: () => void) => void,
): boolean {
    if (!magerie.http?.download || !magerie.fs?.tempDir) return false
    const pathPart = url.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0]
    const name = fileStem(decodeSafe(pathPart)) || kind.noun
    const last = pathPart.slice(pathPart.lastIndexOf("/") + 1)
    const ext = (last.includes(".") ? last.slice(last.lastIndexOf(".") + 1) : "").toLowerCase().replace(/[^a-z0-9]/g, "") || kind.fallbackEnding
    const title = `Downloading ${name}`
    const notMedia = `That address is a web page or needs a sign-in. Download the ${kind.noun}, then paste the file.`
    const folder = magerie.fs.join(magerie.fs.tempDir, `paste-${generateGuid()}`)
    magerie.fs.mkdir(folder, true)
    const dest = magerie.fs.join(folder, `${safeFileName(name, kind.noun)}.${ext}`)
    const progressId = magerie.progress ? magerie.progress.start(title, 100) : 0
    const removeDownload = () => { if (magerie.fs.exists(folder)) magerie.fs.deleteRecursive(folder) }
    const failDownload = (reason: string) => {
        if (progressId) magerie.progress.clear(progressId)
        removeDownload()
        io.fail(title, reason)
    }
    const finishDownload = (res: { ok: boolean; status: number; bytesWritten: number; error?: string }) => {
        if (res.status === 401 || res.status === 403) { failDownload(notMedia); return }
        if (!res.ok || res.bytesWritten <= 0) {
            failDownload(res.status > 0 ? `The address answered ${res.status}` : (res.error || "The address did not answer"))
            return
        }
        if (looksLikePage(dest, res.bytesWritten)) { failDownload(notMedia); return }
        if (progressId) magerie.progress.done(progressId)
        copyIn(dest, name, removeDownload)
    }
    const started = magerie.http.download({ url, destPath: dest, timeoutSeconds: DOWNLOAD_TIMEOUT_SECONDS }, {
        onProgress: (received, total) => {
            if (progressId && total > 0) magerie.progress.update(progressId, Math.round(received / total * 100))
        },
        // A throw here would end the paste with no word: say what went wrong.
        onComplete: (res) => {
            try {
                finishDownload(res)
            } catch (e) {
                failDownload(`Could not read the download: ${e instanceof Error ? e.message : String(e)}`)
            }
        },
    })
    if (!started) failDownload("Could not start the download")
    return true
}

/** HTML where a video should be: an error page, a sign-in page, a player
 *  page. A file too large to read is judged by the probe instead. */
function looksLikePage(path: string, size: number): boolean {
    if (size > SNIFF_LIMIT_BYTES) return false
    const read = magerie.fs.readFileBuffer(path)
    if (!read.ok) return false
    // ASCII is enough to know markup (and the engine has no TextDecoder).
    const bytes = new Uint8Array(read.value, 0, Math.min(512, read.value.byteLength))
    let text = ""
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i])
    const head = text.trimStart().toLowerCase()
    return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<head") || head.startsWith("<body")
}

/** A file name any OS takes: no separators, reserved or control characters,
 *  no trailing dot or space, not too long. */
function safeFileName(name: string, fallback: string): string {
    // eslint-disable-next-line no-control-regex -- control characters are what it removes
    const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 100).replace(/[. ]+$/, "").trim()
    return clean || fallback
}

function decodeSafe(path: string): string {
    try { return decodeURIComponent(path) } catch { return path }
}
