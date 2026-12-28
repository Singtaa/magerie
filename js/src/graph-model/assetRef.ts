// AssetRef Serialization
// URI-ish string form for on-disk and wire transport. Round-trip stable.
//
// Format (scheme + ":" + scheme-specific payload):
//   embedded:<id>
//   external:<absolute-path>
//   mal:<id>
//   userLib:<libId>|<id>
//   proxy:<path>|<guid>
//
// The payload is opaque to the parser except where a structured form is
// unavoidable (userLib / proxy), where we pick `|` as a separator because it
// is extremely unlikely to occur in filesystem paths or asset ids. If that
// ever collides we can escape, but keeping the format plaintext-readable is
// worth more than bullet-proofing against a hypothetical collision today.

import type { AssetRef } from "./types"

export function refToString(ref: AssetRef): string {
    switch (ref.kind) {
        case "embedded": return `embedded:${ref.id}`
        case "external": return `external:${ref.path}`
        case "mal":      return `mal:${ref.id}`
        case "userLib":  return `userLib:${ref.libId}|${ref.id}`
        case "proxy":    return `proxy:${ref.path}|${ref.guid}`
    }
}

export function parseRef(str: string): AssetRef | null {
    const colon = str.indexOf(":")
    if (colon < 0) return null
    const scheme = str.slice(0, colon)
    const rest   = str.slice(colon + 1)

    switch (scheme) {
        case "embedded":
            return rest.length > 0 ? { kind: "embedded", id: rest } : null
        case "external":
            return rest.length > 0 ? { kind: "external", path: rest } : null
        case "mal":
            return rest.length > 0 ? { kind: "mal", id: rest } : null
        case "userLib": {
            const pipe = rest.indexOf("|")
            if (pipe <= 0 || pipe === rest.length - 1) return null
            return { kind: "userLib", libId: rest.slice(0, pipe), id: rest.slice(pipe + 1) }
        }
        case "proxy": {
            // Path can contain anything; guid is the trailing segment after the
            // LAST pipe so paths with pipes still round-trip (rare but allowed).
            const pipe = rest.lastIndexOf("|")
            if (pipe <= 0 || pipe === rest.length - 1) return null
            return { kind: "proxy", path: rest.slice(0, pipe), guid: rest.slice(pipe + 1) }
        }
        default:
            return null
    }
}

/** The prefix of an embedded asset's ref string, `assets/<id>`: the form
 *  node params, layer state and annotations store (#821 item 8). */
const EMBEDDED_REF_PREFIX = "assets/"

/** The asset id in an `assets/<id>` ref; null for any other string (another
 *  scheme, a path, a bare id) or an `assets/` with no id. */
export function assetIdFromRef(ref: string): string | null {
    if (!ref.startsWith(EMBEDDED_REF_PREFIX)) return null
    return ref.slice(EMBEDDED_REF_PREFIX.length) || null
}

/** The `assets/<id>` ref for an embedded asset id. */
export function assetRefFor(id: string): string {
    return EMBEDDED_REF_PREFIX + id
}

/** True for an `assets/<id>` ref: bytes in the current document. */
export function isEmbeddedAssetRef(ref: string): boolean {
    return assetIdFromRef(ref) !== null
}

/** True if the string parses as a valid AssetRef. */
export function isAssetRefString(str: string): boolean {
    return parseRef(str) !== null
}

/**
 * Liberal parser for the strings stored in node `params.assetRef` fields.
 * Accepts (in order of preference):
 *
 *   - empty → null  (no ref)
 *   - "assets/<id>" → embedded  (legacy on-disk form, still emitted today)
 *   - any AssetRef scheme that `parseRef` recognizes
 *   - anything else → external  (raw filesystem path, the format
 *     `gpu.loadImageFromFile` accepts directly)
 *
 * The fallthrough to `external` mirrors the legacy `refResolution.ts`
 * behavior — a string with an unrecognized prefix is treated as a path,
 * not as an error.
 */
export function parseAssetRefString(str: string): AssetRef | null {
    if (!str) return null
    if (str.startsWith(EMBEDDED_REF_PREFIX)) {
        const id = assetIdFromRef(str)
        return id ? { kind: "embedded", id } : null
    }
    const typed = parseRef(str)
    if (typed) return typed
    return { kind: "external", path: str }
}
