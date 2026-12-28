// Blend mode map and CPU blend math for blend, multiBlend and layer
// compositing. The `BlendMode` union lives in `node-types/types/index.ts`.

import type { BlendMode } from "../../node-types"
export type { BlendMode } from "../../node-types"

/** Matches IRenderer.h; the GPU dispatcher reads it. */
export const BLEND_MODE_MAP: Record<BlendMode, number> = {
    normal: 0,
    multiply: 1,
    screen: 2,
    overlay: 3,
    add: 4,
    subtract: 5,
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
    vividLight: 19,
    linearLight: 20,
    pinLight: 21,
    linearBurn: 22,
}

/** 0-255 per channel. HSL modes pass through on the CPU; the GPU handles
 *  them. */
export function blendChannel(a: number, b: number, mode: BlendMode): number {
    const na = a / 255
    const nb = b / 255
    let result: number

    switch (mode) {
        case "multiply":
            result = na * nb
            break
        case "screen":
            result = 1 - (1 - na) * (1 - nb)
            break
        case "overlay":
            result = na < 0.5 ? 2 * na * nb : 1 - 2 * (1 - na) * (1 - nb)
            break
        case "add":
            result = Math.min(1, na + nb)
            break
        case "subtract":
            result = Math.max(0, na - nb)
            break
        case "softLight":
            if (nb <= 0.5) {
                result = na - (1 - 2 * nb) * na * (1 - na)
            } else {
                const d = na <= 0.25 ? ((16 * na - 12) * na + 4) * na : Math.sqrt(na)
                result = na + (2 * nb - 1) * (d - na)
            }
            break
        case "hardLight":
            result = nb < 0.5 ? 2 * na * nb : 1 - 2 * (1 - na) * (1 - nb)
            break
        case "colorDodge":
            result = na <= 0 ? 0 : nb >= 1 ? 1 : Math.min(1, na / (1 - nb))
            break
        case "colorBurn":
            result = na >= 1 ? 1 : nb <= 0 ? 0 : 1 - Math.min(1, (1 - na) / nb)
            break
        case "darken":
            result = Math.min(na, nb)
            break
        case "lighten":
            result = Math.max(na, nb)
            break
        case "difference":
            result = Math.abs(na - nb)
            break
        case "exclusion":
            result = na + nb - 2 * na * nb
            break
        case "linearBurn":
            result = Math.max(0, na + nb - 1)
            break
        case "vividLight":
            if (nb <= 0.5) {
                const b2 = 2 * nb
                result = na >= 1 ? 1 : b2 <= 0 ? 0 : 1 - Math.min(1, (1 - na) / b2)
            } else {
                const b2 = 2 * (nb - 0.5)
                result = na <= 0 ? 0 : b2 >= 1 ? 1 : Math.min(1, na / (1 - b2))
            }
            break
        case "linearLight":
            result = Math.max(0, Math.min(1, na + 2 * nb - 1))
            break
        case "pinLight":
            result = nb <= 0.5 ? Math.min(na, 2 * nb) : Math.max(na, 2 * nb - 1)
            break
        case "hue":
        case "saturation":
        case "color":
        case "luminosity":
            result = nb
            break
        case "normal":
        default:
            result = nb
            break
    }

    return Math.floor(result * 255)
}
