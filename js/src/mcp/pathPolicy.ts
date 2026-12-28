import type { AccessMode, AccessOptions, PathCaller, PathPolicyResult, SavedKind } from "./types"
// One access rule for every path the app is asked to open, list or write for
// someone else (design v2): access(path, mode), as the
// caller asCaller names (an agent's own tool when none does). Two checks, in
// order:
//
// 1. The forbidden places, the same for every caller: defense in depth
//    behind the Origin/Host lockdown (transport.ts), and no existence oracle
//    for secrets. A deny-list, permissive by default so exports to Desktop /
//    Documents / Downloads / external volumes keep working:
//   - absolute paths only (~ allowed; a relative one depends on the CWD);
//   - a known extension for the mode, on the name asked for AND, when it
//     exists, on the file it resolves to;
//   - canonicalized with realpath, so a symlink into a denied root is caught;
//   - no hidden component (~/.ssh, ~/.aws, ~/.magerie(-dev), .env, ...),
//     but above the caller's own folder (an extension's under ~/.magerie,
//     a build script's under an agent's ~/.claude/...), never inside it;
//   - no sensitive system root, POSIX AND Windows on every platform (.mage
//     docs carry paths cross-platform), via a separator-agnostic normalized
//     compare with no platform sniffing; plus ~/Library.
// 2. The places this caller may reach: an agent's tool, anywhere the first
//    check allows; a build script opens files only in its own folder or under
//    it (a hard limit) and writes where the
//    first check allows; an extension opens its own files and writes only in
//    a folder the person allowed, or its run's staging folder. Its refused
//    write names the folder to ask the person for.

// C++ FileSystemBindings.
declare const magerie: {
    fs: {
        resolve(path: string): string
        readLink(path: string): string
        dirname(path: string): string
        basename(path: string): string
        join(...segments: string[]): string
        exists(path: string): boolean
        readFile(path: string): { ok: true; value: string } | { ok: false; error: { message: string } }
        readonly homeDir: string
        readonly tempDir: string
        readonly separator: string
    }
}

/** Extensions accepted for import (read). Broad — any raster the loader opens. */
const IMAGE_READ_EXTS = new Set([
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif", "exr", "hdr", "tga",
])
/** Every file a save may make, by its ending, and what it holds: one row a
 *  format, so adding one is a row. A save's ending must be here whatever its
 *  caller allows, so nothing that runs on a double-click (.command, .app, .sh,
 *  .ps1, .bat, .lnk) is ever made in a folder the person opens. A caller
 *  narrows it to its own (an export to its format); the real-type check below
 *  stops a link named x.txt replacing a file of another kind. */
const SAVE_ENDINGS: Readonly<Record<string, SavedKind>> = {
    png: "picture", jpg: "picture", jpeg: "picture", webp: "picture", tif: "picture", tiff: "picture", exr: "picture",
    mp4: "video", mov: "video", gif: "video",
    json: "text", txt: "text", csv: "text", md: "text", xml: "text",
    cube: "text", gpl: "text", hex: "text", pal: "text",
    glb: "model",
    mage: "board",
}
const SAVES = new Map(Object.entries(SAVE_ENDINGS))

/** The endings a save of this kind may have. */
export function endingsOf(kind: SavedKind): string[] {
    return [...SAVES].filter(([, k]) => k === kind).map(([ending]) => ending)
}

/** A picture saved with no endings named: the export encoders'. */
const IMAGE_WRITE_EXTS = new Set(endingsOf("picture"))

/** Sensitive POSIX roots no import/export should ever touch. */
const DENY_ROOTS_POSIX = [
    "/etc", "/private/etc",
    "/var/db", "/private/var/db",
    "/var/root", "/private/var/root",
    "/System",
    "/Library",
    "/usr",
    "/bin", "/sbin",
    "/dev",
]

/** Sensitive Windows system subpaths, drive-letter-agnostic (matched under ANY
 *  drive). A bare drive root (C:\) is denied separately. */
const DENY_SUBPATHS_WINDOWS = ["/windows", "/program files (x86)", "/program files"]

/** Lowercase + forward-slash form for anchored root-prefix comparison. Safe for
 *  case-sensitive POSIX because we only prefix-match known all-lowercase system
 *  roots anchored at the path start (a user dir like /Users/x/etc never begins
 *  with "/etc/"). */
function normalizeForRootCheck(p: string): string {
    return p.replace(/\\/g, "/").toLowerCase()
}

function underRoot(norm: string, root: string): boolean {
    return norm === root || norm.startsWith(root + "/")
}

