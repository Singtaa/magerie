// primitives: the module's public types (#926 A8).

import type { ColorValue } from "../styles"

export interface TextSegment {
    text: string
    r: number
    g: number
    b: number
    a: number
    fontWeight?: number
    fontSize?: number
    fontStyle?: number
    // Per-segment background fill, painted as a rect behind the glyphs (one
    // rect per visual line when the segment wraps). Specify either via the
    // four bg* numerics (matches the native API) or via the `backgroundColor`
    // shorthand (any ColorValue) which is resolved at render time.
    bgR?: number
    bgG?: number
    bgB?: number
    bgA?: number
    backgroundColor?: ColorValue
    /** Corner radius (points) for the segment's bg fill. 0 (default) = flat. */
    backgroundRadius?: number
    /** Horizontal inflation (points) of the bg rect around the glyph extent.
     *  Use a few points (~3) to give a "pill" feel. Default 0 (glyph-tight). */
    backgroundPaddingX?: number
    /** Vertical inflation (points) of the bg rect around each line. Watch
     *  for overlap with adjacent lines if line-height is tight. Default 0. */
    backgroundPaddingY?: number
    /** Where the bg rect's vertical edges land. "extent" (default) paints
     *  around the layout box (lineHeight slot). "cap-alphabetic" paints
     *  cap line to baseline so the bg reads as visually centred on the
     *  letter mass instead of including the empty descent zone. Mirrors
     *  CSS text-box-edge. */
    backgroundEdge?: "extent" | "cap-alphabetic"
}
