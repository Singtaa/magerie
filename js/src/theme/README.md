# Theme System

Magerie's theme system provides consistent colors, typography, spacing, and component styles across the application.

## Quick Start

```tsx
import { useTheme, useColors, createThemedStyles } from "../theme"

// Option 1: Use hooks directly
function MyComponent() {
    const { colors, spacing, typography } = useTheme()
    return (
        <View style={{ backgroundColor: colors.background, padding: spacing.md }}>
            <Text style={{ color: colors.text, fontSize: typography.fontSizeMd }}>
                Hello
            </Text>
        </View>
    )
}

// Option 2: Use createThemedStyles for complex components (recommended)
const useStyles = createThemedStyles((theme) => ({
    container: {
        backgroundColor: theme.colors.background,
        padding: theme.spacing.md,
    },
    title: {
        color: theme.colors.text,
        fontSize: theme.typography.fontSizeXl,
        fontWeight: theme.typography.fontWeightBold,
    },
}))

function MyComponent() {
    const styles = useStyles()
    return (
        <View style={styles.container}>
            <Text style={styles.title}>Hello</Text>
        </View>
    )
}
```

## API Reference

### Core Hooks

| Hook | Returns | Description |
|------|---------|-------------|
| `useTheme()` | `Theme` | Full theme object |
| `useColors()` | `ThemeColors` | Just colors |
| `useTypography()` | `ThemeTypography` | Just typography |
| `useSpacing()` | `ThemeSpacing` | Just spacing |
| `useSizing()` | `ThemeSizing` | Just sizing |
| `useComponents()` | `ThemeComponents` | Component recipes |
| `useNodeGraph()` | `ThemeNodeGraph` | Node graph dimensions and highlight colors |
| `useOverlay()` | `ThemeOverlay` | Overlay/menu/tooltip colors |
| `useEffects()` | `ThemeEffects` | Transition durations and opacity values |

### Convenience Hooks

| Hook | Returns | Description |
|------|---------|-------------|
| `useColor("background")` | `string` | Single color value |
| `useSpace("md")` | `number` | Single spacing value |
| `useButtonColors()` | `object` | Button color recipe |
| `useInputColors()` | `object` | Input color recipe |
| `useMenuColors()` | `object` | Menu color recipe |
| `useTabColors()` | `object` | Tab color recipe |
| `useSliderColors()` | `object` | Slider color recipe |
| `useToggleColors()` | `object` | Switch (pill toggle) color recipe |
| `useTooltipColors()` | `object` | Tooltip background/border/text |
| `useShadows()` | `ThemeShadows` | sm/md/lg elevation shadows |

### Style Factories

```tsx
// Basic themed styles (memoized automatically)
const useStyles = createThemedStyles((theme) => ({
    container: { backgroundColor: theme.colors.background },
}))

```

## Color Tokens

### Backgrounds (Carbon)
| Token | Value | Usage |
|-------|-------|-------|
| `background` | #292929 | Main app background |
| `backgroundSecondary` | #282828 | Secondary areas |
| `backgroundTertiary` | #303030 | Tertiary areas |
| `surface` | #3c3c3c | Elevated surfaces |
| `surfaceHover` | #4a4a4a | Hovered surfaces |
| `surfacePressed` | #333333 | Pressed surfaces |
| `surfaceActive` | #4a4a4a | Active/selected surfaces |
| `hoverOverlay` | rgba(255, 255, 255, 0.15) | Translucent hover wash |
| `glassFill` | rgba(255, 255, 255, 0.06) | Controls on blurred/glass surfaces (resting) |
| `glassFillHover` | rgba(255, 255, 255, 0.08) | glassFill hover step |
| `glassFillPressed` | rgba(255, 255, 255, 0.12) | glassFill pressed step |

### Text (Carbon)
| Token | Value | Usage |
|-------|-------|-------|
| `text` | #ffffff | Primary text |
| `textPrimary` | #c8c8c8 | Slightly dimmed body text (distinct from `textSecondary`) |
| `textSecondary` | #aaaaaa | Secondary text |
| `textMuted` | #808080 | Muted/disabled text |
| `textTertiary` | #585858 | Faint text |
| `textInverse` | #202020 | Text on light backgrounds |