/** True when a path sits at/under a POSIX or Windows system root, or is a bare
 *  drive root. Fed the raw request AND the canonical form so a cross-platform
 *  literal root is caught even where realpath can't resolve it. No OS sniffing. */
function isDeniedSystemRoot(path: string): boolean {
    const norm = normalizeForRootCheck(path)
    for (const root of DENY_ROOTS_POSIX) {
        if (underRoot(norm, root.toLowerCase())) return true
    }
    const drive = /^([a-z]):(\/.*)?$/.exec(norm)
    if (drive) {
        const rest = drive[2] ?? ""              // "" (bare "c:") or "/..."
        if (rest === "" || rest === "/") return true   // bare drive root (C:\)
        for (const sub of DENY_SUBPATHS_WINDOWS) {
            if (underRoot(rest, sub)) return true
        }
    }
    return false
}

/** A file name's type, lowercase, without the dot ("" for none). */
export function extensionOf(name: string): string {
    const dot = name.lastIndexOf(".")
    if (dot < 0 || dot === name.length - 1) return ""
    return name.slice(dot + 1).toLowerCase()
}

function isSkeletonMapFile(path: string): boolean {
    const read = magerie.fs.readFile(path)
    if (!read.ok) return false
    try {
        const j = JSON.parse(read.value) as { joints?: unknown; template?: unknown } | null
        return j !== null && typeof j === "object" && !Array.isArray(j) && typeof j.template === "string" && j.joints !== null && typeof j.joints === "object" && !Array.isArray(j.joints)
    } catch {
        return false
    }
}

function pathComponents(p: string): string[] {
    return p.split(/[\\/]+/).filter(c => c.length > 0)
}

/**
 * The forbidden places (check 1). Returns the canonical path to use on
 * success, or a rejection reason. `extensions`
 * replaces the image list for a non-image file the agent surface writes (the
 * Frame's Lottie export: `["json"]`); every other rule is the same.
 * `replaces`: the kind of JSON file a write may replace, a Lottie by default,
 * a skeleton map for conform_skeleton's writeMap (an object with a `joints`
 * object and a `template` id); never some other tool's JSON. "text": any
 * file of the allowed types (a script's writeFile, whose second run writes
 * its own file again).
 */
/** Why a file cannot be imported as a picture (or, with a video's
 *  `extensions`, as a video), or null: access, then that it is there. A
 *  missing file's embed fails quietly and keeps the outside path, which made
 *  an Image node of nothing (#1342). */
export function importRefusal(filePath: string, extensions?: string[]): string | null {
    const check = access(filePath, "read", extensions ? { extensions } : undefined)
    if (!check.ok) return check.error ?? "Path not allowed."
    return magerie.fs.exists(filePath) ? null : `There is no file at ${filePath}.`
}

const AGENT: PathCaller = { kind: "agent" }
let asking: PathCaller = AGENT

/** `fn` with every access() inside it asked for by `caller`: a script's own
 *  calls and the tools it calls. Calls answer at once, so the caller is the
 *  run's for exactly as long as it runs. */
export function asCaller<T>(caller: PathCaller, fn: () => T): T {
    const before = asking
    asking = caller
    try {
        return fn()
    } finally {
        asking = before
    }
}

/** Whether `path` may be used so by whoever is asking: the forbidden places,
 *  then the places that caller reaches. The canonical path on success. */
export function access(rawPath: string, mode: AccessMode, options?: AccessOptions): PathPolicyResult {
    const reached = reach(rawPath, mode, options)
    if (!reached.ok || !reached.path) return reached
    return replacing(rawPath, mode, options) ?? reached
}

/** A .json write replaces an existing file only when it is already of the
 *  kind written (a Lottie: an object with `v` and a `layers` array; a
 *  skeleton map), never some other tool's JSON. It reads the file, so it is
 *  asked only once the caller may reach the path. */
function replacing(rawPath: string, mode: AccessMode, options: AccessOptions | undefined): PathPolicyResult | null {
    if (mode !== "write" || extensionOf(magerie.fs.basename(rawPath)) !== "json" || options?.replaces === "text" || !magerie.fs.exists(rawPath)) return null
    const map = options?.replaces === "skeletonMap"
    if (map ? isSkeletonMapFile(rawPath) : isLottieFile(rawPath)) return null
    return { ok: false, error: `A file with that name exists and is not a ${map ? "skeleton map" : "Lottie animation"}. Choose a new name.` }
}

