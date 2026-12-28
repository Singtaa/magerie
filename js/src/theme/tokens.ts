import type { Theme, ThemeColors, ThemeTypography, ThemeSpacing, ThemeSizing, ThemeShadows, ThemeComponents, ThemeNodeGraph, ThemeOverlay, ThemeEffects } from "./types"
import { contrastRatio } from "./contrast"
import { hexToRgb } from "../utils"

// For places `useTypography()` can't reach (default params, module constants).
export const MONOSPACE_FONT_FAMILY =
    "ui-monospace, SFMono-Regular, Menlo, 'Cascadia Code', Consolas, 'Courier New', monospace"

/** Each family colour lifted toward white only as far as WCAG AA (4.5:1) needs
 *  on every ground. Dots and wires keep the family colour. */
function derivePortLabelColors(familyColors: Record<string, string>, grounds: string[]): Record<string, string> {
    const result: Record<string, string> = {}
    for (const [family, color] of Object.entries(familyColors)) {
        const rgb = hexToRgb(color)
        const r = Math.round(rgb.r * 255), g = Math.round(rgb.g * 255), b = Math.round(rgb.b * 255)
        let lifted = color
        for (let t = 0; t <= 1 && grounds.some(ground => contrastRatio(lifted, ground) < 4.5); t += 0.02) {
            const mix = (v: number) => Math.round(v + (255 - v) * t).toString(16).padStart(2, "0")
            lifted = `#${mix(r)}${mix(g)}${mix(b)}`
        }
        result[family] = lifted
    }
    return result
}

export const typography: ThemeTypography = {
    fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif",
    // SFMono/Menlo on Mac; Cascadia Code (Win11), Consolas (Win10), Courier New
    // on Windows. Don't hardcode "Menlo" elsewhere.
    fontFamilyMono: MONOSPACE_FONT_FAMILY,

    fontSizeXs: 11,
    fontSizeSm: 12,
    fontSizeBase: 13,
    fontSizeMd: 14,
    fontSizeLg: 15,
    fontSizeXl: 17,
    fontSize2xl: 19,
    fontSize3xl: 26,

    fontWeightNormal: 400,
    fontWeightMedium: 500,
    fontWeightSemibold: 600,
    fontWeightBold: 700,

    lineHeightTight: 1.2,
    lineHeightNormal: 1.5,
    lineHeightRelaxed: 1.75,
}

export const spacing: ThemeSpacing = {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 20,
    "2xl": 24,
    "3xl": 32,
    "4xl": 40,
}

export const sizing: ThemeSizing = {
    titlebarHeight: 56,
    sidebarWidth: 240,
    statusBarHeight: 24,
    tabHeight: 32,
    nodeMinWidth: 216,
    nodeMaxWidth: 480,
    portRadius: 7,

    controlHeightSm: 24,
    controlHeight: 26,
    controlHeightLg: 28,
    controlHeightXl: 32,
    rowHeight: 32,
    rowHeightFullScreen: 36,

    iconSizeSm: 14,
    iconSizeMd: 20,
    iconSizeLg: 24,

    radiusSm: 4,
    radiusMd: 6,
    radiusLg: 8,
    radiusFull: 9999,
}

export const shadows: ThemeShadows = {
    sm: "0 1px 2px rgba(0, 0, 0, 0.3)",
    md: "0 4px 6px rgba(0, 0, 0, 0.4)",
    lg: "0 10px 15px rgba(0, 0, 0, 0.5)",
}

export const effects: ThemeEffects = {
    transitionFast: 100,
    transitionNormal: 150,
    transitionSlow: 200,
    opacityDisabled: 0.5,
    opacityMuted: 0.7,
    opacitySubtle: 0.4,
    onAccentTextShadow: {
        textShadow: {
            offsetX: 0,
            offsetY: 1,
            // A blur under small UI text muddies the counters.
            blurRadius: 0,
            // eslint-disable-next-line magerie/no-raw-hex-colors -- a black scrim under glyphs, not a themed surface
            color: "rgba(0,0,0,0.45)",
        },
    },
}

// Carbon: neutral dark gray, light-blue accent, warm gold (#c08820) for focus
// and selection.

