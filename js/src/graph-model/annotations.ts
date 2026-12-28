// Annotations: one shape for every reader and writer (#810).
//
// `strokes` is the one required list, but a graph's `annotations` is
// optional, so an edit that rebuilds the object must restore it. A file's
// annotations are normalized once where they enter (`normalizeAnnotations`,
// from buildGraphFromMageDoc); an edit builds on `completeAnnotations`.

import type { Annotations } from "./types"

/**
 * A graph's annotations as a complete object: `strokes` always present
 * (empty when there were none), every other list as it was. Spread it and
 * override the lists an edit changes:
 * `{ ...completeAnnotations(graph.annotations), paths: next }`.
 */
export function completeAnnotations(annotations: Annotations | undefined): Annotations {
    return { ...annotations, strokes: annotations?.strokes ?? [] }
}

/**
 * Annotations as read from a file: undefined when there are none (or the
 * value is not an object), otherwise complete, with `strokes` an array even
 * when the file had none or a non-array there. The other lists are kept as
 * the file has them.
 */
export function normalizeAnnotations(raw: unknown): Annotations | undefined {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
    const annotations = raw as Annotations
    return { ...annotations, strokes: Array.isArray(annotations.strokes) ? annotations.strokes : [] }
}
