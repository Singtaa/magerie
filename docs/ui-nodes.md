# Node UI

The Node surface (UI rendered inside a node body: parameter rows, group headers, labels) composes from the shells in [`js/src/components/nodes/`](../js/src/components/nodes/README.md). New node parameter UI should compose from those shells. The existing parameter controls in [`js/src/node-graph/controls/`](../js/src/node-graph/controls/) are migrating onto the shells incrementally; the migration table below shows the current state.

**Out of scope:** popover **bars** (the blend-mode dropdown + opacity slider + add/delete cluster at the top of `LayersPopover`; the transport buttons + scrubber row in `HistoryPopover`) are toolbar/cluster patterns, not row patterns: no `NodeListRow*` shell fits. The row content inside those popovers (`LayerRow`, history-action rows) is in scope and already composes from shells. If a popover-bar pattern accumulates enough callsites to warrant abstraction, file an issue rather than wedging it into the row shells.

## Decision tree: which shell?

| You want to ... | Use |
|------------------|-----|
| Wrap a single parameter row (label + control) | `NodeParamRow` |
| Render a parameter label (inside `NodeParamRow` or standalone) | `NodeControlLabel` (auto-injected when `NodeParamRow` gets a `label` prop) |
| Group a stack of related rows under an uppercase title | `NodeSection` |
| Fold a group of rows behind a clickable chevron header | `NodeSectionHeader` (schema-driven nodes get this via `parameterGroups` on the node definition) |
| Make a toggle row clickable anywhere on the row | `NodeParamRow` with `onPress` |
| Align labels across multiple rows to a fixed column width | `NodeControlLabel` with `width={...}` |
| Render a numeric slider (Procreate-style 2-row, click-to-edit value) | `NodeSliderRow` |
| Render a color picker (swatch + hex + popover) inside any row chrome; a transparent or translucent value shows over a checkerboard, alpha 0 reads None | `NodeColorEditor` |
| Render a row in a reorderable, multi-toggle list (layers panel, brush picker, frame thumbnails, marker list, ...) | `NodeListRow` |
| Add a 22x22 icon-or-letter toggle to a `NodeListRow`'s trailing cluster | `NodeListRowToggle` |
| Add an editable text label (double-click to rename) inside a `NodeListRow` | `NodeListRowLabel` |

## What the shells bake in (so you don't pick)

| Decision | Value | Token |
|----------|-------|-------|
| Parameter row height | 26 | `NODE_PARAM_ROW_HEIGHT` |
| Parameter row bottom margin | 8 | `NODE_PARAM_ROW_MARGIN_BOTTOM` |
| Parameter row horizontal padding | 6 | `NODE_PARAM_ROW_PADDING_X` |
| Label color | `colors.textSecondary` (`NodeControlLabel`; also the `SectionLabel` default) | theme |
| Label font size | 15 | `typo.fontSizeLg` |
| Section header (`NodeSection`) font size | 11 | `typo.fontSizeXs` (via the shared `SectionLabel` primitive) |
| Section header (`NodeSection`) transform | uppercase, semibold, letterSpacing 0.5 | `SectionLabel` |
| Collapsible header (`NodeSectionHeader`) font size / vertical padding | 13 / 8 | `NODE_SECTION_HEADER_FONT_SIZE` / `NODE_SECTION_HEADER_PADDING_V` (`nodeSectionHeaderHeight(capHeight)` feeds `calculateNodeMinSize`) |
| Section header marginTop / marginBottom | 10 / 6 | `NODE_SECTION_HEADER_MARGIN_TOP` / `NODE_SECTION_HEADER_MARGIN_BOTTOM` |
| Slider track height | 4 | `SLIDER_TRACK_HEIGHT` |
| Slider handle | 18 x 10 | `SLIDER_HANDLE_WIDTH` / `SLIDER_HANDLE_HEIGHT` |
| Slider hit area height | 18 | `SLIDER_HIT_HEIGHT` |
| Slider endpoint-words row (optional `endpointLabels` prop: "Hard" ... "Soft" under the track ends) | 12 | `SLIDER_ENDPOINT_ROW_HEIGHT` |
| Slider indicator dot (optional `indicatorDot` prop: value overridden elsewhere; testID `-indicator`) | 5px accent, after the label | (constant in `NodeSliderRow`) |
| Section header lead icon (optional `icon` prop, icon-registry name; testID `-lead-icon`) | 14 | `NODE_SECTION_HEADER_ICON_SIZE` |
| Section header summary (optional `summary` prop: collapsed-only value fragment, e.g. "off", "spacing 5% · jitter"; testID `-summary`) | `fontSizeXs` `textMuted` | (constant in `NodeSectionHeader`) |
| Section header toggle modifiers | plain = consumer's default, Alt = accordion/solo, Shift = additive | `onToggle(accordion, additive)` |
| List row height | 50 | `NODE_LIST_ROW_HEIGHT` |
| List row horizontal padding | 8 | `NODE_LIST_ROW_PADDING_X` |
| List row gap (between drag handle / leading / label / trailing) | 8 | `NODE_LIST_ROW_GAP` |
| List row drag handle | 16 x 24 (grip 12px) | `NODE_LIST_ROW_DRAG_HANDLE_WIDTH` / `NODE_LIST_ROW_DRAG_HANDLE_HEIGHT` |
| List row toggle | 22 x 22 (icon 14px, radius 4) | `NODE_LIST_ROW_TOGGLE_SIZE` / `NODE_LIST_ROW_TOGGLE_RADIUS` |
| List row chrome | `nodeBackground` + 1px `nodeBorder` + top inner glow | theme |
| List row selected border | `nodeSelected` | theme |
| List row drop-target border + outer glow | `accent` + `0 0 8px accent` boxShadow | theme |
| List row toggle active fill | `accent` | theme |
| List row inline-rename double-click window | 400 ms | constant in `NodeListRowLabel` |

