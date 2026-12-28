// What a log line may carry off the machine (docs/design/feedback-tool.md,
// "Redaction"). The card shows the lines AFTER this pass, so what the person
// reads under View is what is sent.
//
// - A path keeps only a file name at its end: "~/…/board.mage" under the home
//   folder (the user name and the folder names go), "<path>/board.mage"
//   elsewhere; the home folder itself is "~". A path that ends in a folder
//   keeps no name at all: "~/…", "<path>". Under a known root (/Users,
//   /Volumes, C:\, C:/ and the like) its folders may hold spaces; a file
//   name with a space there goes too, since a log line cannot tell it from
//   the words after it. A file URL is its path, decoded, so its file name
//   stays, spaces and all.
// - A URL keeps its scheme and host when the host is this machine or ours;
//   any other URL becomes "<url>" (a query or a path can carry anything).
// - An email address, its local part quoted or not, becomes "<email>".
// - Anything shaped like a credential: "Bearer x", "token=x", "key: x" (a
//   quoted value, all of it), a cookie header's whole value, a run of 32+ hex
//   or 32+ base64 characters becomes "<redacted>".

const OUR_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)*magerie\.com)(:\d+)?$/i

const SECRET_WORDS = "token|key|secret|password|passwd|auth|authorization|api[_-]?key|session[_-]?(?:id|token|key)|sid|csrf[_-]?token"

/** A file name's end: an extension, then the line's end or a separator. */
const FILE_END = /^(.*?\.[A-Za-z][A-Za-z0-9]{0,7})(?=$|[\s,;:)\]])/

/** Where a folder name at a known root's path end stops: prose that follows
 *  a path in a log line. Past it the line is kept. */
const FOLDER_STOP = /,|;|\)|\]|: | \(| - /

/** One line, redacted. `home` is the user's home folder as the OS spells it. */
export function redactLine(line: string, home: string): string {
    const homeKey = home.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase()
    // A whole path: its folders go, and a file name at its end stays.
    const shorten = (path: string): string => {
        const norm = path.replace(/\\/g, "/").replace(/\/+$/, "")
        const key = norm.toLowerCase()
        if (homeKey.length > 1 && key === homeKey) return "~"
        const endsInFolder = path.endsWith("/") || path.endsWith("\\")
        const last = endsInFolder ? "" : norm.slice(norm.lastIndexOf("/") + 1)
        const file = last !== "" && FILE_END.test(last) ? last : ""
        const under = homeKey.length > 1 && key.startsWith(homeKey + "/")
        if (!file) return under ? "~/…" : "<path>"
        if (under) return key.lastIndexOf("/") === homeKey.length ? `~/${file}` : `~/…/${file}`
        return `<path>/${file}`
    }

    let s = line
    // A file URL is a path: decoded, it shortens as one.
    s = s.replace(/\bfile:\/\/(?:localhost)?(\/[^\s'"`<>]*)/gi, (_m, rest: string) => {
        let path = rest
        try { path = decodeURIComponent(rest) } catch { /* a stray %: as written */ }
        if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1)
        return shorten(path)
    })
    // URLs next, so their paths are not taken for file paths below.
    s = s.replace(/\b([a-z][a-z0-9+.-]*):\/\/([^\s/'"`<>]+)([^\s'"`<>]*)/gi, (_m, scheme: string, host: string, rest: string) =>
        OUR_HOSTS.test(host) ? `${scheme}://${host}${rest ? "/…" : ""}` : "<url>")
    s = s.replace(/"[^"\n]+"@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "<email>")
    s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "<email>")
    // A cookie header's value is a list of secrets: all of it goes.
    s = s.replace(/\b((?:set-)?cookie)(\s*:\s*)\S.*$/i, (_m, word: string, sep: string) => `${word}${sep}<redacted>`)
    s = s.replace(/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (_m, word: string) => `${word} <redacted>`)
    s = s.replace(new RegExp(`\\b(${SECRET_WORDS})(["']?\\s*[:=]\\s*)(?:"[^"\\n]*"|'[^'\\n]*'|(?!Bearer\\b|Basic\\b|<redacted>)[^\\s"',;&]+)`, "gi"),
        (m: string, word: string, sep: string) => {
            const value = m.slice(word.length + sep.length)
            const quote = value[0] === "\"" || value[0] === "'" ? value[0] : ""
            return `${word}${sep}${quote}<redacted>${quote}`
        })
    s = s.replace(/\b[0-9a-f]{32,}\b/gi, "<redacted>")
    s = s.replace(/(?<![A-Za-z0-9+_-])[A-Za-z0-9+_-]{32,}={0,2}(?![A-Za-z0-9+_-])/g, run => /[0-9]/.test(run) && /[A-Za-z]/.test(run) ? "<redacted>" : run)
    // Under a known root a folder may hold spaces ("Private Folder"): each
    // folder runs to the next separator. The end is a file name when its
    // first word has an extension; otherwise a folder, or a file name with a
    // space, which runs to the prose after it and keeps no name. Two such paths on one line read as one, which redacts more,
    // never less.
    s = s.replace(/(?<![\w~.:/\\])(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|Volumes|home|private|var|tmp|Applications|Library|opt|mnt|media)\/)(?:[^\\/\n'"`<>|]*?[\\/])*[^\\/\n'"`<>|]*/gi, (m: string) => {
        const cut = Math.max(m.lastIndexOf("/"), m.lastIndexOf("\\")) + 1
        const tail = m.slice(cut)
        const file = FILE_END.exec(/^\S*/.exec(tail)![0])
        if (file) return shorten(m.slice(0, cut) + file[1]) + tail.slice(file[1].length)
        // A folder, or a name with spaces that cannot be told from the prose
        // after it ("Projects opened castle.mage"): no name stays.
        const stop = tail.search(FOLDER_STOP)
        const name = tail.slice(0, stop < 0 ? tail.length : stop).replace(/\s+$/, "")
        return shorten(`${m.slice(0, cut)}${name}/`) + tail.slice(name.length)
    })
    s = s.replace(/(?<![\w~.:/\\…>])\/(?:[^\s\\/'"`<>|]+\/)+[^\s\\/'"`<>|,;)]*/g, shorten)
    return s
}

/** The newest `max` lines, each redacted and capped at the api's 500 characters. */
export function redactLog(lines: readonly string[], home: string, max = 200): string[] {
    return lines.slice(-max).map(l => {
        const r = redactLine(l, home)
        return r.length > 500 ? `${r.slice(0, 499)}…` : r
    })
}
