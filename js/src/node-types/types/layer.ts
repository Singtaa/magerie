// The Image node's layer, as stored, and the blend modes a layer takes.
// Re-exported by index.ts (here so index.ts stays under its line cap).

/** Mirrors the IRenderer.h enum. The numeric `BLEND_MODE_MAP` lives in
 *  `nodes/blend/blendUtils.ts`. */
export type BlendMode =
    | "normal"
    | "multiply" | "screen" | "overlay" | "add" | "subtract"
    | "softLight" | "hardLight" | "colorDodge" | "colorBurn"
    | "darken" | "lighten" | "difference" | "exclusion"
    | "hue" | "saturation" | "color" | "luminosity"
    | "vividLight" | "linearLight" | "pinLight" | "linearBurn"

/** One layer in the Image node's stack, as stored. Compositing and defaults
 *  live in `nodes/io/image/layers/`. */
export interface Layer {
    id: string
    name: string
    visible: boolean
    /** 0-1 */
    opacity: number
    /** Composites onto the layers below. */
    blendMode: BlendMode
    /** Cannot be painted or modified. */
    locked: boolean
    /** Painting only affects pixels where alpha > 0. */
    alphaLock: boolean
    /** Clipped to the alpha of the layer below. */
    clippingMask: boolean
    /** A subgraph node filtering this layer's content; it must have exactly 1
     *  image input and 1 image output. */
    filterNodeId?: string
    /** A guide (the 3D editor's UV Layout): drawn on the board while you
     *  paint, left out of the node's output as if hidden, so it never reaches
     *  a material or an export. */
    guide?: boolean
}
