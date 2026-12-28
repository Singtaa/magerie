// Brush node picker options. "none" means no file texture; the param write
// parses it back to undefined.

import { BUNDLED_BRUSH_SHAPES, BUNDLED_BRUSH_GRAINS, brushAssetStem } from "../../brush"

export interface TextureOption { label: string; value: string }

export const RENDERING_MODE_OPTIONS = [
    { label: "Light Glaze", value: "lightGlaze" },
    { label: "Uniform Glaze", value: "uniformGlaze" },
    { label: "Intense Glaze", value: "intenseGlaze" },
    { label: "Heavy Glaze", value: "heavyGlaze" },
    { label: "Uniform Blending", value: "uniformBlending" },
    { label: "Intense Blending", value: "intenseBlending" },
]

// The Pixel brush: whole-pixel aliased dabs on the canvas grid
// (docs/brush-pixel.md).
export const PIXEL_SHAPE_OPTIONS = [
    { label: "Off", value: "off" },
    { label: "Round", value: "round" },
    { label: "Square", value: "square" },
]

export const BURNT_EDGES_MODE_OPTIONS = [
    { label: "Multiply", value: "multiply" },
    { label: "Color Burn", value: "colorBurn" },
    { label: "Linear Burn", value: "linearBurn" },
]

export const GRAIN_MODE_OPTIONS = [
    { label: "Moving", value: "moving" },
    { label: "Texturized", value: "texturized" },
]

// Multiply = soft alpha modulation (wet media); Height = dry-media stencil
// (opaque paint through a pressure-cut grain height field).
export const GRAIN_APPLY_OPTIONS = [
    { label: "Multiply", value: "multiply" },
    { label: "Height", value: "height" },
]

const NONE_TEXTURE_OPTION: TextureOption = { label: "None", value: "none" }

export const SHAPE_TEXTURE_OPTIONS: TextureOption[] =
    [NONE_TEXTURE_OPTION, ...BUNDLED_BRUSH_SHAPES.map(a => ({ label: a.label, value: a.path }))]

export const GRAIN_TEXTURE_OPTIONS: TextureOption[] =
    [NONE_TEXTURE_OPTION, ...BUNDLED_BRUSH_GRAINS.map(a => ({ label: a.label, value: a.path }))]

export const parseTextureValue = (v: string): unknown => (v === "none" ? undefined : v)

/** Adds a non-bundled current value (a MAL path), so the select never shows
 *  a raw path. */
export function textureOptionsFor(base: TextureOption[], current: string | undefined): TextureOption[] {
    if (!current || base.some(o => o.value === current)) return base
    return [...base, { label: brushAssetStem(current) ?? current, value: current }]
}
