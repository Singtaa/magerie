// A baked video embeds as one asset, refused over MAX_ASSET_BYTES. The
// writer streams to its temp file, so a bake checks the real size after every
// append and stops at the ceiling. Never a projection: content changes inside
// a bake (a held tail costs almost nothing), so it could refuse one that fits.

import { MAX_ASSET_BYTES, MAX_ASSET_LABEL } from "../document"

export const EMBED_TOO_LARGE = `Too large to embed (over ${MAX_ASSET_LABEL}). Shorten the video or lower its size.`

let ceilingForTests: number | null = null

/** Tests lower the ceiling to reach it in a short bake; null restores it. */
export function _setEmbedCeilingForTests(bytes: number | null): void {
    ceilingForTests = bytes
}

/** Each stream embeds as its own asset, so colour and matte are checked
 *  apart. */
export function exportPassedEmbedCeiling(...exportIds: Array<string | null | undefined>): boolean {
    const ceiling = ceilingForTests ?? MAX_ASSET_BYTES
    for (const id of exportIds) {
        if (id && (magerie.video.frameExportBytes?.(id) ?? 0) > ceiling) return true
    }
    return false
}

/** The ceiling's own message, else `prefix - step`. */
export function bakeFailMessage(prefix: string, step: string): string {
    return step === EMBED_TOO_LARGE ? EMBED_TOO_LARGE : `${prefix} - ${step}`
}
