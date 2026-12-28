// Portable JSON for graph fragments and documents, with content-addressed
// asset refs.

export type { NodePackage, PackagedNode, PackagedConnection, PackagedSubgraph, PackagedAssetRef, AssetMarker, PackageLayout, PackageNodeLayout, PackageFromNodesOptions, ImportPackageOptions, ImportResult, AssetResult } from "./types"

export {
    NODE_PACKAGE_VERSION,
    MAX_FRAGMENT_NODES,
} from "./types"
export { isAssetMarker } from "./walk"


export {
    packageFromNodes,
    importPackage,
} from "./package"

export {
    walkAssetMarkers,
    walkNodeMarkers,
    remapNodeIdValues,
} from "./walk"


export {
    fetchAsset,
    clearAssetCache,
    base64Encode,
    base64Decode,
} from "./assets"
