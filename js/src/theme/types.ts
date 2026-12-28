/** Use `useTheme()` to access the current theme. Values live in tokens.ts. */

import type { FontWeight } from "../styles"
import type { FILE_TYPE_COLORS } from "./fileTypeColors"
import type { LIBRARY_LINK_COLORS } from "./libraryColors"

export interface ThemeColors {
    // Background colors
    /** The app background (darkest). */
    background: string
    /** Panels and sidebars. */
    backgroundSecondary: string
    /** Nested panels. */
    backgroundTertiary: string
    /** Cards. */
    surface: string
    surfaceHover: string
    surfacePressed: string
    /** Selected list items. */
    surfaceActive: string
    /** Alpha-white hover tint, for when the surface underneath is unknown or
     *  equals `surface` (so `surfaceHover` would be invisible). Stronger than
     *  the outline button's hover. */
    hoverOverlay: string
    /** Controls on blurred / glass surfaces (popover inputs, frosted chips). */
    glassFill: string
    glassFillHover: string
    glassFillPressed: string

    // Border colors
    border: string
    /** Low contrast: invisible on Carbon, so not for dividers. */
    borderSubtle: string
    borderFocused: string

    // Text colors
    /** Highest contrast. */
    text: string
    /** Softer than `text`, for labels and headings where pure white is harsh
     *  (full-screen overlays, settings rows). Between `text` and
     *  `textSecondary`. */
    textPrimary: string
    textSecondary: string
    /** Placeholders and disabled labels. */
    textMuted: string
    /** Below textSecondary. */
    textTertiary: string
    /** On accent / coloured backgrounds. */
    textInverse: string

    // Accent colors
    /** Selection, active items, links. */
    accent: string
    accentHover: string
    accentPressed: string
    /** For fills that carry text or icons: darkened until white clears WCAG
     *  AA (`accent` itself is 1.98:1). Filled buttons, active chips; borders,
     *  rails and indicators keep `accent`. */
    accentFill: string
    /** Still AA. */
    accentFillHover: string
    /** Still AA. */
    accentFillPressed: string

    // Status colors
    success: string
    warning: string
    /** Errors and destructive actions: fills, borders, icons. */
    error: string
    /** Error TEXT: clears WCAG AA on background, surface and the error tints
     *  (#472d2d), where `error` itself does not. Every error message and label. */
    errorText: string
    info: string

    // Node graph
    nodeBackground: string
    nodeBorder: string
    nodeSelected: string
    connectionLine: string
    /** The empty area behind an Image node's image. */
    imageNodeBackground: string
    /** Placeholder text on imageNodeBackground ("No output", "Connect an Image
     *  node"): readable instructions, so AA there, which textSecondary is not. */
    imageNodeText: string
    /** Inset bevel line inside the node border. */
    nodeTopHighlight: string

}

export interface ThemeTypography {
    fontFamily: string
    /** Code and values. */
    fontFamilyMono: string

    // Font sizes (points)
    // Keep in sync with tokens.ts and docs/ui-guidelines.md#typography.
    /** 11pt - Captions, badges, timestamps */
    fontSizeXs: number
    /** 12pt - Small labels, tooltips */
    fontSizeSm: number
    /** 13pt - Body text, secondary info */
    fontSizeBase: number
    /** 14pt - Standard UI text (menu items, dialog body, control labels) */
    fontSizeMd: number
    /** 15pt - Emphasized text, node parameter labels */
    fontSizeLg: number
    /** 17pt - Headings, section titles */
    fontSizeXl: number
    /** 19pt - Panel titles, full-screen section titles */
    fontSize2xl: number
    /** 26pt - Page titles, welcome screen */
    fontSize3xl: number

    // Font weights
    /** 400 */
    fontWeightNormal: FontWeight
    /** 500 */
    fontWeightMedium: FontWeight
    /** 600, headings */
    fontWeightSemibold: FontWeight
    /** 700 */
    fontWeightBold: FontWeight

    // Line heights (multipliers)
    /** Headings. */
    lineHeightTight: number
    /** Body text. */
    lineHeightNormal: number
    lineHeightRelaxed: number
}

