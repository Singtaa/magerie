// Full-screen overlays (Settings, About) shift the body, label and title sizes
// one step up (docs/ui-guidelines.md#typography): their larger whitespace
// makes the compact scale read small. Elsewhere use `useTypography()`.

import { useMemo } from "react"
import { useTypography } from "./ThemeContext"

/** Compact rows are 32. */
export const FULL_SCREEN_ROW_HEIGHT = 36

/** Base and Md become Lg, Xl becomes 2xl; the rest pass through. */
export function useFullScreenTypography() {
    const typo = useTypography()
    return useMemo(() => ({
        ...typo,
        fontSizeBase: typo.fontSizeLg,
        fontSizeMd: typo.fontSizeLg,
        fontSizeXl: typo.fontSize2xl,
    }), [typo])
}
