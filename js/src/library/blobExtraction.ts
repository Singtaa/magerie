// Shared blob-extraction helpers for library registries.
//
// MAL (`mal/registry.ts`) and User Library (`user-library/registry.ts`)
// share the disk-write + cache pattern and the brush -> in-shape -> image
// graph walk below; the only registry-specific knobs are the temp subdir
// and the filename strategy.
//
// Lives in `library/` rather than `assets/` because this is library-
// registry plumbing: it speaks `LibraryRegistry`'s read API (handle
// readAsset / FS), not the `AssetRef` discriminated union.

import type { GraphNode, Connection } from "../graph-model"
import { assetIdFromRef } from "../assets"
import type { ExtractBlobOptions } from "./types"

declare const magerie: {
    fs?: {
        exists(path: string): boolean
        mkdir(path: string, recursive?: boolean): { ok: boolean }
        writeFileBuffer(path: string, content: ArrayBuffer): { ok: boolean }
        join(...segments: string[]): string
        readonly tempDir: string
    }
}

/**
 * Extract a blob to a stable temp file and return the path. Same blob
 * extracts to the same path on subsequent calls within a registry's
 * lifetime — the cache is the canonical source of truth for "where is
 * this blob's disk copy."
 *
 * Returns null when the FS API is absent, the blob doesn't exist, the
 * mkdir or write fails. The cache is only populated on success.
 */
export function extractBlobToTemp(
    blobId: string,
    options: ExtractBlobOptions,
): string | null {
    const { handle, cache, subdir, fileNameStrategy } = options

    const cached = cache.get(blobId)
    if (cached && magerie.fs?.exists(cached)) return cached
    if (!magerie.fs) return null

    const data = handle.readAsset(blobId)
    if (!data) return null

    const dir = magerie.fs.join(magerie.fs.tempDir, subdir)
    if (!magerie.fs.exists(dir)) {
        const made = magerie.fs.mkdir(dir, true)
        if (!made.ok) return null
    }
    const tempPath = magerie.fs.join(dir, fileNameStrategy(blobId))
    const wrote = magerie.fs.writeFileBuffer(tempPath, data)
    if (!wrote.ok) return null

    cache.set(blobId, tempPath)
    return tempPath
}

/**
 * Walk a brush node's `in-<port>` connection back to the Image node
 * feeding it and return that image's `assetRef` blob id, stripped of
 * any `"assets/"` prefix. Returns null when the brush has no connection
 * on that port, the upstream is not an Image with an embedded blob, or
 * the assetRef is missing.
 *
 * Both the bare port id `"in-<port>"` and the prefixed `"${brushId}-in-
 * <port>"` form are accepted because connections record port ids in
 * the prefixed form (matches `createGraphNode` output) while older
 * paths sometimes used the bare form.
 */
function findBrushInputBlobId(
    brushId: string,
    port: "shape" | "grain",
    connections: readonly Connection[],
    nodesById: ReadonlyMap<string, GraphNode>,
): string | null {
    const targetPortIds = new Set([
        `in-${port}`,
        `${brushId}-in-${port}`,
    ])
    const conn = connections.find(
        c => c.toNodeId === brushId && targetPortIds.has(c.toPortId),
    )
    if (!conn) return null

    const upstream = nodesById.get(conn.fromNodeId)
    if (!upstream || upstream.type !== "image") return null

    const params = upstream.params as { assetRef?: string } | undefined
    const assetRef = params?.assetRef
    if (!assetRef) return null

    return assetIdFromRef(assetRef) ?? assetRef
}

/** Resolve a brush's shape blob id via its `in-shape` connection. */
export function findBrushShapeBlobId(
    brushId: string,
    connections: readonly Connection[],
    nodesById: ReadonlyMap<string, GraphNode>,
): string | null {
    return findBrushInputBlobId(brushId, "shape", connections, nodesById)
}

/** Resolve a brush's grain blob id via its `in-grain` connection. The
 *  twin of {@link findBrushShapeBlobId}; powers the baked `grainAssetPath`
 *  on library/MAL presets. */
export function findBrushGrainBlobId(
    brushId: string,
    connections: readonly Connection[],
    nodesById: ReadonlyMap<string, GraphNode>,
): string | null {
    return findBrushInputBlobId(brushId, "grain", connections, nodesById)
}
