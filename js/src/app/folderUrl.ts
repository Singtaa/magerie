/** A folder's file:// link, for magerie.shell.openUrl. Windows' shell reads no
 *  %5C: its folders go in with forward slashes, and with letters past ASCII as they are. */
export function folderUrl(path: string): string {
    if (path.startsWith("/")) return "file://" + encodeURI(path).replace(/[#?]/g, encodeURIComponent)
    const slashed = path.replace(/\\/g, "/").replace(/[%#? ]/g, encodeURIComponent)
    // \\server\share names its host: file://server/share.
    return slashed.startsWith("//") ? "file:" + slashed : "file:///" + slashed
}
