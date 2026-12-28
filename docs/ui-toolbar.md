# Toolbar UI

The Toolbar surface (horizontal compact toolbars and vertical rails) composes from the shells in [`js/src/components/toolbar/`](../js/src/components/toolbar/README.md). Floating frosted-glass toolbars and the full window-chrome titlebar stay bespoke: the migration table at the bottom explains why for each existing case.

## Decision tree: which shell?

| You want to ... | Use |
|------------------|-----|
| A row of icon buttons across the top of a panel | `Toolbar direction="row"` + `ToolbarButton size="sm"` (activeStyle "fill") |
| A vertical mode-picker rail down the left/right edge | `Toolbar direction="column"` + `ToolbarButton size="md" activeStyle="rail"` |
| A row of larger primary action buttons | `Toolbar direction="row" extent={60}` + `ToolbarButton size="lg"` |
| A visual gap between groups of buttons | `ToolbarSeparator orientation="vertical"` (inside a row) or `"horizontal"` (inside a column) |
| A floating pill toolbar with frosted glass (e.g. transport controls) | Bespoke - the shell's container chrome won't match |
| Window chrome (traffic lights + menus + draggable region) | Bespoke - that's `TitleBar`, not a Toolbar |

## What the shells bake in (so you don't pick)

| Decision | Value | Token |
|----------|-------|-------|
| Default row height | 32 | `TOOLBAR_ROW_HEIGHT` |
| Default column width | 48 | `TOOLBAR_COLUMN_WIDTH` |
| Default gap between buttons | 4 | `TOOLBAR_DEFAULT_GAP` |
| Default row horizontal padding | 8 | `TOOLBAR_ROW_PADDING_X` |
| Default column vertical padding | 8 | `TOOLBAR_COLUMN_PADDING_Y` |
| Row background | `colors.backgroundSecondary` | theme |
| Column background | `colors.background` | theme |
| Trailing divider | 1px `colors.border` | (opt-in via `divider` prop) |
| Button `sm`: width / icon / radius | 24 / 14 / 4 | `TOOLBAR_BUTTON_SIZES.sm` |
| Button `md`: width / icon / radius | 36 / 20 / 6 | `TOOLBAR_BUTTON_SIZES.md` |
| Button `lg`: width / icon / radius | 44 / 20 / 10 | `TOOLBAR_BUTTON_SIZES.lg` |
| Fill-active hover bg | `accentFill + "cc"` (80%) | computed (fill carries the icon, so `accentFill` not `accent`; see [ui-guidelines.md#accent-identity-vs-fill](ui-guidelines.md#accent-identity-vs-fill)) |
| Fill-active idle bg | `accentFill + "66"` (40%) | computed |
| Fill-pressed bg | `accentFill` (solid) | theme |
| Inactive hover bg (both styles) | `colors.backgroundTertiary` | theme |
| Rail-pressed bg | `colors.surfacePressed` | theme |
| Rail-active indicator | 2px `accent` (identity) on the leading edge, inset 6px top/bottom | `RAIL_THICKNESS` (module-private in `ToolbarButton`) |
| Icon color | active `colors.text`, idle `colors.textMuted` | theme (override via `iconColor`) |

## Recipe

See [`js/src/examples/recipes/toolbar-gallery.tsx`](../js/src/examples/recipes/toolbar-gallery.tsx). Run with `./run.sh toolbar-gallery`. Fork as the starting point for a new toolbar. The paired test [`js/tests/recipe-toolbar-gallery.test.tsx`](../js/tests/recipe-toolbar-gallery.test.tsx) asserts every button matches its size spec and `auditLayout` stays clean.

## Migration status of existing toolbars

| Toolbar | File | Status | Notes |
|---------|------|--------|-------|
| `AddonRow` actions | `settings/AddonRow.tsx` | Migrated (buttons) | Per-row action cluster uses `ToolbarButton` directly; no `Toolbar` container since the buttons sit inside a list row, not a bar |
| `ActionBar` | `action-bar/ActionBar.tsx` | Bespoke | Bottom-center slot bar, docked flush on the bottom edge, in the top pills' material (`GlassPill material="top"`, the `overlay.titlebarGlass*` tokens the TitleBar pills read). Chips are recall-key + slot-content previews with drop-target states, not icon buttons |
| `PaintToolbar` | `panels/PaintToolbar.tsx` | Bespoke | Frosted-glass container with backdrop blur, brush slot picker, vertical sliders, eyedropper. Container is now the shared `GlassPill`; the slot UI + sliders still don't fit a general shell. The global color swatch + Color Drop moved to the TitleBar tools pill (#356) |
| `LassoToolbar` | `lasso/LassoToolbar.tsx` | Bespoke | Floating frosted-glass pill anchored top-left under the titlebar; mode + transform toggle. Container is the shared `GlassPill`; buttons stay bespoke (glass-tuned tints, `lg` size, and a disabled/dimmed Transform toggle the shell button can't express) |
| `PenLaserToolbar` | `panels/PenLaserToolbar.tsx` | Bespoke | Floating frosted-glass pill (shared `GlassPill` container), same chrome as Paint/Lasso. Contents are color swatches + size-dot previews - zero icon buttons, so nothing maps to `ToolbarButton` |
| `TextFormatToolbar` | `node-graph/frame/TextFormatToolbar.tsx` | Bespoke | Floating frosted-glass format card over the selected text object. Own values (`omniBackground` 0.97 + radius 10), NOT `GlassPill`. Buttons are 26px (off the sm/md/lg presets), rendering text glyphs (B/I/-/+) + a custom align icon + a color chip |
| `VectorStyleToolbar` | `node-graph/frame/VectorStyleToolbar.tsx` | Bespoke | Floating style card over the selected vector path; shares TextFormatToolbar's chrome and 26px chip size for the same reasons. Chips are paint swatches (solid square = fill, ring = stroke), not icons, and each toggles a popover that carries the depth. Replaced the right-rail Inspector panel (#351) |
| `TitleBar` | `panels/TitleBar.tsx` | Bespoke | App window chrome (traffic-light buttons, draggable region, meta pills, picker menus). Tools pill hosts the always-visible global color swatch (`TitleBarColorControl`, #356). The meta pill's Playback button absorbs the old PlaybackToolbar: it expands inline (Stop + time) while playing instead of dropping a floating pill. Full height of `TITLEBAR_HEIGHT` (56) with 34x56 buttons. Not a "toolbar" in the panel sense |

The three vertical frosted pills (PaintToolbar, LassoToolbar, PenLaserToolbar) share their container via the `GlassPill` component (`components/GlassPill.tsx`), which bakes the translucent fill, backdrop blur, pill radius, hairline border, shadow, and pointer-down stop from the `overlay.toolbarGlass*` tokens. `GlassPill` is the general floating-chrome container, not a toolbar shell: `ActionBar`, `NotificationCard` and `ImageNode` use it too. Only button-level unification stays an open question: it would need a glass `ToolbarButton` variant (glass-tuned hover/active tints + `omniItemText` icon color), a `disabled` state, and non-icon / off-preset support - a meaningful shell API expansion the bespoke buttons don't currently justify.

## Wrapping prose

The Toolbar shells don't carry any prose text (buttons are icon-only). If a future variant adds a label or tooltip with user-provided text, the project rule applies: set `textBoxTrim: "none"` on any text that can wrap. See [`docs/ui-guidelines.md#typography`](ui-guidelines.md#typography).

## Top mistakes to avoid

1. **Building a toolbar button from raw `Pressable` + `Icon`.** Use `ToolbarButton` so size/radius/hover stay consistent.
2. **Hardcoding 24, 36, or 44 for button dimensions.** Read from `TOOLBAR_BUTTON_SIZES` if you need the value (e.g. aligning something to a button center).
3. **Picking an arbitrary size between the sm/md/lg presets.** If 24 is too small and 36 too big for your case, that's a sign your toolbar is bespoke (PaintToolbar / LassoToolbar territory) - don't force a shell button to a non-preset size.
4. **Using `activeStyle="rail"` in a horizontal toolbar.** The rail renders on the leading edge (left); it reads as a left border on row toolbars, which is wrong. Use `fill` for row toolbars and `rail` only for column toolbars.
5. **Mounting a `ToolbarSeparator` with the wrong `orientation` for the toolbar direction.** Vertical separators inside a row, horizontal separators inside a column. The orientation is the separator's own axis, not the toolbar's.

## TestID contract

- `Toolbar` emits the `testID` you pass on the outer wrapper (the wrapper changes shape depending on `divider`, but the testID is on the outermost element either way).
- `ToolbarButton` emits the `testID` you pass.
- `ToolbarSeparator` does not emit a testID (it's a layout pixel, not an interactive target).

## Related

- [`js/src/components/toolbar/README.md`](../js/src/components/toolbar/README.md) - source-side README
- [`docs/ui-guidelines.md`](ui-guidelines.md) - cross-cutting tokens
- [`docs/ui-settings.md`](ui-settings.md) and [`docs/ui-nodes.md`](ui-nodes.md) - other surface contracts
