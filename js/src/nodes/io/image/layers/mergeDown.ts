import type { Layer, MergeDownBlocker } from "./types"

/**
 * Merge Down replaces the pair with one Normal layer at full opacity holding
 * the pair as composited. That reproduces the stack exactly when the pair
 * sits on nothing (any modes fold onto transparent), or when both layers are
 * Normal (premultiplied "over" is associative). Otherwise no single layer can,
 * so the merge is refused rather than changing what you see.
 *
 * @returns null when the merge keeps the picture
 */
export function mergeDownBlocker(layers: ReadonlyArray<Layer>, idx: number): MergeDownBlocker | null {
    if (idx <= 0 || idx >= layers.length) return "bottom"
    const top = layers[idx]
    const bottom = layers[idx - 1]
    if (!top.visible || !bottom.visible) return "hidden"
    // A guide is left out of the output: merged, it would reach it.
    if (top.guide || bottom.guide) return "guide"
    // A clipped lower layer masks by the layer under the pair; a clip above
    // would mask by the merged layer's coverage instead of the upper one's.
    if (bottom.clippingMask || layers[idx + 1]?.clippingMask) return "clipped"
    const showsBelow = layers.slice(0, idx - 1).some(l => l.visible)
    if (!showsBelow) return null
    if (bottom.blendMode !== "normal") return "blendModeBelow"
    if (top.blendMode !== "normal") return "blendMode"
    return null
}