### Accent & Status (Carbon)
| Token | Value | Usage |
|-------|-------|-------|
| `accent` | #3fc7eb | Primary accent (light blue) |
| `accentHover` | #5dd3f0 | Hovered accent |
| `accentPressed` | #2eb0d4 | Pressed accent |
| `accentFill` / `accentFillHover` / `accentFillPressed` | #0f7893 / #10809c / #0d657c | Accent as a fill under white text (slider fill, toggle track) |
| `success` | #22c55e | Success state |
| `warning` | #eab308 | Warning state |
| `error` | #ef4444 | Error state: fills, borders, icons |
| `errorText` | #ff8585 | Error text: AA on background, surface and the error tints, where `error` is not |
| `info` | #3b82f6 | Info state |

### Borders (Carbon)
| Token | Value | Usage |
|-------|-------|-------|
| `border` | #3c3c3c | Standard borders |
| `borderSubtle` | #2d2d2d | Subtle borders |
| `borderFocused` | #c08820 | Focused borders |

### Node colors (Carbon)
`nodeBackground` #3c3c3c, `nodeBorder` #1a1a1a, `nodeSelected` #c08820, `connectionLine` #6e6e6e, `imageNodeBackground` #424242, `imageNodeText` #b0b0b0 (placeholder text on imageNodeBackground, AA there), `nodeTopHighlight` rgba(255, 255, 255, 0.3).

## Typography Tokens

### Font Sizes
| Token | Value | Usage |
|-------|-------|-------|
| `fontSizeXs` | 11 | Captions, very small text |
| `fontSizeSm` | 12 | Small labels, tooltips |
| `fontSizeBase` | 13 | Body text, secondary info |
| `fontSizeMd` | 14 | Standard text |
| `fontSizeLg` | 15 | Emphasized text |
| `fontSizeXl` | 17 | Headings |
| `fontSize2xl` | 19 | Section titles |
| `fontSize3xl` | 26 | Page titles |

### Font Weights
- `fontWeightNormal` (400)
- `fontWeightMedium` (500)
- `fontWeightSemibold` (600)
- `fontWeightBold` (700)

### Families & Line Heights
- `fontFamily`: `system-ui, -apple-system, Segoe UI, sans-serif`
- `fontFamilyMono`: same stack as `MONOSPACE_FONT_FAMILY` (see Typography Scaling)
- `lineHeightTight` (1.2), `lineHeightNormal` (1.5), `lineHeightRelaxed` (1.75): multipliers

## Spacing Tokens

| Token | Value | Usage |
|-------|-------|-------|
| `xs` | 4 | Tight gaps, badge padding |
| `sm` | 8 | Compact padding |
| `md` | 12 | Standard padding |
| `lg` | 16 | Large padding |
| `xl` | 20 | Section gaps |
| `2xl` | 24 | Large gaps |
| `3xl` | 32 | Major sections |
| `4xl` | 40 | Page-level padding |

### Spacing Roles

Use these semantic mappings to pick the right token:

| Role | Token | When to use |
|------|-------|-------------|
| **Inline** | `xs` (4) | Label-to-control gap, title-to-subtitle, icon-to-text |
| **Control** | `sm` (8) | Between sibling controls, grid gaps, compact padding |
| **Section padding** | `md` (12) | Container inner padding, panel padding for dense overlays |
| **Section gap** | `lg` (16) | Between distinct sections within a panel |
| **Panel padding** | `xl`–`2xl` | Outer padding for spacious panels and editors |
| **Major gap** | `3xl`–`4xl` | Page-level margins, scroll bottom padding |

**Rules:**
- All spacing must use tokens from the scale (no raw `6`, `10`, `14`, etc.)
- Micro-padding (2–3px) for tiny interactive elements is the one exception: no token needed
- For dense overlays (compact popups), shift roles down one level (e.g., section padding = `sm` instead of `md`)

## Sizing Tokens

`useSizing()` / `theme.sizing` (`ThemeSizing`):

