// Assets: typed references
//
// One place names the "where do these bytes live" concept for the whole app.
// See README.md for the migration story and ./types.ts for the shape file.

export type { AssetRef, AssetRefKind, EmbeddedRef, ExternalRef, MalRef, UserLibRef, ProxyRef, AssetRefExtractors } from "./types"

export { refToString, parseRef, isAssetRefString, parseAssetRefString, assetIdFromRef, assetRefFor, isEmbeddedAssetRef } from "../graph-model"

export { resolveAssetRefToPath } from "./refResolution"
export { generateAssetId } from "./ids"
