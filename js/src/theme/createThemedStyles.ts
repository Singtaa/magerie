import { useMemo } from "react"
import type { Theme } from "./types"
import { useTheme } from "./ThemeContext"
import type { ViewStyle, TextStyle } from "../styles"

type StyleValue = ViewStyle | TextStyle | Record<string, ViewStyle | TextStyle>

type NamedStyles<T> = { [P in keyof T]: StyleValue }

/**
 * Returns a hook whose styles recompute only when the theme changes.
 *
 * @example
 * ```tsx
 * const useStyles = createThemedStyles((theme) => ({
 *     container: { backgroundColor: theme.colors.background, padding: theme.spacing.md },
 * }))
 * ```
 */
export function createThemedStyles<T extends NamedStyles<T>>(
    factory: (theme: Theme) => T
): () => T {
    return function useStyles(): T {
        const theme = useTheme()
        return useMemo(() => factory(theme), [theme])
    }
}
