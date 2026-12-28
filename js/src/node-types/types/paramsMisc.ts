// Material and Blend node parameter shapes
//
// Type-only, no runtime imports, so the document <-> nodes cycle stays broken
// (#434). Re-exported through index.ts.

import type { BlendMode } from "./index"
import type { EdgesMode } from "./paramsFilters"

/** Bundles texture channels into a PBR material: albedo plus optional normal,
 *  roughness, metallic (scalar fallbacks below). */
export interface MaterialParams {
    roughness?: number   // scalar fallback when in-roughness is unconnected (#427)
    metallic?: number    // scalar fallback when in-metallic is unconnected (#427)
    ao?: number          // scalar fallback when in-ao is unconnected (#586; 1 = unoccluded)
    opacity?: number     // scalar fallback when in-opacity is unconnected (#586; 1 = solid)
    /** The light's colour (hex): it tints a wired in-emissive picture, or is
     *  the whole glow without one. Transparent: the picture's own colours,
     *  and no glow without one (#1483). */
    emissive?: string
    // No height scalar: a flat height does nothing.
}

/**
 * Mixes two materials channel by channel, as SD's Material Blend does: one mode
 * and opacity drive the colour channels, and normals always combine by RNM so
 * they stay unit length. The optional mask's red channel scales the blend per
 * pixel. Output takes A's size per channel; B is sampled into it.
 */
export interface MaterialBlendParams {
    /** Albedo only: normals always use RNM, since blending them naively
     *  denormalizes them and the lighting reads wrong. */
    mode: BlendMode
    /** 0..1, every channel; with a mask, per pixel `opacity * mask.r`. */
    opacity: number
}

/** Flat 2D lit preview of a material (shift+alt+drag moves the light). The
 *  light lives in params so it persists and undoes. */
/** A lit material, shown and wired on as an image. Since v2 the light is
 *  in degrees (v1: radians); Material Light was folded into it. */
export interface MaterialPreviewParams {
    lightAngle: number       // azimuth degrees 0-360; 0 = +X, 90 = +Y (up in image space)
    lightElevation: number   // elevation degrees 0-90; 0 = grazing, 90 = straight on
    lightStrength: number    // 0-2 (1 = neutral)
    ambient: number          // 0-1 (shadow-side fill)
    edges?: EdgesMode        // v1 boards: "clamp"
}

export interface BlendParams {
    mode: "normal" | "multiply" | "screen" | "overlay" | "add" | "subtract"
        | "softLight" | "hardLight" | "colorDodge" | "colorBurn"
        | "darken" | "lighten" | "difference" | "exclusion"
        | "hue" | "saturation" | "color" | "luminosity"
        | "vividLight" | "linearLight" | "pinLight" | "linearBurn"
    /** 0 to 1, default 1 */
    opacity?: number
}

export interface MaskParams {
    /** Invert the mask (white becomes transparent) */
    invert?: boolean
}

export interface MultiBlendParams {
    /** Layers shown, 3 to 8, from the wires (growingInputs); absent: 2. A
     *  string "2".."8" before port review B6. */
    layerCount?: number
    mode1: string
    mode2: string
    mode3: string
    mode4: string
    mode5: string
    mode6: string
    mode7: string
    mode8: string
    /** 0-1 */
    opacity1: number
    opacity2: number
    opacity3: number
    opacity4: number
    opacity5: number
    opacity6: number
    opacity7: number
    opacity8: number
}
