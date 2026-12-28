# Toolbar Surface

Shells for the standard horizontal toolbars and vertical rails in Magerie. Floating frosted-glass toolbars (PaintToolbar / LassoToolbar pattern) and the full window chrome (TitleBar) stay bespoke.

## Why a surface shell

Before the shells, the toolbars (PaintToolbar and TitleBar in `js/src/panels/`, LassoToolbar in `js/src/lasso/`) each picked their own button size (24, 30, 34, 36, 44), border radius (4, 6, 10), icon size (10, 12, 14, 20), hover style (solid accent / tinted accent / textColor swap), and active-state signal (fill / alpha / left border). Some of that divergence is justified by the toolbar's mission; some is just drift. The shells consolidate the parts that should be consistent and leave the rest as documented exceptions. GraphToolbar and ActivityBar now compose from them.

## The shells

| Shell | What it owns | When to use |
|-------|--------------|-------------|
| `Toolbar` | Row or column container, background, gap, padding, optional trailing divider (`TOOLBAR_ROW_HEIGHT` 32, `TOOLBAR_COLUMN_WIDTH` 48, plus gap/padding constants) | New horizontal toolbars and vertical rails |
| `ToolbarButton` | Icon-only button with `sm`/`md`/`lg` size presets, `fill` or `rail` active style, hover/pressed colors | Buttons inside a `Toolbar` |
| `ToolbarSeparator` | 1px inset divider between button groups | Visual grouping inside a `Toolbar` |

See `js/src/examples/recipes/toolbar-gallery.tsx` for a complete composition. See `docs/ui-toolbar.md` for the decision tree, size scale, and the migration table for the five existing toolbars.

## Don'ts

- Don't reach for a raw `Pressable` + `Icon` to build a toolbar button. Use `ToolbarButton` so the size/radius/hover convention stays consistent.
- Don't hardcode 24/36/44 in a consumer. Read from `TOOLBAR_BUTTON_SIZES` if you need a value.
- Don't try to force `PaintToolbar`/`LassoToolbar`/`TitleBar` onto these shells. They legitimately need bespoke containers (frosted glass, floating pill, native window chrome). See the migration table in the doc for why.
