# Node Surface

Composition shells for UI rendered inside a node body (parameter rows, group sections, labels). New node parameter controls should compose from these primitives instead of reassembling row layout from raw `View` + `Pressable`.

## Why a surface shell

The existing controls in `js/src/node-graph/controls/` each independently set their own height, `marginBottom`, `paddingHorizontal`, and label color. The values drifted: 24 vs 26 vs 30 vs 50 pixel row heights, label color split between `colors.textMuted` and raw `"#999"`, and the group header in `NodeParameters.tsx` hardcoded both the color and font weight. These shells centralize those decisions.

## The shells

| Shell | What it owns | When to use |
|-------|--------------|-------------|
| `NodeParamRow` | 26px row, 8px bottom margin, 6px horizontal padding, flex row with optional left label, optional whole-row press | Every label + control row inside a node body |
| `NodeControlLabel` | `colors.textSecondary` (textMuted fails AA on node grounds, #556) + `typo.fontSizeLg`, optional fixed width for cross-row alignment | Inside `NodeParamRow` (auto-injected when `label` prop is set), or standalone when a control wants to render its own label |
| `NodeSection` | Uppercase group header (a `SectionLabel`: `fontSizeXs`, semibold, letter-spaced) + children below | Grouping related parameter rows by category (e.g. "TIP", "DYNAMICS", "TEXTURE" in a brush node) |
| `NodeSectionHeader` | Collapsible section header: full-width chevron row with emboss bevel, hover tint, pointer-capture-safe toggle (fires on pointer-down), optional modified dot, Alt-click accordion signal | Folding a group of parameter rows (BrushNode sections; NodeParameters collapsible `parameterGroups`). Exports `nodeSectionHeaderHeight(capHeight)` so `calculateNodeMinSize` predicts collapsed spawn heights |
| `NodeSliderRow` | Procreate-style 2-row slider (label + value above, track + handle below), drag, inline value edit, its keys from `fieldKeys` | Bounded numeric values (replaces inline NumberControl-slider; powers `BrushSlider`) |
| `sliderLive` | `NodeSliderRow`'s drag value (`createSliderLive`) and the two pieces that show it, `SliderValueText` and `SliderTrackFill` (the fill, and the handle `<track>-handle`, placed from one fraction; the fill has no testID, since at the minimum it is 0 wide and `auditLayout` would read a collapse). During a drag the value is live (`js/src/live/`): each piece writes its native elements (`setText`; `setWidthPercent`; `setPositionPercent` and `setMargin`) and React renders nothing until the drag ends (#1321: the whole row per move was about 12 host updates, then 4, now 0). Every end leaves live: release, lost capture, unmount. Pinned by `tests/slider-row-live.test.tsx` | Internal to `NodeSliderRow`; a slider-shaped control with its own drag reuses it |
| `NodeColorEditor` | Swatch + hex value/input + ColorPickerPanel popover orchestration (mount, backdrop, close, unmount cleanup, parsing). Below full alpha the swatch draws the colour over a checkerboard and the value shows `#rrggbb` (the swatch carries the alpha); alpha 0 reads **None**. Editing starts from the full stored value | Color inputs (used by `ColorControl` and `GradientStopsEditor`'s selected-stop editor) |
| `NodeListRow` | 50px row with node-style chrome (bg + border + top inner glow), drag-handle / leading / label / trailing slots, single-click select, right-click context menu, selected + drop-target visual variants | Rows in a reorderable, multi-toggle list (Layers panel, brush picker, frame thumbnails, marker list, etc.) |
| `NodeListRowToggle` | 22x22 icon-or-letter button with active fill (accent + white glyph) / inactive hover-tint (optionally dimmed) | The trailing action cluster of a `NodeListRow` (visibility, lock, alpha-lock, clipping mask, filter, etc.) |
| `NodeListRowLabel` | Text label with optional inline rename on double-click (`editSession` + `skipNextBlurRef` + an `EditBackdrop` + ESC cancel). While editing it is a normal field: a click sets the caret, a drag selects; only Enter, Escape or a click outside end it, and Enter or Escape gives the keys back to what had them. `editTrigger` opens it for a row that takes its own presses; `display` draws the name while not editing (a folder header's SectionLabel) | The label area of a `NodeListRow`; a Frame's Contents rows |
| `fieldKeys` | A number field's keys (`useFieldKeys`): Tab and Shift+Tab commit and open the next or last field in reading order; Enter commits and Escape drops the typing, and either way the field keeps the keys in a hidden input with a focus mark (held); Escape again gives them back to what had them. `FieldTabGroup` scopes Tab order (a `NodePanel`, a node's parameters) | `NodeSliderRow`, `NumberControl`'s bar. Pinned by `tests/field-tab-keys.test.tsx` |
| `EditBackdrop` | The click-outside backdrop of an inline edit, in the app overlay slot, cut around the field so clicks and drags on the field reach it | Every inline editor that commits on a click outside: NodeListRowLabel, NodeSliderRow, NodeColorEditor's hex, NumberControl, BrushRangeSlider. Never a full-window backdrop over a field |

See `js/src/examples/recipes/node-anatomy.tsx` and `js/src/examples/recipes/node-list.tsx` for complete compositions. See `docs/ui-nodes.md` for the migration table listing which existing controls have moved over.

## Don'ts

- Don't hardcode 26px row height in a consumer. Import `NODE_PARAM_ROW_HEIGHT` if you need the value.
- Don't render a parameter label as a raw `<Text>` with hand-tuned color/size. Use `NodeControlLabel` or pass `label` to `NodeParamRow`.
- Don't render a group header as a raw `<Text>` with `textTransform: "uppercase"`. Use `NodeSection`.
- Don't hand-roll a collapsible section header (chevron + divider + Pressable). Use `NodeSectionHeader` - it already handles the pointer-capture-on-body problem (toggle on pointer-down) and keeps the header height in sync with `calculateNodeMinSize` via `nodeSectionHeaderHeight`.
- Don't hardcode 50px row height or 22px toggle size in a list-row consumer. Import `NODE_LIST_ROW_HEIGHT` / `NODE_LIST_ROW_TOGGLE_SIZE`.
- Don't build the trailing toggle from a raw `Pressable` + `Icon`. Use `NodeListRowToggle` so the active fill, hover tint, and dim-when-inactive convention stay consistent.
- Don't hand-roll the inline rename TextInput. `NodeListRowLabel` with `onRename` already wires backdrop dismiss, skip-next-blur, editSession remount, and ESC cancel.
- Don't give an inline edit a full-window click-outside backdrop. The app overlay draws above the field, so a click on the field would commit and close the edit, and a drag could never select. Use `EditBackdrop` with the field's testID.
