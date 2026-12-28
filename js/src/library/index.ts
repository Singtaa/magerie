// Library — public surface
//
// The shape every library implements (today: MAL; soon: User Library).
// See `./types.ts` for the full contract; consumers should depend on
// this barrel rather than reaching into any specific library module.

export { LIBRARY_ASSET_TYPES } from "./types"
export type { LibraryAssetType, LibraryAssetMeta, LibraryRegistry, LibraryProviders, LibraryKind, LibraryPathPattern, BlobReader, ExtractBlobOptions } from "./types"

export {
    resolveLibraryRef,
    resolveInstanceSource,
    registerLibraryProviders,
    notifyLibrariesChanged,
    subscribeToLibraries,
} from "./access"

export {
    detectLibraryFromPath,
} from "./paths"

export { extractBlobToTemp, findBrushShapeBlobId, findBrushGrainBlobId } from "./blobExtraction"

export { buildDocumentAssetRegistry } from "./documentRegistry"