/** Points, for padding, margin and gap. */
export interface ThemeSpacing {
    /** 4pt - Tight gaps, badge padding */
    xs: number
    /** 8pt - Compact padding, control gaps */
    sm: number
    /** 12pt - Standard padding */
    md: number
    /** 16pt - Large padding */
    lg: number
    /** 20pt - Section gaps */
    xl: number
    /** 24pt - Large gaps */
    "2xl": number
    /** 32pt - Major sections */
    "3xl": number
    /** 40pt - Page-level padding */
    "4xl": number
}

/** Points. */
export interface ThemeSizing {
    titlebarHeight: number
    sidebarWidth: number
    statusBarHeight: number
    tabHeight: number
    nodeMinWidth: number
    nodeMaxWidth: number
    portRadius: number

    // Control dimensions
    // docs/ui-guidelines.md#heights as tokens, so new controls don't guess.
    // Keep the two in sync.
    /** 24pt - bar controls, stepped controls, port rows */
    controlHeightSm: number
    /** 26pt - select/toggle/color rows, inline inputs, dropdown options */
    controlHeight: number
    /** 28pt - node headers, rename inputs */
    controlHeightLg: number
    /** 32pt - action buttons, compact surface rows */
    controlHeightXl: number
    /** 32pt - compact panel row height */
    rowHeight: number
    /** 36pt - full-screen overlay row height (Settings, About) */
    rowHeightFullScreen: number

    // Icon sizes
    /** 14pt - inline with body text (chevrons, indicators) */
    iconSizeSm: number
    /** 20pt - toolbars, action bars */
    iconSizeMd: number
    /** 24pt - standalone / Icon component default */
    iconSizeLg: number

    // Border radii
    /** Buttons, inputs. */
    radiusSm: number
    /** Cards, panels. */
    radiusMd: number
    /** Modals, dialogs. */
    radiusLg: number
    /** Pill. */
    radiusFull: number
}

/** CSS box-shadow strings. */
export interface ThemeShadows {
    /** Cards, raised surfaces. */
    sm: string
    /** Dropdowns, popovers. */
    md: string
    /** Modals, dialogs. */
    lg: string
}

export interface ThemeComponents {
    button: {
        background: string
        backgroundHover: string
        backgroundPressed: string
        backgroundDisabled: string
        text: string
        textDisabled: string
        destructiveText: string
        destructiveBackground: string
        destructiveBackgroundHover: string
        destructiveBackgroundPressed: string
        outlineBackgroundHover: string
        outlineBackgroundPressed: string
        ghostBackgroundHover: string
        ghostBackgroundPressed: string
    }
    input: {
        background: string
        backgroundFocused: string
        border: string
        borderFocused: string
        text: string
        placeholder: string
    }
    /** Context menus and dropdowns. */
    menu: {
        background: string
        backgroundHover: string
        border: string
        text: string
        textMuted: string
        shortcut: string
        shortcutHighlighted: string
        separator: string
    }
    tab: {
        background: string
        backgroundActive: string
        backgroundHover: string
        backgroundPressed: string
        text: string
        textActive: string
        border: string
        /** The active tab's indicator line. */
        indicator: string
        closeHover: string
        closePressed: string
    }
    slider: {
        track: string
        fill: string
        text: string
        thumb: string
    }
    /** The pill switch. */
    toggle: {
        trackOn: string
        trackOff: string
        /** What makes an off switch read as one: 3:1 against every ground
         *  it sits on (WCAG 1.4.11). */
        trackOffBorder: string
        knob: string
    }
}

export interface ThemeNodeGraph {
    nodeBorderRadius: number
    nodeBorderWidth: number
    nodeBorderWidthSelected: number
    connectionWidth: number
    /** Width multiplier. */
    connectionSelectedScale: number
    /** Width multiplier. */
    connectionHoverScale: number
    portBorderWidth: number
    /** On an active drop target. */
    portBorderWidthActive: number
    /** Hit area beyond the port's visual bounds. */
    portHitSlop: number
    /** Ambient shadow under nodes, drawn as a dark outer glow. */
    nodeShadowRadius: number
    nodeSelectedGlowRadius: number
    nodeShadowColor: string
    nodeSelectedGlowColor: string
    /** Selected and hovered wires. */
    connectionHighlight: string
    boxSelectFill: string
    boxSelectBorder: string
    /** 0 = no border. */
    controlBorderWidth: number
    controlBorderColor: string
    /** By port family; types in a family share a colour, shapes tell them
     *  apart. graph-model says which family a type is (portTypeColor). */
    portFamilyColors: Record<string, string>
    /** portFamilyColors lifted toward white just enough to read at WCAG AA on
     *  the node body, for port names. Dots and wires keep portFamilyColors. */
    portFamilyLabelColors: Record<string, string>
    /** Every BASE_SPACING world units. */
    gridColor: string
    /** Every 5th minor line. */
    gridColorMajor: string
}

