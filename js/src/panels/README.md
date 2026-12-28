# panels

App-level panel components that compose primitives from `components/` with higher-level modules (tooltip, node-graph, editor).

## Layering rule

`panels/` sits above `components/` in the import DAG. Components in this module may freely import from `components/`, `tooltip/`, `node-graph/`, `editor/`, and other lower-level modules. Nothing in `components/` may import from `panels/`.

## Contents

| Component | Description |
|-----------|-------------|
| `PaintToolbar` | Compact vertical painting toolbar with brush slot, sliders, and eyedropper |
| `PenLaserToolbar` | Left-rail color + size controls shown while Pen/Laser is active |
| `ShapeToolbar` | Left-rail sides (Polygon) or points + depth (Star) shown while either is active; presets plus a NumberControl for any count, 3 to 60 |
| `TitleBar` | Floating frosted-glass titlebar with document name, tools pill, color swatch, and menu |
| `titleBarMenu` | The title bar's menu as data: its rows (`buildMenuItems`, Open Recent's submenu, Show in Finder off with a reason: `boardFileStatus`) and the row heights that place a submenu beside its row |
| `TitleBarColorControl` | `useTitleBarColorControl` hook: the global color swatch + picker + Color Drop drag for the tools pill (#356) |
| `editorCenter` | `useEditorCenterShift`: an editor's centre pill (the 3D editor's breadcrumb and modes) kept centred while it clears both side pills, else moved just clear (a layout offset: a transform leaves the frosted backdrop behind); `compact` when even that misses, the editor then dropping the board's name (`editorCenterCompact`, judged on the whole pill's width so it never flickers back); narrower than its floor (the editor's `centerFloor`: what never gives, as measured), the row wraps and the pill takes its own row under the bar, centred on the window (`editorCenterWrapped`, #1265); `editorCenterShift`, `editorCenterCompact` and `editorCenterWrapped` are the pure rules |
| `TitleBarDocumentStatus` | The line beside the document name: where a document on a share stands ("Saving to Mac...") |
| `TitleBarAgentSign` | Beside the name while an agent changes the board: a robot and "Agent working" (mcp `agentWorking`, docs/design/agent-sign-and-own-undo.md) |
| `ToolGroup` | One tools-pill group slot for every tools pill: `ToolGroupFace` (the face, its corner triangle, a click or right click, an optional dot) and `ToolFlyout` (rows: icon, name, key, the one in use filled, a setting ticked). The board's `ToolGroupButton` / `ToolGroupFlyout` wrap them from `toolSlots`; an editor passes its rows as `TitleBarEditorContent.flyout`. Every flyout and popover opens under its button as laid out, through `pillSide` |
| `pillSide.ts` | The side pills' one platform fact and the placement on it: `toolsPillSide` (the tools pill right on the Mac, left on Windows; TitleBar swaps the pills by it), `menuLeftUnder` (a menu flush with its button's outer edge on that side, so it opens toward the window's middle), `flyoutLeftUnder` (centred or by that side, kept 8 inside the bar) and `titlebarRect` (a button's rect, measured, not counted from slots) |
| `titlebarSize.ts` | The bar's size: `TITLEBAR_HEIGHT` (56), the pills' height (38), and `TITLEBAR_PILLS_BOTTOM` (47), where the pills end, which panels under the bar keep their margin from |
| `types.ts` | Shape file: `TitleBarAction`, `TitleBarEditorContent`, `TitleBarEditorFlyout`, `ToolFlyoutRow`, `PillSide` |
| `toolSlots.ts` | Shape file for the tools pill: `TOOL_DEFS` (icon / label per `ActiveTool`), `TOOL_COMMANDS` (tool -> command id), `TOOL_SLOTS` (ordered slots), `GROUP_OF_TOOL` (reverse index) |

`index.ts` exports `PaintToolbar`, `PenLaserToolbar`, `ShapeToolbar`, `TitleBar` (+ `PLAYBACK_EXPAND_DURATION_MS`, `TitleBarAction`), `TITLEBAR_HEIGHT` and `TITLEBAR_PILLS_BOTTOM` (from `titlebarSize.ts`), `editorCenterShift`, `editorCenterCompact`, `editorCenterRoom` and `editorCenterWrapped` (from `editorCenter.ts`, for its tests), `ToolGroupFace` and the `ToolFlyoutRow` / `TitleBarEditorFlyout` types (an editor's tools pill); the rest of `ToolGroup`, `TitleBarColorControl`, `TitleBarDocumentStatus`, `TitleBarAgentSign` and `toolSlots` are internal to `TitleBar`.

### Tools-pill scaling (groups + flyouts)

The TitleBar tools pill grows by *slot count*, not by adding a button per tool.
`toolSlots.ts` is the shape file: it lists ordered slots, each either a single
tool or a **group**. Current order: Pointer; Paint (brush / eraser / smudge);
Retouch (clone / heal / spot); Annotate (pen / laser); Vector (path / rect /
ellipse / line); Text; Lasso. A group slot shows its current member as the face
plus a corner triangle; clicking an active group, right-clicking, or the
triangle opens `ToolGroupFlyout`. Adding a future tool means appending it to a
group's `members` in `toolSlots.ts`, and the pill width does not change.

Grouping is purely visual. Every tool owns a dedicated single-key shortcut
registered in `commands/app-commands.ts` (Pointer V, Brush B, Eraser E, Smudge
S, Clone K, Heal H, Spot J, Marker P, Laser G, Path N, Rectangle R, Ellipse O,
Line Y, Text T, Lasso L; Transform is Cmd+T). The keys select a tool directly;
they do not cycle. All are rebindable in Settings. Each flyout row shows its
member's current key as a trailing chip (`ToolGroupFlyout` resolves it from
the live keybindings state via `TOOL_COMMANDS`, so it tracks rebinds).

Tool-specific controls live on the **left rail**, swapped by active tool:
`PaintToolbar` (paint tools), `PenLaserToolbar` (pen/laser color + size),
`ShapeToolbar` (polygon sides, star points + depth), and
`LassoToolbar` (lasso, from `lasso/`), picked by active tool: `PaintToolbar` and
`LassoToolbar` mount in `app/GraphContentArea.tsx`, `PenLaserToolbar` and
`ShapeToolbar` in `app/App.tsx`. `ShapeToolbar`'s picks reach the pen overlay
through `ShapeOptionsContext` (node-graph), not a NodeGraph prop.
Vector and Text tools use floating bars instead (`VectorStyleToolbar`,
`TextFormatToolbar` in `node-graph/`). Pen/Laser used to use a titlebar
dropdown; moving those controls to the left rail freed the re-tap gesture so
pen/laser could join a flyout group like everything else.
