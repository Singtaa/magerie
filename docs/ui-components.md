# UI Component Catalog

Every reusable component, what it's for, and its load-bearing props. This is the "what exists" reference; sizing/spacing/color rules live in [ui-guidelines.md](ui-guidelines.md), and complete surface recipes live in the surface guides ([ui-settings.md](ui-settings.md), [ui-nodes.md](ui-nodes.md), [ui-toolbar.md](ui-toolbar.md)).

**Import rule:** everything in `js/src/components/` imports from the module entry point:

```tsx
import { View, Text, Button, ConfirmDialog } from "../components"
```

Node parameter controls import from `../node-graph`; `Tooltip` lives in `../tooltip` (re-exported by `magerie-react`). No deep imports.

**Keep this file in sync with `js/src/components/index.ts`.** If you add/remove an export there, update the matching table here.

## Which component? (surface routing)

Decide the surface first, then pick from that row. If your case has no row, check "Known gaps" at the bottom BEFORE hand-rolling.

| You are building... | Use | Notes |
|---|---|---|
| Confirmation / small modal, 2-3 buttons | `ConfirmDialog` | Supports a third button (`secondaryConfirmLabel`) and `destructive` styling |
| Modal with form controls (format pickers, inputs) | Follow `ExportModal` as the pattern | No generic form-modal shell yet (#421) |
| Full-screen page (settings-like, with nav sidebar) | `SettingsModal` + settings shells | [ui-settings.md](ui-settings.md) |
| Full-screen page (custom content) | Follow `AboutDialog`/`SettingsModal` pattern | Dimmed `overlay.backdropColor` + centered card + `useOverlayFocus` + Escape. (A generic `FullScreenOverlay` shell existed but was removed in #421 - zero adoption) |
| Right-click menu | `useContextMenu()` from `ContextMenuProvider` | `MenuItem[]` or command-registry items |
| Hover help | `<Tooltip>` wrapper | Registry key (`id`) or inline `title`/`description` |
| Anchored popover (rename, layers, key entry) | `Popover` | Canonical card + focus + Escape; parent- or self-positioned |
| Toolbar / icon rail (panel-attached) | `Toolbar` + `ToolbarButton` | [ui-toolbar.md](ui-toolbar.md) |
| Floating frosted-glass toolbar pill | `GlassPill` container + bespoke contents | The four floating toolbars are bespoke by design; see the migration table in [ui-toolbar.md](ui-toolbar.md) |
| Settings section/row/toggle/slider/text field | Settings shells | [ui-settings.md](ui-settings.md) |
| In-node parameter UI | Node shells + `node-graph/controls/` | [ui-nodes.md](ui-nodes.md) |
| An editor's properties column (a card of labelled fields with key marks) | `PropertyCard` + `PropertyRow` and its value boxes | `components/property-panel/README.md`; the Scene editor's. Not yet the 3D editor's panels or the node inspector |
| Dropdown/select | `Select` (screen-space) / `SelectControl` (inside nodes) | Both render options via `SelectMenu`; see `components/select/README.md` |
| Boolean pill switch | `Switch` (bare pill) / `SettingsToggle` / `ToggleControl` (labeled rows) | Rows wrap the shared `Switch` |
| 1px separator | `Divider` | Bakes the visible `colors.border`; `ToolbarSeparator` inside toolbars |
| Uppercase group micro-header | `SectionLabel` | One canonical letterSpacing; `NodeSection`/param groups use it |
| Reorderable rows (layers, lists) | `ReorderableList` / `ScrollableReorderableList` | Fixed `itemHeight` required |
| Split panes | `ResizableDivider` | |
| Keyboard shortcut badges | `ShortcutHint` (inline) / `ShortcutDisplay` (chips) / `KeyboardHints` (contextual bar) | All pills render through `Keycap` |
| Why something did nothing, for a moment | `NoticeBubble` | The tooltip's material; the caller places it and times it (a refused wire drop, a refused Action Bar replay or bind) |
| A key or count pill (any short label on a filled box) | `Keycap` | Never hand-build View + background + radius + padding around a label |
| Progress feedback | `magerie.progress` + `ProgressToasts` (already mounted app-wide) | Bottom-right. No generic Spinner (#421) |
| Passive message the user can ignore | `useNotifications().notify()` (`js/src/notifications`, mounted app-wide) | Top-right stack under the tool pill. Sticky by default, `durationMs` to auto-dismiss. Not for progress (use `magerie.progress`) or for anything that must be answered (use `ConfirmDialog`) |

## Primitives (engine wrappers)

| Component | Purpose | Key props / notes |
|---|---|---|
| `View` | Base container | Full `ViewStyle`; `testID`; pointer events via `style.pointerEvents` |
| `Text` | Single-line labels/values | Cap-trim by default (tight box). NOT for wrapping copy |
| `BodyText` | Wrapping prose | `Text` with `textBoxTrim: "none"` baked in. Use for ANY multi-line copy. Tight zero-padding wrappers still leak ~1px of descender ink (#485): give them >= 2px vertical padding |
| `TextInput` | Text field | `value`/`defaultValue` (controlled/uncontrolled), `onChangeText`, `editable`, typed `TextInputStyle` subset. `onChange` is deprecated |
| `Pressable` | Hover/press interaction | `onPress`, `disabled`, style-as-function `(state) => ViewStyle`. For a standard button, reach for `Button` first |
| `ScrollView` | Scroll container | `scrollEnabled` gates user input only; `setScrollOffset()` always works |
| `FlatList` | Virtualized list | Windowed rendering |
| `Image` | Textures, procedural | GPU texture id, `noise`, `gradient` props |
| `Path` / `Svg` | Vector drawing | `Svg` parses XML; for icons use `Icon` instead |
| `Checkerboard` | Transparency grid | Exported constants `CHECKER_LIGHT`/`CHECKER_DARK` |
| `InfiniteGrid` | Infinite-canvas grid | Native `GridElement`; reads live world transform per frame |

## Controls

| Component | Purpose | Key props |
|---|---|---|
| `Button` | Standard button | `label` (required), `icon?`, `variant: solid\|outline\|ghost`, `intent: default\|primary\|destructive`, `size: sm\|md\|lg`, `height?` (control-height token; the size presets derive height from padding + glyph box, so `sm` is ~17px on CoreText and ~25px on DirectWrite), `disabled`, `onPress`, `testID`. Label-only; no children/style overrides |
| `Switch` | Bare pill toggle (38x22) | `value`, `onChange`, `disabled?`, `onPressSelf?` (omit when a wrapping row owns the press), `trackOffColor?`/`knobColor?` overrides. Off, the pill is outlined in `toggle.trackOffBorder` (3:1 on every ground; pinned by `switch-off-track.test`) |
| `Select` | Dropdown for screen-space surfaces | `value`, `options: {label, value}[]`, `onChange`, `disabled?`, `testID` (stamps `-toggle`/`-menu`/`-menu-option-<v>`/`-backdrop`). Menu portals via AppOverlay. NOT for node bodies - use `SelectControl` there |
| `Divider` | 1px hairline | `orientation?`, `inset?`, `margin?`, `color?`. Bakes `colors.border` |
| `SectionLabel` | Uppercase micro-header | `children` (string), `color?`, `style?` (margins only), `testID?` |
| `Slider` | Horizontal slider / range | `value: number \| [number, number]`, `min`, `max`, `step?`, `onChange`, `onChangeEnd?`, `showButtons?`, `showThumb?`, `formatValue?`, `testID?` |
| `VerticalSlider` | Compact vertical slider | `value`, `min`, `max`, `onChange`, `onChangeEnd?`, `height?`, `width?` |
| `HSVColorPicker` | SV square + hue strip | `color` (hex), `onChange`, `onChangeEnd?`, `size?` |
| `ColorPickerPanel` | Floating picker (wheel + hex input) | `color`, `onChange?` (live, mid-drag), `onChangeEnd` (commit), `onClose`. Position with exported `computeColorPickerPosition` |
| `ColorPickerPopover` | Chrome + viewport clamp for the above | `left`, `top` (from `computeColorPickerPosition`), `variant?` (`omni` \| `titlebar`), `containerTestID?`, `width?`, `testID?`. Always wrap `ColorPickerPanel` in this, never hand-roll the box - it owns the fixed width (the recents row needs a definite width to wrap) and the measured edge clamp |
| `ReorderableList` | Drag-to-reorder rows | `data`, `renderItem`, `itemHeight` (fixed, required), `onReorder(from, to)`, `dragHandle?`. `ScrollableReorderableList` adds `viewportHeight` |
| `ResizableDivider` | Split-pane handle | `direction` (`DividerDirection`), `size`, `onSizeChange`, `minSize?`, `maxSize?`, `thickness?` |
| `Icon` | Registry icon | `name`, `size?` (default 24; standard sizes 14/20/24), `color?`, `style?`, `testID?`. Register via `registerIcons` |
| `ShortcutHint` | Inline shortcut text/badge | `shortcut?` ("Cmd+S") or `commandType?` (registry lookup), `label?`, `badge?` |
| `NoticeBubble` | A one-line notice in the tooltip's material, never takes the pointer | `testID`, `text`, `style?` (absolute placement, z) |
| `ShortcutDisplay` | Per-key chips | `shortcut`, `color`, `iconSize?` (deep concept: renders each key as a `Keycap` lg) |
| `Keycap` | THE key / count pill (`keycap/`) | `label` or `children` (icon), `size` xs 16 / sm 18 / md 20 / lg 24, `shape` rounded / round, `backgroundColor`, `color`, `borderColor?`, `style` for placement only. Fixed height + centered cap-trim label = equal room above and below, measured in `keycap-ink.test.tsx` |
| `KeyboardHints` / `InlineHints` | Hint bar (blanks while typing) / plain hint row | `hints: ShortcutHintItem[]`: the caller passes the set for its own mode |
| `MarkdownRenderer` | Inline markdown | `markdown`, `fontSize?` (default 13), `lineHeight?` (pass explicitly when the container pins row rhythm) |
| `StyledTextEdit` | Plain / rich text editing | The segment-styled surface |
| `ImagePreview` | Texture thumbnail | `filePath` |
| `ErrorBoundary` | Render-error fallback | Wrap top-level surfaces |

Canonical button:

```tsx
<Button label="Export" intent="primary" onPress={handleExport} testID="export-confirm" />
<Button label="Delete" variant="outline" intent="destructive" size="sm" onPress={del} />
```

## Overlays and menus

| Component | Purpose | Key props |
|---|---|---|
| `Popover` | Anchored floating card | `onClose`, `testID` (required), `position?` (screen coords; omit when parent owns positioning), `initialFocusTestID?` (focus a child input), `backdrop?`, `minWidth?`/`maxWidth?`, `paddingVertical?`/`paddingHorizontal?`. Escape closes; focus restores on unmount |
| `GlassPill` | Floating frosted toolbar container | `children`, `testID?`, `borderRadius?`/`backgroundColor?`/`blur?`/`boxShadow?` overrides, `style?` (layout only). Defaults from `overlay.toolbarGlass*` tokens; pointer-down stopped. Container only - contents stay bespoke |
| `ConfirmDialog` | Modal confirm, 1-3 buttons in the platform's order (Mac: cancel, secondary, confirm; Windows: confirm, secondary, cancel) | `title`, `message`, `confirmLabel?`, `cancelLabel?` (`null`: a one-button notice), `secondaryConfirmLabel?` + `onSecondaryConfirm?`, `destructive?`, `enterConfirms?` (`false`: Enter cancels), `onConfirm`, `onCancel` |
| `ExportModal` (`app/`, an app page since #926 A9) | Export dialog | `onExport(format, quality)`, `onCancel`, `defaultFormat?`, `sourceLabel?`. Also the reference pattern for form-style modals |
| `ContextMenuProvider` + `useContextMenu` | Right-click menus | `openContextMenu(items, position, options?)` (`onClose?`, `minWidth?`, `placement?`, `pickKeys?`: a row's one-key `shortcut` picks it while open, `initialHighlight?`: the row Enter picks on open); items are `MenuItem` (`label`, `onSelect`, `disabled?`, `shortcut?`, `icon?`, `checked?`, `keepOpen?`: a toggle that flips its tick and leaves the menu open), `CommandMenuItem` (`commandType`), `StepperMenuItem` (`stepper: true`, numeric value) or a separator |
| `Tooltip` (from `../tooltip`) | Hover tooltip | Wrap the target. `id` (registry key) or inline `title`/`description`/`details`/`command`/`shortcut`; `delay?`, `disabled?`. Needs `TooltipProvider` (mounted app-wide) |
| `AppOverlayProvider` + `useAppOverlay` | Screen-space portal slot | Mount point for elements that must escape `overflow: hidden` ancestors (dropdowns inside the world container) |
| `DocumentTrustDialog`, `AboutDialog` (`app/`) | App-specific dialogs | Not for reuse; `ConfirmDialog` is the generic small-modal shell, full-screen pages follow the `AboutDialog`/`SettingsModal` pattern (no generic shell) |
| `AppLayer` | An app-level surface's place in the stacking order | `name` from `APP_LAYERS` (`styles/appLayers.ts`, #1044): `base` < `dialog` < `notice` < `recovery` < `popover` < `tooltip` < `drag`. A full-size, click-through View; put it at the app root (zIndex orders siblings only). A new app-level surface takes a layer from the table, not a z number or a JSX position |

**Every transient overlay must use `useOverlayFocus(selfTestId, { refreshHover?, selfFocus? })`** so focus is captured on mount and restored on close. Skipping it leaves board shortcuts dead until the next click. See `components/README.md` § Hooks.

## Surface shells

Documented in their own guides; listed here for discoverability.

| Family | Components | Guide |
|---|---|---|
| Settings | `SettingsModal`, `SettingsSection`, `SettingsRow`, `SettingsToggle`, `SettingsSegmented`, `SettingsSlider`, `SettingsTextField` | [ui-settings.md](ui-settings.md) |
| Toolbar | `Toolbar`, `ToolbarButton`, `ToolbarSeparator` (+ exported size constants) | [ui-toolbar.md](ui-toolbar.md) |
| Nodes | `NodeParamRow`, `NodeControlLabel`, `NodeSection`, `NodeSectionHeader`, `NodeSliderRow`, `NodeColorEditor`, `NodeListRow`, `NodeListRowToggle`, `NodeListRowLabel` (+ exported dimension constants) | [ui-nodes.md](ui-nodes.md) |

## Node parameter controls (`js/src/node-graph/controls/`)

The de-facto control library for in-node parameter UI; `NodeParameters` auto-renders them from a node's `ParameterSchema`. `../node-graph` re-exports the common ones (`SelectControl`, `ToggleControl`, `NumberControl`, `ColorControl`, `TextControl`, `ImageControl`, `GradientStopsEditor`, `BrushCurveEditor`, `NodeParameters`, `NodePreview`); the rest are reached through `NodeParameters` or `node-graph/controls`.

| Control | Schema type | Value | Purpose |
|---|---|---|---|
| `NumberControl` | `slider`, `number` | `number` | Blender-style drag scrubber; `dragMode: "absolute"` (bounded) / `"relative"` (unbounded) |
| `SelectControl` | `select` | `string` | Dropdown (`SelectMenu`; graph-level `DropdownOverlay` when `onOpenDropdown` is passed) |
| `ToggleControl` | `checkbox`, `toggle` | `boolean` | Pill switch |
| `ColorControl` | `color` | hex string | Swatch + picker |
| `TextControl` | `text` | `string` | Click-to-edit |
| `SteppedControl` | `stepped` | `number \| null` | Preset dropdown + manual override |
| `ImageControl` | `image` | asset ref | GPU-loaded preview |
| `ButtonControl` | `button` | - | Action trigger with idle/generating/done/error status (not exported; rendered by `NodeParameters`) |
| `GradientStopsEditor` | `gradient` | `GradientStop[]` | Stop list editor |
| `CurvePointsEditor` | `curve` | `CurvePoint[]` | `{t, v}` keyframes over a time window |
| `ToneCurveEditor` | `toneCurve` | `number[][]` | `[x, y]` points on the 0..1 tone square (Curves node) |
| `BrushSlider` / `BrushRangeSlider` / `BrushMacroSlider` / `BrushCurveEditor` | - | - | Brush-mode wrappers |

Convention here: `onChange(value, phase?)` with `phase: ChangePhase` (`"live" | "commit"`, `utils`); `"live"` means mid-drag (skip undo recording), an omitted phase is a commit. Note this differs from `Slider`'s `onChange`/`onChangeEnd` pair; convergence tracked in #421.

## App-specific composites (not for reuse)

None left in `components/` (#926 A9; ActivityBar and GraphToolbar, unmounted since the February shell redesign, were deleted under #922 M10). App surfaces live OUTSIDE `components/`: `SettingsPage`/`AddonsPanel`/`AddonRow` (`settings/`), `AboutDialog`/`DocumentTrustDialog`/`ExportModal`/`MainBoardPopover`/`SubgraphPopover` (`app/`, #926 A9), `PaintToolbar`/`PenLaserToolbar`/`TitleBar`/`ToolGroup` (`panels/`), brush UI (`brush-library/`), `OmniMenu`/popovers (`node-graph/`), `ProgressToasts` (`progress/`), `NotificationArea` (`notifications/`).

## Known gaps (do NOT hand-roll without checking #421)

- **File tree**: the legacy `Explorer` was removed 2026-07-24 (never mounted in the live app). Its full source is preserved on the `archive/explorer` branch for reference; a future file-tree need starts from #421 planning, not from resurrecting it wholesale.

These do not exist as shared primitives yet. **#421** tracks the roadmap; if you need one, prefer extending #421's plan over adding another one-off:

- **Checkbox, Radio group, Badge/Chip, Spinner, ProgressBar** - none exist. (Toasts DO exist now, in two flavours: `js/src/notifications` for passive messages, `js/src/progress` for operation progress)
- **Generic FormRow** - use the surface shells (`SettingsRow`, `NodeParamRow`); outside those surfaces, match `SettingsRow` metrics
- Popover, Select, Switch, Divider, SectionLabel were built in the #421 pass and are listed above - old hand-rolled copies still exist in feature code (`LayersPopover`, `HistoryPopover`, `VectorFramePopover`) pending the adoption sweep
