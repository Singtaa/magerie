// paint's strokesFile: the strokes array read from a .json file instead of the
// call's arguments, so a big drawing (thousands of points) need not travel
// through the agent's context as one tool argument. The file goes through the
// same path jail as import_images (read mode, .json only); its strokes are
// then validated exactly as inline strokes are, point caps included.

import { access } from "./pathPolicy"
import type { PaintStroke } from "./types"

/** Largest strokes file paint reads. The point caps bound the drawing; this
 *  bounds the parse (10000 points with pressure is well under 1 MB). */
export const MAX_STROKES_FILE_BYTES = 4 * 1024 * 1024

export type StrokesFileResult = { ok: true; strokes: PaintStroke[] } | { ok: false; error: string }

/** Read a strokes file: a JSON array of strokes (the shape of paint's
 *  `strokes` argument), or an object carrying that array as `strokes`. */
export function loadStrokesFile(path: string): StrokesFileResult {
    const check = access(path, "read", { extensions: ["json"] })
    if (!check.ok) return { ok: false, error: `strokesFile: ${check.error ?? "Path not allowed."}` }
    const stat = magerie.fs.stat(path)
    if (!stat.ok || !stat.value.isFile) return { ok: false, error: `strokesFile: no file at ${path}.` }
    if (stat.value.size > MAX_STROKES_FILE_BYTES) {
        return { ok: false, error: `strokesFile: ${stat.value.size} bytes is over the ${MAX_STROKES_FILE_BYTES}-byte limit. Split the drawing across calls.` }
    }
    const read = magerie.fs.readFile(path)
    if (!read.ok) return { ok: false, error: `strokesFile: could not read ${path} (${read.error.message}).` }
    // Again after the read: a file swapped in after the stat is refused
    // before the parse.
    if (read.value.length > MAX_STROKES_FILE_BYTES) {
        return { ok: false, error: `strokesFile: over the ${MAX_STROKES_FILE_BYTES}-byte limit. Split the drawing across calls.` }
    }
    let parsed: unknown
    try {
        parsed = JSON.parse(read.value)
    } catch {
        // Never the engine's message: QuickJS quotes the offending token
        // from the file ("unexpected token: 'hunter2'"), so a .json-named
        // path (or a symlink to any file) would echo its content.
        return { ok: false, error: "strokesFile: not valid JSON." }
    }
    const strokes = Array.isArray(parsed)
        ? parsed
        : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { strokes?: unknown }).strokes)
            ? (parsed as { strokes: unknown[] }).strokes
            : null
    if (!strokes) {
        return { ok: false, error: "strokesFile: the file must hold a JSON array of strokes, or an object with a \"strokes\" array." }
    }
    return { ok: true, strokes: strokes as PaintStroke[] }
}