Unlike Settings, Node UI sits inside a compact panel context, so typography stays on the **base** scale (not `useFullScreenTypography`). The shells call `useTypography()` and `useColors()` internally; consumers don't need to.

## Recipes

- **Parameter UI**: [`js/src/examples/recipes/node-anatomy.tsx`](../js/src/examples/recipes/node-anatomy.tsx). Run with `./run.sh node-anatomy`. Fork as the starting point for a new node's parameter UI. Paired test: [`js/tests/recipe-node-anatomy.test.tsx`](../js/tests/recipe-node-anatomy.test.tsx) asserts every row hits `NODE_PARAM_ROW_HEIGHT` and `auditLayout` stays clean.
- **List rows**: [`js/src/examples/recipes/node-list.tsx`](../js/src/examples/recipes/node-list.tsx). Run with `./run.sh node-list`. Shows three variants: layer-style (drag + leading toggle + thumb + rename + 4 trailing toggles), simple (name + single toggle), and read-only. Paired test: [`js/tests/recipe-node-list.test.tsx`](../js/tests/recipe-node-list.test.tsx) covers row height, toggle size, inline-rename (Enter / Escape / click-outside), `auditLayout` clean.

## Migration status of existing controls

The shells were introduced incrementally so the existing controls in `js/src/node-graph/controls/` migrate one at a time. **New code should compose from the shells regardless.** Existing controls used by the parameter schema system (via `NodeParameters.tsx`) keep working unchanged until they're migrated.

| Control | File | Status | Notes |
|---------|------|--------|-------|
| `ToggleControl` | `ToggleControl.tsx` | Migrated | Uses `NodeParamRow` with `onPress` + auto label |
| `NumberControl` (slider mode) | `NumberControl.tsx` | Migrated | Slider mode delegates to `NodeSliderRow`. Bar mode (Blender-style relative drag) kept local since the visual is fundamentally different |
| `BrushSlider` | `BrushSlider.tsx` | Migrated (transitive) | Wraps `NumberControl`, so picks up `NodeSliderRow` automatically |
| `ColorControl` | `ColorControl.tsx` | Migrated | Outer row chrome stays local; `NodeColorEditor` shell owns the swatch + hex + picker popover |
| `BrushRangeSlider` | `BrushRangeSlider.tsx` | Deferred | Two-handle drag and min<max enforcement diverge enough from single-value `NodeSliderRow` to deserve its own `NodeRangeSliderRow` shell next pass |
| `BrushMacroSlider` | `BrushMacroSlider.tsx` | Composed (born on shell) | Simple-mode physical macro: `NodeSliderRow` directly (always 0-1 absolute, percent display) + the shell's `endpointLabels` row |
| `SelectControl` | `SelectControl.tsx` | Deferred (no shell planned) | "Label-less, full-width dropdown button" shape doesn't share enough with other controls to warrant a shell. Inline cleanup of hardcoded radii is a separate sweep |
| `ButtonControl` | `ButtonControl.tsx` | Deferred (no shell planned) | "Full-width action button with status pulse" shape is unique; inline cleanup only |
| `SteppedControl` | `SteppedControl.tsx` | Deferred (no shell planned) | Deliberately compact (24px) inline control used side-by-side with siblings inside one `NodeParameters` row; not a row candidate |
| `TextControl` | `TextControl.tsx` | Deferred | ~470 lines covering multiline / clearable / copyOnClick / readonly variants; each variant would need a tailored shell |
| `ImageControl` | `ImageControl.tsx` | N/A | Fills its container; no row pattern |
| Canvas-style editors: `HistogramStrip`, `HueBandStrip`, `ToneCurveEditor`, `CurvePointsEditor`, `CropRectEditor`, `BrushCurveEditor`, `AudioAuditionStrip`, `TransformGizmoOverlay`, `NodePreview` | same folder | N/A | Direct-manipulation surfaces (Path drawing, drag handles, overlays); no row pattern. `HistogramStrip` mirrors `NodeSliderRow`'s drag/dragValue contract without importing the shell |
| `GradientStopsEditor` | `GradientStopsEditor.tsx` | Migrated (selected-stop) | Selected-stop swatch + hex + picker uses `NodeColorEditor` via the imperative `openPicker` handle (so the double-click marker shortcut still works). Bar / segment / drag chrome stays bespoke (specific to gradient stop layout) |
| `LayerRow` | `js/src/node-graph/LayerRow.tsx` | Migrated | Composes from `NodeListRow` + `NodeListRowToggle` + `NodeListRowLabel`. Bonuses inherited from the shells: hover tint on toggles is now visible (`colors.surface` was identical to the row bg before), and inline rename gets ESC + click-outside backdrop + fresh editSession remount. The 36×36 thumbnail render and the icon-swap visibility toggle stay bespoke inside the `leading` slot. Closes Phase 2 of #227 |

