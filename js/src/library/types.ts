// Library — shape file
//
// A "library" is a curated set of brushes / images / subgraphs that
// lives outside any individual user document, but can be referenced by
// many. Today there is one concrete library — MAL (Magerie Asset
// Library, bundled read-only with the app). The next one is the User
// Library (writable, per-user, see issue #75); the type below is what
// User Library will implement when it lands.
//
// `LibraryRegistry` is the contract every library exposes. Resolvers,
// the Omni Assets tab, the brush picker, and the cross-doc instancing
// machinery all consume libraries through this interface — they don't
// know which library they're holding.

import type { GraphNode, Connection } from "../graph-model"

/**
 * Asset families a library can surface. Libraries don't expose non-asset
 * node types — they're publishing surfaces, not boards.
 *
 * Single source of truth: registry membership Sets (mal, user-library)
 * build their contents from this tuple, so adding a family updates the
 * `LibraryAssetType` union and the runtime checks together. (`board/` keeps
 * its own copy because `library/` already value-imports `board/`.)
 */
export const LIBRARY_ASSET_TYPES = ["brush", "image", "subgraph"] as const
export type LibraryAssetType = (typeof LIBRARY_ASSET_TYPES)[number]

/**
 * Lightweight metadata. Cheap to enumerate at startup. The full
 * `GraphNode` (with params, ports, interior, etc.) lives behind
 * `getNode(id)` for lookups that need more than the label.
 */
export interface LibraryAssetMeta {
    /** Stable, well-known ID — same identity referenced by `AssetRef`. */
    id: string
    /** Asset family. */
    type: LibraryAssetType
    /** Display label sourced from the node. */
    label: string
}

/**
 * Read-only contract surfaced after a library opens its backing file.
 *
 * Eager: `getAllBrushes()` returns every exported brush, ready for the
 * brush picker. Lazy: `getNode()`, `readBlob`, etc. open underlying
 * blobstore data on demand. The library keeps its handle open for the
 * app lifetime so reads don't pay open-cost per call.
 *
 * MAL and User Library both implement this interface as-is. User
 * Library is "read-only at the registry level"; mutation happens by
 * file management (the user opens a library `.mage` as a regular doc
 * to edit it, drops new files in, deletes files).
 */
export interface LibraryRegistry {
    /** Path the underlying .mage was loaded from (debug / diagnostics). */
    readonly sourcePath: string

    /** All asset metadata in document order. */
    list(): LibraryAssetMeta[]
    /** Filtered view by asset type. */
    listByType(type: LibraryAssetType): LibraryAssetMeta[]

    /** Metadata lookup. Returns null on miss. */
    getMeta(id: string): LibraryAssetMeta | null
    /** Full graph node lookup. Returns null on miss. */
    getNode(id: string): GraphNode | null

    /** Eager-loaded brush nodes — pre-fetched at registry build time. */
    getAllBrushes(): GraphNode[]

    /**
     * Every node in the library's top-level graph (NOT just exported
     * assets). Used by clone helpers that need to deep-copy a brush
     * along with its upstream Image dependencies — the dependencies are
     * usually NOT exported (they're internal to the brush's shape /
     * grain wiring) so they don't appear in `list()`.
     */
    getAllNodes(): readonly GraphNode[]

    /**
     * Connections in the library's top-level graph. Same use case as
     * `getAllNodes` — clone helpers walk brush → in-shape → image
     * connections via these.
     */
    getAllConnections(): readonly Connection[]

    /**
     * Read raw bytes for a blob by its id. Used by the AssetResolver
     * path for cross-doc embedded refs (image textures, layer data).
     * Returns null on miss.
     */
    readBlob(blobId: string): ArrayBuffer | null

    /**
     * Extract a blob to a per-process temp file and return the resulting
     * path. Used by image consumers (`magerie.gpu.loadImageFromFile`,
     * `ImageControl`) that only know how to load from disk paths. The
     * same blob extracts to the same path on subsequent calls — the
     * temp directory is treated as a content-addressable cache for the
     * app's lifetime. Returns null when the blob is missing or when the
     * native filesystem is unavailable.
     */
    extractBlobToTemp(blobId: string): string | null

    /**
     * Resolve a brush node's shape texture to a temp file path by
     * walking the library's interior connections: finds the Image node
     * wired into `brushId`'s in-shape port, reads its `assetRef`, and
     * extracts the underlying blob to disk. Returns null when the brush
     * has no shape connection, the upstream isn't an Image with an
     * embedded blob, or extraction fails.
     */
    getBrushShapePath(brushId: string): string | null

    /**
     * Resolve a brush node's grain/paper texture to a temp file path by
     * walking the library's interior connections: finds the Image node
     * wired into `brushId`'s in-grain port, reads its `assetRef`, and
     * extracts the underlying blob to disk. The twin of
     * {@link getBrushShapePath}. Returns null when the brush has no grain
     * connection, the upstream isn't an Image with an embedded blob, or
     * extraction fails.
     */
    getBrushGrainPath(brushId: string): string | null

    /** True if a given asset id resolves; cheap probe. */
    has(id: string): boolean

    /** Releases the underlying DocumentHandle. */
    close(): void
}

export interface LibraryProviders {
    /** MAL (bundled library) singleton, or null before load / on failure. */
    getMal: () => LibraryRegistry | null
    /** Lookup by the libId a `userLib:` AssetRef carries. */
    getUserLibraryByLibId: (libId: string) => LibraryRegistry | null
}

export type LibraryKind = "mal" | "userLib"

export interface LibraryPathPattern {
    kind: LibraryKind
    /** Does this path point at the library's backing .mage? */
    matches(path: string): boolean
}

/** Minimal blob-read surface the helper consumes. Both
 *  `DocumentHandle.readAsset` and any compatible facade satisfy it. */
export interface BlobReader {
    readAsset(blobId: string): ArrayBuffer | null
}

export interface ExtractBlobOptions {
    /** Reader for the blob bytes (typically a DocumentHandle). */
    handle: BlobReader
    /** Persistent blob-id → temp-path cache shared across calls. */
    cache: Map<string, string>
    /** Subdirectory under `magerie.fs.tempDir` to write into. */
    subdir: string
    /** Maps a blob id to the temp filename used on disk. */
    fileNameStrategy: (blobId: string) => string
}
