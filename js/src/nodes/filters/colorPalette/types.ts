// nodes/filters/colorPalette: the module's public types (#926 A8).

import type { PALETTE_IMAGE_STYLES } from "./paletteImage"

export type PaletteImageStyle = typeof PALETTE_IMAGE_STYLES[number]

/** sRGB 0..1 and the share of the image it covers. */
export interface PaletteImageColor {
    r: number
    g: number
    b: number
    weight: number
}
