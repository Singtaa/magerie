# UI Guidelines

Quick-reference for consistent UI decisions. All values use theme tokens unless noted.

**See the standards rendered:** `./run.sh ui-audit-gallery` shows every rule in this file as a labeled specimen ([`js/src/examples/recipes/ui-audit-gallery-content.tsx`](../js/src/examples/recipes/ui-audit-gallery-content.tsx)). Pixel-level pins for the text/icon rules live in [`js/tests/ui-audit-ink.test.tsx`](../js/tests/ui-audit-ink.test.tsx).

## Where it differs from React Native and CSS

- `boxShadow` is one shadow, as a CSS string or an object (`js/src/styles/types.ts`), not `shadowColor` / `shadowOffset`.
- `backgroundGradient` is a style prop, not a component. `blur` and `backdropBlur` are numbers, not CSS filters.
- `blendMode` and `maskTexture` work against what is painted underneath, not in a CSS stacking context.
- `pointerEvents` goes in `style`; `"box-none"` makes a wrapper that clicks pass through.
- There is no `overflow: "scroll"`: use `scrollEnabled`, `overflow: "hidden"` and `contentSize`.
- No border per side: draw a 1px `View`. `borderWidth` doesn't move children in, so pad by 2px or more. Dashed and dotted borders need `borderRadius: 0`.
- `hitSlop` is a number. `zIndex` orders siblings only.
- `transition` names its property; `"all"` is a type error.
- An `onScroll` that returns exactly `false` lets the event go on to the parent.
- Files dropped from the system arrive through `magerie.registerFileDrop`. Pinch is `onMagnify`; there are no touch gestures.
- Pan and zoom go through `SharedTransform`, not animated transforms.
- Text `backgroundColor` fills behind the letters, not as a block.
- Not there: a focus order by Tab, screen readers, and SVG `<text>`, `<use>`, `<defs>` and `<clipPath>`.

Every prop: [ui-capabilities.md](ui-capabilities.md).

## Accent: identity vs fill

Two tokens, and the split is about whether anything is drawn ON the colour.

| Use | Token | Examples |
|-----|-------|----------|
| **Filled control surfaces** - something sits on top | `accentFill` / `accentFillHover` / `accentFillPressed` | Primary buttons, slider + progress fills that show their value, toggle ON track, active segmented option, active toolbar chip, filled number-control bars |
| **Indicators** - nothing on top | `accent` / `accentHover` / `accentPressed` | Selection outlines, focus rails, playheads, status dots, port highlights, timeline markers |