function reach(rawPath: string, mode: AccessMode, options: AccessOptions | undefined): PathPolicyResult {
    const caller = asking
    const own = caller.kind === "agent" || caller.dir === null ? null : caller.dir
    const staging = caller.kind === "extension" && mode === "write" ? caller.staging : null
    // An extension saves only in a granted folder, so its own folder lifts
    // no hidden parent for a write; a build script saves in its own.
    const within = mode === "write" && caller.kind !== "run" ? null : own
    const checked = jail(rawPath, mode, options, within, staging)
    if (!checked.ok || !checked.path || caller.kind === "agent") return checked
    if (mode === "write") {
        if (caller.kind === "run" || (staging !== null && isUnder(checked.path, staging))) return checked
        if (caller.granted(checked.path, "write")) return checked
        const folder = magerie.fs.dirname(checked.path)
        caller.asked ??= folder
        return { ok: false, error: `${caller.name} saves files only in a folder the person allowed, and ${folder} is not one.`, askFolder: folder }
    }
    if (own !== null && isUnder(checked.path, own)) return checked
    if (caller.kind === "extension") {
        if (caller.granted(checked.path, mode)) return checked
        // Asked as a save outside is: the folder, the listed one or the file's.
        const folder = mode === "list" ? checked.path : magerie.fs.dirname(checked.path)
        caller.asked ??= folder
        return { ok: false, error: `${caller.name} opens files only in its own folder or one the person allowed, and ${folder} is not one.`, askFolder: folder }
    }
    return {
        ok: false,
        error: own === null
            ? `${checked.path}: a script opens files only in its own folder, and this run has none. Give it a folder (dir) and put the file there.`
            : `${checked.path} is outside the script's folder (${magerie.fs.resolve(own) || own}): a script opens files only in its own folder or under it. Copy the file there.`,
    }
}

/** Whether the real path `path` is `folder` or under it. */
function isUnder(path: string, folder: string): boolean {
    const root = (magerie.fs.resolve(folder) || folder).replace(/[\\/]+$/, "")
    return underRoot(normalizeForRootCheck(path), normalizeForRootCheck(root))
}

// The most links one path may follow before it is refused, as ELOOP.
const MAX_LINK_HOPS = 32

/**
 * Where a path leads, or would lead (whereLeads), so it is checked against its real
 * target: an existing path, even a symlink, in full (realpath). realpath
 * can't follow a path that is not there (a new write, or an open of nothing),
 * so its folder is followed and the name re-joined: a linked parent still
 * can't escape. A link that leads nowhere is followed to what it names. So a
 * missing file, and a link to one, is judged by where it would be, and the
 * answer never tells whether a path past the caller's reach exists. "" when
 * it cannot be followed (a loop of links).
 */
export function whereLeads(path: string): string {
    return wouldBe(path, 0)
}

function wouldBe(path: string, hops: number): string {
    // A link is followed to what it names, there or not: Windows' exists
    // sees the link itself, so it can't tell one that leads nowhere, and its
    // resolve then gives the link's own path.
    const named = magerie.fs.readLink(path)
    if (!named && magerie.fs.exists(path)) return magerie.fs.resolve(path)
    const folder = magerie.fs.dirname(path)
    // A root that is not there (a missing drive) stays as written.
    if (!folder || folder === path) return magerie.fs.resolve(path || ".")
    const parent = wouldBe(folder, hops)
    if (!parent) return ""
    const here = magerie.fs.join(parent, magerie.fs.basename(path))
    // A link under a folder link that leads nowhere is read in its real folder.
    const link = named || magerie.fs.readLink(here)
    if (!link) return here
    if (hops >= MAX_LINK_HOPS) return ""
    return wouldBe(isAbsolutePath(link) ? link : magerie.fs.join(parent, link), hops + 1)
}

function isAbsolutePath(path: string): boolean {
    return path.startsWith("/") || path.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(path)
}

