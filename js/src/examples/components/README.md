# examples/components

Component showcases. Each file is a standalone demo app: `./run.sh <name>` (auto-found by basename).

## Files

- `bullet-alignment.tsx` - Debug page for picking a bullet dot's `marginTop` by eye
- `color-picker.tsx` - NodeGraph with one Solid Color node: native OS color picker integration
- `context-menu-demo.tsx` - Right-click `ContextMenu` demo
- `custom-titlebar.tsx` - Chrome / VS Code-style custom titlebar: content under the titlebar, drag regions
- `flatlist-demo.tsx` - Virtualized `FlatList` over a large list
- `reorderable-list.tsx` - Drag-to-reorder `ReorderableList`
- `scroll-view-demo.tsx` - `ScrollView` with a generated item list
- `slider.tsx` - `Slider` (single, range, custom format) and the Blender-style NumberControl
- `styled-text-edit-demo.tsx` - `StyledTextEdit`: syntax highlighting and markdown WYSIWYG
- `text-input-caret.tsx` - `TextInput` caret positioning, incl. inside scaled containers
- `text-line-height.tsx` - Repro: nested `<Text>` spans inheriting an explicit `lineHeight`
- `theme-showcase.tsx` - Theme tokens, hooks, `createThemedStyles` and component recipes

Keep this list and the table in [`../README.md`](../README.md) updated when adding a demo here.
