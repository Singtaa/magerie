// Helpers for painting on layered Image nodes (the layer composite itself is
// the native Canvas's).

import type { ImageElement } from "../../magerie"

/** Find a playback image element by node ID (typed for setTextureId). */
export function findPlaybackImage(nodeId: string): ImageElement | undefined {
    return magerie.findElementByTestId(`playback-image-${nodeId}`) as ImageElement | undefined
}

/** Compose engine-map key: `nodeId:layerId` for layered, plain `nodeId` for legacy. */
export function engineKey(nodeId: string, layerId: string | null | undefined): string {
    return layerId ? `${nodeId}:${layerId}` : nodeId
}
