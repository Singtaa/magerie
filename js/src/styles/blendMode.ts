import type { ViewBlendMode } from "./types"
// The numbers are IRenderer.h's BlendTextures codes, the kernel both backends
// run. nodes/blend/blendUtils maps the image stack's larger BlendMode onto the
// same numbering; styles and nodes must not import each other, so
// js/tests/ui-blend-mode.test.tsx pins the two maps equal on shared keys.

export const VIEW_BLEND_MODES: Record<ViewBlendMode, number> = {
    normal: 0,
    multiply: 1,
    screen: 2,
    overlay: 3,
    softLight: 7,
    hardLight: 8,
    colorDodge: 9,
    colorBurn: 10,
    darken: 11,
    lighten: 12,
    difference: 13,
    exclusion: 14,
    hue: 15,
    saturation: 16,
    color: 17,
    luminosity: 18,
}

/** 0 (normal) for anything unrecognised, so a bad value still paints. */
export function viewBlendModeCode(mode: string | undefined): number {
    if (!mode) return 0
    return VIEW_BLEND_MODES[mode as ViewBlendMode] ?? 0
}
