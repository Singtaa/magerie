// Path / timestamp display helpers for anything that lists recent documents
// (the TitleBar's "Open Recent" submenu).

/** Index of the last path separator: "/" on both platforms, "\" too on
 *  Windows paths (an Open Recent row read as a whole path there, #756). */
function lastSeparator(path: string): number {
    return Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
}

/** Extract the filename from a path ("/" or "\" separated). */
export function filenameFromPath(path: string): string {
    return path.slice(lastSeparator(path) + 1)
}

/** Extract the directory portion of a path. Replaces $HOME with "~" for compactness. */
export function directoryFromPath(path: string): string {
    const lastSlash = lastSeparator(path)
    if (lastSlash < 0) return ""
    const dir = path.slice(0, lastSlash)
    const home = typeof magerie !== "undefined" ? magerie.fs?.homeDir : ""
    if (home && dir.startsWith(home)) {
        return "~" + dir.slice(home.length)
    }
    return dir
}

/** Format a ms-since-epoch timestamp as a short relative date.
 *  Examples: "Today", "Yesterday", "3 days ago", "2 weeks ago", "Jan 15". */
export function formatRelativeDate(timestamp: number): string {
    const now = Date.now()
    const diff = now - timestamp
    const days = Math.floor(diff / (1000 * 60 * 60 * 24))

    if (days === 0) return "Today"
    if (days === 1) return "Yesterday"
    if (days < 7) return `${days} days ago`
    if (days < 30) {
        const weeks = Math.floor(days / 7)
        return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`
    }
    const date = new Date(timestamp)
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    return `${months[date.getMonth()]} ${date.getDate()}`
}
