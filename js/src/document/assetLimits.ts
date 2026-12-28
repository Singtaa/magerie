// A document may be gigabytes; the ceiling is on ONE asset and comes from
// SQLite. Checked before the write: it fails before a gigabyte buffer is
// copied across the JS/C++ boundary, and the message can name the size,
// which SQLite's refusal cannot.

/**
 * Bytes. `SQLITE_MAX_LENGTH` in src/core/storage/sqlite3.c, not overridden by
 * the build; keep the two in sync (too low refuses writes the store takes; too
 * high lets SQLite refuse them without this message). Raising it only moves
 * the cliff: docs/media-data-model.md Part 4.
 */
export const MAX_ASSET_BYTES = 1_000_000_000

export function isAssetTooLarge(byteLength: number): boolean {
    return byteLength > MAX_ASSET_BYTES
}

/** As a file listing shows it: decimal GB, else whole MiB. */
function formatBytes(bytes: number): string {
    if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
    return `${Math.round(bytes / (1024 * 1024))} MB`
}

/** 1e9 bytes is 954 MiB. */
export const MAX_ASSET_LABEL = `${Math.round(MAX_ASSET_BYTES / (1024 * 1024))} MB`

/** For a dialog: names the size and the limit, and what to do. */
export function assetTooLargeMessage(byteLength: number): string {
    return `That file is ${formatBytes(byteLength)}, over the ${MAX_ASSET_LABEL} limit for a single embedded asset. Convert it to a compressed format first.`
}
