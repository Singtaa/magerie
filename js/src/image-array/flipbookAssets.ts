import type { FlipbookAssetIdParts } from "./types"
// Flipbook frame asset naming (#469): `flipbook-<nodeId>-<frameId>.png`.
// Frame ids start with `frame-` (nodes/video/flipbook/frames.ts
// `generateFrameId`), so the literal `-frame-` separates them from dashed
// node UUIDs, as `-layer-` does for canvas assets. The one source of truth for
// the save side (bakeFlipbookFrames), the load side (restoreFlipbookFrames),
// the reachability GC pin and the image-array materializer. Here, in the
// execution tier, because the materializer needs it (#926 A3); canvas/ and
// document/ re-export it.

export function parseFlipbookAssetId(assetId: string): FlipbookAssetIdParts | null {
    const m = assetId.match(/^flipbook-(.+)-(frame-.+)\.png$/)
    if (m) return { nodeId: m[1], frameId: m[2] }
    return null
}

/** Inverse of parseFlipbookAssetId. */
export function flipbookAssetId(nodeId: string, frameId: string): string {
    return `flipbook-${nodeId}-${frameId}.png`
}