## Wrapping prose

The current Node shells (`NodeParamRow`, `NodeControlLabel`, `NodeSection`, `NodeSliderRow`, `NodeColorEditor`) don't expose a `description` prop - node parameters are tight on space and labels stay short. If a future shell here adds a description-style prop, the project rule applies: set `textBoxTrim: "none"` on the text so wrapped prose doesn't collide with sibling rows or dividers. See [`docs/ui-guidelines.md#typography`](ui-guidelines.md#typography).

## Top mistakes to avoid

1. **Building a parameter row from raw `View` + `Pressable`.** Use `NodeParamRow`. If the shape doesn't fit (e.g. you need a full-width row with no label), file an issue or add a shell variant; don't sidestep.
2. **Rendering a label as a raw `<Text>` with hand-tuned color/font.** The color drifts between `colors.textMuted` and the literal `"#999"`; the font size drifts between `fontSizeLg` (15) and `fontSizeMd` (14). Use `NodeControlLabel`, or pass `label` to `NodeParamRow` so it auto-injects one.
3. **Hardcoding 26px row height.** Read `NODE_PARAM_ROW_HEIGHT` from the shells if you need to size something to match (e.g. a port marker aligning to a row center).
4. **Using `useFullScreenTypography()` for node labels.** That's the Settings scale (15px labels, 36px rows). Node labels use the base scale; the shells already pull from `useTypography()`.
5. **Setting `marginBottom` on a child of `NodeParamRow`.** The row already provides 8px below itself. Stacking another margin doubles it.
6. **Building the trailing toggle of a `NodeListRow` from a raw `Pressable` + `Icon`.** Use `NodeListRowToggle` so size (22), radius (4), accent-fill-when-active, hover-tint-when-inactive, and `dimWhenInactive` opacity stay consistent across consumers.
7. **Hand-rolling the inline rename inside a list row.** `NodeListRowLabel` with `onRename` already wires the backdrop dismiss, skip-next-blur, editSession remount, and ESC cancel pattern. Re-implementing it from scratch loses the click-outside-to-commit affordance and the 1-frame flash protection.
8. **Hardcoding 50px row height or 22px toggle size in a list-row consumer.** Use `NODE_LIST_ROW_HEIGHT` / `NODE_LIST_ROW_TOGGLE_SIZE`.

## TestID contract

- `NodeParamRow` emits the `testID` you pass. The label and children render inside but don't get their own testIDs unless you provide them.
- `NodeSection` emits the `testID` you pass for the title text element. If you omit `testID`, it derives one as `node-section-<title-slug>`.
- `NodeListRow` emits the `testID` you pass on the outer `Pressable` (the row hit target).
- `NodeListRowToggle` emits the `testID` you pass on its `Pressable` (the toggle hit target). `glyphColor` recolours the glyph (LayerRow's warning "f" for a filter missing from its level, #1062).
- `NodeListRowLabel` emits the `testID` you pass on the read-only `<Text>`. When the label is in inline-rename mode, the `<TextInput>` emits `editTestID` (defaults to `${testID}-input`).
- The click-outside backdrop that `NodeListRowLabel` mounts via the app overlay emits `node-list-label-edit-backdrop`: useful for tests that want to assert click-outside commits the rename. It is an `EditBackdrop`, cut around the field, so the testID sits on the piece above the field; `${testID}-origin` is its zero-size probe.

## Related

- [`js/src/components/nodes/README.md`](../js/src/components/nodes/README.md) - source-side README, lists each shell file.
- [`js/src/node-graph/controls/README.md`](../js/src/node-graph/controls/README.md) - the existing parameter controls used by the schema system.
- [`docs/ui-guidelines.md`](ui-guidelines.md) - cross-cutting token reference for the whole app.
- [`docs/adding-a-node.md`](adding-a-node.md) - the full node-creation walkthrough.