export const carbonColors: ThemeColors = {
    background: "#292929",
    backgroundSecondary: "#282828",
    backgroundTertiary: "#303030",
    surface: "#3c3c3c",
    surfaceHover: "#4a4a4a",
    surfacePressed: "#333333",
    surfaceActive: "#4a4a4a",
    hoverOverlay: "rgba(255, 255, 255, 0.15)",
    glassFill: "rgba(255, 255, 255, 0.06)",
    glassFillHover: "rgba(255, 255, 255, 0.08)",
    glassFillPressed: "rgba(255, 255, 255, 0.12)",

    border: "#3c3c3c",
    borderSubtle: "#2d2d2d",
    borderFocused: "#c08820",

    text: "#ffffff",
    textPrimary: "#c8c8c8",
    // 4.75:1 on the #3c3c3c node body (AA is 4.5:1).
    textSecondary: "#aaaaaa",
    textMuted: "#808080",
    textTertiary: "#585858",
    textInverse: "#202020",

    accent: "#3fc7eb",
    accentHover: "#5dd3f0",
    accentPressed: "#2eb0d4",

    // White on these: fill 5.09:1, hover 4.58:1, pressed 6.63:1. Not for
    // borders or indicators: with nothing on top they read muddy.
    accentFill: "#0f7893",
    accentFillHover: "#10809c",
    accentFillPressed: "#0d657c",

    success: "#22c55e",
    warning: "#eab308",
    error: "#ef4444",
    // 6.3:1 on background, 4.70:1 on surface, 5.0:1 on the node error tint
    // (79,47,47). `error` is 3.9:1 on background.
    errorText: "#ff8585",
    info: "#3b82f6",

    nodeBackground: "#3c3c3c",
    nodeBorder: "#1a1a1a",
    nodeSelected: "#c08820",
    connectionLine: "#6e6e6e",
    imageNodeBackground: "#424242",
    // 4.63:1 on imageNodeBackground (textSecondary is 4.33:1 there).
    imageNodeText: "#b0b0b0",
    nodeTopHighlight: "rgba(255, 255, 255, 0.3)",
}

export const carbonShadows: ThemeShadows = {
    sm: "0 1px 2px rgba(0, 0, 0, 0.35)",
    md: "0 4px 6px rgba(0, 0, 0, 0.45)",
    lg: "0 10px 15px rgba(0, 0, 0, 0.55)",
}

export const carbonComponents: ThemeComponents = {
    button: {
        background: carbonColors.surface,
        backgroundHover: carbonColors.surfaceHover,
        backgroundPressed: carbonColors.surfacePressed,
        backgroundDisabled: carbonColors.backgroundTertiary,
        text: carbonColors.text,
        textDisabled: carbonColors.textMuted,
        destructiveText: "#ffffff",
        destructiveBackground: "#4a1515",
        destructiveBackgroundHover: "#5a1a1a",
        destructiveBackgroundPressed: "#6b2020",
        outlineBackgroundHover: "rgba(255, 255, 255, 0.07)",
        outlineBackgroundPressed: "rgba(255, 255, 255, 0.13)",
        ghostBackgroundHover: "rgba(255, 255, 255, 0.07)",
        ghostBackgroundPressed: "rgba(255, 255, 255, 0.13)",
    },
    input: {
        background: carbonColors.backgroundSecondary,
        backgroundFocused: carbonColors.backgroundTertiary,
        border: carbonColors.border,
        borderFocused: carbonColors.borderFocused,
        text: carbonColors.text,
        placeholder: carbonColors.textMuted,
    },
    menu: {
        background: "rgba(30, 30, 30, 0.8)",
        backgroundHover: carbonColors.surfaceHover,
        border: "rgba(255, 255, 255, 0.12)",
        // Pure white reads harsh on the translucent menu.
        text: "rgba(255, 255, 255, 0.85)",
        textMuted: carbonColors.textMuted,
        // A row's shortcut, brighter on the highlighted row's lighter fill.
        shortcut: carbonColors.textSecondary,
        shortcutHighlighted: carbonColors.textPrimary,
        separator: "rgba(255, 255, 255, 0.10)",
    },
    tab: {
        background: carbonColors.backgroundTertiary,
        backgroundActive: carbonColors.background,
        backgroundHover: carbonColors.surface,
        backgroundPressed: carbonColors.backgroundSecondary,
        text: carbonColors.textMuted,
        textActive: carbonColors.text,
        border: carbonColors.border,
        indicator: carbonColors.accent,
        closeHover: "rgba(239, 68, 68, 0.25)",
        closePressed: "rgba(239, 68, 68, 0.4)",
    },
    slider: {
        track: carbonColors.backgroundTertiary,
        // accentFill: the value text is drawn ON the fill.
        fill: carbonColors.accentFill,
        text: carbonColors.text,
        // White in every theme: it sits on the fill, not the surface.
        thumb: "#ffffff",
    },
    toggle: {
        // A white knob on `accent` is 1.98:1, under the 3:1 non-text floor.
        trackOn: carbonColors.accentFill,
        trackOff: carbonColors.backgroundSecondary,
        // No fill clears 3:1 on these dark grounds, so the outline carries the
        // pill. Measured (tests/switch-off-track): 3.87:1 on #3c3c3c, 5.11:1 on
        // #292929, 5.92:1 on #1d1d1d; by formula 3.11:1 on #4a4a4a (hover).
        trackOffBorder: "#999999",
        knob: "#ffffff",
    },
}

const BASE_NODEGRAPH = {
    nodeBorderRadius: 8,
    nodeBorderWidth: 1,
    nodeBorderWidthSelected: 2,
    connectionWidth: 2,
    connectionSelectedScale: 1.5,
    connectionHoverScale: 1.25,
    portBorderWidth: 2,
    portBorderWidthActive: 3,
    portHitSlop: 8,
    nodeShadowRadius: 10,
    nodeSelectedGlowRadius: 12,
}

