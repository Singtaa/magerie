// WCAG contrast on #rrggbb colours, for tokens derived from it and for ink
// that must read on a colour the code picks at run time.

import { hexToRgb } from "../utils"

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
    const lin = (c: number) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    const { r, g, b } = hexToRgb(hex)
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two #rrggbb colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
    const la = luminance(a)
    const lb = luminance(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** Whichever of a light and a dark ink reads better on `ground` (#rrggbb):
 *  white on a dark category colour, dark on a light one (#922 H8). */
export function inkOn(ground: string, light: string, dark: string): string {
    return contrastRatio(light, ground) >= contrastRatio(dark, ground) ? light : dark
}