| Group | Tokens |
|-------|--------|
| Layout | `titlebarHeight` 56, `sidebarWidth` 240, `statusBarHeight` 24, `tabHeight` 32, `nodeMinWidth` 216, `nodeMaxWidth` 480, `portRadius` 7 |
| Controls ([ui-guidelines § Heights](../../../docs/ui-guidelines.md#heights)) | `controlHeightSm` 24, `controlHeight` 26, `controlHeightLg` 28, `controlHeightXl` 32, `rowHeight` 32, `rowHeightFullScreen` 36 |
| Icons | `iconSizeSm` 14, `iconSizeMd` 20, `iconSizeLg` 24 |
| Radii | `radiusSm` 4, `radiusMd` 6, `radiusLg` 8, `radiusFull` 9999 |

## Component Recipes

Component recipes provide pre-defined color sets for common UI elements:

```tsx
const buttonColors = useButtonColors()

<View style={{ backgroundColor: buttonColors.background }}>
    <Text style={{ color: buttonColors.text }}>Click</Text>
</View>
```

Available recipes:
- **button**: background, backgroundHover, backgroundPressed, backgroundDisabled, text, textDisabled, destructiveText, destructiveBackground / destructiveBackgroundHover / destructiveBackgroundPressed, outlineBackgroundHover / outlineBackgroundPressed, ghostBackgroundHover / ghostBackgroundPressed
- **input**: background, backgroundFocused, border, borderFocused, text, placeholder
- **menu**: background, backgroundHover, border, text, textMuted, shortcut, shortcutHighlighted, separator
- **tab**: background, backgroundActive, backgroundHover, backgroundPressed, text, textActive, border, indicator, closeHover, closePressed
- **slider**: track, fill, text, thumb
- **toggle**: trackOn, trackOff, trackOffBorder (the off pill's outline, 3:1 on every ground), knob (the Switch pill)

## Node Graph Tokens

The `ThemeNodeGraph` interface provides dimensions and highlight colors for the node graph:

```tsx
import { useColors, useNodeGraph } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"   // node-graph/

function MyNode() {
    const ng = useNodeGraph()
    const colors = useColors()
    return (
        <View style={{
            borderRadius: ng.nodeBorderRadius,
            // Selected: the outline is outside the node, 2 screen px at any zoom.
            ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
        }}>
            {/* ... */}
        </View>
    )
}
```

| Token | Default | Usage |
|-------|---------|-------|
| `nodeBorderRadius` | 8 | Node container corner radius |
| `nodeBorderWidth` | 1 | Node border (not selected) |
| `nodeBorderWidthSelected` | 2 | Selected outline, screen px, drawn outside the node (`nodeBorderStyle`) |
| `connectionWidth` | 2 | Wire base stroke width |
| `connectionSelectedScale` | 1.5 | Multiplier for selected wire |
| `connectionHoverScale` | 1.25 | Multiplier for hovered wire |
| `portBorderWidth` | 2 | Port border |
| `portBorderWidthActive` | 3 | Port border on valid drop |
| `portHitSlop` | 8 | Port hit area expansion |
| `nodeShadowRadius` / `nodeShadowColor` | 10 / rgba(0,0,0,0.08) | Resting node shadow |
| `nodeSelectedGlowRadius` / `nodeSelectedGlowColor` | 12 / rgba(192,136,32,0.12) | Selected node glow |
| `controlBorderWidth` / `controlBorderColor` | 0 / transparent | In-node control borders |
| `gridColor` / `gridColorMajor` | rgba(255,255,255,0.04) / 0.08 | Board grid minor/major lines |
| `connectionHighlight` | #e0e0e0 | Selected/hovered wire color |
| `boxSelectFill` | rgba(192, 136, 32, 0.15) | Box selection rectangle fill |
| `boxSelectBorder` | #c08820 | Box selection rectangle border |
| `portFamilyColors` | Record | Per-theme port family colors (9 families: numeric, image, frames, text, renderer2d, material, signal, mesh, any) |
| `portFamilyLabelColors` | Record | Port LABEL colors by family: each `portFamilyColors` entry lifted toward white until it reads at WCAG AA (4.5:1) on the node grounds |

## Overlay Tokens

The `ThemeOverlay` interface provides colors for menus, tooltips, and modals:

```tsx
import { useOverlay, useTooltipColors } from "../theme"

// Full overlay access
const overlay = useOverlay()
// Convenience hook for tooltips
const tooltip = useTooltipColors()
```

| Token | Usage |
|-------|-------|
| `omniBackdropBlur` | OmniMenu backdrop blur radius |
| `omniBorderRadius` | OmniMenu corner radius |
| `toolbarGlassBackground` | Floating glass toolbar pill background (GlassPill) |
| `toolbarGlassBlur` | Floating glass toolbar pill backdrop blur |
| `toolbarGlassRadius` | Floating glass toolbar pill corner radius |
| `omniBackground` | OmniMenu backdrop |
| `omniShadow` | OmniMenu box shadow |
| `omniBorder` | OmniMenu border |
| `omniSearchBackground` | OmniMenu search row background |
| `omniSearchBorder` | OmniMenu search separator |
| `omniItemHighlight` | Highlighted item background |
| `omniItemHover` | Hovered item background |
| `pickerFocusBackground` / `pickerFocusBorder` | Keyboard-focused row in pickers |
| `omniCategoryText` | Category label text |
| `omniItemText` | Item label text |
| `omniItemTextHighlighted` | Highlighted item label text |
| `omniItemCategoryText` | Item category tag text |
| `omniEmptyText` | Empty state text |
| `actionBarPortraitFill` | Node group silhouette on an Action Bar slot |
| `actionBarTile` | A filled Action Bar slot's tile |
| `actionBarAccentText` | A slot's parameter, count and tool name: the accent, lifted to clear AA on the tile |
| `actionBarWell` | An empty Action Bar slot: a well below the bar's glass |
| `actionBarWellBorder` | The empty slot well's hairline |
| `titlebarBackground` | Titlebar frosted glass background |
| `titlebarBorder` | Titlebar bottom border |
| `titlebarText` | Titlebar text (document name, icons) |
| `titlebarButtonHover` | Titlebar button hover background |
| `titlebarButtonPressed` | Titlebar button pressed background |
| `titlebarDropdownBackground` | Titlebar dropdown background |
| `titlebarDropdownBorder` | Titlebar dropdown border |
| `titlebarDropdownText` | Titlebar dropdown item text |
| `titlebarDropdownItemHover` | Titlebar dropdown item hover |
| `titlebarDropdownItemHighlight` | Titlebar dropdown highlight (keyboard) |
| `titlebarDropdownSeparator` | Titlebar dropdown separator |
| `tooltipBackground` | Tooltip background |
| `tooltipBorder` | Tooltip border |
| `tooltipText` | Tooltip text color |
| `backdropColor` | Modal/dialog backdrop |

## Effects Tokens

The `ThemeEffects` interface provides transition durations and opacity values:

```tsx
import { useEffects } from "../theme"

const fx = useEffects()
const style = {
    transition: `backgroundColor ${fx.transitionFast}ms`,
    opacity: isDisabled ? fx.opacityDisabled : 1,
}
```

| Token | Default | Usage |
|-------|---------|-------|
| `transitionFast` | 100 | Fast transitions (ms) |
| `transitionNormal` | 150 | Normal transitions (ms) |
| `transitionSlow` | 200 | Slow transitions (ms) |
| `opacityDisabled` | 0.5 | Disabled elements |
| `opacityMuted` | 0.7 | Secondary/muted elements |
| `opacitySubtle` | 0.4 | Subtle decorations |
| `onAccentTextShadow` | object | Text shadow for white text on accent fills |

## Themes

Magerie ships with one built-in theme:

| ID | Name | Description |
|----|------|-------------|
| `carbon` | Carbon | Neutral dark gray, light-blue accent, warm gold focus/selection (default) |

### Theme Switching

The registry supports multiple themes but currently only Carbon is available:

```tsx
import { getTheme, getAvailableThemes } from "../theme"
import type { ThemeId } from "../theme"

// Get a theme by ID (falls back to carbon for unknown IDs)
const theme = getTheme("carbon")

// List all available themes
const themes = getAvailableThemes()
// → [{ id: "carbon", name: "Carbon" }]
```

## Port Colors (Theme-Aware)

Port colors use a **family-based** system. Each theme defines 9 family colors in `portFamilyColors` (numeric, image, frames, text, renderer2d, material, signal, mesh, any) and their label lifts in `portFamilyLabelColors`. The theme never names a port type: graph-model says which family a type is (`PORT_TYPE_VISUALS`), and the view joins the two with `portTypeColor(palette, type)` (#926 A3). `color` is part of the `numeric` family, `video` of `image` (#1060), and `imageArray` is `frames`.

A port is a circle (`PORT_TYPE_VISUALS`, graph-model); an input on a param row, which drives that row, is a diamond (drawn so in `node-graph/Port.tsx`).

```tsx
import { useNodeGraph } from "../theme"
import { portTypeColor, getPortColor, PORT_TYPE_VISUALS } from "../graph-model"

// Port colors from the theme (preferred: respects current theme)
const ng = useNodeGraph()
const imageColor = portTypeColor(ng.portFamilyColors, "image")        // blue, varies by theme
const imageLabel = portTypeColor(ng.portFamilyLabelColors, "image")   // lifted for AA

// Or graph-model's standalone helpers (the default PORT_FAMILY_COLORS, not a theme)
const color = getPortColor("image")          // "#4a9eff"
const visual = PORT_TYPE_VISUALS.vector3     // { family: "numeric", shape: "circle" }
```

### Adding a New Type

`PortFamily` (`graph-model/types.ts`), `PORT_TYPE_VISUALS` / `PORT_FAMILY_COLORS` / `PORT_COLORS` (`graph-model/constants.ts`) and the helpers (`graph-model/portColors.ts`) live in `graph-model`. A new family needs an entry in every theme's `portFamilyColors`; theme.test checks that each theme colours every family.

- **Existing family** (e.g., adding `audio` to a media family): add to `PORT_TYPE_VISUALS` with `{ family, shape: "circle" }`. Zero theme changes.
- **New family** (e.g., `geometry`): add to `PortFamily`, `PORT_FAMILY_COLORS`, and one entry per theme in `portFamilyColors`.

Full details: [docs/port-types.md](../../../docs/port-types.md)

## Domain-Specific Colors

Some colors are domain-specific and shared across all themes:

```tsx
import { FILE_TYPE_COLORS, LIBRARY_LINK_COLORS } from "../theme"

// File type colors (explorer icons)
const tsColor = FILE_TYPE_COLORS.typescript  // "#3178c6"
// Cross-doc instance link badge tints (mal / userLib), libraryColors.ts
```

## Typography Scaling

- `scaleTypography(typography, fontSize)` + `DEFAULT_FONT_SIZE` (14): rescales the type ramp for the `fontSize` setting (applied in `app/AppBridges.tsx` when building the theme).
- `useFullScreenTypography()` + `FULL_SCREEN_ROW_HEIGHT` (36): the one-step-up scale for full-screen overlays (see docs/ui-guidelines.md).
- `MONOSPACE_FONT_FAMILY`: platform monospace stack for code editors (`StyledTextEdit`) and shortcut hints.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Type definitions (Theme, ThemeColors, ThemeNodeGraph, etc.; `ThemeId`, `FileTypeColorKey`, `LibraryLinkColorKey`, keyed by their tables) |
| `tokens.ts` | Theme token values (Carbon: `carbonTheme` = `defaultTheme`, plus the per-group objects) and `MONOSPACE_FONT_FAMILY` |
| `ThemeContext.tsx` | React context, ThemeProvider, and hooks |
| `createThemedStyles.ts` | Style factory helpers |
| `helpers.ts` | Convenience hooks (useButtonColors, useTooltipColors, etc.) |
| `registry.ts` | Theme registry (getTheme, getAvailableThemes) |
| `fileTypeColors.ts` | File type icon colors (theme-independent) |
| `libraryColors.ts` | `LIBRARY_LINK_COLORS` (theme-independent) |
| `scaleTypography.ts` | `scaleTypography`, `DEFAULT_FONT_SIZE` |
| `useFullScreenTypography.ts` | `useFullScreenTypography`, `FULL_SCREEN_ROW_HEIGHT` |

## Best Practices

1. **Prefer semantic tokens** - Use `colors.surface` not `"#2a2a3e"`
2. **Use component recipes** - For buttons, inputs, menus, tabs
3. **Use createThemedStyles** - For components with many styles
4. **No raw values** - If a color or size feels missing from the tokens, extend the theme rather than hardcoding
