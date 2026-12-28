// Weights and line heights are structural, so not scaled.

import type { ThemeTypography } from "./types"

/** Matches getDefaultSettings().fontSize. */
export const DEFAULT_FONT_SIZE = 14

const MIN_FONT_SIZE = 7

/** Returns the input object itself at the default size, and for invalid input. */
export function scaleTypography(typography: ThemeTypography, fontSize: number): ThemeTypography {
    if (fontSize === DEFAULT_FONT_SIZE) return typography
    if (!Number.isFinite(fontSize) || fontSize <= 0) return typography
    const scale = fontSize / DEFAULT_FONT_SIZE
    return {
        ...typography,
        fontSizeXs: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSizeXs * scale)),
        fontSizeSm: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSizeSm * scale)),
        fontSizeBase: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSizeBase * scale)),
        fontSizeMd: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSizeMd * scale)),
        fontSizeLg: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSizeLg * scale)),
        fontSizeXl: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSizeXl * scale)),
        fontSize2xl: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSize2xl * scale)),
        fontSize3xl: Math.max(MIN_FONT_SIZE, Math.round(typography.fontSize3xl * scale)),
    }
}
