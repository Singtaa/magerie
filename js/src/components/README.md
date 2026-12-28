# Components

> `View`, `Text` and `BodyText` now live in [`../primitives`](../primitives/README.md) and are re-exported here, so `import { View } from "../components"` is unchanged. They moved so `tooltip/` can render without importing this module - see that README for the cycle.

Core UI primitives for Magerie. These are the building blocks used by all higher-level modules (node-graph, explorer, etc.).

Full catalog with key props and a "which component for which surface" routing table: [docs/ui-components.md](../../../docs/ui-components.md).

## Top-Level Components

| Component | Description |
|-----------|-------------|
| `View` | Base container element (like React Native View) |
| `Text` | Text rendering (cap-trim by default: tight box for single-line UI labels) |
| `BodyText` | `Text` for wrapping prose. Defaults `textBoxTrim:"none"` so a wrapped final line's descender stays inside the layout box instead of spilling onto whatever sits below. Use for any description / paragraph / multi-line copy. |
| `Image` | Image display with GPU textures, noise generation, gradients; `transparencyChecker` draws a checker under the texture with no texture of its own (#1274) |
| `Path` | Vector path rendering (SVG-like); `nativeRef` hands out the element for a live writer (`setPath`) |
| `Button` | Standard button with theme support (variant/intent/size). Pass `height` (a `useSizing()` control token) on compact surfaces: the size presets derive height from padding + glyph box, which is ~17px at `size="sm"` on CoreText and ~25px on DirectWrite |
| `Switch` | Bare pill toggle; SettingsToggle / ToggleControl wrap it in labeled rows |
| `Select` | Dropdown for screen-space surfaces (menu portals via AppOverlay) |
| `Divider` | 1px hairline separator (bakes the visible `colors.border`) |
| `SectionLabel` | Uppercase group micro-header, one canonical letterSpacing |
| `Popover` | Anchored floating-card shell (focus + Escape + canonical look) |
| `GlassPill` | Floating frosted-glass container (backdrop blur + translucent fill + pill radius + pointer-down stop) shared by the bespoke toolbar pills (Paint/Lasso/PenLaser) and the notification cards. Optional `onPointerEnter`/`onPointerLeave` - hover is path-based, so they fire for the whole subtree |
| `Pressable` | Pressable wrapper with hover/press state callbacks. Only the primary button presses; every button still reaches `onPointerDown` / `onPointerUp` |
| `contextClick.ts` | `isContextClick` (the right button: what opens a context menu, a pen barrel button included), `isPrimaryPress`, and `stopUnlessContextClick` for a control inside something with its own menu (a node pill badge) |
| `TextInput` | Text input field |
| `SearchField` | A search: the magnifier, the text and a clear (X) while it has text; Escape with text clears it, on an empty field it goes to `onKeyDown`. The owner lays out the row. The 3D editor's Hierarchy, the node search (Omni), the brush picker, Settings' Shortcuts |
| `StyledTextEdit` | Rich text editing surface (segments, per-range styling) |
| `Slider` / `VerticalSlider` | Drag slider controls |
| `HSVColorPicker` / `ColorPickerPanel` | Color pickers |
| `ColorPickerPopover` | Chrome + viewport clamp around `ColorPickerPanel`. Owns the shared box (fixed width, 10px padding, radius 12, blur + shadow) and re-clamps from its measured size on layout, so an edge-anchored swatch can't push the panel off-screen. Callers pass the anchor via `computeColorPickerPosition` |
| `ScrollView` | Scrollable container |
| `FlatList` | Virtualized list with windowed rendering |
| `ContextMenu` | Right-click context menu (via `ContextMenuProvider`). Items: plain (`checked`, `shortcut`, `icon`), separators, commands, steppers, chip rows (`{ chips, more? }`: caller-drawn press targets, the selected one ringed, `groupStart` a wider gap before a chip; a choice closes the menu) and submenus (`{ label, submenu }`: a list beside the menu on hover, a press, Enter or the right arrow; Left closes it). Never cut off by the window's edge (`menuPlacement.ts`): down-right of the click, flipped up or left at an edge, clamped inside, scrolling only when taller than the window; submenus too. Measured from its own first layout (`onLayout`), never a timer: a timer after a person's click runs before that frame's layout, when every rect is zero |
| `ConfirmDialog` | Modal confirmation dialog |
| `Tooltip` / `TooltipProvider` | NOT exported here; they live in `../tooltip` (re-exported by `magerie-react.ts`). Only `TooltipProps` is re-exported from `types.ts` |
| `AppOverlayProvider` / `useAppOverlay` | Screen-space portal layer for menus/popovers that must escape their parent's clipping |
| `KeyboardHints` / `InlineHints` | Contextual keyboard shortcut display |
| `ShortcutHint` / `ShortcutDisplay` | Single keyboard shortcut badges (pills render through `Keycap`) |
| `NoticeBubble` | A one-line notice in the tooltip's material: why something did nothing (the caller places and times it) |
| `Keycap` | Re-export of `../keycap`: the one key / count pill |
| `ResizableDivider` | Draggable split-pane divider |
| (app pages) | Not here (#926 A9): the Settings page and its Addons section are `settings/`'s; About, the document trust prompt, the export dialog and the Main Board / subgraph rename popovers are `app/`'s |
| `RecentColorsProvider` / `useRecentColorsOptional` | `ColorPickerPanel`'s recent colours and where a pick is recorded (`recentColors.ts`). The kit doesn't persist them: `SettingsProvider` supplies them (#926 A9) |
| `ImagePreview` | Texture-backed thumbnail with checkerboard fallback |
| `Checkerboard` | Transparency grid pattern |
| `InfiniteGrid` | Infinite-canvas grid background (native `GridElement`); reads live world transform every frame so line thickness stays constant during native pinch zoom |
| `Ruler` | A ruler along one edge of a pan-and-zoom view (native `RulerElement`); reads the view's SharedValues every frame, so ticks follow a pan or a pinch |
| `PixelGrid` | A hairline at each whole unit across its own box, from a minimum zoom (native `PixelGridElement`): the pixel grid over a Frame |
| `MarkdownRenderer` | Inline markdown viewer |
| `Icon` | SVG icon renderer with bundled icon sets (`registerIcon(s)`, `registerAppIcons`, `registerUiIcons`) |
| `Svg` | Inline SVG renderer (XML parser in `Svg/`) |
| `ErrorBoundary` | Fallback UI for render errors |

Other files: `types.ts` (shape file: type-only re-export hub for every public prop type), `jsx.d.ts` (JSX intrinsic element declarations for the native `View`/`Text`/... tags), `Checkerboard.README.md` (Checkerboard usage notes).

## Subdirectories

| Directory | Description |
|-----------|-------------|
| `Icon/` | Icon component with registry and SVG icon bundles |
| `Svg/` | SVG rendering with XML parser |
| `divider/` | Resizable divider for split panes |
| `select/` | Select + SelectMenu (shared dropdown option list) |
| `popover/` | Popover floating-card shell |
| `settings/` | Settings surface shells (SettingsModal/Section/Row/Toggle/Segmented/Slider/TextField) - see [docs/ui-settings.md](../../../docs/ui-settings.md) |
| `toolbar/` | Toolbar shells (Toolbar, ToolbarButton, ToolbarSeparator) - see [docs/ui-toolbar.md](../../../docs/ui-toolbar.md) |
| `nodes/` | Node parameter UI shells (NodeParamRow, NodeSection, NodeListRow, ...) - see [docs/ui-nodes.md](../../../docs/ui-nodes.md) |
| `reorderable-list/` | Drag-to-reorder list (ReorderableList, ScrollableReorderableList) |
| `styled-text-edit/` | StyledTextEdit rich text surface |

## Hooks

| Hook | Description |
|------|-------------|
| `useOverlayFocus(selfTestId, { refreshHover?, selfFocus? })` | Focus lifecycle for transient overlays (modals, popovers, dialogs). Captures the previously focused element on mount, self-focuses the overlay, and restores prior focus on unmount. **Use this for any new transient overlay** instead of a bare `setFocusByTestId` effect. Otherwise focus is left null on close and board keyboard shortcuts (e.g. Tab opens the Omni menu) stay dead until the next click. Pass `selfFocus: false` when the overlay focuses itself elsewhere (e.g. ContextMenu, once its first layout has placed it). Restore is best-effort: if the prior element already unmounted, focus is simply not restored. Persistent panels that manage their own input focus (e.g. ChatBox) should NOT use it. A modal overlay (a dialog, a right-click menu, Settings) also calls `useModalKeys()` from `keybindings/`, so the board's keys go quiet under it; a node's popover does not. |

## Usage

```tsx
import { View, Text, Button, Slider, ScrollView } from "../components"
```

All public types and components are exported from `index.ts`. Do not import from individual files directly. (`magerie-react.ts` re-exports a subset of this surface for app code; it routes through `index.ts`.)

App-level surfaces that look like components but live elsewhere: `PaintToolbar`, `PenLaserToolbar`, `TitleBar`, `ToolGroup` are in `js/src/panels/`; the brush UI is in `js/src/brush-library/`; node parameter controls (`NumberControl`, `SelectControl`, ...) are in `js/src/node-graph/controls/`.

## Dependencies

- `primitives/` - `View` / `Text` / `BodyText` (re-exported here)
- `styles/` - Style types (ViewStyle, TextStyle, etc.)
- `theme/` - Theme tokens for colors
- `keycap/` - Key pills for the hint components
- `keybindings/` - Shortcut lookup/formatting (hints, context menu, settings) and text-input focus tracking
- `tooltip/` - `Tooltip` (used by the `nodes/` label/slider rows)
- `animation/` - Animation hooks (`ImagePreview`)