export interface ThemeOverlay {
    omniBackdropBlur: number
    omniBorderRadius: number
    /** GlassPill. */
    toolbarGlassBackground: string
    toolbarGlassBlur: number
    toolbarGlassRadius: number
    omniBackground: string
    omniShadow: string
    omniBorder: string
    omniSearchBackground: string
    omniSearchBorder: string
    omniItemHighlight: string
    omniItemHover: string
    /** Brush-picker tile under hover or arrow-key focus. Neutral and stronger
     *  than omniItemHover: the focus ring must read at a glance on glass,
     *  while amber stays exclusive to the SELECTED tile. */
    pickerFocusBackground: string
    pickerFocusBorder: string
    omniCategoryText: string
    omniItemText: string
    omniItemTextHighlighted: string
    omniItemCategoryText: string
    omniEmptyText: string
    /** A node group's silhouette on its Action Bar slot: a fill, not text. */
    actionBarPortraitFill: string
    /** A filled Action Bar cell's tile at rest: a key without a border. */
    actionBarTile: string
    /** The accent as text on a tile (a parameter, a count, a tool's name):
     *  brighter than `accent`, so it clears AA on the tile hovered too. */
    actionBarAccentText: string
    /** An empty Action Bar cell: a well a step below the bar's glass, with
     *  a hairline, so an empty slot still reads as a slot. */
    actionBarWell: string
    actionBarWellBorder: string
    /** Frosted glass. */
    titlebarBackground: string
    /** The top pills' frosted material (the title bar's pills, its menu and
     *  flyouts, the Action Bar): `titlebarBackground` under this blur,
     *  radius, hairline border and shadow. */
    titlebarGlassBlur: number
    titlebarGlassRadius: number
    titlebarGlassBorder: string
    titlebarGlassShadow: string
    titlebarBorder: string
    titlebarText: string
    titlebarButtonHover: string
    titlebarButtonPressed: string
    titlebarDropdownBackground: string
    titlebarDropdownBorder: string
    titlebarDropdownText: string
    titlebarDropdownItemHover: string
    /** Keyboard navigation. */
    titlebarDropdownItemHighlight: string
    titlebarDropdownSeparator: string
    tooltipBackground: string
    tooltipBorder: string
    tooltipText: string
    /** Behind modals and dialogs. */
    backdropColor: string
}

export interface ThemeEffects {
    /** ms */
    transitionFast: number
    /** ms */
    transitionNormal: number
    /** ms */
    transitionSlow: number
    opacityDisabled: number
    opacityMuted: number
    opacitySubtle: number
    /**
     * For text and icons ON an accent fill. A hard 1px shadow, not a blur: it
     * separates the glyph edge from the fill so white reads crisp. Contrast is
     * already AA without it; this is edge definition.
     *
     * Spread it onto the Text's own style: `style={{ ...effects.onAccentTextShadow }}`.
     */
    onAccentTextShadow: {
        textShadow: {
            offsetX: number
            offsetY: number
            blurRadius: number
            color: string
        }
    }
}

/** Access via `useTheme()`. */
export interface Theme {
    /** e.g. "carbon". */
    id: string
    /** e.g. "Carbon". */
    name: string
    colors: ThemeColors
    typography: ThemeTypography
    spacing: ThemeSpacing
    sizing: ThemeSizing
    shadows: ThemeShadows
    components: ThemeComponents
    nodeGraph: ThemeNodeGraph
    overlay: ThemeOverlay
    effects: ThemeEffects
}

export type ThemeId = "carbon"

export type FileTypeColorKey = keyof typeof FILE_TYPE_COLORS

export type LibraryLinkColorKey = keyof typeof LIBRARY_LINK_COLORS
