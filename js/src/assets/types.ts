// Asset Reference Types
// A typed discriminated union for every way code can point at asset bytes:
// the current document, the filesystem, MAL, a user library, or a proxy for
// large external files.
//
// The ref shapes and their string grammar are graph-model's (types.ts,
// assetRef.ts): node params store refs, so they are data-model vocabulary
// (#926 A3). This module re-exports them.
//
// Nothing in this module migrates existing `assetRef: string` sites. Consumers
// can adopt AssetRef piecemeal; pre-existing string refs continue to work
// through their own code paths until a targeted migration.

export type { EmbeddedRef, ExternalRef, MalRef, UserLibRef, ProxyRef, AssetRef, AssetRefKind } from "../graph-model"

export interface AssetRefExtractors {
    /** MAL blobstore extraction for `mal:<id>` refs. Returns the resolved
     *  disk path, or null when the blob isn't found. */
    extractMalBlob?: (blobId: string) => string | null
    /** User Library blobstore extraction for `userLib:<libId>|<id>` refs. */
    extractUserLibBlob?: (libId: string, blobId: string) => string | null
}
