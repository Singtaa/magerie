// Node-only colour helpers; conversions and hex parsing live in `utils`.

import type { RGBA } from "../utils"

/** ITU-R BT.601. */
export const LUMINANCE_R = 0.299
export const LUMINANCE_G = 0.587
export const LUMINANCE_B = 0.114

/** BT.601, 0-255 in and out. */
export function computeLuminance(r: number, g: number, b: number): number {
    return LUMINANCE_R * r + LUMINANCE_G * g + LUMINANCE_B * b
}

/** Rounded 0-255 channels, for an RGBA8 buffer. */
export function toByteColor(c: RGBA): RGBA {
    return {
        r: Math.round(c.r * 255),
        g: Math.round(c.g * 255),
        b: Math.round(c.b * 255),
        a: Math.round(c.a * 255),
    }
}
