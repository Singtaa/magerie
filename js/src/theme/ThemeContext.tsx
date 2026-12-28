import React, { createContext, useContext, useMemo, ReactNode } from "react"
import type { Theme } from "./types"
import { defaultTheme } from "./tokens"

const ThemeContext = createContext<Theme>(defaultTheme)

export interface ThemeProviderProps {
    children: ReactNode
    theme?: Theme
}

/** Without a provider, `useTheme()` returns the default theme. */
export function ThemeProvider({ children, theme }: ThemeProviderProps) {
    const value = useMemo(() => theme ?? defaultTheme, [theme])

    return (
        <ThemeContext.Provider value={value}>
            {children}
        </ThemeContext.Provider>
    )
}

export function useTheme(): Theme {
    return useContext(ThemeContext)
}

export function useColors() {
    const theme = useTheme()
    return theme.colors
}

export function useTypography() {
    const theme = useTheme()
    return theme.typography
}

export function useSpacing() {
    const theme = useTheme()
    return theme.spacing
}

export function useSizing() {
    const theme = useTheme()
    return theme.sizing
}

export function useComponents() {
    const theme = useTheme()
    return theme.components
}

export function useNodeGraph() {
    const theme = useTheme()
    return theme.nodeGraph
}

export function useOverlay() {
    const theme = useTheme()
    return theme.overlay
}

export function useEffects() {
    const theme = useTheme()
    return theme.effects
}

export function useShadows() {
    const theme = useTheme()
    return theme.shadows
}