White on the identity accent (#3fc7eb) measures **1.98:1** - below even the 3:1
large-text floor - so a label or knob on `accent` is a legibility bug, not a
style choice (#517). `accentFill` is the same hue, darkened until white clears
WCAG AA in every state (fill 5.09:1, hover 4.58:1, pressed 6.63:1); hover has to
be only slightly lighter, because the obvious lighter hover lands at 3.77:1.

Do not use the fill tokens for indicators: with nothing on top they read as a
muddier, unrelated colour.

The slider row has one exception, and it comes from asking the same question
rather than from taste. `Slider` defaults to `accentFill` because the value text
normally sits on the fill, but a slider given `formatValue={() => ""}` and no
`showThumb` draws nothing there, so it is an indicator and passes
`fillColor={colors.accent}`. The Video Monitor's scrub and volume bars are the
only two in the app; pinned by
[`js/tests/video-monitor-transport-accent.test.tsx`](../js/tests/video-monitor-transport-accent.test.tsx).

**Content on an accent fill is white**, plus `effects.onAccentTextShadow` (a hard
1px shadow, no blur) for edge definition. Dark-on-accent used to appear in a few
places and it is legible, but two conventions for the same surface read as a
bug - one convention, everywhere.

**Toggle knobs are always white** (`components.toggle.knob`). A dark knob is not
a variant; it is the one control that looked broken.

## Surface-specific guides

When building a complete UI surface, reach for the surface shell first. The shells in `js/src/components/<surface>/` bake in the right tokens so you don't pick fontSize / row height / padding per call site.

| Surface | Guide | Shells |
|---------|-------|--------|
| Settings | [ui-settings.md](ui-settings.md) | `js/src/components/settings/` |
| Nodes | [ui-nodes.md](ui-nodes.md) | `js/src/components/nodes/` |
| Toolbar | [ui-toolbar.md](ui-toolbar.md) | `js/src/components/toolbar/` |

For everything else (dialogs, popovers, menus, lists, empty states) start from the **surface routing table** in [ui-components.md](ui-components.md): it maps each situation to the right component and lists the known gaps so you don't hand-roll something that exists (or is tracked in #421).

## Control Selection

| Context | Control | Why |
|---------|---------|-----|
| Bounded param (has min/max) | `NumberControl` with `dragMode="absolute"` | Track + pill handle, Procreate-style |
| Unbounded or relative param | `NumberControl` with `dragMode="relative"` | Filled bar, Blender-style drag delta |
| Range param (min/max pair) | `BrushRangeSlider` | Two handles on shared track |
| Constrained values + presets | `SteppedControl` | Dropdown with manual override |
| Compact vertical (toolbars) | `VerticalSlider` | Space-efficient, fill-from-bottom |
| Generic horizontal (panels) | `Slider` component | Simple progress-bar with optional +/- buttons |
| Enum param (fixed options) | `SelectControl` | Dropdown selector, portal z-index |
| Boolean toggle | `ToggleControl` | Pill switch with label |
| Color param | `ColorControl` | Swatch + picker popover |
| Text/path param | `TextControl` | Inline text input |
| Action trigger (in node) | `ButtonControl` | Button with status feedback (idle/generating/done/error) |
| Image display (in node) | `ImageControl` | Shows GPU-loaded texture inside node |

**Brush nodes:** Use `BrushSlider` (wrapper around NumberControl absolute mode, defaults min=0 max=1 step=0.01).

## Heights

All heights in px. Use these consistently for new controls. The recurring control/row heights are also tokens on `useSizing()`: `controlHeightSm` (24), `controlHeight` (26), `controlHeightLg` (28), `controlHeightXl` (32), `rowHeight` (32), `rowHeightFullScreen` (36). Prefer the token over the number.

| Element | Height | Notes |
|---------|--------|-------|
| **Node header pad** | 12 | `HEADER_HEIGHT` (`graph-model/constants`): top breathing pad above the ports; the title lives in a pill outside the body |
| **Editor node header** | 28 | `EDITOR_HEADER_HEIGHT`: in-body header bar on code-editor nodes (text, shader) |
| **Port row** | 24 | `PORT_ROW_HEIGHT` from constants |
| **Bar control** (NumberControl bar mode) | 24 | Single-row filled bar |
| **Stepped control** | 24 | Compact label + value |
| **Select / Toggle / Color control** | 26 | Standard interactive row |
| **Action button** (in node) | 32 | Taller for tap target |
| **Inline text input** (editing) | 26 | Appears on click/double-click |
| **Slider track** | 4 | Visual track, not hit area |
| **Slider hit area** | 18 | Invisible expanded target |
| **Slider handle** | 18 x 10 | Pill shape (width x height) |
| **Tab** | 32 | `sizing.tabHeight` |
| **Titlebar** | 56 | `TITLEBAR_HEIGHT` from `panels/TitleBar` (`sizing.titlebarHeight` token also exists at 56) |
| **Status bar** | 24 | `sizing.statusBarHeight` |
| **Toolbar button** | 44 | PaintToolbar tool buttons |
| **Toolbar slot** | 38 | Brush preset thumbnails |

**Control gap:** All node parameter controls use 8px (`spacing.sm`) bottom margin.

## Corner Radii

Use tokens from `useSizing()`. Do not hardcode.

| Token | Value | Use for |
|-------|-------|---------|
| `radiusSm` | 4 | Buttons, inputs, control bars, tags, badges, dropdown menus (`SelectMenu`) |
| `radiusMd` | 6 | Cards, panels |
| `radiusLg` | 8 | Nodes (`nodeBorderRadius`), dialogs, modals, popovers (`Popover`) |
| `radiusFull` | 9999 | Pills, circular buttons, slider handles |

**Exception:** `omniBorderRadius` (14) lives on `useOverlay()`, used for OmniMenu only.

**Rule:** If you're reaching for a number, use the nearest token. No 3, 5, 10, 12: those don't exist in the scale.

Corner radii clamp to `min(width, height) / 2` at draw time on both renderers, so `radiusFull` pills just work: no need for hand-computed `height / 2` radii. History: Metal clamps since #487; D2D's built-in clamp is per-axis (`radiusX → w/2`, `radiusY → h/2`), which rendered every `radiusFull` pill as an ELLIPSE on Windows until the explicit `ClampedCornerRadius` landed in `D2DRenderer` (2026-08-15). Cross-platform pin: `js/tests/rounded-rect-pill.test.tsx`.

## Icon Sizes

| Context | Size | Examples |
|---------|------|---------|
| Inline with body text | 14 | Chevrons, control bar icons, small indicators |
| Toolbar / action bar | 20 | Titlebar icons, paint toolbar, omni search |
| Standalone / default | 24 | `Icon` component default when no size prop |

**Rule:** Match the icon size to the font size in that context, or use one of these three standard sizes. Don't use 8, 10, 12, 18: those were ad-hoc and should converge to 14/20/24. **One sanctioned exception:** menus (`ContextMenu` rows) use 16px icons beside their 15px labels (approved 2026-07-24); don't use 16 elsewhere. Tokens: `useSizing()` `iconSizeSm` (14) / `iconSizeMd` (20) / `iconSizeLg` (24).

## Spacing

Use `useSpacing()` tokens. The scale:

| Token | Value | Semantic role |
|-------|-------|---------------|
| `xs` | 4 | Inline gaps (icon-to-label), badge padding, tight internal spacing |
| `sm` | 8 | Control gaps, compact padding, list item padding |
| `md` | 12 | Standard padding (panel content, card content, input padding) |
| `lg` | 16 | Large padding, section content inset |
| `xl` | 20 | Section gaps (between groups of controls) |
| `2xl` | 24 | Major gaps (panel sections) |
| `3xl` | 32 | Page-level section dividers |
| `4xl` | 40 | Page-level outer padding |

**Rules:**
- Always use a token. If 6px feels right, use `xs` (4) or `sm` (8): pick the closer one.
- Control bottom margin: `sm` (8) everywhere.
- Node parameter container padding: `sm` (8) top and bottom.
- Port section padding: `sm` (8) vertical.
- Gap between icon and label: `xs` (4).
- Panel content padding: `md` (12).

## Typography

Use `useTypography()` tokens.

| Token | Size | Use for |
|-------|------|---------|
| `fontSizeXs` | 11 | Captions, badges, timestamp labels |
| `fontSizeSm` | 12 | Tooltips, compact labels, secondary metadata |
| `fontSizeBase` | 13 | Secondary/supporting text, node control values, descriptions |
| `fontSizeMd` | 14 | Primary UI text: menu items, dialog body, control labels |
| `fontSizeLg` | 15 | Emphasized text, node parameter labels and values |
| `fontSizeXl` | 17 | Headings, section titles |
| `fontSize2xl` | 19 | Panel titles |
| `fontSize3xl` | 26 | Page titles, welcome screen |

**Full-screen overlays (Settings, About, etc.) shift up one step on the scale.** The base sizes are designed for compact panels, node controls, and toolbars: they look tiny in a full-screen context. For any full-screen overlay, use:

| Compact context | Full-screen overlay |
|-----------------|---------------------|
| `fontSizeBase` (13) for descriptions | `fontSizeLg` (15) for descriptions |
| `fontSizeMd` (14) for labels | `fontSizeLg` (15) for labels |
| `fontSizeXl` (17) for section titles | `fontSize2xl` (19) for section titles |
| ROW_HEIGHT 32 | ROW_HEIGHT 36 |

`useFullScreenTypography()` (`js/src/theme`) returns the shifted token set (`fontSizeBase`/`fontSizeMd` → 15, `fontSizeXl` → 19) so overlay code reads the same token names; `sizing.rowHeightFullScreen` is the 36px row.

**Weights:**
- Body text / values: `fontWeightNormal` (400)
- Labels / menu items: `fontWeightMedium` (500)
- Section headings: `fontWeightSemibold` (600)
- Page titles: `fontWeightBold` (700)

**Line heights:**
- Headings: `lineHeightTight` (1.2)
- Body text: `lineHeightNormal` (1.5)
- Long-form content: `lineHeightRelaxed` (1.75)

**Stacking text vertically: always set explicit spacing.** Magerie's default `textBoxTrim: "cap"` makes a `<Text>`'s measured layout box equal to cap-height only; descent and ascender extras render *outside* the box. That's intentional for icon+text rows (`alignItems: "center"` produces clean optical centering), but it means two `<Text>` elements stacked in a column with no gap will read as touching: the descenders of the upper row and the ascenders of the lower row both extend into the boundary band.

When stacking text (label + meta, title + description, primary + secondary):

```tsx
// Use gap on the parent column:
<View style={{ flexDirection: "column", gap: 8 }}>
    <Text style={{ fontSize: 16 }}>Filename.mage</Text>
    <Text style={{ fontSize: 11 }}>Today • ~/Documents</Text>
</View>

// Or marginTop on the secondary line:
<View>
    <Text style={{ fontSize: 16 }}>Filename.mage</Text>
    <Text style={{ fontSize: 11, marginTop: 8 }}>Today • ~/Documents</Text>
</View>
```

Rule of thumb for the gap: 4–6 for tight pairs (compact labels), **8 for label + meta** (the recents-submenu pattern), 12+ for title + description in cards / dialogs.

**Wrapping prose: always set `textBoxTrim: "none"`.** Any `<Text>` that holds content which *can* wrap to multiple lines (descriptions, body copy, MarkdownRenderer output, dialog messages, error text, user-provided strings of unknown length) must set `textBoxTrim: "none"`. The default cap-trim makes the measured layout box end at cap-height, so the LAST line's descenders ("p", "g", "j", "y") render *below* the box and collide with whatever sits underneath (divider, next row, button). Cap-trim is correct only for short single-line labels/values/captions paired with an icon, where the optical centering is the point.

Surface shells already bake this in: `SettingsRow` and `SettingsSection` set `textBoxTrim: "none"` on their `description` text, so consumers passing a long description don't have to think about it. For raw `<Text>` outside the shells, set it yourself.

### Text metrics cheat sheet

Actual measured SF Pro metrics, for reasoning about vertical space. Numbers are **Mac / CoreText**; **Windows / DirectWrite (Segoe UI) runs ~10-12% taller on natural line height** (with slightly shorter caps), plus the OS font-scale factor on large-text systems: treat these as the floor, not a cross-platform constant. (The old "1.5-2x" figure here was a DPI double-scaling bug, fixed in `48eb0379`; #561 W5.) Derive at runtime with `magerie.getFontMetrics({ fontSize })` rather than baking any number below into layout.

| fontSize | capHeight | ascent+descent | descent | capTrim box (1 line) | none box (1 line) |
|---------:|----------:|---------------:|--------:|---------------------:|------------------:|
| 11 | 7.89 | 11.00 | 2.53 | 8 | 14 |
| 12 | 8.61 | 12.00 | 2.76 | 9 | 15 |
| 13 | 9.32 | 13.00 | 2.99 | 10 | 16 |
| 15 | 10.76 | 15.00 | 3.45 | 11 | 19 |
| 17 | 12.19 | 17.00 | 3.91 | 13 | 21 |
| 19 | 13.63 | 19.00 | 4.37 | 14 | 23 |

- **capHeight** is the baseline-to-cap-line height. A default `textBoxTrim: "cap"` `<Text>` box reserves this only (the rendered box rounds up to the "capTrim box" column).
- **descent** is how far ink drops below the baseline. Because the baseline sits at the *bottom* of a cap-trim box, that descent paints *below* the box: a `gap: 8` under a descender label ("Copy", "Page") reads closer to ~5 visually once the "y"/"g" eats into the gap.
- **ascent+descent** is the natural single-line stride. The rendered `textBoxTrim: "none"` box (the "none box" column) is a little taller again because it also reserves the font's line leading.
- **Explicit `lineHeight`** sets the box to exactly that height with the cap mass centered inside it, in **both** trim modes (cap-trim + `lineHeight` used to top-anchor the glyphs; fixed in both engines after the 2026-07 ui-audit). A cap-trim `<Text>` inside a `justifyContent: "center"` container is the third equivalent route: all three agree within 1px. It is **not** CSS half-leading: the box is as tall as the capitals plus the same room above and below them, enough for the descenders. Pinned by `js/tests/ui-audit-ink.test.tsx`.

### Ink-verified spacing rules (framebuffer-measured)

Measured with `magerie.readPixel` in `js/tests/ui-audit-ink.test.tsx`; visual reference specimens in `./run.sh ui-audit-gallery`.

- **Icon beside wrapping prose:** `alignItems: "flex-start"` on the row, icon `marginTop = (lineHeight - iconSize) / 2` rounded: 3 for a 14px icon next to 13px prose at lineHeight 19.5. Deriving the offset from the trim-none box height instead of the explicit `lineHeight` sits the icon ~3px high.
- **Icon+label header rows read their gap-below TRUE, even with descenders.** A 14px icon makes the row taller than the text's cap box (~10 at 13-14px), and the centered text's internal bottom slack absorbs the descender. Only a *bare* cap-trim text header eats its gap (a layout 8 reads ~5-6 under a "y"). Uppercase `SectionLabel` avoids the question entirely: part of why it's the canonical group header.
- **Prose cards: half-leading eats into the top padding.** First-line ink sits `(lineHeight - fontSize)/2 + (ascent - capHeight)` below the padding line: ~4px extra at 13/19.5. A card that should *read* as a 12px top inset uses `paddingTop: 8` alongside `padding: 12` on the other sides.
- **Key and count pills: `Keycap`, never a hand-built pill.** A short label on a filled box (a shortcut key, a slot key, a count badge, a tooltip shortcut chip) renders through `Keycap` (`keycap/`, re-exported by `components/`): a fixed height per size (xs 16, sm 18, md 20, lg 24) with the cap-trimmed label centered, so the room above and below is equal by construction (within 1 px, measured for a `⌘` key and a digit in `js/tests/keycap-ink.test.tsx`). Do not pad a `⌘` label by eye: a glyph the primary font lacks (⌘ ⇧ ⌥, CJK, emoji) keeps the primary baseline since 2026-09-23; before that it sat 2 pt low on the Mac and pills were tuned around it for months.
- **Tight bordered chips around single-line `BodyText`: asymmetric padding, `paddingBottom = paddingTop + 2` (#485).** The trim-none box is cap-centered (`capH + 2*symPad`): ~2px of slack pools *above* the ascenders and the descender ends exactly at the box's last row. So a zero-padding bordered wrapper paints its border band over the descender, and even uniform padding reads top-heavy. `paddingTop: 2, paddingBottom: 4` measures 5 vs 4 visual: balanced, with border clearance. Enforced mechanically: `auditLayout` emits a `border-clearance` warning when the bottom clearance drops under 2px.
- **Inline highlight pills: `BodyText` (trim none) + `backgroundColor` + `backgroundRadius: 4` + `backgroundPaddingX: 4`, no vertical padding.** On natural trim-none text the Extent pill paints the **ascent-descent band** (the font's line box, not the symPad-inflated layout box): balanced around the letter body (~3.9px above the x-height vs ~3.0px below the baseline at fontSize 13), descender contained, and the pill never paints outside the element's layout box: safe in wrapped prose, list rows, and tight stacks. `backgroundPaddingY: 2` is for **standalone chips with room around them only**: it's paint-only inflation that escapes the layout box by 2px per side, so inline it collides with adjacent lines or dividers. Explicit-`lineHeight` pills keep the full line slot (row-rhythm highlighting). Under cap-trim the pill hugs the cap box and descenders poke out; use it for deliberate cap-hugging chips only, or `backgroundEdge: "cap-alphabetic"`. (#486 was a `Text.tsx` bug dropping the bg on array styles (every `BodyText`), now fixed and pinned.)

## Colors

Always use theme tokens. Key rules:

- **Get colors from recipe hooks** (`useButtonColors`, `useMenuColors`, `useSliderColors`, etc.) for component-level styling.
- **Use `useColors()`** for core palette (background, text, accent, status).
- **Never hardcode** hex colors in components. The only exception is constants that don't change with theme (e.g., `FILE_TYPE_COLORS`).
- **Text on dark backgrounds:** Use `colors.text` (white) or `colors.textSecondary`. Never use `textMuted` or `textTertiary` for readable body text: those are for decorative/disabled content only. Error messages and labels use `colors.errorText` (`error` is for fills, borders and icons), placeholder text on an Image node's empty area uses `colors.imageNodeText`, and ink over a colour picked at run time comes from `inkOn(ground, colors.text, colors.textInverse)`.

## Dividers & Separators

For 1px visual dividers between sections, use `colors.border` as the `backgroundColor` of a 1px `View`. Never use `borderSubtle` for visible dividers: on Carbon it's darker than the background and invisible.

| Token | Carbon Value | Use for |
|-------|-------------|---------|
| `border` | `#3c3c3c` | Section dividers, panel borders, visible separators |
| `borderSubtle` | `#2d2d2d` | **NOT for dividers**: only for very faint structural hints (e.g. nested card edges) |
| `borderFocused` | `#c08820` | Focus rings, active input borders |

## Shadows

| Token | Use for |
|-------|---------|
| `shadows.sm` | Subtle elevation: cards, list items on hover |
| `shadows.md` | Dropdowns, popovers, context menus |
| `shadows.lg` | Modals, dialogs, OmniMenu |

## Effects

| Token | Value | Use for |
|-------|-------|---------|
| `transitionFast` | 100ms | Hover color changes, icon swaps |
| `transitionNormal` | 150ms | Panel reveals, state transitions |
| `transitionSlow` | 200ms | Modal fade-in, large surface changes |
| `opacityDisabled` | 0.5 | Disabled controls |
| `opacityMuted` | 0.7 | Secondary/inactive elements |
| `opacitySubtle` | 0.4 | Decorative overlays, watermarks |

**Reminder:** Never use `transition: "all"` on elements affected by zoom/pan. Only transition colors and opacity.
