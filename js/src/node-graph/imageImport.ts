// Image file -> Image node, shared by a drop (useGraphFileDrop) and an agent's
// import_images (mcp/createContext), so both embed and the same file yields
// the same node.

import type { GraphNode } from "./types"
import { isEmbeddedAssetRef } from "../assets"
import { NODE_WIDTH, NODE_HEIGHT } from "./types"
import { createGraphNode } from "./nodeFactory"
import { computeFitRatioSize } from "./imageContainTransform"

/** Without a document the path is kept. */
export interface ImageImportDocAccess {
    /** Null when unreadable or unstorable (document/embedAsset.ts). */
    embedFile?: (externalPath: string) => string | null
    readAsset?: (ref: string) => ArrayBuffer | null
}

/** The real canvas size instead of 1024x1024. From the file's header when
 *  there is a file (`fallbackPath`, a drop or a paste): no pixels decoded on
 *  the main thread (#1084). Otherwise it decodes and releases, and the
 *  pipeline decodes again. Undefined without a GPU or on a failed decode. */
export function probeImageDimensions(
    assetRef: string,
    fallbackPath: string | undefined,
    readAsset: ((ref: string) => ArrayBuffer | null) | undefined,
): { width: number; height: number } | undefined {
    const gpu = magerie.gpu
    if (!gpu) return undefined
    const file = fallbackPath ?? (isEmbeddedAssetRef(assetRef) ? undefined : assetRef)
    const header = file ? gpu.probeImageSize?.(file) : undefined
    if (header) return header
    let probe: { textureId: string; width: number; height: number } | undefined
    if (isEmbeddedAssetRef(assetRef) && readAsset) {
        const bytes = readAsset(assetRef)
        if (bytes) probe = gpu.loadImageFromBytes(bytes)
    } else {
        probe = gpu.loadImageFromFile(fallbackPath ?? assetRef)
    }
    if (!probe) return undefined
    gpu.releaseTexture(probe.textureId)
    return { width: probe.width, height: probe.height }
}

/** Keeps the path when the file cannot be embedded. */
export function embedAndProbeImage(
    filePath: string,
    doc: ImageImportDocAccess | null | undefined,
): { assetRef: string; dims: { width: number; height: number } | undefined } {
    let assetRef = filePath
    if (doc?.embedFile) {
        const embeddedRef = doc.embedFile(filePath)
        if (embeddedRef) assetRef = embeddedRef
    }
    return { assetRef, dims: probeImageDimensions(assetRef, filePath, doc?.readAsset) }
}

/** Top-left at (x, y); the node fits the image's aspect. */
export function createImportedImageNode(
    assetRef: string,
    dims: { width: number; height: number } | undefined,
    x: number,
    y: number,
    label?: string,
): GraphNode {
    const node = createGraphNode({ type: "image", x, y, ...(label ? { label } : {}) })
    if (dims && dims.width > 0 && dims.height > 0) {
        const fitted = computeFitRatioSize(node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT, dims.width, dims.height, "image")
        node.width = fitted.width
        node.height = fitted.height
    }
    node.params = {
        ...node.params,
        assetRef,
        ...(dims ? { canvasWidth: dims.width, canvasHeight: dims.height } : {}),
    }
    return node
}