const CARBON_PORT_FAMILY_COLORS: Record<string, string> = {
    numeric:    "#4ade80",
    image:      "#60a5fa",
    frames:     "#a78bfa",
    text:       "#fb923c",
    renderer2d: "#22d3ee",
    material:   "#f472b6",
    signal:     "#fde047",
    mesh:       "#f87171",
    any:        "#9ca3af",
}

export const carbonNodeGraph: ThemeNodeGraph = {
    ...BASE_NODEGRAPH,
    connectionHighlight: "#e0e0e0",
    nodeShadowColor: "rgba(0, 0, 0, 0.08)",
    nodeSelectedGlowColor: "rgba(192, 136, 32, 0.12)",
    boxSelectFill: "rgba(192, 136, 32, 0.15)",
    boxSelectBorder: "#c08820",
    controlBorderWidth: 0,
    controlBorderColor: "transparent",
    portFamilyColors: CARBON_PORT_FAMILY_COLORS,
    portFamilyLabelColors: derivePortLabelColors(CARBON_PORT_FAMILY_COLORS, [carbonColors.nodeBackground, carbonColors.imageNodeBackground]),
    gridColor: "rgba(255, 255, 255, 0.04)",
    gridColorMajor: "rgba(255, 255, 255, 0.08)",
}

const BASE_OVERLAY = {
    omniBackdropBlur: 24,
    omniBorderRadius: 14,
    toolbarGlassBlur: 40,
    toolbarGlassRadius: 12,
    titlebarGlassBlur: 24,
    titlebarGlassRadius: 10,
}

export const carbonOverlay: ThemeOverlay = {
    ...BASE_OVERLAY,
    toolbarGlassBackground: "rgba(24, 24, 24, 0.72)",
    omniBackground: "rgba(24, 24, 24, 0.97)",
    omniShadow: "0 24px 80px rgba(0, 0, 0, 0.65), 0 8px 24px rgba(0, 0, 0, 0.4)",
    omniBorder: "rgba(255, 255, 255, 0.08)",
    omniSearchBackground: "rgba(24, 24, 24, 0.5)",
    omniSearchBorder: "rgba(255, 255, 255, 0.08)",
    omniItemHighlight: "rgba(192, 136, 32, 0.15)",
    omniItemHover: "rgba(255, 255, 255, 0.04)",
    pickerFocusBackground: "rgba(255, 255, 255, 0.10)",
    pickerFocusBorder: "rgba(255, 255, 255, 0.42)",
    // 0.46 is the lightest white that reads at 4.5:1 on the Omni card and
    // the brush picker (#922 H8).
    omniCategoryText: "rgba(255, 255, 255, 0.46)",
    omniItemText: "#d4d4d4",
    omniItemTextHighlighted: "#e0e0e0",
    // A search result's category tag, also on the highlighted row's amber.
    omniItemCategoryText: "rgba(255, 255, 255, 0.49)",
    omniEmptyText: "rgba(255, 255, 255, 0.46)",
    actionBarPortraitFill: "rgba(255, 255, 255, 0.72)",
    actionBarTile: "rgba(255, 255, 255, 0.04)",
    actionBarAccentText: carbonColors.accentHover,
    actionBarWell: "rgba(0, 0, 0, 0.22)",
    actionBarWellBorder: "rgba(255, 255, 255, 0.07)",
    titlebarBackground: "rgba(80, 80, 80, 0.70)",
    titlebarGlassBorder: "rgba(255, 255, 255, 0.1)",
    titlebarGlassShadow: "0 2px 10px rgba(0, 0, 0, 0.15)",
    titlebarBorder: "rgba(0, 0, 0, 0.5)",
    titlebarText: "#d0d0d0",
    titlebarButtonHover: "rgba(255, 255, 255, 0.06)",
    titlebarButtonPressed: "rgba(255, 255, 255, 0.12)",
    titlebarDropdownBackground: "rgba(30, 30, 30, 0.95)",
    titlebarDropdownBorder: "rgba(255, 255, 255, 0.08)",
    titlebarDropdownText: "#d4d4d4",
    titlebarDropdownItemHover: "rgba(255, 255, 255, 0.04)",
    titlebarDropdownItemHighlight: "rgba(255, 255, 255, 0.08)",
    titlebarDropdownSeparator: "rgba(255, 255, 255, 0.06)",
    tooltipBackground: "#1e1e1e",
    tooltipBorder: "#555555",
    tooltipText: "#d4d4d4",
    backdropColor: "rgba(0, 0, 0, 0.5)",
}

export const carbonTheme: Theme = {
    id: "carbon",
    name: "Carbon",
    colors: carbonColors,
    typography,
    spacing,
    sizing,
    shadows: carbonShadows,
    components: carbonComponents,
    nodeGraph: carbonNodeGraph,
    overlay: carbonOverlay,
    effects,
}

export const defaultTheme = carbonTheme
