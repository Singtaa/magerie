import { takeToken } from "../../../../determinism"
import type { Layer } from "./types"

/** Per image node. */
export const MAX_LAYERS = 32

let layerCounter = 0

let layerIdSource: (() => string) | null = null

/**
 * null restores the default. For a RECORDED TAKE: a layer id reaches the
 * screen through hidden debug Text, which shares the glyph atlas, so a random
 * suffix changes how the caption's glyphs pack, and a glyph is not sampled
 * bit-identically in every atlas cell. Keep the `layer-` prefix:
 * `parseCanvasAssetId` splits on `-layer-`.
 */
export function setLayerIdSource(fn: (() => string) | null): void {
    layerIdSource = fn
}

export function generateLayerId(): string {
    if (layerIdSource) return layerIdSource()
    const take = takeToken("layer")
    if (take) return `layer-take-${take}`
    const random = Math.random().toString(36).substring(2, 8)
    return `layer-${Date.now()}-${random}-${++layerCounter}`
}

export function createDefaultLayer(name?: string): Layer {
    return {
        id: generateLayerId(),
        name: name ?? `Layer ${layerCounter}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
    }
}

/** One default layer; the caller ties any existing paint canvas to its id. */
export function initializeLayers(): { layers: Layer[]; activeLayerId: string } {
    const layer = createDefaultLayer("Layer 1")
    return {
        layers: [layer],
        activeLayerId: layer.id,
    }
}
