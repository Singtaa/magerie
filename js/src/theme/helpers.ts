import { useMemo } from "react"
import type { ThemeColors, ThemeSpacing, ThemeComponents, ThemeOverlay } from "./types"
import { useColors, useSpacing, useComponents, useOverlay } from "./ThemeContext"

export function useColor<K extends keyof ThemeColors>(key: K): ThemeColors[K] {
    return useColors()[key]
}

export function useSpace<K extends keyof ThemeSpacing>(key: K): ThemeSpacing[K] {
    return useSpacing()[key]
}

export function useButtonColors(): ThemeComponents["button"] {
    return useComponents().button
}

export function useInputColors(): ThemeComponents["input"] {
    return useComponents().input
}

export function useMenuColors(): ThemeComponents["menu"] {
    return useComponents().menu
}

export function useTabColors(): ThemeComponents["tab"] {
    return useComponents().tab
}

export function useSliderColors(): ThemeComponents["slider"] {
    return useComponents().slider
}

export function useToggleColors(): ThemeComponents["toggle"] {
    return useComponents().toggle
}

export function useTooltipColors(): { background: string; border: string; text: string } {
    const overlay = useOverlay()
    return useMemo(() => ({
        background: overlay.tooltipBackground,
        border: overlay.tooltipBorder,
        text: overlay.tooltipText,
    }), [overlay])
}