function jail(rawPath: string, mode: AccessMode, options: AccessOptions | undefined, within: string | null, staging: string | null): PathPolicyResult {
    if (!rawPath || typeof rawPath !== "string") {
        return { ok: false, error: "A file path is required." }
    }

    // Absolute only — a relative path resolves against an unspecified CWD.
    const isAbsolute = rawPath.startsWith("/") || rawPath.startsWith("~") || /^[A-Za-z]:[\\/]/.test(rawPath)
    if (!isAbsolute) {
        return { ok: false, error: "Path must be absolute." }
    }

    const base = magerie.fs.basename(rawPath)
    if (base === "" || base === "." || base === "..") {
        return { ok: false, error: "Invalid file name." }
    }

    const exts = options?.extensions ? new Set(options.extensions) : (mode === "write" ? IMAGE_WRITE_EXTS : IMAGE_READ_EXTS)
    const ext = extensionOf(base)
    if (mode === "write" && !SAVES.has(ext)) {
        return { ok: false, error: `Magerie does not save ${ext === "" ? "a file with no ending" : `.${ext} files`}: a saved file ends in one of ${[...SAVES.keys()].map(e => "." + e).join(", ")}.` }
    }
    // A folder to list has no type.
    if (mode !== "list" && !exts.has(ext)) {
        const kind = options?.extensions ? "an allowed" : mode === "write" ? "a supported export" : "a supported image"
        return { ok: false, error: `File must be ${kind} type (e.g. ${[...exts].slice(0, 4).map(e => "." + e).join(", ")}).` }
    }

    const canonical = wouldBe(rawPath, 0)
    if (!canonical) {
        return { ok: false, error: "Could not resolve the path." }
    }
    // The type check again on the file actually read or replaced, there or
    // not: a symlink named x.json can point at any file, and one that leads
    // nowhere gets the answer it would get with its file there.
    if (mode !== "list" && !exts.has(extensionOf(magerie.fs.basename(canonical)))) {
        return { ok: false, error: "The path resolves to a file of another type." }
    }

    // A run's staging folder, which may sit under a hidden one when the
    // app's temp folder does (an app started from an agent's shell): the run
    // checked each write's real destination when the script made the call.
    if (staging !== null && isUnder(canonical, staging)) return { ok: true, path: canonical }

    // Reject hidden components, the dotfile/dotdir secret stores: inside the
    // caller's own folder only, when the path is in it.
    const named = within !== null && isUnder(canonical, within)
        ? canonical.slice((magerie.fs.resolve(within) || within).replace(/[\\/]+$/, "").length)
        : canonical
    for (const c of pathComponents(named)) {
        if (c.startsWith(".")) {
            return { ok: false, error: `Hidden folders and files are not accessible: "${c}" in ${canonical}. Use a plain folder, such as one under /tmp or your Documents.` }
        }
    }

    // Raw request AND canonical form: realpath only resolves roots for the host
    // OS, so a C:\Windows path on macOS (or /etc on Windows) is caught by the
    // raw literal.
    if (isDeniedSystemRoot(rawPath) || isDeniedSystemRoot(canonical)) {
        return { ok: false, error: `${canonical} is in a system folder, which is restricted. Use a plain folder, such as one under /tmp or your Documents.` }
    }
    // Runtime home, so not among the static roots above.
    const home = magerie.fs.homeDir
    if (home && underRoot(normalizeForRootCheck(canonical), normalizeForRootCheck(magerie.fs.join(home, "Library")))) {
        return { ok: false, error: `${canonical} is under ~/Library (app data), which is restricted. Use a plain folder, such as one under /tmp or your Documents.` }
    }
    // Its Windows twin, for writes: <home>\AppData holds every app's settings
    // and startup files. Literal compare on the raw request AND the canonical
    // form, so no OS sniffing. %TEMP% lives under it (AppData\Local\Temp), so
    // one carve-out: an IMAGE write under the OS temp dir, where agents put a
    // scratch check image. It reaches no config and matches the Mac, whose temp
    // dir is under no denied root. The temp dir comes from the native binding,
    // never from the request; a caller-chosen extension list (the Lottie .json)
    // gets no carve-out.
    const imageWriteInTemp = mode === "write" && !options?.extensions && isUnderTempDir(canonical)
    if (mode === "write" && home && !imageWriteInTemp) {
        const appData = normalizeForRootCheck(magerie.fs.join(home, "AppData"))
        if (underRoot(normalizeForRootCheck(rawPath), appData) || underRoot(normalizeForRootCheck(canonical), appData)) {
            return { ok: false, error: `${canonical} is under AppData (app settings), which is restricted for writes. Use a plain folder, such as one under Documents.` }
        }
    }
    return { ok: true, path: canonical }
}

function isUnderTempDir(canonical: string): boolean {
    const temp = magerie.fs.tempDir
    if (!temp) return false
    const canonTemp = magerie.fs.resolve(temp) || temp
    return underRoot(normalizeForRootCheck(canonical), normalizeForRootCheck(canonTemp).replace(/\/+$/, ""))
}

function isLottieFile(path: string): boolean {
    const read = magerie.fs.readFile(path)
    if (!read.ok) return false
    try {
        const j = JSON.parse(read.value) as unknown
        return j !== null && typeof j === "object" && !Array.isArray(j) && "v" in j && Array.isArray((j as { layers?: unknown }).layers)
    } catch {
        return false
    }
}
